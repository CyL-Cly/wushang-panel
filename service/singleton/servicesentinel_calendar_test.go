package singleton

import (
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/pkg/tsdb"
)

func setupCalendarTSDB(t *testing.T) *tsdb.TSDB {
	t.Helper()
	db, err := tsdb.Open(&tsdb.Config{
		DataPath:           filepath.Join(t.TempDir(), "tsdb"),
		RetentionDays:      3650,
		MinFreeDiskSpaceGB: 0,
		DedupInterval:      time.Second,
	})
	require.NoError(t, err)
	previous := TSDBShared
	TSDBShared = db
	t.Cleanup(func() {
		require.NoError(t, db.Close())
		TSDBShared = previous
	})
	return db
}

func TestServiceHistoryCalendarBucketsMatchAcrossBackends(t *testing.T) {
	newYork, err := time.LoadLocation("America/New_York")
	require.NoError(t, err)
	for _, test := range []struct {
		name     string
		location *time.Location
	}{
		{name: "utc", location: time.UTC},
		{name: "dst_23_hour_day", location: newYork},
	} {
		t.Run(test.name, func(t *testing.T) {
			today := time.Date(2024, time.March, 11, 0, 0, 0, 0, test.location)
			at := func(dayOffset, hour, minute int) time.Time {
				day := today.AddDate(0, 0, dayOffset)
				return time.Date(day.Year(), day.Month(), day.Day(), hour, minute, 0, 0, test.location)
			}
			samples := []struct {
				at         time.Time
				delay      float64
				successful bool
			}{
				{at: at(-30, 12, 0), delay: 1, successful: true},
				{at: at(-29, 0, 0), delay: 10, successful: true},
				{at: at(-1, 12, 0), delay: 20, successful: true},
				{at: at(-1, 23, 59), delay: 40, successful: false},
				{at: at(0, 0, 0), delay: 60, successful: true},
				{at: at(0, 12, 0), delay: 80, successful: false},
				{at: at(1, 0, 0), delay: 100, successful: true},
			}

			cleanupDB := setupTestDB(t)
			defer cleanupDB()
			const serviceID = uint64(1)
			dbSentinel := newTestSentinel([]uint64{serviceID})
			for _, sample := range samples {
				row := model.ServiceHistory{
					ServiceID: serviceID,
					ServerID:  0,
					CreatedAt: sample.at,
					AvgDelay:  sample.delay,
				}
				if sample.successful {
					row.Up = 1
				} else {
					row.Down = 1
				}
				require.NoError(t, DB.Create(&row).Error)
			}
			dbSentinel.loadMonthlyStatusFromDB(today)
			dbSentinel.loadTodayStats(today)

			db := setupCalendarTSDB(t)
			tsdbSentinel := newTestSentinel([]uint64{serviceID})
			for _, sample := range samples {
				require.NoError(t, db.WriteServiceMetrics(&tsdb.ServiceMetrics{
					ServiceID:  serviceID,
					ServerID:   1,
					Timestamp:  sample.at,
					Delay:      sample.delay,
					Successful: sample.successful,
				}))
			}
			db.Flush()
			tsdbSentinel.loadMonthlyStatusFromTSDB([]*model.Service{{Common: model.Common{ID: serviceID}}}, today)
			tsdbSentinel.loadTodayStats(today)

			dbMonthly := dbSentinel.monthlyStatus[serviceID]
			tsdbMonthly := tsdbSentinel.monthlyStatus[serviceID]
			require.Equal(t, dbMonthly.Up, tsdbMonthly.Up)
			require.Equal(t, dbMonthly.Down, tsdbMonthly.Down)
			require.Equal(t, dbMonthly.Delay, tsdbMonthly.Delay)
			require.Equal(t, dbMonthly.TotalUp, tsdbMonthly.TotalUp)
			require.Equal(t, dbMonthly.TotalDown, tsdbMonthly.TotalDown)
			require.Equal(t, dbSentinel.serviceStatusToday[serviceID], tsdbSentinel.serviceStatusToday[serviceID])

			require.Equal(t, uint64(1), tsdbMonthly.Up[0], "the oldest natural-day boundary is inclusive")
			require.Equal(t, uint64(1), tsdbMonthly.Up[28], "yesterday at noon belongs to yesterday, not today")
			require.Equal(t, uint64(1), tsdbMonthly.Down[28])
			require.Zero(t, tsdbMonthly.Up[29], "monthly history loading leaves today to the today loader")
			require.Equal(t, &_TodayStatsOfService{Up: 1, Down: 1, Delay: 70}, tsdbSentinel.serviceStatusToday[serviceID])
		})
	}
}
