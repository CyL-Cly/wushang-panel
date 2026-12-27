package singleton

import (
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/pkg/tsdb"
	pb "github.com/CyL-Cly/wushang-panel/protocol"
)

func setupTSDBFallbackHardeningDB(t *testing.T) *gorm.DB {
	t.Helper()
	originalDB := DB
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "fallback.db")), &gorm.Config{})
	require.NoError(t, err)
	sqlDB, err := db.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1)
	DB = db
	t.Cleanup(func() {
		_ = sqlDB.Close()
		DB = originalDB
	})
	return db
}

func TestTSDBFallbackDuringWritePauseAndRecovery(t *testing.T) {
	db := setupTSDBFallbackHardeningDB(t)
	require.NoError(t, db.AutoMigrate(model.ServiceHistory{}))

	originalConf, originalLoc := Conf, Loc
	originalShared := TSDBShared
	originalWritesPaused := tsdbWritesPaused

	cfg := tsdb.DefaultConfig()
	cfg.DataPath = filepath.Join(t.TempDir(), "tsdb")
	cfg.DedupInterval = time.Millisecond
	cfg.WriteBufferFlushInterval = time.Hour
	tsdbDB, err := tsdb.Open(cfg)
	require.NoError(t, err)
	TSDBShared = tsdbDB
	t.Cleanup(func() {
		tsdbWritesPaused = originalWritesPaused
		_ = tsdbDB.Close()
		Conf = originalConf
		Loc = originalLoc
		TSDBShared = originalShared
	})

	Loc = time.UTC
	Conf = &ConfigClass{Config: &model.Config{AvgPingCount: 1}}

	var paused atomic.Bool
	tsdbWritesPaused = func(*tsdb.TSDB) bool { return paused.Load() }

	reporter := &model.Server{Common: model.Common{ID: 5, UserID: 100}, UUID: "reporter-5", Name: "reporter"}
	model.InitServer(reporter)
	sc := &ServerClass{
		class:    class[uint64, *model.Server]{list: map[uint64]*model.Server{5: reporter}},
		uuidToID: map[string]uint64{"reporter-5": 5},
	}

	service := &model.Service{
		Common:        model.Common{ID: 10, UserID: 100},
		Name:          "tcp-ping",
		Type:          model.TaskTypeTCPPing,
		Target:        "127.0.0.1:443",
		Duration:      3600,
		Cover:         model.ServiceCoverAll,
		SkipServers:   map[uint64]bool{},
		Notify:        false,
		LatencyNotify: false,
	}
	ss := newTestSentinel([]uint64{service.ID})
	ss.services = map[uint64]*model.Service{service.ID: service}
	ss.serviceCurrentStatusData = map[uint64]*serviceTaskStatus{
		service.ID: {result: make([]serviceWindowBucket, 0)},
	}
	ss.serviceResponseDataStore = map[uint64]serviceResponseData{}
	ss.serviceResponsePing = map[uint64]map[uint64]*pingStore{}
	ss.tlsCertCache = map[uint64]string{}

	send := func(successful bool, delay float32) {
		// Avoid VictoriaMetrics deduplication of identical label sets sharing the
		// same millisecond timestamp.
		time.Sleep(5 * time.Millisecond)
		ss.processReport(ReportData{
			Reporter: reporter.ID,
			Data: &pb.ProbeResult{
				Id:         service.ID,
				Type:       uint64(model.TaskTypeTCPPing),
				Successful: successful,
				Delay:      delay,
				Data:       "probe",
			},
		}, sc)
	}

	countRows := func(where string, args ...any) int64 {
		var count int64
		require.NoError(t, DB.Model(&model.ServiceHistory{}).Where(where, args...).Count(&count).Error)
		return count
	}

	// 1. Healthy TSDB: samples go to TSDB, nothing is written to SQLite.
	require.True(t, TSDBWritable())
	send(true, 10)
	send(false, 50)
	require.Zero(t, countRows("1 = 1"), "healthy TSDB windows must not write SQLite fallback rows")

	// 2. Runtime disk-full write pause: TSDB stays open and queryable
	// (TSDBEnabled == true), but new samples must go to SQLite fallback.
	paused.Store(true)
	require.True(t, TSDBEnabled(), "queries must stay enabled during a write pause")
	require.False(t, TSDBWritable(), "writer must detect TSDB write pause")
	send(true, 20)
	send(false, 40)
	require.EqualValues(t, 2, countRows("server_id = ? AND fallback = ?", reporter.ID, true))
	require.Zero(t, countRows("server_id = ?", 0), "15-minute aggregate timer has not elapsed yet")

	var perServer []model.ServiceHistory
	require.NoError(t, DB.Where("server_id = ?", reporter.ID).Order("avg_delay").Find(&perServer).Error)
	require.Len(t, perServer, 2)
	require.Equal(t, uint64(1), perServer[0].Up)
	require.Equal(t, uint64(0), perServer[0].Down)
	require.Equal(t, float64(20), perServer[0].AvgDelay)
	require.Equal(t, uint64(0), perServer[1].Up)
	require.Equal(t, uint64(1), perServer[1].Down)
	require.Equal(t, float64(40), perServer[1].AvgDelay)

	// 3. Recovery mid-window: prior fallback window must flush its aggregate to
	// SQLite on transition, while new TSDB samples do not also write aggregates.
	paused.Store(false)
	send(true, 30)
	require.True(t, TSDBWritable())
	require.EqualValues(t, 1, countRows("server_id = ?", 0), "fallback partial window flushed exactly once on recovery")
	var aggregate model.ServiceHistory
	require.NoError(t, DB.Where("server_id = ?", 0).First(&aggregate).Error)
	require.True(t, aggregate.Fallback)
	require.Equal(t, service.ID, aggregate.ServiceID)
	require.Equal(t, uint64(1), aggregate.Up)
	require.Equal(t, uint64(1), aggregate.Down)

	tsdbDB.Flush()
	today := time.Now().In(time.UTC)
	today = time.Date(today.Year(), today.Month(), today.Day(), 0, 0, 0, 0, time.UTC)

	// Restart-style loaders merge TSDB and retained SQLite exactly once:
	// 5 probes total (3 successful, 2 failed), never losing or duplicating pause samples.
	loadFresh := func() (*_TodayStatsOfService, *serviceResponseItem) {
		fresh := newTestSentinel([]uint64{service.ID})
		fresh.loadMonthlyStatusDualRead([]*model.Service{{Common: model.Common{ID: service.ID}}}, today)
		fresh.loadTodayStatsDualRead(today)
		return fresh.serviceStatusToday[service.ID], fresh.monthlyStatus[service.ID]
	}
	gotToday, gotMonthly := loadFresh()
	require.Equal(t, ss.serviceStatusToday[service.ID].Up, gotToday.Up,
		"recovered dual-read today counts must equal live stats (no drop or double-count)")
	require.Equal(t, ss.serviceStatusToday[service.ID].Down, gotToday.Down)
	require.Equal(t, uint64(3), gotToday.Up)
	require.Equal(t, uint64(2), gotToday.Down)
	require.Equal(t, uint64(3), gotMonthly.TotalUp)
	require.Equal(t, uint64(2), gotMonthly.TotalDown)

	againToday, againMonthly := loadFresh()
	require.Equal(t, gotToday, againToday)
	require.Equal(t, againMonthly.TotalUp, gotMonthly.TotalUp)
	require.EqualValues(t, 3, countRows("1 = 1"), "dual-read is read-only and never mutates retained rows")
}

func TestTSDBFallbackLegacyTableMigrationAndMissingTable(t *testing.T) {
	db := setupTSDBFallbackHardeningDB(t)

	// Missing table: aggregate dual-read loader treats it as empty, not an error.
	rows, err := loadSQLiteAggregateHistory(time.Now().Add(-time.Hour), time.Now().Add(time.Hour))
	require.NoError(t, err)
	require.Empty(t, rows)

	// Legacy schema predating the fallback column.
	require.NoError(t, db.Exec(`CREATE TABLE service_histories (
		id integer PRIMARY KEY AUTOINCREMENT,
		created_at datetime,
		updated_at datetime,
		service_id integer,
		server_id integer,
		avg_delay real,
		data text,
		up integer,
		down integer
	)`).Error)
	legacyAt := time.Now().UTC().Truncate(time.Second)
	require.NoError(t, db.Exec(
		`INSERT INTO service_histories (created_at, updated_at, service_id, server_id, avg_delay, up, down) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		legacyAt, legacyAt, 7, 0, 25.5, 4, 1,
	).Error)

	// Fallback write hits the missing column, runs idempotent migration, and retries once.
	require.NoError(t, createSQLiteServiceHistory(&model.ServiceHistory{
		CreatedAt: legacyAt.Add(time.Second),
		ServiceID: 7,
		AvgDelay:  30,
		Up:        1,
		Fallback:  true,
	}))
	require.True(t, db.Migrator().HasColumn(&model.ServiceHistory{}, "fallback"))

	originalConf, originalLoc := Conf, Loc
	originalShared, originalOpen := TSDBShared, openTSDB
	t.Cleanup(func() {
		if TSDBShared != nil {
			_ = TSDBShared.Close()
		}
		Conf = originalConf
		Loc = originalLoc
		TSDBShared = originalShared
		openTSDB = originalOpen
	})
	Conf = &ConfigClass{Config: &model.Config{TSDB: model.TSDBConf{DataPath: filepath.Join(t.TempDir(), "tsdb")}}}
	Loc = time.UTC
	TSDBShared = nil

	// Full recovery + repeated restarts: legacy rows and fallback rows survive.
	for range 3 {
		if TSDBShared != nil {
			require.NoError(t, TSDBShared.Close())
			TSDBShared = nil
		}
		require.NoError(t, InitTSDB())
		require.True(t, TSDBWritable())

		var all []model.ServiceHistory
		require.NoError(t, db.Order("id").Find(&all).Error)
		require.Len(t, all, 2, "recovery must neither drop nor duplicate rows")
		require.True(t, legacyAt.Equal(all[0].CreatedAt))
		require.Equal(t, uint64(7), all[0].ServiceID)
		require.Equal(t, uint64(4), all[0].Up)
		require.Equal(t, uint64(1), all[0].Down)
		require.False(t, all[0].Fallback)
		require.True(t, all[1].Fallback)
	}

	require.NoError(t, TSDBShared.Close())
	TSDBShared = nil
	require.False(t, TSDBWritable())
}
