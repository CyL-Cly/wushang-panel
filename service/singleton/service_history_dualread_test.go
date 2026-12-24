package singleton

import (
	"fmt"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/pkg/tsdb"
)

// TestReviewFallbackHistoryPreserved covers the disk-full fallback path: rows
// written to SQLite while TSDB could not start must survive a later successful
// TSDB start, must survive repeated restarts, and must stay visible through the
// dual-read loaders.
func TestReviewFallbackHistoryPreserved(t *testing.T) {
	cleanupDB := setupTestDB(t)
	defer cleanupDB()

	originalConf, originalDB := Conf, DB
	originalShared, originalOpen := TSDBShared, openTSDB
	originalLoc := Loc
	Loc = time.UTC
	t.Cleanup(func() {
		Conf = originalConf
		DB = originalDB
		TSDBShared = originalShared
		openTSDB = originalOpen
		Loc = originalLoc
	})

	Conf = &ConfigClass{Config: &model.Config{
		TSDB: model.TSDBConf{DataPath: filepath.Join(t.TempDir(), "tsdb")},
	}}
	TSDBShared = nil

	// 1. The TSDB disk is full: the dashboard keeps running and writes the
	// fallback history into SQLite.
	openTSDB = func(*tsdb.Config) (*tsdb.TSDB, error) {
		return nil, fmt.Errorf("open failed: %w", tsdb.ErrDiskFull)
	}
	require.NoError(t, InitTSDB())
	require.Nil(t, TSDBShared)

	year, month, day := time.Now().Date()
	today := time.Date(year, month, day, 0, 0, 0, 0, Loc)
	yesterday := today.AddDate(0, 0, -1).Add(time.Hour)

	require.NoError(t, DB.Create(&[]model.ServiceHistory{
		{ServiceID: 1, CreatedAt: today.Add(time.Hour), Up: 7, Down: 2, AvgDelay: 90, Fallback: true},
		{ServiceID: 1, ServerID: 5, CreatedAt: today.Add(time.Hour), AvgDelay: 42, Fallback: true},
		{ServiceID: 1, CreatedAt: yesterday, Up: 3, Down: 1, AvgDelay: 30, Fallback: true},
	}).Error)

	countRows := func() int64 {
		var count int64
		require.NoError(t, DB.Model(&model.ServiceHistory{}).Count(&count).Error)
		return count
	}
	require.EqualValues(t, 3, countRows())

	// 2. The disk recovered and TSDB starts: nothing may be deleted.
	openTSDB = tsdb.Open
	require.NoError(t, InitTSDB())
	require.NotNil(t, TSDBShared)
	t.Cleanup(func() {
		if TSDBShared != nil {
			TSDBShared.Close()
		}
	})
	require.EqualValues(t, 3, countRows(), "TSDB recovery must not delete SQLite fallback history")

	// 3. Repeated restarts stay idempotent.
	require.NoError(t, TSDBShared.Close())
	TSDBShared = nil
	require.NoError(t, InitTSDB())
	require.NotNil(t, TSDBShared)
	require.EqualValues(t, 3, countRows(), "repeated restarts must not change the retained history")

	// 4. The dual-read loaders keep the retained rows visible next to TSDB data.
	require.NoError(t, TSDBShared.WriteServiceMetrics(&tsdb.ServiceMetrics{
		ServiceID:  1,
		ServerID:   1,
		Timestamp:  time.Now(),
		Delay:      10,
		Successful: true,
	}))
	TSDBShared.Flush()

	ss := newTestSentinel([]uint64{1})
	services := []*model.Service{{Common: model.Common{ID: 1}}}
	ss.loadMonthlyStatusDualRead(services, today)
	ss.loadTodayStatsDualRead(today)

	require.Equal(t, &_TodayStatsOfService{Up: 8, Down: 2, Delay: 50}, ss.serviceStatusToday[1],
		"today's TSDB sample and the retained fallback row must be merged")

	monthly := ss.monthlyStatus[1]
	require.Equal(t, uint64(3), monthly.Up[28], "yesterday's retained row stays in the monthly window")
	require.Equal(t, uint64(1), monthly.Down[28])
	require.Equal(t, float64(30), monthly.Delay[28])
	// Totals cover the monthly window plus today's merged statistics.
	require.Equal(t, uint64(11), monthly.TotalUp)
	require.Equal(t, uint64(3), monthly.TotalDown)

	// Re-running the loaders must not accumulate the retained rows twice.
	ss2 := newTestSentinel([]uint64{1})
	ss2.loadMonthlyStatusDualRead(services, today)
	ss2.loadTodayStatsDualRead(today)
	require.Equal(t, ss.serviceStatusToday[1], ss2.serviceStatusToday[1])
	require.Equal(t, monthly.TotalUp, ss2.monthlyStatus[1].TotalUp)
	require.Equal(t, monthly.TotalDown, ss2.monthlyStatus[1].TotalDown)
	require.EqualValues(t, 3, countRows())
}
