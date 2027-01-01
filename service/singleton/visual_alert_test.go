package singleton

import (
	"testing"
	"time"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/stretchr/testify/require"
)

func TestVisualAlertTimingAndUnknown(t *testing.T) {
	now := time.Now()
	s := &model.Server{Common: model.Common{ID: 12}}
	rt := model.RuntimeSnapshot{State: &model.HostState{CPU: 1}, LastActive: now}
	cpu := &model.Rule{Type: "cpu", Operator: "gt", Threshold: 0}
	mem := &model.Rule{Type: "memory", Operator: "lt", Threshold: 40}
	a := &model.AlertRule{Name: "threshold", Match: "any", HoldSeconds: 3, Rules: []*model.Rule{cpu, mem}}
	require.True(t, a.ValidVisual())
	var o observation
	check := func(after int, fresh, fire, clear bool) {
		at := now.Add(time.Duration(after) * time.Second)
		if fresh {
			rt.LastActive = at
		}
		f, c := o.evaluate(a, s, rt, at, ProcessSnapshot{})
		require.Equal(t, fire, f, "fire at %d", after)
		require.Equal(t, clear, c, "clear at %d", after)
	}
	check(0, true, false, false)
	check(3, false, false, false) // same report must not count twice
	check(3, true, true, false)
	check(10, false, false, false) // stale
	check(12, true, false, false)
	a.Match = "all"
	a.HoldSeconds = 0
	check(15, true, false, false) // missing memory
	rt.Host = &model.Host{MemTotal: 100}
	rt.State.MemUsed = 30
	check(18, true, true, false)
	rt.State.MemUsed = 40
	check(21, true, false, true)
	rt.State.CPU = 0
	a.Match = "any"
	check(24, true, false, true)
	cpu.Operator = "invalid"
	require.False(t, a.ValidVisual())
}

func TestVisualProcessExitRequiresObservation(t *testing.T) {
	now := time.Now()
	c := &model.Rule{Type: "process_exit", Process: "Example.EXE"}
	o := &observation{seen: map[string]bool{}}
	rt := model.RuntimeSnapshot{LastActive: now, State: &model.HostState{}}
	p := ProcessSnapshot{At: now, Names: map[string]bool{}}
	_, known := measure(c, nil, rt, now, p, o)
	require.False(t, known)
	p.Names["example.exe"] = true
	hit, known := measure(c, nil, rt, now, p, o)
	require.True(t, known && !hit)
	delete(p.Names, "example.exe")
	hit, known = measure(c, nil, rt, now, p, o)
	require.True(t, known && hit)
	p.At = now.Add(-time.Minute)
	_, known = measure(c, nil, rt, now, p, o)
	require.False(t, known)
}

func TestVisualAlertPerMachineDisableAndRecover(t *testing.T) {
	setupCleanMonitorHistoryTestDB(t)
	require.NoError(t, DB.AutoMigrate(&model.AlertEvent{}))
	oldAlerts, oldNotifier, oldObs, oldPending := Alerts, NotificationShared, observations, pendingEvents
	t.Cleanup(func() {
		Alerts, NotificationShared, observations, pendingEvents = oldAlerts, oldNotifier, oldObs, oldPending
	})
	pendingEvents = make(map[uint64]<-chan struct{})
	observations = make(map[pair]*observation)
	nc := newNotificationClassWithItems(&model.Notification{Common: model.Common{ID: 101}})
	nc.UpdateGroup(&model.NotificationGroup{Common: model.Common{ID: 102}}, []uint64{101})
	NotificationShared = nc
	messages := make(chan string, 10)
	nc.sendForTest = func(_ *model.Notification, desc string, _ *model.Server) error { messages <- desc; return nil }
	on := true
	a := &model.AlertRule{Name: "CPU", Match: "any", Enable: &on, NotifyRecovery: true, DisableAfterTrigger: true, NotificationGroupID: 102, Rules: []*model.Rule{{Type: "cpu", Operator: "gt", Threshold: 80, Ignore: map[uint64]bool{2: true}}}}
	require.NoError(t, DB.Create(a).Error)
	Alerts = []*model.AlertRule{a}
	makeServer := func(id uint64, name string, cpu float64) *model.Server {
		return &model.Server{Common: model.Common{ID: id}, Name: name, State: &model.HostState{CPU: cpu}, LastActive: time.Now()}
	}
	servers := map[uint64]*model.Server{1: makeServer(1, "A", 90), 2: makeServer(2, "B", 90), 3: makeServer(3, "C", 90)}
	before := OverviewRevision()
	checkVisual(servers)
	opened := OverviewRevision()
	require.Greater(t, opened, before)
	require.False(t, a.Enabled())
	var saved model.AlertRule
	require.NoError(t, DB.First(&saved, a.ID).Error)
	require.False(t, saved.Enabled())
	require.True(t, saved.ValidVisual())
	for _, ch := range pendingEvents {
		select {
		case <-ch:
		case <-time.After(time.Second):
			t.Fatal("delivery timed out")
		}
	}
	var events []model.AlertEvent
	require.NoError(t, DB.Order("server_id").Find(&events).Error)
	require.Len(t, events, 2)
	require.EqualValues(t, 3, events[1].ServerID)
	require.Len(t, messages, 2)
	checkVisual(servers)
	require.Equal(t, opened, OverviewRevision(), "unchanged alerts should preserve cached responses")
	require.Len(t, messages, 2)
	require.NoError(t, DB.Model(&events[1]).Update("muted_until", time.Now().Add(time.Hour)).Error)
	Alerts = []*model.AlertRule{&saved}
	observations = make(map[pair]*observation)
	servers[1] = makeServer(1, "A", 80)
	servers[3] = makeServer(3, "C", 50)
	servers[4] = makeServer(4, "D", 95)
	checkVisual(servers)
	require.Greater(t, OverviewRevision(), opened, "recovery changes the open count")
	require.Eventually(t, func() bool {
		var n int64
		return DB.Model(&model.AlertEvent{}).Where("resolved_at IS NOT NULL AND recovery IN ?", []string{"sent", "muted"}).Count(&n).Error == nil && n == 2
	}, 2*time.Second, 10*time.Millisecond)
	require.Len(t, messages, 3)
	require.ElementsMatch(t, []string{"[告警] A · CPU", "[告警] C · CPU"}, []string{<-messages, <-messages})
	require.Equal(t, "[恢复正常] A · CPU", <-messages)
	checkVisual(servers)
	require.Empty(t, messages)
	require.Empty(t, pendingEvents)
}

func TestOverviewTrafficWithCurrentDelta(t *testing.T) {
	setupCleanMonitorHistoryTestDB(t)
	trafficCache.at = time.Time{}
	t.Cleanup(func() { trafficCache.at = time.Time{} })
	require.NoError(t, DB.Create(&model.Transfer{ServerID: 1, In: 13, Out: 20}).Error)
	rt := model.RuntimeSnapshot{State: &model.HostState{NetInTransfer: 50, NetOutTransfer: 70}, PrevTransferInSnapshot: 40, PrevTransferOutSnapshot: 50}
	items := ServerOverview(1, rt)
	require.NotNil(t, items.Day)
	require.EqualValues(t, 63, *items.Day)
	require.EqualValues(t, 63, *items.Month)
}
