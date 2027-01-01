package singleton

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"gorm.io/gorm/logger"

	"github.com/CyL-Cly/wushang-panel/model"
)

func openWALTestDB(t *testing.T, path string) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(openSQLiteDialector(path), &gorm.Config{
		CreateBatchSize: 200,
		Logger:          logger.Default.LogMode(logger.Silent),
	})
	require.NoError(t, err)
	t.Cleanup(func() {
		if sqlDB, err := db.DB(); err == nil {
			_ = sqlDB.Close()
		}
	})
	return db
}

func assertSQLiteWALPragmas(t *testing.T, db *gorm.DB) {
	t.Helper()

	var journalMode string
	require.NoError(t, db.Raw("PRAGMA journal_mode").Row().Scan(&journalMode))
	require.Equal(t, "wal", strings.ToLower(journalMode))

	var synchronous int
	require.NoError(t, db.Raw("PRAGMA synchronous").Row().Scan(&synchronous))
	require.Equal(t, 1, synchronous, "synchronous should be NORMAL (1)")

	var busyTimeout int
	require.NoError(t, db.Raw("PRAGMA busy_timeout").Row().Scan(&busyTimeout))
	require.GreaterOrEqual(t, busyTimeout, 10000)

	var cacheSize int
	require.NoError(t, db.Raw("PRAGMA cache_size").Row().Scan(&cacheSize))
	require.Equal(t, -16384, cacheSize)

	var journalSizeLimit int64
	require.NoError(t, db.Raw("PRAGMA journal_size_limit").Row().Scan(&journalSizeLimit))
	require.Equal(t, int64(sqliteJournalSizeLimit), journalSizeLimit)

	var foreignKeys int
	require.NoError(t, db.Raw("PRAGMA foreign_keys").Row().Scan(&foreignKeys))
	require.Equal(t, 0, foreignKeys)
}

func setupInitDBTestGlobals(t *testing.T) {
	t.Helper()
	prevDB := DB
	prevConf := Conf
	Conf = &ConfigClass{Config: &model.Config{}}
	t.Cleanup(func() {
		if DB != nil && DB != prevDB {
			if sqlDB, err := DB.DB(); err == nil {
				_ = sqlDB.Close()
			}
		}
		DB = prevDB
		Conf = prevConf
	})
}

func TestSQLiteWALPragmasOnPooledConnections(t *testing.T) {
	path := filepath.Join(t.TempDir(), "pragmas.db")
	setupInitDBTestGlobals(t)

	require.NoError(t, InitDBFromPath(path))
	sqlDB, err := DB.DB()
	require.NoError(t, err)

	require.Equal(t, sqliteMaxOpenConns, sqlDB.Stats().MaxOpenConnections)

	// Hold connections open simultaneously so database/sql is forced to open a
	// full pool of distinct physical connections; verify pragmas on every one.
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	conns := make([]*sql.Conn, 0, sqliteMaxOpenConns)
	for i := 0; i < sqliteMaxOpenConns; i++ {
		conn, err := sqlDB.Conn(ctx)
		require.NoError(t, err)
		conns = append(conns, conn)
	}
	defer func() {
		for _, conn := range conns {
			_ = conn.Close()
		}
	}()

	for i, conn := range conns {
		var (
			jm   string
			sy   int
			bt   int
			cs   int
			jsl  int64
			fk   int
			qchk string
		)
		require.NoError(t, conn.QueryRowContext(ctx, "PRAGMA journal_mode").Scan(&jm), "conn %d", i)
		require.NoError(t, conn.QueryRowContext(ctx, "PRAGMA synchronous").Scan(&sy), "conn %d", i)
		require.NoError(t, conn.QueryRowContext(ctx, "PRAGMA busy_timeout").Scan(&bt), "conn %d", i)
		require.NoError(t, conn.QueryRowContext(ctx, "PRAGMA cache_size").Scan(&cs), "conn %d", i)
		require.NoError(t, conn.QueryRowContext(ctx, "PRAGMA journal_size_limit").Scan(&jsl), "conn %d", i)
		require.NoError(t, conn.QueryRowContext(ctx, "PRAGMA foreign_keys").Scan(&fk), "conn %d", i)
		require.NoError(t, conn.QueryRowContext(ctx, "PRAGMA quick_check").Scan(&qchk), "conn %d", i)

		require.Equal(t, "wal", strings.ToLower(jm), "conn %d", i)
		require.Equal(t, 1, sy, "conn %d", i)
		require.GreaterOrEqual(t, bt, 10000, "conn %d", i)
		require.Equal(t, -16384, cs, "conn %d", i)
		require.Equal(t, int64(sqliteJournalSizeLimit), jsl, "conn %d", i)
		require.Equal(t, 0, fk, "conn %d", i)
		require.Equal(t, "ok", qchk, "conn %d", i)
	}

	for _, conn := range conns {
		require.NoError(t, conn.Close())
	}
	conns = nil

	// Also verify openSQLiteDialector alone (without InitDBFromPath) applies pragmas.
	directDB := openWALTestDB(t, filepath.Join(t.TempDir(), "direct.db"))
	assertSQLiteWALPragmas(t, directDB)
}

func TestSQLiteWALUpgradeFromDeleteJournal(t *testing.T) {
	path := filepath.Join(t.TempDir(), "legacy-journal.db")

	rawDB, err := sql.Open("sqlite3", path+"?_journal_mode=delete&_synchronous=FULL&_busy_timeout=5000")
	require.NoError(t, err)
	_, err = rawDB.Exec("CREATE TABLE seed_check (id INTEGER PRIMARY KEY, val TEXT)")
	require.NoError(t, err)
	_, err = rawDB.Exec("INSERT INTO seed_check (id, val) VALUES (1, 'alpha'), (2, 'beta')")
	require.NoError(t, err)
	var initialMode string
	require.NoError(t, rawDB.QueryRow("PRAGMA journal_mode").Scan(&initialMode))
	require.Equal(t, "delete", strings.ToLower(initialMode))
	require.NoError(t, rawDB.Close())

	setupInitDBTestGlobals(t)
	require.NoError(t, InitDBFromPath(path))

	openedDB := DB
	assertSQLiteWALPragmas(t, openedDB)
	var quickCheck string
	require.NoError(t, openedDB.Raw("PRAGMA quick_check").Row().Scan(&quickCheck))
	require.Equal(t, "ok", quickCheck)

	var count int64
	require.NoError(t, openedDB.Table("seed_check").Count(&count).Error)
	require.Equal(t, int64(2), count)
	require.True(t, openedDB.Migrator().HasTable(&model.Device{}))
	require.True(t, openedDB.Migrator().HasTable(&model.OpenWrtSession{}))
}

func TestSQLiteWALRejectsLegacyDatabaseWithoutMigration(t *testing.T) {
	path := filepath.Join(t.TempDir(), "v1-legacy.db")
	rawDB, err := sql.Open("sqlite3", path)
	require.NoError(t, err)
	_, err = rawDB.Exec("CREATE TABLE servers (id INTEGER PRIMARY KEY)")
	require.NoError(t, err)
	require.NoError(t, rawDB.Close())

	setupInitDBTestGlobals(t)

	err = InitDBFromPath(path)
	require.Error(t, err)
	require.Contains(t, err.Error(), "legacy database")
}

func TestSQLiteWALMemoryDSNCompatibility(t *testing.T) {
	db := openWALTestDB(t, ":memory:")
	sqlDB, err := db.DB()
	require.NoError(t, err)
	require.Equal(t, 1, sqlDB.Stats().MaxOpenConnections)
	require.NoError(t, db.AutoMigrate(&model.AccessIP{}))

	var wg sync.WaitGroup
	errCh := make(chan error, 40)
	for g := 0; g < 10; g++ {
		wg.Add(1)
		go func(g int) {
			defer wg.Done()
			for i := 0; i < 10; i++ {
				row := model.AccessIP{
					ServerID: uint64(g + 1),
					IP:       fmt.Sprintf("192.168.%d.%d", g, i),
					Visits:   1,
				}
				if err := db.Create(&row).Error; err != nil {
					errCh <- err
					return
				}
			}
		}(g)
	}
	wg.Wait()
	close(errCh)
	for err := range errCh {
		require.NoError(t, err)
	}

	var count int64
	require.NoError(t, db.Model(&model.AccessIP{}).Count(&count).Error)
	require.Equal(t, int64(100), count)
}

func TestSQLiteWALConcurrentReadersWriters(t *testing.T) {
	path := filepath.Join(t.TempDir(), "mixed-concurrency.db")
	db := openWALTestDB(t, path)

	require.NoError(t, db.AutoMigrate(
		&model.OpenWrtState{},
		&model.OpenWrtSession{},
		&model.OnlineSession{},
		&model.AccessIP{},
	))

	const (
		openWrtServerCount  = 4
		openWrtReportsEach  = 150
		onlineWriterCount   = 4
		onlineInsertsEach   = 200
		accessWriterCount   = 4
		accessOpsEach       = 200
		readerCount         = 8
		seedOnlinePerServer = 1
	)

	for s := 0; s < openWrtServerCount; s++ {
		serverID := uint64(2 * (s + 1)) // servers 2, 4, 6, 8
		require.NoError(t, db.Create(&model.OpenWrtState{
			ServerID: serverID,
			Boot:     "initial",
		}).Error)
		require.NoError(t, db.Create(&model.OnlineSession{
			ServerID:     serverID,
			StartedAt:    time.Now().UTC(),
			LastActiveAt: time.Now().UTC(),
			Ongoing:      true,
		}).Error)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	wdb := db.WithContext(ctx)

	var (
		lockErrCount  atomic.Int64
		otherErrCount atomic.Int64
		errSampleMu   sync.Mutex
		errSamples    []string
	)
	recordErr := func(op string, err error) {
		if err == nil {
			return
		}
		msg := err.Error()
		if strings.Contains(msg, "database is locked") || strings.Contains(msg, "database table is locked") || strings.Contains(msg, "SQLITE_BUSY") {
			lockErrCount.Add(1)
		} else {
			otherErrCount.Add(1)
		}
		errSampleMu.Lock()
		if len(errSamples) < 20 {
			errSamples = append(errSamples, fmt.Sprintf("%s: %v", op, err))
		}
		errSampleMu.Unlock()
	}

	start := make(chan struct{})
	doneWriters := make(chan struct{})
	var writerWG, readerWG sync.WaitGroup

	// 1. OpenWrt report writers: explicit transaction with read-modify-write of
	// OpenWrtState plus inserting OpenWrtSession (mirrors openwrt.go transaction).
	for s := 0; s < openWrtServerCount; s++ {
		writerWG.Add(1)
		go func(serverIdx int) {
			defer writerWG.Done()
			<-start
			serverID := uint64(2 * (serverIdx + 1))
			for seq := uint64(1); seq <= openWrtReportsEach; seq++ {
				err := wdb.Transaction(func(tx *gorm.DB) error {
					var state model.OpenWrtState
					if err := tx.Where("server_id = ?", serverID).First(&state).Error; err != nil {
						return err
					}
					if err := tx.Model(&model.OpenWrtState{}).
						Where("server_id = ?", serverID).
						Updates(map[string]interface{}{
							"seq":  state.Seq + 1,
							"boot": fmt.Sprintf("boot-%d-%d", serverIdx, seq%7),
						}).Error; err != nil {
						return err
					}
					return tx.Create(&model.OpenWrtSession{
						ServerID:  serverID,
						Mac:       fmt.Sprintf("aa:bb:cc:00:00:%02d", serverIdx),
						StartedAt: time.Now().Unix(),
						Ongoing:   true,
						Boot:      "mixed",
						Seq:       seq,
					}).Error
				})
				if err != nil {
					recordErr("openwrt-report", err)
				}
			}
		}(s)
	}

	// 2. Online session writers: insert sessions and update hot rows concurrently.
	for w := 0; w < onlineWriterCount; w++ {
		writerWG.Add(1)
		go func(writerID int) {
			defer writerWG.Done()
			<-start
			for i := 0; i < onlineInsertsEach; i++ {
				now := time.Now().UTC()
				row := model.OnlineSession{
					ServerID:     uint64(2*(writerID%openWrtServerCount) + 1),
					StartedAt:    now,
					LastActiveAt: now,
					Ongoing:      true,
				}
				if err := wdb.Create(&row).Error; err != nil {
					recordErr("online-insert", err)
					continue
				}
				hotServer := uint64(2 * ((writerID+i)%openWrtServerCount + 1))
				if err := wdb.Model(&model.OnlineSession{}).
					Where("server_id = ?", hotServer).
					Update("last_active_at", now).Error; err != nil {
					recordErr("online-hot-update", err)
				}
			}
		}(w)
	}

	// 3. Access IP writers: contending upserts on shared (server_id, ip) keys.
	ipPool := []string{"10.0.0.1", "10.0.0.2", "10.0.0.3", "10.1.0.4"}
	for w := 0; w < accessWriterCount; w++ {
		writerWG.Add(1)
		go func(writerID int) {
			defer writerWG.Done()
			<-start
			for i := 0; i < accessOpsEach; i++ {
				nowUnix := time.Now().Unix()
				row := model.AccessIP{
					ServerID:  uint64(2 * ((writerID+i)%openWrtServerCount + 1)),
					IP:        ipPool[(writerID+i)%len(ipPool)],
					Visits:    1,
					FirstSeen: nowUnix,
					LastSeen:  nowUnix,
				}
				err := wdb.Clauses(clause.OnConflict{
					Columns: []clause.Column{{Name: "server_id"}, {Name: "ip"}},
					DoUpdates: clause.Assignments(map[string]interface{}{
						"visits":    gorm.Expr("visits + ?", 1),
						"last_seen": nowUnix,
					}),
				}).Create(&row).Error
				if err != nil {
					recordErr("access-ip-upsert", err)
				}
			}
		}(w)
	}

	// 4. Readers: continuous overview-style reads while writers are active.
	for r := 0; r < readerCount; r++ {
		readerWG.Add(1)
		go func() {
			defer readerWG.Done()
			<-start
			for {
				select {
				case <-doneWriters:
					return
				default:
				}

				var sessionCount, onlineCount int64
				if err := wdb.Model(&model.OpenWrtSession{}).Count(&sessionCount).Error; err != nil {
					recordErr("read-openwrt-count", err)
				}
				if err := wdb.Model(&model.OnlineSession{}).Where("ongoing = ?", true).Count(&onlineCount).Error; err != nil {
					recordErr("read-online-count", err)
				}
				var visits int64
				if err := wdb.Model(&model.AccessIP{}).Select("COALESCE(SUM(visits), 0)").Row().Scan(&visits); err != nil {
					recordErr("read-access-sum", err)
				}
				var states []model.OpenWrtState
				if err := wdb.Order("server_id").Limit(10).Find(&states).Error; err != nil {
					recordErr("read-openwrt-states", err)
				}
			}
		}()
	}

	close(start)
	writerWG.Wait()
	close(doneWriters)
	readerWG.Wait()

	if lockErrCount.Load() > 0 || otherErrCount.Load() > 0 {
		t.Fatalf("concurrency errors: locked=%d other=%d samples=%v",
			lockErrCount.Load(), otherErrCount.Load(), errSamples)
	}
	require.Zero(t, lockErrCount.Load())
	require.Zero(t, otherErrCount.Load())

	// Verify row counts and deterministic aggregates are intact.
	var openWrtCount int64
	require.NoError(t, db.Model(&model.OpenWrtSession{}).Count(&openWrtCount).Error)
	require.Equal(t, int64(openWrtServerCount*openWrtReportsEach), openWrtCount)

	var onlineCount int64
	require.NoError(t, db.Model(&model.OnlineSession{}).Count(&onlineCount).Error)
	require.Equal(t, int64(openWrtServerCount*seedOnlinePerServer+onlineWriterCount*onlineInsertsEach), onlineCount)

	var totalVisits int64
	require.NoError(t, db.Model(&model.AccessIP{}).Select("COALESCE(SUM(visits), 0)").Row().Scan(&totalVisits))
	require.Equal(t, int64(accessWriterCount*accessOpsEach), totalVisits)

	var states []model.OpenWrtState
	require.NoError(t, db.Order("server_id").Find(&states).Error)
	require.Len(t, states, openWrtServerCount)
	for _, st := range states {
		require.Equal(t, uint64(openWrtReportsEach), st.Seq, "server %d", st.ServerID)
	}

	var quickCheck string
	require.NoError(t, db.Raw("PRAGMA quick_check").Row().Scan(&quickCheck))
	require.Equal(t, "ok", quickCheck)
}

func TestSQLitePeriodicCheckpointWithOpenReader(t *testing.T) {
	path := filepath.Join(t.TempDir(), "periodic.db")
	db := openWALTestDB(t, path)
	pool, err := db.DB()
	require.NoError(t, err)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	writer, err := pool.Conn(ctx)
	require.NoError(t, err)
	defer writer.Close()
	_, err = writer.ExecContext(ctx, "PRAGMA wal_autocheckpoint = 0")
	require.NoError(t, err)
	_, err = writer.ExecContext(ctx, "CREATE TABLE events (id INTEGER PRIMARY KEY, data BLOB)")
	require.NoError(t, err)
	_, err = writer.ExecContext(ctx, "INSERT INTO events VALUES (1, NULL), (2, NULL)")
	require.NoError(t, err)
	var pageSize int64
	require.NoError(t, writer.QueryRowContext(ctx, "PRAGMA page_size").Scan(&pageSize))
	// No recycling or auto-checkpointing in this fresh WAL. Its header is
	// 32 bytes and each frame has a 24-byte header followed by one page.
	frames := func(size int64) int64 { return (size - 32) / (pageSize + 24) }
	before := CollectSQLiteHealth(db)
	require.Positive(t, before.WALBytes)
	require.Less(t, before.WALBytes, int64(sqliteCheckpointMinBytes))
	require.NoError(t, CheckpointSQLiteIfNeeded(ctx, db))
	require.Zero(t, CollectSQLiteHealth(db).LastCheckpoint)

	// Leave the cursor open across a commit. PASSIVE may only copy frames
	// through the reader's end mark, even when the busy flag is zero.
	rows, err := pool.QueryContext(ctx, "SELECT id FROM events ORDER BY id")
	require.NoError(t, err)
	defer rows.Close()
	require.True(t, rows.Next())
	_, err = writer.ExecContext(ctx, "INSERT INTO events VALUES (3, zeroblob(?))", sqliteCheckpointMinBytes)
	require.NoError(t, err)
	wal, err := os.Stat(path + "-wal")
	require.NoError(t, err)
	require.GreaterOrEqual(t, wal.Size(), int64(sqliteCheckpointMinBytes))
	// Keep a write transaction active too. PASSIVE must not wait on its
	// write lock, and fresh readers must only see the committed rows.
	tx, err := writer.BeginTx(ctx, nil)
	require.NoError(t, err)
	defer tx.Rollback()
	_, err = tx.ExecContext(ctx, "INSERT INTO events VALUES (4, NULL)")
	require.NoError(t, err)
	started := time.Now()
	require.NoError(t, CheckpointSQLiteIfNeeded(ctx, db))
	require.Less(t, time.Since(started), sqliteCheckpointTimeout)
	partial := CollectSQLiteHealth(db)
	require.Equal(t, wal.Size(), partial.WALBytes)
	require.GreaterOrEqual(t, partial.LastCheckpoint.AtUnix, started.Unix())
	require.Zero(t, partial.LastCheckpoint.Busy)
	require.Equal(t, frames(wal.Size()), partial.LastCheckpoint.LogPages)
	require.Equal(t, frames(before.WALBytes), partial.LastCheckpoint.CheckpointedPages)

	var n int
	require.NoError(t, pool.QueryRowContext(ctx, "SELECT count(*) FROM events").Scan(&n))
	require.Equal(t, 3, n)
	require.NoError(t, tx.Rollback())
	require.True(t, rows.Next())
	require.NoError(t, rows.Scan(&n))
	require.Equal(t, 2, n)
	require.False(t, rows.Next())
	require.NoError(t, rows.Err())
	require.NoError(t, rows.Close())
	require.NoError(t, CheckpointSQLiteIfNeeded(ctx, db))
	complete := CollectSQLiteHealth(db).LastCheckpoint
	require.Zero(t, complete.Busy)
	require.Equal(t, partial.LastCheckpoint.LogPages, complete.LogPages)
	require.Equal(t, complete.LogPages, complete.CheckpointedPages)
	require.NoError(t, writer.Close())
	require.NoError(t, CheckpointSQLite(db, "TRUNCATE"))
	require.Zero(t, CollectSQLiteHealth(db).WALBytes)
	require.Zero(t, pool.Stats().InUse)
}

func TestSQLitePeriodicCheckpointOverlapAndCancellation(t *testing.T) {
	db := openWALTestDB(t, ":memory:")
	pool, err := db.DB()
	require.NoError(t, err)
	conn, err := pool.Conn(context.Background()) // occupy the only connection
	require.NoError(t, err)
	defer conn.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- CheckpointSQLiteIfNeeded(ctx, db) }()
	require.Eventually(t, func() bool { return pool.Stats().WaitCount > 0 }, time.Second, time.Millisecond)
	// A competing tick must skip without joining the connection queue.
	require.NoError(t, CheckpointSQLiteIfNeeded(context.Background(), db))
	require.Equal(t, int64(1), pool.Stats().WaitCount)
	cancel()
	require.ErrorIs(t, <-done, context.Canceled)
	require.NoError(t, conn.Close())
	require.NoError(t, CheckpointSQLiteIfNeeded(context.Background(), db))
	require.Zero(t, CollectSQLiteHealth(db).LastCheckpoint)
	require.Zero(t, pool.Stats().InUse)
}

func TestCheckpointSQLiteModesAndReopen(t *testing.T) {
	path := filepath.Join(t.TempDir(), "checkpoint.db")
	db := openWALTestDB(t, path)
	require.NoError(t, db.AutoMigrate(&model.AccessIP{}))

	// Write enough WAL frames with auto-checkpoint disabled on a pinned connection
	// so there is a non-empty WAL file to checkpoint.
	sqlDB, err := db.DB()
	require.NoError(t, err)
	ctx := context.Background()
	pinned, err := sqlDB.Conn(ctx)
	require.NoError(t, err)
	_, err = pinned.ExecContext(ctx, "PRAGMA wal_autocheckpoint = 0")
	require.NoError(t, err)
	for i := 0; i < 200; i++ {
		_, err = pinned.ExecContext(ctx,
			"INSERT INTO access_ips (server_id, ip, visits, first_seen, last_seen) VALUES (?, ?, ?, ?, ?)",
			1, fmt.Sprintf("172.16.%d.%d", i/256, i%256), i+1, 1700000000+i, 1700000000+i)
		require.NoError(t, err)
	}
	walPath := path + "-wal"
	info, statErr := os.Stat(walPath)
	if statErr == nil {
		require.Positive(t, info.Size(), "WAL file should contain frames before checkpoint")
	}
	require.NoError(t, pinned.Close())

	require.NoError(t, CheckpointSQLite(db, ""), "empty mode defaults to PASSIVE")
	require.NoError(t, CheckpointSQLite(db, "passive"))

	// PASSIVE checkpoint while concurrent readers keep reading must not fail or block readers.
	stopReaders := make(chan struct{})
	var readerWG sync.WaitGroup
	readerErrs := make(chan error, 64)
	for r := 0; r < 3; r++ {
		readerWG.Add(1)
		go func() {
			defer readerWG.Done()
			for {
				select {
				case <-stopReaders:
					return
				default:
				}
				var count int64
				if err := db.Model(&model.AccessIP{}).Count(&count).Error; err != nil {
					select {
					case readerErrs <- err:
					default:
					}
					return
				}
			}
		}()
	}
	for i := 0; i < 5; i++ {
		require.NoError(t, db.Exec("INSERT INTO access_ips (server_id, ip, visits, first_seen, last_seen) VALUES (?, ?, ?, ?, ?)",
			2, fmt.Sprintf("172.17.0.%d", i+1), 1, 1700000000, 1700000000).Error)
		require.NoError(t, CheckpointSQLite(db, "PASSIVE"))
	}
	close(stopReaders)
	readerWG.Wait()
	close(readerErrs)
	for rerr := range readerErrs {
		require.NoError(t, rerr)
	}

	require.NoError(t, CheckpointSQLite(db, "full"))
	require.NoError(t, CheckpointSQLite(db, "truncate"))

	// TRUNCATE should shrink the WAL file to zero bytes.
	if info, err := os.Stat(walPath); err == nil {
		require.Zero(t, info.Size(), "WAL file should be truncated to 0 bytes")
	}

	require.Error(t, CheckpointSQLite(db, "TRUNCATE; DROP TABLE access_ips"))
	require.Error(t, CheckpointSQLite(db, "INVALID"))
	require.Error(t, CheckpointSQLite(nil, "PASSIVE"))

	require.NoError(t, sqlDB.Close())

	// Reopen cleanly and verify data + continued writes.
	reopened := openWALTestDB(t, path)
	assertSQLiteWALPragmas(t, reopened)

	var quickCheck string
	require.NoError(t, reopened.Raw("PRAGMA quick_check").Row().Scan(&quickCheck))
	require.Equal(t, "ok", quickCheck)

	var count int64
	require.NoError(t, reopened.Model(&model.AccessIP{}).Count(&count).Error)
	require.Equal(t, int64(205), count)

	require.NoError(t, reopened.Create(&model.AccessIP{
		ServerID: 99, IP: "203.0.113.10", Visits: 7,
	}).Error)
	require.NoError(t, CheckpointSQLite(reopened, "PASSIVE"))
}

func TestCheckpointSQLiteSurfacesQueryError(t *testing.T) {
	path := filepath.Join(t.TempDir(), "checkpoint-closed.db")
	db := openWALTestDB(t, path)
	sqlDB, err := db.DB()
	require.NoError(t, err)
	require.NoError(t, sqlDB.Close())

	err = CheckpointSQLite(db, "PASSIVE")
	require.Error(t, err)
	require.False(t, errors.Is(err, context.Canceled))
}
