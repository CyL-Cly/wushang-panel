package singleton

import (
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	"github.com/CyL-Cly/wushang-panel/model"
	pb "github.com/CyL-Cly/wushang-panel/protocol"
)

func TestSlowSQLOpenWrtBatch(t *testing.T) {
	setupOpenWrtTest(t)
	const (
		a = "aa:00:00:00:00:01"
		b = "aa:00:00:00:00:02"
		c = "aa:00:00:00:00:03"
		d = "aa:00:00:00:00:04"
	)
	lookup := func(serverID uint64, mac string) model.OpenWrtClientProfile {
		t.Helper()
		var row model.OpenWrtClientProfile
		require.NoError(t, DB.Where("server_id = ? AND mac = ?", serverID, mac).Take(&row).Error)
		return row
	}
	require.NotNil(t, OpenWrtShared.ApplyReport(1, openWrtReport("boot", 1200, 1000, 0, true, nil, openWrtNetwork(a, b, c))))
	unchanged, changed := lookup(1, a), lookup(1, b)
	other := model.OpenWrtClientProfile{ServerID: 2, Mac: c, Online: true, FirstSeen: 900}
	require.NoError(t, DB.Create(&other).Error)

	// A new MAC opens, closes, then reopens in the snapshot. Its original ID
	// and FirstSeen must survive each transition, including normalization.
	events := []*pb.OpenWrtEvent{openWrtEvent(1, 1100, strings.ToUpper(d), true), openWrtEvent(2, 1150, d, false)}
	net := openWrtNetwork(a, b, d)
	net.Clients[1].Name, net.Clients[1].FirstSeen = "renamed", 1190
	net.Clients[2].FirstSeen, net.Clients[2].OnlineSince = 1180, 1180
	report := openWrtReport("boot", 1200, 1000, 0, true, events, net)
	report.Seq = 2
	apply := func() *sshSQLCounter {
		counter := &sshSQLCounter{}
		db := DB
		DB = db.Session(&gorm.Session{Logger: counter})
		defer func() { DB = db }()
		require.NotNil(t, OpenWrtShared.ApplyReport(1, report))
		require.Equal(t, 3, counter.selects, "one read each for state, profiles and open sessions")
		return counter
	}
	apply()
	require.Equal(t, unchanged, lookup(1, a))
	updated := lookup(1, b)
	require.Equal(t, changed.ID, updated.ID)
	require.Equal(t, changed.FirstSeen, updated.FirstSeen)
	require.Equal(t, "renamed", updated.Name)
	require.False(t, lookup(1, c).Online)
	require.True(t, lookup(2, c).Online)
	inserted := lookup(1, d)
	require.True(t, inserted.Online)
	require.Equal(t, int64(1100), inserted.FirstSeen)
	require.Equal(t, int64(1180), inserted.OnlineSince)
	require.Zero(t, apply().updates, "replaying an identical report must skip writes")
	require.Equal(t, inserted, lookup(1, d))
	require.EqualValues(t, 2, countOpenWrtRows(t, &model.OpenWrtSession{}, "server_id = ? AND mac = ?", 1, d))
	require.EqualValues(t, 3, countOpenWrtRows(t, &model.OpenWrtSession{}, "server_id = ? AND ongoing = 1", 1))
}

func TestSlowSQLSSHPoll(t *testing.T) {
	db := setupSSHFileDB(t)
	const now = 1000
	check := func(at int64, want sshWork) {
		t.Helper()
		counter := &sshSQLCounter{}
		got, err := pollSSH(db.Session(&gorm.Session{Logger: counter}), at)
		require.NoError(t, err)
		require.Equal(t, want, got)
		require.Equal(t, 1, counter.selects)
	}
	check(now, sshWork{})
	require.NoError(t, db.Create(&model.SSHSetting{ServerID: 1, Enabled: true}).Error)
	require.NoError(t, db.Create(&model.SSHLogin{ServerID: 1, At: now, Status: "pending", RetryAt: now + 1}).Error)
	require.NoError(t, db.Create(&model.SSHLogin{ServerID: 1, At: now - 1, Delivery: "retry", RetryAt: now + 2}).Error)
	check(now, sshWork{enabled: true})
	check(now+1, sshWork{enabled: true, pending: true})
	require.NoError(t, db.Delete(&model.SSHSetting{}, 1).Error)
	check(now+2, sshWork{pending: true, delivery: true})
}

func TestSlowSQLHeartbeat(t *testing.T) {
	setupOnlineHistoryTestDB(t)
	now := time.Now().UTC()
	row := model.OnlineSession{ServerID: 1, Ongoing: true, StartedAt: now, LastActiveAt: now}
	require.NoError(t, DB.Create(&row).Error)
	require.NoError(t, DB.Exec(`CREATE TRIGGER reject_stale BEFORE UPDATE OF last_active_at ON online_sessions
		WHEN NEW.last_active_at <= OLD.last_active_at OR OLD.ongoing = 0
		BEGIN SELECT RAISE(ABORT, 'stale heartbeat'); END`).Error)
	for _, delta := range []time.Duration{-time.Second, 0, time.Second} {
		require.NoError(t, persistOnlineSessionLastActive(row.ID, now.Add(delta)))
	}
	require.NoError(t, closeOnlineSessionRow(row.ID, now.Add(2*time.Second)))
	require.NoError(t, persistOnlineSessionLastActive(row.ID, now.Add(3*time.Second)))
	require.NoError(t, DB.First(&row, row.ID).Error)
	require.True(t, row.LastActiveAt.Equal(now.Add(time.Second)))
}

func TestSlowSQLPlansAndLatency(t *testing.T) {
	setupOpenWrtTest(t)
	require.NoError(t, DB.AutoMigrate(&model.OnlineSession{}, &model.AlertEvent{}, &model.SSHSetting{}, &model.SSHLogin{}))
	require.NoError(t, ensureSSHIndexes(DB))
	now := time.Now().UTC()
	macs := make([]string, 50)
	for i := range macs {
		macs[i] = fmt.Sprintf("02:00:00:00:00:%02x", i)
	}
	report := openWrtReport("boot", 2000, 1000, 0, true, nil, openWrtNetwork(macs...))
	require.NotNil(t, OpenWrtShared.ApplyReport(1, report))
	sessions := make([]model.OpenWrtSession, 950) // plus 50 ongoing
	for i := range sessions {
		sessions[i] = model.OpenWrtSession{ServerID: 1, Mac: macs[i%50], StartedAt: int64(i), EndedAt: int64(i + 1)}
	}
	online := make([]model.OnlineSession, 500)
	alerts := make([]model.AlertEvent, 500)
	logins := make([]model.SSHLogin, 500)
	for i := range online {
		server := uint64(i%9 + 1)
		online[i] = model.OnlineSession{ServerID: server, StartedAt: now.Add(-time.Hour), LastActiveAt: now, Ongoing: i < 9}
		alerts[i] = model.AlertEvent{ServerID: server, RuleID: uint64(i + 1)}
		logins[i] = model.SSHLogin{ServerID: server, At: now.Unix() - int64(i), Status: "away", Delivery: "queued"}
		if i >= 5 {
			alerts[i].ResolvedAt = &now
			logins[i].Delivery = "sent"
		}
	}
	for _, rows := range []any{&sessions, &online, &alerts, &logins} {
		require.NoError(t, DB.CreateInBatches(rows, 100).Error)
	}
	plan := func(name, query string, args ...any) string {
		t.Helper()
		var rows []struct{ Detail string }
		require.NoError(t, DB.Raw("EXPLAIN QUERY PLAN "+query, args...).Scan(&rows).Error)
		var details []string
		for _, row := range rows {
			details = append(details, row.Detail)
		}
		result := strings.Join(details, " | ")
		t.Logf("plan %s %s", name, result)
		return result
	}
	require.Contains(t, plan("alerts", "SELECT * FROM alert_events WHERE resolved_at IS NULL"), "USING INDEX idx_alert_events_open")
	require.Contains(t, plan("profiles", "SELECT * FROM open_wrt_client_profiles WHERE server_id = ?", 1), "USING INDEX idx_openwrt_profile")
	require.Contains(t, plan("state", "SELECT * FROM open_wrt_states WHERE server_id = ? LIMIT 1", 1), "USING INDEX idx_open_wrt_states_server_id")
	require.Contains(t, plan("sessions", "SELECT mac FROM open_wrt_sessions WHERE server_id = ? AND ongoing = 1", 1), "idx_openwrt_ongoing")
	const heartbeat = "UPDATE online_sessions SET last_active_at = ? WHERE id = ? AND ongoing = ? AND (last_active_at IS NULL OR last_active_at < ?)"
	require.Contains(t, plan("heartbeat", heartbeat, now, online[0].ID, true, now), "USING INTEGER PRIMARY KEY")
	const due = "SELECT * FROM ssh_logins WHERE delivery IN ? AND retry_at <= ? ORDER BY id LIMIT 50"
	require.Contains(t, plan("delivery", due, []string{"queued", "retry"}, now.Unix()), "USING INDEX idx_ssh_logins_delivery_retry")
	poll := plan("poll", sshPollSQL, now.Unix(), now.Unix())
	for _, index := range []string{"idx_ssh_settings_enabled", "idx_ssh_logins_status_retry", "idx_ssh_logins_delivery_retry"} {
		require.Contains(t, poll, "USING COVERING INDEX "+index)
	}

	// Keep wall-clock timings diagnostic. Query counts and plans are stable
	// regression gates even under -race or on busy builders.
	measure := func(name string, batch int, run func()) {
		t.Helper()
		// Average over a batch to avoid zero readings on coarse Windows clocks.
		samples := make([]time.Duration, 11)
		for i := range samples {
			start := time.Now()
			for range batch {
				run()
			}
			samples[i] = time.Since(start) / time.Duration(batch)
		}
		slices.Sort(samples)
		t.Logf("median %s %v (11 x %d)", name, samples[len(samples)/2], batch)
	}
	measure("state", 128, func() {
		_, err := loadOpenWrtState(DB, 1)
		require.NoError(t, err)
	})
	// Compare just the read phase of the same 50-client snapshot, with both
	// paths using the production transaction mode against the same WAL file.
	measure("per-client+missing", 3, func() {
		require.NoError(t, DB.Transaction(func(tx *gorm.DB) error {
			for _, mac := range macs {
				var profile model.OpenWrtClientProfile
				if err := tx.Where("server_id = ? AND mac = ?", 1, mac).Limit(1).Find(&profile).Error; err != nil {
					return err
				}
				var session model.OpenWrtSession
				if err := tx.Where("server_id = ? AND mac = ? AND ongoing = ?", 1, mac, true).
					Order("started_at DESC").Limit(1).Find(&session).Error; err != nil {
					return err
				}
			}
			var online []model.OpenWrtClientProfile
			return tx.Where("server_id = ? AND online = ?", 1, true).Find(&online).Error
		}))
	})
	measure("profiles+sessions", 8, func() {
		require.NoError(t, DB.Transaction(func(tx *gorm.DB) error {
			batch := openWrtReportTx{tx: tx, serverID: 1}
			if err := batch.loadClients(); err != nil {
				return err
			}
			require.Len(t, batch.profiles, 50)
			require.Len(t, batch.ongoing, 50)
			return nil
		}))
	})
	measure("report", 3, func() {
		report.At++
		require.NotNil(t, OpenWrtShared.ApplyReport(1, report))
	})
	measure("heartbeat", 128, func() {
		now = now.Add(time.Second)
		require.NoError(t, persistOnlineSessionLastActive(online[0].ID, now))
	})
	measure("alerts", 64, func() {
		var open []model.AlertEvent
		require.NoError(t, DB.Where("resolved_at IS NULL").Find(&open).Error)
		require.Len(t, open, 5)
	})
	measure("delivery", 64, func() {
		var rows []model.SSHLogin
		require.NoError(t, DB.Raw(due, []string{"queued", "retry"}, now.Unix()).Scan(&rows).Error)
		require.Len(t, rows, 5)
	})
	measure("poll", 256, func() {
		work, err := pollSSH(DB, now.Unix())
		require.NoError(t, err)
		require.Equal(t, sshWork{delivery: true}, work)
	})
	require.NoError(t, deliverSSH(DB, func(uint64, string, string, ...*model.Server) bool {
		t.Fatal("notifications must be cancelled without settings")
		return false
	}))
	measure("idle", 256, func() {
		work, err := pollSSH(DB, now.Unix())
		require.NoError(t, err)
		require.Equal(t, sshWork{}, work)
	})
}
