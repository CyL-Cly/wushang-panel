package singleton

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/CyL-Cly/wushang-panel/model"
)

func TestSystemHealthSQLiteStorageAndCache(t *testing.T) {
	path := filepath.Join(t.TempDir(), "storage-check.db")
	db := openWALTestDB(t, path)
	pool, err := db.DB()
	require.NoError(t, err)
	pool.SetMaxOpenConns(1)
	require.NoError(t, db.AutoMigrate(&model.AccessIP{}, &model.OnlineSession{}, &model.OpenWrtSession{}))
	require.NoError(t, db.Create(&model.AccessIP{ServerID: 1, IP: "192.0.2.1", Visits: 2050000}).Error)
	require.NoError(t, db.Create(&[]model.OnlineSession{{ServerID: 1}, {ServerID: 2}}).Error)
	require.NoError(t, db.Create(&[]model.OpenWrtSession{{ServerID: 1}, {ServerID: 2}, {ServerID: 3}}).Error)

	stats := CollectSQLiteHealth(db)
	require.Equal(t, int64(1), stats.AccessIPRows)
	require.Equal(t, int64(2), stats.OnlineSessionRows)
	require.Equal(t, int64(3), stats.OpenWrtSessionRows)
	for suffix, size := range map[string]int64{"": stats.DBBytes, "-wal": stats.WALBytes, "-shm": stats.SHMBytes} {
		info, err := os.Stat(path + suffix)
		require.NoError(t, err)
		require.Equal(t, info.Size(), size)
	}
	raw, err := json.Marshal(stats)
	require.NoError(t, err)
	require.NotContains(t, string(raw), filepath.Base(path))
	require.NotContains(t, string(raw), filepath.Base(filepath.Dir(path)))

	// Cache hits across GORM sessions must not touch the connection pool.
	require.NoError(t, db.Create(&model.AccessIP{ServerID: 2, IP: "192.0.2.2"}).Error)
	conn, err := pool.Conn(context.Background())
	require.NoError(t, err)
	defer conn.Close()
	waits := pool.Stats().WaitCount
	require.Equal(t, stats, CollectSQLiteHealth(db.WithContext(context.Background())))
	require.Equal(t, waits, pool.Stats().WaitCount)
	other := openWALTestDB(t, ":memory:")
	require.Zero(t, CollectSQLiteHealth(other).AccessIPRows)

	// Expire deterministically. A saturated pool must return the previous
	// sample within budget and allow an immediate retry once released.
	m := monitorForSQLite(pool)
	m.mu.Lock()
	m.sampledAt = time.Now().Add(-sqliteHealthTTL)
	m.mu.Unlock()
	refresh := make(chan SQLiteHealth, 1)
	go func() { refresh <- CollectSQLiteHealth(db) }()
	require.Eventually(t, func() bool { return pool.Stats().WaitCount > waits }, time.Second, time.Millisecond)
	require.Equal(t, stats, CollectSQLiteHealth(db), "concurrent polls use the last good sample")
	require.Equal(t, waits+1, pool.Stats().WaitCount, "only one sampler should wait for a connection")
	select {
	case sample := <-refresh:
		require.Equal(t, stats, sample)
	case <-time.After(2 * time.Second):
		t.Fatal("sampling did not honor its deadline")
	}
	require.NoError(t, conn.Close())
	require.Equal(t, int64(2), CollectSQLiteHealth(db).AccessIPRows)
	require.Zero(t, pool.Stats().InUse)
}

func TestCollectSQLiteHealthWALAndFileSizes(t *testing.T) {
	path := filepath.Join(t.TempDir(), "health.db")
	db := openWALTestDB(t, path)
	require.NoError(t, applySQLitePostOpenPragmas(db, path))
	require.NoError(t, db.AutoMigrate(&model.Server{}))

	servers := make([]model.Server, 0, 100)
	for i := 1; i <= 100; i++ {
		servers = append(servers, model.Server{
			Common: model.Common{ID: uint64(i)},
			Name:   fmt.Sprintf("health-node-%03d-%s", i, "x"),
			UUID:   fmt.Sprintf("uuid-%04d-abcdef0123456789", i),
		})
	}
	require.NoError(t, db.Create(&servers).Error)

	stats := CollectSQLiteHealth(db)
	require.Equal(t, "wal", stats.JournalMode)
	require.Positive(t, stats.PageCount)
	require.GreaterOrEqual(t, stats.FreelistCount, int64(0))
	require.Positive(t, stats.DBBytes)
	require.Positive(t, stats.WALBytes, "un-checkpointed inserts should leave WAL bytes")
	require.GreaterOrEqual(t, stats.SHMBytes, int64(0))

	// The JSON payload must only carry sizes and counters, never file paths.
	raw, err := json.Marshal(stats)
	require.NoError(t, err)
	require.NotContains(t, string(raw), filepath.Dir(path))
	require.NotContains(t, string(raw), "health.db")
	for _, key := range []string{"journal_mode", "page_count", "freelist_count", "db_bytes", "wal_bytes", "shm_bytes"} {
		require.Contains(t, string(raw), `"`+key+`":`)
	}

	require.NoError(t, CheckpointSQLite(db, "TRUNCATE"))
	afterTruncate := CollectSQLiteHealth(db)
	require.Equal(t, int64(0), afterTruncate.WALBytes)

	require.Equal(t, SQLiteHealth{}, CollectSQLiteHealth(nil))
}

func TestInitDBMigratesOpenWrtClientAlias(t *testing.T) {
	dir := t.TempDir()
	setupInitDBTestGlobals(t)
	require.NoError(t, InitDBFromPath(filepath.Join(dir, "alias-migrate.db")))
	require.True(t, DB.Migrator().HasTable(&model.OpenWrtClientAlias{}))
}

func TestCollectSQLiteHealthInMemoryFallback(t *testing.T) {
	db := openWALTestDB(t, ":memory:")
	require.NoError(t, db.AutoMigrate(&model.Server{}))
	require.NoError(t, db.Create(&model.Server{Common: model.Common{ID: 1}, Name: "mem", UUID: "mem-uuid-1"}).Error)

	stats := CollectSQLiteHealth(db)
	require.Positive(t, stats.PageCount)
	require.Positive(t, stats.DBBytes, "in-memory DB without a stat-able file falls back to page_count*page_size")
}

func TestCollectRuntimeHealthAndMemoryLimitConfig(t *testing.T) {
	prevConf := Conf
	t.Cleanup(func() { Conf = prevConf })

	Conf = &ConfigClass{Config: &model.Config{}}
	h := CollectRuntimeHealth()
	require.Positive(t, h.Goroutines)
	require.Positive(t, h.HeapAllocMB)
	require.Positive(t, h.HeapSysMB)
	require.GreaterOrEqual(t, h.GoMemLimitMB, int64(0))

	Conf.Memory.GoMemLimitMB = 512
	require.Equal(t, int64(512), CollectRuntimeHealth().GoMemLimitMB)
}

func TestCollectFleetHealthAndTSDBHealth(t *testing.T) {
	path := filepath.Join(t.TempDir(), "fleet.db")
	db := openWALTestDB(t, path)
	require.NoError(t, db.AutoMigrate(&model.Server{}, &model.Device{}))
	for _, id := range []uint64{11, 12, 13} {
		require.NoError(t, db.Create(&model.Server{Common: model.Common{ID: id}, Name: "node", UUID: fmt.Sprintf("fleet-uuid-%d", id)}).Error)
	}
	require.NoError(t, db.Create(&model.Device{ServerID: 11, Digest: "digest-a"}).Error)
	require.NoError(t, db.Create(&model.Device{ServerID: 12, Digest: "digest-b"}).Error)

	prevServers := ServerShared
	prevTSDB := TSDBShared
	TSDBShared = nil
	sc := NewEmptyServerClassForTest()
	s11 := &model.Server{Common: model.Common{ID: 11}, UUID: "fleet-uuid-11"}
	model.InitServer(s11)
	lease := s11.AttachStateStream(struct{}{})
	defer s11.ClearStateStreamIfCurrent(lease)
	s12 := &model.Server{Common: model.Common{ID: 12}, UUID: "fleet-uuid-12"}
	model.InitServer(s12)
	s13 := &model.Server{Common: model.Common{ID: 13}, UUID: "fleet-uuid-13"}
	model.InitServer(s13)
	sc.InsertForTest(s11)
	sc.InsertForTest(s12)
	sc.InsertForTest(s13)
	ServerShared = sc
	t.Cleanup(func() {
		ServerShared = prevServers
		TSDBShared = prevTSDB
	})

	fleet := CollectFleetHealth(db)
	require.Equal(t, int64(3), fleet.TotalServers)
	require.Equal(t, int64(1), fleet.OnlineServers)
	require.Equal(t, int64(2), fleet.OfflineServers)
	require.Equal(t, int64(2), fleet.PairedDevices)

	tsdbHealth := CollectTSDBHealth()
	require.False(t, tsdbHealth.Enabled)
	require.False(t, tsdbHealth.Writable)

	nilDBFleet := CollectFleetHealth(nil)
	require.Equal(t, int64(3), nilDBFleet.TotalServers)
	require.Equal(t, int64(1), nilDBFleet.OnlineServers)
	require.Equal(t, int64(2), nilDBFleet.OfflineServers)
	require.Equal(t, int64(0), nilDBFleet.PairedDevices)
}
