package singleton

import (
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/CyL-Cly/wushang-panel/model"
)

func transferCycleRule(days int, cover uint64, ignore map[uint64]bool) *model.Rule {
	// Keep the next cycle boundary in the future so GetTransferDurationStart
	// returns the intended current cycle even if the test runs slowly.
	start := time.Now().AddDate(0, 0, -days).Add(time.Hour)
	return &model.Rule{
		Type:          "transfer_in_cycle",
		Max:           1,
		CycleStart:    &start,
		CycleInterval: uint64(days),
		CycleUnit:     "day",
		Cover:         cover,
		Ignore:        ignore,
	}
}

func TestCleanMonitorHistoryMergesOverlappingCoverage(t *testing.T) {
	setupCleanMonitorHistoryTestDB(t)
	now := time.Now()
	require.NoError(t, DB.Create(&model.AlertRule{
		Name: "overlapping transfer cycles",
		Rules: []*model.Rule{
			transferCycleRule(7, model.RuleCoverAll, nil),
			transferCycleRule(1, model.RuleCoverIgnoreAll, map[uint64]bool{1: true}),
		},
	}).Error)
	require.NoError(t, DB.Create(&[]model.Transfer{
		{ServerID: 1, In: 8, Common: model.Common{CreatedAt: now.AddDate(0, 0, -8)}},
		{ServerID: 1, In: 6, Common: model.Common{CreatedAt: now.AddDate(0, 0, -6)}},
		{ServerID: 1, In: 2, Common: model.Common{CreatedAt: now.AddDate(0, 0, -2)}},
	}).Error)

	var loadedRules []model.AlertRule
	require.NoError(t, DB.Find(&loadedRules).Error)
	require.Len(t, loadedRules, 1)
	require.Len(t, loadedRules[0].Rules, 2)
	for _, rule := range loadedRules[0].Rules {
		require.True(t, rule.HasSafeCycleConfiguration(), "fixture rule must participate in retention")
	}

	// Put the calendar retention boundary after both test cycles to isolate rule coverage.
	cleanHistorySince(now)

	var rows []model.Transfer
	require.NoError(t, DB.Find(&rows).Error)
	retained := make([]uint64, len(rows))
	for i, row := range rows {
		retained[i] = row.In
	}
	require.ElementsMatch(t, []uint64{2, 6}, retained, "the shorter server rule must not delete data needed by the global seven-day rule")
}

func TestCleanMonitorHistoryHonorsGlobalExclusionWithServerRule(t *testing.T) {
	setupCleanMonitorHistoryTestDB(t)
	require.NoError(t, DB.Exec("INSERT INTO servers (id, name, uuid) VALUES (2, 'server-2', 'clean-monitor-history-test-2')").Error)
	now := time.Now()
	require.NoError(t, DB.Create(&model.AlertRule{
		Name: "global exclusion and server cycle",
		Rules: []*model.Rule{
			transferCycleRule(7, model.RuleCoverAll, map[uint64]bool{1: true}),
			transferCycleRule(1, model.RuleCoverIgnoreAll, map[uint64]bool{1: true}),
		},
	}).Error)
	require.NoError(t, DB.Create(&[]model.Transfer{
		{ServerID: 1, In: 2, Common: model.Common{CreatedAt: now.AddDate(0, 0, -2)}},
		{ServerID: 1, In: 1, Common: model.Common{CreatedAt: now.Add(-12 * time.Hour)}},
		{ServerID: 2, In: 6, Common: model.Common{CreatedAt: now.AddDate(0, 0, -6)}},
	}).Error)

	// Put the calendar retention boundary after both test cycles to isolate rule coverage.
	cleanHistorySince(now)

	var server1Rows, server2Rows []model.Transfer
	require.NoError(t, DB.Where("server_id = 1").Find(&server1Rows).Error)
	require.NoError(t, DB.Where("server_id = 2").Find(&server2Rows).Error)
	require.Len(t, server1Rows, 1, "the excluded server is retained only by its explicit one-day rule")
	require.Equal(t, uint64(1), server1Rows[0].In)
	require.Len(t, server2Rows, 1, "the non-excluded server still uses the global seven-day rule")
	require.Equal(t, uint64(6), server2Rows[0].In)
}
