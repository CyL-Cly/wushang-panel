package singleton

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	sqlite3 "github.com/mattn/go-sqlite3"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	"github.com/CyL-Cly/wushang-panel/model"
	pb "github.com/CyL-Cly/wushang-panel/protocol"
)

type openWrtSyncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *openWrtSyncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *openWrtSyncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func (b *openWrtSyncBuffer) Reset() {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.buf.Reset()
}

func setupOpenWrtResilienceCapture(t *testing.T) *openWrtSyncBuffer {
	t.Helper()
	setupOpenWrtTest(t)
	buf := &openWrtSyncBuffer{}
	DB = DB.Session(&gorm.Session{
		Logger: logger.New(log.New(buf, "\r\n", log.LstdFlags), logger.Config{
			SlowThreshold: 200 * time.Millisecond,
			LogLevel:      logger.Warn,
			Colorful:      false,
		}),
	})
	return buf
}

func TestOpenWrtIsSQLiteBusyError(t *testing.T) {
	cases := []struct {
		name string
		err  error
		want bool
	}{
		{"nil", nil, false},
		{"record not found", gorm.ErrRecordNotFound, false},
		{"constraint", errors.New("UNIQUE constraint failed: open_wrt_client_profiles.server_id"), false},
		{"sqlite busy value", sqlite3.Error{Code: sqlite3.ErrBusy}, true},
		{"sqlite locked value", sqlite3.Error{Code: sqlite3.ErrLocked}, true},
		{"sqlite busy snapshot", sqlite3.Error{Code: sqlite3.ErrBusy, ExtendedCode: sqlite3.ErrBusySnapshot}, true},
		{"sqlite busy extended type", sqlite3.ErrBusySnapshot, true},
		{"wrapped sqlite busy", fmt.Errorf("tx failed: %w", sqlite3.Error{Code: sqlite3.ErrBusy}), true},
		{"message database is locked", errors.New("database is locked"), true},
		{"message SQLITE_BUSY", errors.New("SQLITE_BUSY (5)"), true},
		{"message table locked", errors.New("database table is locked: open_wrt_sessions"), true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			require.Equal(t, tc.want, isSQLiteBusyError(tc.err))
		})
	}
}

func TestOpenWrtNoRecordNotFoundLogSpam(t *testing.T) {
	buf := setupOpenWrtResilienceCapture(t)

	// Prove the logger sink actually captures GORM's "record not found" output
	// when a First lookup misses, so a zero count below cannot be vacuous.
	require.ErrorIs(t, DB.Where("server_id = ?", 99999).First(&model.OpenWrtState{}).Error, gorm.ErrRecordNotFound)
	require.Contains(t, buf.String(), "record not found")
	buf.Reset()

	mac := "aa:bb:cc:dd:ee:01"
	// First-time report: misses in open_wrt_states, open_wrt_client_profiles and open_wrt_sessions are all normal.
	r1 := openWrtReport("boot-a", 1000, 900, 900, true,
		[]*pb.OpenWrtEvent{openWrtEvent(1, 1000, mac, true)}, openWrtNetwork(mac))
	r1.Seq = 1
	require.NotNil(t, OpenWrtShared.ApplyReport(1, r1))

	// New MAC appearing only in a snapshot (offline, then online via session lookup miss).
	mac2 := "aa:bb:cc:dd:ee:02"
	net := openWrtNetwork(mac)
	net.Clients = append(net.Clients, &pb.OpenWrtClient{Mac: mac2, Online: false, LastSeen: 1001})
	r2 := openWrtReport("boot-a", 1010, 900, 900, true, nil, net)
	r2.Seq = 1
	require.NotNil(t, OpenWrtShared.ApplyReport(1, r2))

	// Query paths for servers/clients with no state or no profile must also be silent.
	_ = OpenWrtShared.Dashboard(999)
	_ = OpenWrtShared.Clients(999, OpenWrtClientQuery{})
	_ = OpenWrtShared.ClientTimeline(999, "aa:bb:cc:00:00:99", time.Unix(1000, 0), 1)
	_ = OpenWrtShared.ClientTimeline(1, "aa:bb:cc:00:00:ee", time.Unix(1000, 0), 1)
	_ = OpenWrtShared.Dashboard(1)

	out := buf.String()
	require.NotContains(t, out, "record not found", "normal OpenWrt misses must never emit GORM record-not-found logs")
	require.NotContains(t, out, "ErrRecordNotFound")
}

func TestOpenWrtProfileAndStateSkipNoOpWrites(t *testing.T) {
	buf := setupOpenWrtResilienceCapture(t)
	mac := "aa:bb:cc:dd:ee:01"

	// 1. Online then offline transition: profile actually changes and is persisted.
	r1 := openWrtReport("boot-a", 1000, 900, 900, true,
		[]*pb.OpenWrtEvent{openWrtEvent(1, 1000, mac, true)}, openWrtNetwork(mac))
	r1.Seq = 1
	require.NotNil(t, OpenWrtShared.ApplyReport(1, r1))

	r2 := openWrtReport("boot-a", 1050, 900, 900, true,
		[]*pb.OpenWrtEvent{openWrtEvent(2, 1050, mac, false)}, openWrtNetwork())
	r2.Seq = 2
	require.NotNil(t, OpenWrtShared.ApplyReport(1, r2))

	var afterOffline model.OpenWrtClientProfile
	require.NoError(t, DB.Where("server_id = ? AND mac = ?", 1, mac).First(&afterOffline).Error)
	require.False(t, afterOffline.Online)

	var stateAfterSeq2 model.OpenWrtState
	require.NoError(t, DB.Where("server_id = ?", 1).First(&stateAfterSeq2).Error)
	require.Equal(t, uint64(2), stateAfterSeq2.Seq)

	time.Sleep(10 * time.Millisecond)
	before := GetOpenWrtIngestStats()

	// 2. Repeat offline transition at a new seq with identical fields: profile is unchanged.
	r3 := openWrtReport("boot-a", 1100, 900, 900, true,
		[]*pb.OpenWrtEvent{openWrtEvent(3, 1100, mac, false)}, openWrtNetwork())
	r3.Seq = 3
	require.NotNil(t, OpenWrtShared.ApplyReport(1, r3))

	var afterNoOp model.OpenWrtClientProfile
	require.NoError(t, DB.Where("server_id = ? AND mac = ?", 1, mac).First(&afterNoOp).Error)
	require.True(t, afterOffline.UpdatedAt.Equal(afterNoOp.UpdatedAt), "no-op profile event must not touch updated_at")
	require.Equal(t, int64(1000), afterNoOp.LastSeen)

	after := GetOpenWrtIngestStats()
	require.GreaterOrEqual(t, after.NoOpProfileSkips-before.NoOpProfileSkips, uint64(1))
	require.Equal(t, uint64(1), after.ReportsOK-before.ReportsOK)
	require.Zero(t, after.ReportsFailed-before.ReportsFailed)

	// 3. Duplicate replay with identical coverage: neither profile nor state row should be rewritten.
	var stateAfterSeq3 model.OpenWrtState
	require.NoError(t, DB.Where("server_id = ?", 1).First(&stateAfterSeq3).Error)
	time.Sleep(10 * time.Millisecond)

	replay := openWrtReport("boot-a", 1100, 900, 900, true,
		[]*pb.OpenWrtEvent{openWrtEvent(3, 1100, mac, false)}, openWrtNetwork())
	replay.Seq = 3
	require.NotNil(t, OpenWrtShared.ApplyReport(1, replay))

	var stateAfterReplay model.OpenWrtState
	require.NoError(t, DB.Where("server_id = ?", 1).First(&stateAfterReplay).Error)
	require.True(t, stateAfterSeq3.UpdatedAt.Equal(stateAfterReplay.UpdatedAt), "unchanged OpenWrtState must not rewrite updated_at")

	var afterReplay model.OpenWrtClientProfile
	require.NoError(t, DB.Where("server_id = ? AND mac = ?", 1, mac).First(&afterReplay).Error)
	require.True(t, afterOffline.UpdatedAt.Equal(afterReplay.UpdatedAt))

	// 4. Snapshot reconcile with unchanged offline profile must also skip full-row Save.
	time.Sleep(10 * time.Millisecond)
	offlineNet := openWrtNetwork()
	offlineNet.Clients = append(offlineNet.Clients, &pb.OpenWrtClient{
		Mac: mac, Name: "phone", Kind: "wifi", Band: "5g", Ssid: "Home",
		Online: false, LastSeen: 1000, FirstSeen: 1000,
	})
	// Prime Connection string once so subsequent snapshots match it.
	r4 := openWrtReport("boot-a", 1110, 900, 900, true, nil, offlineNet)
	r4.Seq = 3
	require.NotNil(t, OpenWrtShared.ApplyReport(1, r4))

	var afterPrimed model.OpenWrtClientProfile
	require.NoError(t, DB.Where("server_id = ? AND mac = ?", 1, mac).First(&afterPrimed).Error)
	time.Sleep(10 * time.Millisecond)

	r5 := openWrtReport("boot-a", 1120, 900, 900, true, nil, offlineNet)
	r5.Seq = 3
	require.NotNil(t, OpenWrtShared.ApplyReport(1, r5))
	// r5 changed CoveredUntil (1110 -> 1120) but not the profile; profile must be untouched.
	var afterSecondSnap model.OpenWrtClientProfile
	require.NoError(t, DB.Where("server_id = ? AND mac = ?", 1, mac).First(&afterSecondSnap).Error)
	require.True(t, afterPrimed.UpdatedAt.Equal(afterSecondSnap.UpdatedAt), "unchanged snapshot profile must skip Save")

	require.NotContains(t, buf.String(), "record not found")
}

func TestOpenWrtProfileChangedPointerValues(t *testing.T) {
	v1, v2 := uint64(100), uint64(100)
	other := uint64(200)
	base := model.OpenWrtClientProfile{ID: 1, ServerID: 1, Mac: "aa", RxRate: &v1, Signal: nil}
	sameValueNewPtr := base
	sameValueNewPtr.RxRate = &v2

	orig := base
	require.False(t, openWrtProfileChanged(&orig, &sameValueNewPtr), "distinct pointers with equal values are unchanged")

	changedVal := base
	changedVal.RxRate = &other
	require.True(t, openWrtProfileChanged(&orig, &changedVal))

	nilVsPtr := base
	nilVsPtr.RxRate = nil
	require.True(t, openWrtProfileChanged(&orig, &nilVsPtr))
}

func TestOpenWrtBusyRetrySimulationAndNonBusyFastFail(t *testing.T) {
	t.Run("busy query error retries and succeeds", func(t *testing.T) {
		buf := setupOpenWrtResilienceCapture(t)
		var calls atomic.Int32
		var active atomic.Bool
		active.Store(true)
		require.NoError(t, DB.Callback().Query().Before("gorm:query").Register("test_openwrt_inject_busy_query", func(tx *gorm.DB) {
			if !active.Load() || tx.Statement.Table != "open_wrt_states" {
				return
			}
			n := calls.Add(1)
			if n <= 2 {
				tx.AddError(sqlite3.Error{Code: sqlite3.ErrBusy})
			}
		}))

		before := GetOpenWrtIngestStats()
		mac := "aa:bb:cc:dd:ee:11"
		r := openWrtReport("boot-b", 2000, 1900, 1900, true,
			[]*pb.OpenWrtEvent{openWrtEvent(1, 2000, mac, true)}, openWrtNetwork(mac))
		r.Seq = 1
		ack := OpenWrtShared.ApplyReport(1, r)
		require.NotNil(t, ack)
		require.Equal(t, uint64(1), ack.GetOpenwrtAck().GetSeq())
		require.Equal(t, int32(3), calls.Load(), "two busy failures then third attempt succeeds")

		after := GetOpenWrtIngestStats()
		require.Equal(t, uint64(2), after.BusyRetries-before.BusyRetries)
		require.Equal(t, uint64(1), after.ReportsOK-before.ReportsOK)
		require.Zero(t, after.ReportsFailed-before.ReportsFailed)
		require.Equal(t, int64(1), countOpenWrtRows(t, &model.OpenWrtClientProfile{}, "server_id = ?", 1))
		require.Equal(t, int64(1), countOpenWrtRows(t, &model.OpenWrtSession{}, "server_id = ?", 1))
		require.NotContains(t, buf.String(), "record not found")
	})

	t.Run("busy mid-transaction rolls back prior writes and retries cleanly", func(t *testing.T) {
		setupOpenWrtResilienceCapture(t)
		var injects atomic.Int32
		require.NoError(t, DB.Callback().Create().After("gorm:create").Register("test_openwrt_inject_busy_after_session", func(tx *gorm.DB) {
			if tx.Statement.Table != "open_wrt_sessions" || tx.Error != nil {
				return
			}
			if injects.Add(1) == 1 {
				tx.AddError(errors.New("database is locked"))
			}
		}))

		before := GetOpenWrtIngestStats()
		mac := "aa:bb:cc:dd:ee:12"
		r := openWrtReport("boot-c", 2000, 1900, 1900, true,
			[]*pb.OpenWrtEvent{openWrtEvent(1, 2000, mac, true)}, openWrtNetwork(mac))
		r.Seq = 1
		require.NotNil(t, OpenWrtShared.ApplyReport(1, r))

		require.Equal(t, int32(2), injects.Load())
		after := GetOpenWrtIngestStats()
		require.Equal(t, uint64(1), after.BusyRetries-before.BusyRetries)
		require.Equal(t, uint64(1), after.ReportsOK-before.ReportsOK)
		require.Zero(t, after.ReportsFailed-before.ReportsFailed)
		// Rolled-back first attempt must not leave duplicate rows behind.
		require.Equal(t, int64(1), countOpenWrtRows(t, &model.OpenWrtClientProfile{}, "server_id = ? AND mac = ?", 1, mac))
		require.Equal(t, int64(1), countOpenWrtRows(t, &model.OpenWrtSession{}, "server_id = ? AND mac = ?", 1, mac))
	})

	t.Run("non-busy error fails immediately without retry", func(t *testing.T) {
		setupOpenWrtResilienceCapture(t)
		var calls atomic.Int32
		require.NoError(t, DB.Callback().Query().Before("gorm:query").Register("test_openwrt_inject_nonbusy_query", func(tx *gorm.DB) {
			if tx.Statement.Table != "open_wrt_states" {
				return
			}
			calls.Add(1)
			tx.AddError(errors.New("FOREIGN KEY constraint failed"))
		}))

		before := GetOpenWrtIngestStats()
		start := time.Now()
		r := openWrtReport("boot-d", 2000, 1900, 1900, true,
			[]*pb.OpenWrtEvent{openWrtEvent(1, 2000, "aa:bb:cc:dd:ee:13", true)}, nil)
		r.Seq = 1
		require.Nil(t, OpenWrtShared.ApplyReport(1, r))
		require.Less(t, time.Since(start), 50*time.Millisecond, "non-busy error must not sleep on backoff")

		require.Equal(t, int32(1), calls.Load(), "non-busy error must only execute once")
		after := GetOpenWrtIngestStats()
		require.Zero(t, after.BusyRetries-before.BusyRetries)
		require.Zero(t, after.ReportsOK-before.ReportsOK)
		require.Equal(t, uint64(1), after.ReportsFailed-before.ReportsFailed)
		require.Equal(t, int64(0), countOpenWrtRows(t, &model.OpenWrtClientProfile{}, "server_id = ?", 1))
	})

	t.Run("invalid event timestamp fails immediately without retry", func(t *testing.T) {
		setupOpenWrtResilienceCapture(t)
		before := GetOpenWrtIngestStats()
		bad := openWrtReport("boot-e", 2000, 1900, 1900, true,
			[]*pb.OpenWrtEvent{openWrtEvent(1, 2500, "aa:bb:cc:dd:ee:14", true)}, nil)
		bad.Seq = 1
		require.Nil(t, OpenWrtShared.ApplyReport(1, bad))

		after := GetOpenWrtIngestStats()
		require.Zero(t, after.BusyRetries-before.BusyRetries)
		require.Zero(t, after.ReportsOK-before.ReportsOK)
		require.Equal(t, uint64(1), after.ReportsFailed-before.ReportsFailed)
	})

	t.Run("persistent busy exhausts bounded attempts without hanging", func(t *testing.T) {
		setupOpenWrtResilienceCapture(t)
		var calls atomic.Int32
		var active atomic.Bool
		active.Store(true)
		require.NoError(t, DB.Callback().Query().Before("gorm:query").Register("test_openwrt_inject_always_busy", func(tx *gorm.DB) {
			if !active.Load() || tx.Statement.Table != "open_wrt_states" {
				return
			}
			calls.Add(1)
			tx.AddError(sqlite3.Error{Code: sqlite3.ErrLocked})
		}))

		before := GetOpenWrtIngestStats()
		r := openWrtReport("boot-f", 2000, 1900, 1900, true,
			[]*pb.OpenWrtEvent{openWrtEvent(1, 2000, "aa:bb:cc:dd:ee:15", true)}, nil)
		r.Seq = 1
		require.Nil(t, OpenWrtShared.ApplyReport(1, r))
		active.Store(false)

		require.Equal(t, int32(openWrtTxMaxAttempts), calls.Load())
		after := GetOpenWrtIngestStats()
		require.Equal(t, uint64(openWrtTxMaxAttempts-1), after.BusyRetries-before.BusyRetries)
		require.Zero(t, after.ReportsOK-before.ReportsOK)
		require.Equal(t, uint64(1), after.ReportsFailed-before.ReportsFailed)
		require.Equal(t, int64(0), countOpenWrtRows(t, &model.OpenWrtState{}, "server_id = ?", 1))
	})
}

func TestOpenWrtRealSQLiteLockRetry(t *testing.T) {
	buf := setupOpenWrtResilienceCapture(t)

	// Pin GORM's pool to one connection and shorten its busy_timeout so lock
	// contention surfaces as SQLITE_BUSY to our Go retry loop instead of being
	// silently absorbed inside SQLite's 10s C-level busy handler.
	sqlDB, err := DB.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1)
	sqlDB.SetMaxIdleConns(1)
	require.NoError(t, DB.Exec("PRAGMA busy_timeout = 5").Error)
	var busyTimeout int
	require.NoError(t, DB.Raw("PRAGMA busy_timeout").Row().Scan(&busyTimeout))
	require.Equal(t, 5, busyTimeout)

	var dbPath string
	require.NoError(t, DB.Raw("SELECT file FROM pragma_database_list WHERE name = 'main'").Row().Scan(&dbPath))
	require.NotEmpty(t, dbPath)

	extDB, err := sql.Open("sqlite3", dbPath+"?_journal_mode=WAL&_busy_timeout=1000")
	require.NoError(t, err)
	defer extDB.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	lockConn, err := extDB.Conn(ctx)
	require.NoError(t, err)
	_, err = lockConn.ExecContext(ctx, "BEGIN IMMEDIATE")
	require.NoError(t, err)

	releaseDone := make(chan error, 1)
	go func() {
		time.Sleep(100 * time.Millisecond)
		_, relErr := lockConn.ExecContext(context.Background(), "ROLLBACK")
		closeErr := lockConn.Close()
		if relErr != nil {
			releaseDone <- relErr
			return
		}
		releaseDone <- closeErr
	}()

	before := GetOpenWrtIngestStats()
	mac := "aa:bb:cc:dd:ee:21"
	r := openWrtReport("boot-lock", 3000, 2900, 2900, true,
		[]*pb.OpenWrtEvent{openWrtEvent(1, 3000, mac, true)}, openWrtNetwork(mac))
	r.Seq = 1
	ack := OpenWrtShared.ApplyReport(1, r)
	require.NoError(t, <-releaseDone)

	require.NotNil(t, ack, "report must not be dropped while a transient SQLite write lock clears")
	require.Equal(t, uint64(1), ack.GetOpenwrtAck().GetSeq())

	after := GetOpenWrtIngestStats()
	require.GreaterOrEqual(t, after.BusyRetries-before.BusyRetries, uint64(1))
	require.Equal(t, uint64(1), after.ReportsOK-before.ReportsOK)
	require.Zero(t, after.ReportsFailed-before.ReportsFailed)
	require.Equal(t, int64(1), countOpenWrtRows(t, &model.OpenWrtClientProfile{}, "server_id = ? AND mac = ?", 1, mac))
	require.Equal(t, int64(1), countOpenWrtRows(t, &model.OpenWrtSession{}, "server_id = ? AND ongoing = ?", 1, true))
	require.NotContains(t, buf.String(), "record not found")
}

func TestOpenWrtConcurrentIngestServers2And10(t *testing.T) {
	buf := setupOpenWrtResilienceCapture(t)
	require.NoError(t, DB.Exec("INSERT INTO servers (id, name, uuid) VALUES (2, 'router-2', 'openwrt-test-2'), (10, 'router-10', 'openwrt-test-10')").Error)

	before := GetOpenWrtIngestStats()
	base := time.Now().Add(-10 * time.Minute).Unix()
	const reportsPerWorker = 25
	const workersPerServer = 3
	serverIDs := []uint64{2, 10}

	var (
		seq2     atomic.Uint64
		seq10    atomic.Uint64
		nilAcks  atomic.Int64
		writerWG sync.WaitGroup
		readerWG sync.WaitGroup
	)

	for _, sid := range serverIDs {
		for w := 0; w < workersPerServer; w++ {
			writerWG.Add(1)
			go func(serverID uint64, worker int) {
				defer writerWG.Done()
				seqGen := &seq2
				if serverID == 10 {
					seqGen = &seq10
				}
				macA := fmt.Sprintf("02:00:%02x:%02x:00:01", serverID, worker)
				macB := fmt.Sprintf("02:00:%02x:%02x:00:02", serverID, worker)
				boot := fmt.Sprintf("boot-%d-%d", serverID, worker)
				for i := 0; i < reportsPerWorker; i++ {
					at := base + int64(i*2+worker)
					ev1 := openWrtEvent(seqGen.Add(1), at, macA, true)
					ev2 := openWrtEvent(seqGen.Add(1), at+1, macB, i%2 == 0)
					net := openWrtNetwork(macA, macB)
					net.Clients[0].Online = true
					net.Clients[1].Online = i%2 == 0
					r := openWrtReport(boot, at+1, base, 0, true, []*pb.OpenWrtEvent{ev1, ev2}, net)
					r.Seq = ev2.Seq
					if ack := OpenWrtShared.ApplyReport(serverID, r); ack == nil {
						nilAcks.Add(1)
					}
					// Concurrent stats reads must remain race-free.
					_ = GetOpenWrtIngestStats()
				}
			}(sid, w)
		}
	}

	stopReaders := make(chan struct{})
	for r := 0; r < 4; r++ {
		readerWG.Add(1)
		go func() {
			defer readerWG.Done()
			for {
				select {
				case <-stopReaders:
					return
				default:
				}
				for _, sid := range []uint64{2, 10, 99} {
					_ = OpenWrtShared.Dashboard(sid)
					_ = OpenWrtShared.Clients(sid, OpenWrtClientQuery{Online: "online", Limit: 20})
					_ = OpenWrtShared.ClientTimeline(sid, "02:00:00:00:00:99", time.Unix(base, 0), 2)
				}
			}
		}()
	}

	writerWG.Wait()
	close(stopReaders)
	readerWG.Wait()

	require.Zero(t, nilAcks.Load(), "no concurrent OpenWrt report may be dropped without an ack")

	after := GetOpenWrtIngestStats()
	expectedReports := uint64(len(serverIDs) * workersPerServer * reportsPerWorker)
	require.Equal(t, expectedReports, after.ReportsOK-before.ReportsOK)
	require.Zero(t, after.ReportsFailed-before.ReportsFailed, "no report should fail under concurrent servers 2 & 10")

	require.Equal(t, int64(2), countOpenWrtRows(t, &model.OpenWrtState{}, "server_id IN ?", serverIDs))
	require.Equal(t, int64(workersPerServer*2), countOpenWrtRows(t, &model.OpenWrtClientProfile{}, "server_id = ?", 2))
	require.Equal(t, int64(workersPerServer*2), countOpenWrtRows(t, &model.OpenWrtClientProfile{}, "server_id = ?", 10))

	var quickCheck string
	require.NoError(t, DB.Raw("PRAGMA quick_check").Row().Scan(&quickCheck))
	require.Equal(t, "ok", quickCheck)

	require.NotContains(t, buf.String(), "record not found")
}
