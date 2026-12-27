package singleton

import (
	"log"
	"time"

	"github.com/CyL-Cly/wushang-panel/model"
)

// SQLite service history is written by installations that never enabled TSDB and
// by the disk-full fallback in InitTSDB. Those rows must stay visible after TSDB
// becomes available again, so the startup loaders below read TSDB first and then
// merge every SQLite aggregate row (server_id = 0) that falls into the same
// calendar window.
//
// The merge is a read-only union: no row is migrated, rewritten or deleted, so
// repeated restarts always produce the same statistics. Delay averages are merged
// with the sample counts returned by TSDB, which keeps the combined value equal
// to the average over all underlying samples instead of an average of averages.

// monthlyDayIndex maps a timestamp to the 30-day monthly bucket used by
// loadMonthlyStatusFromDB, or -1 when it falls outside the window.
func monthlyDayIndex(createdAt, today time.Time) int {
	createdAt = createdAt.In(today.Location())
	for i := 0; i < 29; i++ {
		dayStart := today.AddDate(0, 0, i-29)
		if !createdAt.Before(dayStart) && createdAt.Before(dayStart.AddDate(0, 0, 1)) {
			return i
		}
	}
	return -1
}

// loadSQLiteAggregateHistory returns the aggregate (server_id = 0) history rows
// inside [from, to). Per-server rows are deliberately excluded: the monthly and
// today statistics never counted them, they only feed the per-server charts.
func loadSQLiteAggregateHistory(from, to time.Time) ([]model.ServiceHistory, error) {
	if DB == nil {
		return nil, nil
	}
	if !DB.Migrator().HasTable(&model.ServiceHistory{}) {
		return nil, nil
	}
	var rows []model.ServiceHistory
	err := DB.Where("created_at >= ? AND created_at < ? AND server_id = 0", from, to).
		Order("created_at").Find(&rows).Error
	return rows, err
}

// loadMonthlyStatusDualRead fills the 30-day monthly statistics from TSDB and
// then merges the retained SQLite history for the same window.
func (ss *ServiceSentinel) loadMonthlyStatusDualRead(services []*model.Service, today time.Time) {
	delayCounts := ss.loadMonthlyStatusFromTSDBWithCounts(services, today)
	ss.mergeSQLiteMonthlyHistory(today, delayCounts)
}

// mergeSQLiteMonthlyHistory adds the retained SQLite aggregate rows to the
// monthly statistics already loaded from TSDB. delayCounts carries the number of
// TSDB delay samples behind each day so the merged average stays weighted; it is
// updated in place while rows are applied.
func (ss *ServiceSentinel) mergeSQLiteMonthlyHistory(today time.Time, delayCounts map[uint64][]int) {
	rows, err := loadSQLiteAggregateHistory(today.AddDate(0, 0, -29), today)
	if err != nil {
		log.Printf("NEZHA>> Failed to read retained SQLite service history: %v", err)
		return
	}

	for _, row := range rows {
		dayIndex := monthlyDayIndex(row.CreatedAt, today)
		if dayIndex < 0 {
			continue
		}
		ms := ss.monthlyStatus[row.ServiceID]
		if ms == nil {
			continue
		}

		ms.Up[dayIndex] += row.Up
		ms.TotalUp += row.Up
		ms.Down[dayIndex] += row.Down
		ms.TotalDown += row.Down

		previous := 0
		if counts := delayCounts[row.ServiceID]; counts != nil && dayIndex < len(counts) {
			previous = counts[dayIndex]
			counts[dayIndex] = previous + 1
		}
		ms.Delay[dayIndex] = (ms.Delay[dayIndex]*float64(previous) + row.AvgDelay) / float64(previous+1)
	}
}

// loadTodayStatsDualRead fills today's statistics from TSDB and then merges the
// retained SQLite history for today.
func (ss *ServiceSentinel) loadTodayStatsDualRead(today time.Time) {
	delayCounts := ss.loadTodayStatsFromTSDBWithCounts(today)
	ss.mergeSQLiteTodayStats(today, delayCounts)
}

// mergeSQLiteTodayStats adds the retained SQLite aggregate rows of the current
// day to the statistics already loaded from TSDB.
func (ss *ServiceSentinel) mergeSQLiteTodayStats(today time.Time, delayCounts map[uint64]int) {
	rows, err := loadSQLiteAggregateHistory(today, today.AddDate(0, 0, 1))
	if err != nil {
		log.Printf("NEZHA>> Failed to read retained SQLite service history: %v", err)
		return
	}

	for _, row := range rows {
		todayStats := ss.serviceStatusToday[row.ServiceID]
		monthlyStats := ss.monthlyStatus[row.ServiceID]
		if todayStats == nil || monthlyStats == nil {
			continue
		}

		todayStats.Up += row.Up
		monthlyStats.TotalUp += row.Up
		todayStats.Down += row.Down
		monthlyStats.TotalDown += row.Down

		previous := delayCounts[row.ServiceID]
		delayCounts[row.ServiceID] = previous + 1
		todayStats.Delay = (todayStats.Delay*float64(previous) + row.AvgDelay) / float64(previous+1)
	}
}
