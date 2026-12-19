package singleton

import (
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	"github.com/CyL-Cly/wushang-panel/model"
	pb "github.com/CyL-Cly/wushang-panel/protocol"
)

func setupOpenWrtTest(t *testing.T) {
	t.Helper()

	previousDB := DB
	var err error
	DB, err = gorm.Open(openSQLiteDialector(filepath.Join(t.TempDir(), "dashboard.sqlite")), &gorm.Config{})
	require.NoError(t, err)
	sqlDB, err := DB.DB()
	require.NoError(t, err)
	t.Cleanup(func() {
		DB = previousDB
		if err := sqlDB.Close(); err != nil {
			t.Errorf("close openwrt test database: %v", err)
		}
	})
	require.NoError(t, DB.AutoMigrate(&model.Server{}, &model.OpenWrtClientProfile{}, &model.OpenWrtSession{}, &model.OpenWrtGap{}, &model.OpenWrtState{}, &model.OpenWrtWakeTarget{}))
	require.NoError(t, DB.Exec("INSERT INTO servers (id, name, uuid) VALUES (1, 'router', 'openwrt-test-1')").Error)

	previousStore := OpenWrtShared
	OpenWrtShared = &OpenWrtStore{runtimes: make(map[uint64]*openWrtRuntime)}
	previousLoc := Loc
	Loc = time.UTC
	t.Cleanup(func() {
		OpenWrtShared = previousStore
		Loc = previousLoc
	})
}

func openWrtEvent(seq uint64, at int64, mac string, online bool) *pb.OpenWrtEvent {
	return &pb.OpenWrtEvent{Seq: seq, At: at, Mac: mac, Online: online, Kind: "wifi", Band: "5g", Ssid: "Home", Name: "phone"}
}

func openWrtNetwork(macs ...string) *pb.OpenWrtNetwork {
	net := &pb.OpenWrtNetwork{Internet: true, Gateway: "192.168.1.1", WanIp: "10.0.0.2"}
	for _, mac := range macs {
		net.Clients = append(net.Clients, &pb.OpenWrtClient{
			Mac: mac, Name: "phone", Ip: "192.168.1.20", Kind: "wifi", Band: "5g", Ssid: "Home",
			Online: true, OnlineSince: 1000, LastSeen: 1000, FirstSeen: 1000, Connection: "Home · 5g",
		})
	}
	net.OnlineClients = uint32(len(macs))
	return net
}

func openWrtReport(boot string, at, coverageFrom, queueFrom int64, complete bool, events []*pb.OpenWrtEvent, net *pb.OpenWrtNetwork) *pb.OpenWrtReport {
	report := &pb.OpenWrtReport{
		Boot: boot, At: at, CoverageFrom: coverageFrom, QueueFrom: queueFrom,
		Complete: complete, Events: events, Network: net,
	}
	if !complete {
		report.Error = "邻居表或网桥转发表不可用"
	}
	return report
}

func countOpenWrtRows(t *testing.T, table any, where string, args ...any) int64 {
	t.Helper()
	var count int64
	require.NoError(t, DB.Model(table).Where(where, args...).Count(&count).Error)
	return count
}

func TestOpenWrtApplyReportDeduplicatesBackfill(t *testing.T) {
	setupOpenWrtTest(t)

	events := []*pb.OpenWrtEvent{openWrtEvent(1, 1000, "aa:bb:cc:dd:ee:ff", true), openWrtEvent(2, 1100, "aa:bb:cc:dd:ee:ff", false)}
	report := openWrtReport("boot-a", 1100, 900, 900, true, events, openWrtNetwork())

	ack := OpenWrtShared.ApplyReport(1, report)
	require.NotNil(t, ack)
	require.Equal(t, uint64(2), ack.GetOpenwrtAck().GetSeq())

	// 断线重连后的重复补传不得产生第二段会话。
	ack = OpenWrtShared.ApplyReport(1, report)
	require.NotNil(t, ack)
	require.Equal(t, uint64(2), ack.GetOpenwrtAck().GetSeq())
	require.Equal(t, int64(1), countOpenWrtRows(t, &model.OpenWrtSession{}, "server_id = ?", 1))

	var session model.OpenWrtSession
	require.NoError(t, DB.Where("server_id = ?", 1).First(&session).Error)
	require.Equal(t, int64(1000), session.StartedAt)
	require.Equal(t, int64(1100), session.EndedAt)
	require.False(t, session.Ongoing)

	var profile model.OpenWrtClientProfile
	require.NoError(t, DB.Where("server_id = ? AND mac = ?", 1, "aa:bb:cc:dd:ee:ff").First(&profile).Error)
	require.False(t, profile.Online)
	// 最后在线时间停留在下线之前，不会被下线事件改写。
	require.Equal(t, int64(1000), profile.LastSeen)
}

func TestOpenWrtIncompleteRoundNeverMarksDevicesOffline(t *testing.T) {
	setupOpenWrtTest(t)

	first := openWrtReport("boot-a", 1000, 900, 900, true, []*pb.OpenWrtEvent{openWrtEvent(1, 1000, "aa:bb:cc:dd:ee:ff", true)}, openWrtNetwork("aa:bb:cc:dd:ee:ff"))
	require.NotNil(t, OpenWrtShared.ApplyReport(1, first))

	// 采集失败：既没有事件也没有网络，设备状态必须保持不变。
	failed := openWrtReport("boot-a", 1010, 900, 900, false, nil, nil)
	require.NotNil(t, OpenWrtShared.ApplyReport(1, failed))

	var profile model.OpenWrtClientProfile
	require.NoError(t, DB.Where("server_id = ? AND mac = ?", 1, "aa:bb:cc:dd:ee:ff").First(&profile).Error)
	require.True(t, profile.Online)
	require.Equal(t, int64(1), countOpenWrtRows(t, &model.OpenWrtSession{}, "server_id = ? AND ongoing = ?", 1, true))

	// 恢复后的第一轮必须把失败窗口记为未知，而不是补一段在线。
	recovered := openWrtReport("boot-a", 1100, 900, 900, true, nil, openWrtNetwork("aa:bb:cc:dd:ee:ff"))
	require.NotNil(t, OpenWrtShared.ApplyReport(1, recovered))
	var gap model.OpenWrtGap
	require.NoError(t, DB.Where("server_id = ?", 1).First(&gap).Error)
	require.Equal(t, int64(1000), gap.StartedAt)
	require.Equal(t, int64(1100), gap.EndedAt)
}

func TestOpenWrtSnapshotReconcilesSessions(t *testing.T) {
	setupOpenWrtTest(t)

	// 没有事件、只有快照：在线设备也要开一段会话。
	require.NotNil(t, OpenWrtShared.ApplyReport(1, openWrtReport("boot-a", 1000, 900, 900, true, nil, openWrtNetwork("aa:bb:cc:dd:ee:ff"))))
	require.Equal(t, int64(1), countOpenWrtRows(t, &model.OpenWrtSession{}, "server_id = ? AND ongoing = ?", 1, true))

	// 完整的一轮里设备消失：会话在本次上报时刻关闭。
	require.NotNil(t, OpenWrtShared.ApplyReport(1, openWrtReport("boot-a", 1010, 900, 900, true, nil, openWrtNetwork())))
	var session model.OpenWrtSession
	require.NoError(t, DB.Where("server_id = ?", 1).First(&session).Error)
	require.False(t, session.Ongoing)
	require.Equal(t, int64(1010), session.EndedAt)
}

func TestOpenWrtRecordsGapWhenCoverageRestarts(t *testing.T) {
	setupOpenWrtTest(t)

	require.NotNil(t, OpenWrtShared.ApplyReport(1, openWrtReport("boot-a", 1000, 900, 900, true, nil, openWrtNetwork("aa:bb:cc:dd:ee:ff"))))
	// agent 重启：新的 boot、新的采集起点，中间的时间没有任何数据。
	require.NotNil(t, OpenWrtShared.ApplyReport(1, openWrtReport("boot-b", 2000, 1950, 1950, true, nil, openWrtNetwork("aa:bb:cc:dd:ee:ff"))))

	var gap model.OpenWrtGap
	require.NoError(t, DB.Where("server_id = ?", 1).First(&gap).Error)
	require.Equal(t, int64(1000), gap.StartedAt)
	require.Equal(t, int64(1950), gap.EndedAt)

	var state model.OpenWrtState
	require.NoError(t, DB.Where("server_id = ?", 1).First(&state).Error)
	require.Equal(t, "boot-b", state.Boot)
	require.Equal(t, int64(2000), state.CoveredUntil)
}

func TestOpenWrtClientTimelineMarksUnknownOutsideCoverage(t *testing.T) {
	setupOpenWrtTest(t)

	day, _ := model.OpenWrtDayBounds(time.Now().UTC().AddDate(0, 0, -1), time.UTC)
	start := day.Unix()
	// 采集从设备上线那一刻才开始：更早的时间没有任何数据。
	require.NotNil(t, OpenWrtShared.ApplyReport(1, openWrtReport("boot-a", start+3600, start+3600, start+3600, true,
		[]*pb.OpenWrtEvent{openWrtEvent(1, start+3600, "aa:bb:cc:dd:ee:ff", true)}, openWrtNetwork("aa:bb:cc:dd:ee:ff"))))
	require.NotNil(t, OpenWrtShared.ApplyReport(1, openWrtReport("boot-a", start+7200, start+3600, start+3600, true,
		[]*pb.OpenWrtEvent{openWrtEvent(2, start+7200, "aa:bb:cc:dd:ee:ff", false)}, openWrtNetwork())))

	timeline := OpenWrtShared.ClientTimeline(1, "AA:BB:CC:DD:EE:FF", day, 1)
	require.NotNil(t, timeline.Client)
	require.Len(t, timeline.Days, 1)
	segments := timeline.Days[0].Segments
	require.Len(t, segments, 3)
	require.Equal(t, model.OpenWrtSegmentUnknown, segments[0].Kind, "首次采集之前必须是未知")
	require.Equal(t, int64(3600), segments[0].End-start)
	require.Equal(t, model.OpenWrtSegmentOnline, segments[1].Kind)
	require.Equal(t, int64(3600), segments[1].End-segments[1].Start)
	// 覆盖末端之后（本次没有更新）按未知处理，不得外推为离线。
	require.Equal(t, model.OpenWrtSegmentUnknown, segments[2].Kind)
	require.Equal(t, int64(7200), segments[2].Start-start)
	require.Equal(t, uint64(3600), timeline.Days[0].Summary.OnlineSeconds)
}

func TestOpenWrtWakeTargetsFollowRouterLifetime(t *testing.T) {
	setupOpenWrtTest(t)
	require.NoError(t, DB.Create(&model.OpenWrtWakeTarget{ServerID: 1, Mac: "02:00:00:00:00:12", Name: "NAS"}).Error)
	PruneOpenWrt()
	require.Equal(t, int64(1), countOpenWrtRows(t, &model.OpenWrtWakeTarget{}, "server_id = ?", 1))
	require.NoError(t, OpenWrtShared.DeleteServers(DB, []uint64{1}))
	require.Equal(t, int64(0), countOpenWrtRows(t, &model.OpenWrtWakeTarget{}, "server_id = ?", 1))
}

func TestOpenWrtPruneKeepsProfiles(t *testing.T) {
	setupOpenWrtTest(t)

	old := time.Now().AddDate(0, 0, -model.DefaultOnlineStatsDays-5).Unix()
	require.NoError(t, DB.Create(&model.OpenWrtSession{ServerID: 1, Mac: "aa:bb:cc:dd:ee:ff", StartedAt: old, EndedAt: old + 60}).Error)
	require.NoError(t, DB.Create(&model.OpenWrtGap{ServerID: 1, StartedAt: old, EndedAt: old + 60}).Error)
	require.NoError(t, DB.Create(&model.OpenWrtClientProfile{ServerID: 1, Mac: "aa:bb:cc:dd:ee:ff", FirstSeen: old}).Error)

	PruneOpenWrt()

	require.Equal(t, int64(0), countOpenWrtRows(t, &model.OpenWrtSession{}, "server_id = ?", 1))
	require.Equal(t, int64(0), countOpenWrtRows(t, &model.OpenWrtGap{}, "server_id = ?", 1))
	require.Equal(t, int64(1), countOpenWrtRows(t, &model.OpenWrtClientProfile{}, "server_id = ?", 1))
}

func TestOpenWrtDayClocksWithReplayAndArchivedDevices(t *testing.T) {
	setupOpenWrtTest(t)
	day, _ := model.OpenWrtDayBounds(time.Now().UTC().AddDate(0, 0, -1), time.UTC)
	start := day.Unix()
	a, b := "aa:bb:cc:dd:ee:01", "aa:bb:cc:dd:ee:02"
	report := openWrtReport("a", start+50, start-10, start-10, true, []*pb.OpenWrtEvent{
		openWrtEvent(1, start-10, a, true), openWrtEvent(2, start, b, true),
	}, openWrtNetwork(a))
	report.Seq = 4
	require.NotNil(t, OpenWrtShared.ApplyReport(1, report))
	require.Equal(t, int64(2), countOpenWrtRows(t, &model.OpenWrtSession{}, "ongoing=?", true))
	report.Events = []*pb.OpenWrtEvent{{Seq: 3, At: start + 20, GapFrom: start + 10}, openWrtEvent(4, start+30, b, false)}
	for range 2 {
		require.NotNil(t, OpenWrtShared.ApplyReport(1, report))
	}
	require.Equal(t, int64(1), countOpenWrtRows(t, &model.OpenWrtGap{}, "server_id=?", 1))
	data := OpenWrtShared.DashboardDay(1, day)
	require.Len(t, data.Clients, 2)
	require.Equal(t, uint32(1), data.OfflineClients)
	require.Equal(t, uint64(40), data.Clients[0].Day.Summary.OnlineSeconds)
	require.Equal(t, uint64(20), data.Clients[1].Day.Summary.OnlineSeconds)
	require.Equal(t, int64(10), data.Clients[1].Day.Segments[1].End-data.Clients[1].Day.Segments[1].Start)
	archived := OpenWrtShared.Clients(1, OpenWrtClientQuery{Date: day.AddDate(0, 0, -2), Online: "offline"})
	require.Len(t, archived.Clients, 1)
	require.Equal(t, uint64(86400), archived.Clients[0].Day.Summary.UnknownSeconds)
}

func TestOpenWrtExpiredQueueAndRestart(t *testing.T) {
	setupOpenWrtTest(t)
	m := "aa:bb:cc:dd:ee:01"
	r := openWrtReport("boot", 1000, 1000, 1000, true, []*pb.OpenWrtEvent{openWrtEvent(1, 1000, m, true)}, openWrtNetwork(m))
	r.Seq = 1
	require.NotNil(t, OpenWrtShared.ApplyReport(1, r))
	store := &OpenWrtStore{runtimes: make(map[uint64]*openWrtRuntime)}
	r = openWrtReport("boot", 1600, 1000, 1000, true, nil, openWrtNetwork(m))
	r.Seq = 1
	require.NotNil(t, store.ApplyReport(1, r))
	require.Equal(t, int64(0), countOpenWrtRows(t, &model.OpenWrtGap{}, "server_id=?", 1))
	r = openWrtReport("boot", 6000, 2400, 0, true, nil, openWrtNetwork())
	r.Seq = 2
	require.Equal(t, uint64(2), store.ApplyReport(1, r).GetOpenwrtAck().Seq)
	var gap model.OpenWrtGap
	require.NoError(t, DB.First(&gap).Error)
	require.Equal(t, int64(1600), gap.StartedAt)
	require.Equal(t, int64(2400), gap.EndedAt)
	require.Equal(t, uint32(1), store.Dashboard(1).OfflineClients)
}

func TestOpenWrtSampleIncludesIdleCPUAndOmitsMissingSystem(t *testing.T) {
	var rt openWrtRuntime
	net := &pb.OpenWrtNetwork{System: &pb.OpenWrtSystem{Cpu: 0}}
	rt.appendSample(net, 1)
	net.System.Cpu = 12.5
	rt.appendSample(net, 6)
	rt.appendSample(&pb.OpenWrtNetwork{}, 11)
	require.Equal(t, 0.0, *rt.samples[0].CPU)
	require.Equal(t, 12.5, *rt.samples[1].CPU)
	require.Nil(t, rt.samples[2].CPU)
}
