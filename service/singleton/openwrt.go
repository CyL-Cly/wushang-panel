package singleton

import (
	"errors"
	"log"
	"math/rand/v2"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	sqlite3 "github.com/mattn/go-sqlite3"
	"gorm.io/gorm"

	"github.com/CyL-Cly/wushang-panel/model"
	pb "github.com/CyL-Cly/wushang-panel/protocol"
)

// OpenWrt 网络仪表盘（openwrt-dashboard-v1）的接收与查询。
// 实时快照与最近 5 分钟曲线只放内存；设备档案、在线会话与采集缺失记录落库。
// 所有接口仅管理员可调用，客户端信息不进入游客首页与公开 WebSocket 数据。

const (
	// OpenWrtCapability 是 agent 声明支持网络仪表盘的能力名。
	OpenWrtCapability = "openwrt-dashboard-v1"
	// openWrtSampleWindow 是实时曲线的滑动窗口。
	openWrtSampleWindow = 5 * time.Minute
	openWrtMaxSamples   = 240
	// openWrtLiveWindow 超过该时间没有完整上报即视为数据未知。
	openWrtLiveWindow = 20 * time.Second
)

// OpenWrtSeriesPoint 单条曲线上的一点。
type OpenWrtSeriesPoint struct {
	Name   string `json:"name"`
	RxRate uint64 `json:"rx_rate"`
	TxRate uint64 `json:"tx_rate"`
}

// OpenWrtSample 一次采样，用于实时曲线。
type OpenWrtClientPoint struct {
	At     int64   `json:"at"`
	Signal *int32  `json:"signal,omitempty"`
	RxRate *uint64 `json:"rx_rate,omitempty"`
	TxRate *uint64 `json:"tx_rate,omitempty"`
}

type OpenWrtSample struct {
	CPU        *float64 `json:"cpu,omitempty"`
	clients    map[string]OpenWrtClientPoint
	At         int64                `json:"at"`
	RxRate     uint64               `json:"rx_rate"`
	TxRate     uint64               `json:"tx_rate"`
	Radios     []OpenWrtSeriesPoint `json:"radios,omitempty"`
	Interfaces []OpenWrtSeriesPoint `json:"interfaces,omitempty"`
}

// OpenWrtClientView 客户端列表与详情共用的一条设备记录。
type OpenWrtClientView struct {
	Day        *OpenWrtDayTimeline `json:"day,omitempty"`
	Mac        string              `json:"mac"`
	Name       string              `json:"name"`
	IP         string              `json:"ip"`
	IPv6       []string            `json:"ipv6"`
	Kind       string              `json:"kind"`
	Radio      string              `json:"radio"`
	Band       string              `json:"band"`
	SSID       string              `json:"ssid"`
	Port       string              `json:"port"`
	Connection string              `json:"connection"`
	Online     bool                `json:"online"`
	// OnlineSince 为 0 表示当前不在线。
	OnlineSince int64   `json:"online_since"`
	LastSeen    int64   `json:"last_seen"`
	FirstSeen   int64   `json:"first_seen"`
	Signal      *int32  `json:"signal,omitempty"`
	Noise       *int32  `json:"noise,omitempty"`
	LinkRate    *uint64 `json:"link_rate,omitempty"`
	RxRate      *uint64 `json:"rx_rate,omitempty"`
	TxRate      *uint64 `json:"tx_rate,omitempty"`
	RxTotal     *uint64 `json:"rx_total,omitempty"`
	TxTotal     *uint64 `json:"tx_total,omitempty"`
	Retries     *uint32 `json:"retries,omitempty"`
	Quality     *uint32 `json:"quality,omitempty"`
	// QualitySource 标识 quality 来源：reported（agent 上报）/ estimated（本地估算）/ none。
	QualitySource string `json:"quality_source"`
	// 以下均为增量展示字段，不改变原有字段语义。
	Anomalies      []OpenWrtAnomaly `json:"anomalies"`
	DeviceCategory string           `json:"device_category"`
	Bridged        bool             `json:"bridged"`
	// TodayOnlineSeconds 是面板时区当天的累计在线秒数。
	TodayOnlineSeconds  uint64 `json:"today_online_seconds"`
	TodayUnknownSeconds uint64 `json:"today_unknown_seconds"`
	// Alias 与 Note 是管理员持久化设置的自定义标注，增量展示且不覆盖上报的 Name。
	Alias string `json:"alias,omitempty"`
	Note  string `json:"note,omitempty"`
}

// OpenWrtAlert 概览区的异常提醒，前端按 Key 渲染文案。
type OpenWrtAlert struct {
	Key    string  `json:"key"`
	Level  string  `json:"level"`
	Target string  `json:"target,omitempty"`
	Value  float64 `json:"value,omitempty"`
}

// OpenWrtDashboard 是仪表盘主接口的响应。
type OpenWrtDashboard struct {
	Now       int64  `json:"now"`
	ServerID  uint64 `json:"server_id"`
	Available bool   `json:"available"`
	// Complete 为 false 表示最近一次采集失败，数据未知。
	Complete bool   `json:"complete"`
	Error    string `json:"error,omitempty"`
	Live     bool   `json:"live"`
	At       int64  `json:"at"`

	CoverageFrom int64 `json:"coverage_from"`
	CoveredUntil int64 `json:"covered_until"`

	System     *pb.OpenWrtSystem      `json:"system,omitempty"`
	Interfaces []*pb.OpenWrtInterface `json:"interfaces"`
	Radios     []*pb.OpenWrtRadio     `json:"radios"`

	RxRate   uint64 `json:"rx_rate"`
	TxRate   uint64 `json:"tx_rate"`
	Gateway  string `json:"gateway"`
	WanIP    string `json:"wan_ip"`
	Internet bool   `json:"internet"`

	OnlineClients  uint32 `json:"online_clients"`
	OfflineClients uint32 `json:"offline_clients"`

	Clients []OpenWrtClientView `json:"clients"`
	Samples []OpenWrtSample     `json:"samples"`
	Alerts  []OpenWrtAlert      `json:"alerts"`
	Gaps    []OpenWrtGapView    `json:"gaps"`

	Timezone      string `json:"timezone"`
	RetentionDays int    `json:"retention_days"`
}

// OpenWrtClientQuery 客户端列表的筛选条件。
type OpenWrtClientQuery struct {
	Date   time.Time
	Online string // "" | "online" | "offline"
	Kind   string // "" | "wifi" | "wired"
	Band   string
	Search string
	Sort   string // traffic | online | name | last_seen
	Limit  int
	Offset int
}

// OpenWrtClientList 是客户端列表接口的响应。
type OpenWrtClientList struct {
	ServerID uint64              `json:"server_id"`
	Total    int                 `json:"total"`
	Clients  []OpenWrtClientView `json:"clients"`
	Timezone string              `json:"timezone"`
}

// OpenWrtDayTimeline 单个自然日的 24 小时刻度。
type OpenWrtDayTimeline struct {
	Date     string                  `json:"date"`
	DayStart int64                   `json:"day_start"`
	DayEnd   int64                   `json:"day_end"`
	Segments []model.OpenWrtSegment  `json:"segments"`
	Summary  model.OpenWrtDaySummary `json:"summary"`
}

// OpenWrtClientTimeline 是设备详情抽屉的在线时钟响应。
type OpenWrtClientTimeline struct {
	Samples  []OpenWrtClientPoint `json:"samples,omitempty"`
	ServerID uint64               `json:"server_id"`
	Mac      string               `json:"mac"`
	Client   *OpenWrtClientView   `json:"client,omitempty"`
	Timezone string               `json:"timezone"`
	Days     []OpenWrtDayTimeline `json:"days"`
	// RetentionDays 是可查询的最大天数。
	RetentionDays int `json:"retention_days"`
}

type openWrtRuntime struct {
	mu       sync.Mutex
	serverID uint64
	seen     bool
	complete bool
	failed   bool
	err      string
	at       int64
	latest   *pb.OpenWrtNetwork
	samples  []OpenWrtSample
}

// OpenWrtStore 持有所有节点的实时状态。
type OpenWrtStore struct {
	mu       sync.Mutex
	runtimes map[uint64]*openWrtRuntime
}

// OpenWrtShared 是全局唯一的接收与查询入口。
var OpenWrtShared = &OpenWrtStore{runtimes: make(map[uint64]*openWrtRuntime)}

func (s *OpenWrtStore) runtime(serverID uint64) *openWrtRuntime {
	s.mu.Lock()
	defer s.mu.Unlock()
	rt, ok := s.runtimes[serverID]
	if !ok {
		rt = &openWrtRuntime{serverID: serverID}
		s.runtimes[serverID] = rt
	}
	return rt
}

func (rt *openWrtRuntime) appendSample(net *pb.OpenWrtNetwork, at int64) {
	sample := OpenWrtSample{At: at, RxRate: net.GetRxRate(), TxRate: net.GetTxRate()}
	if sys := net.GetSystem(); sys != nil {
		cpu := sys.GetCpu()
		sample.CPU = &cpu
	}
	sample.clients = make(map[string]OpenWrtClientPoint)
	for _, c := range net.Clients {
		if c.Online && (c.Signal != nil || c.RxRate != nil || c.TxRate != nil) {
			sample.clients[normalizeOpenWrtMac(c.Mac)] = OpenWrtClientPoint{At: at, Signal: c.Signal, RxRate: c.RxRate, TxRate: c.TxRate}
		}
	}
	for _, radio := range net.GetRadios() {
		sample.Radios = append(sample.Radios, OpenWrtSeriesPoint{Name: radio.GetName(), RxRate: radio.GetRxRate(), TxRate: radio.GetTxRate()})
	}
	for _, node := range net.GetInterfaces() {
		if node.GetKind() == "gateway" {
			continue
		}
		sample.Interfaces = append(sample.Interfaces, OpenWrtSeriesPoint{Name: node.GetName(), RxRate: node.GetRxRate(), TxRate: node.GetTxRate()})
	}
	rt.samples = append(rt.samples, sample)
	cutoff := at - int64(openWrtSampleWindow/time.Second)
	kept := rt.samples[:0]
	for _, item := range rt.samples {
		if item.At >= cutoff {
			kept = append(kept, item)
		}
	}
	rt.samples = kept
	if len(rt.samples) > openWrtMaxSamples {
		rt.samples = rt.samples[len(rt.samples)-openWrtMaxSamples:]
	}
}

func normalizeOpenWrtMac(mac string) string { return strings.ToLower(strings.TrimSpace(mac)) }

func loadOpenWrtState(tx *gorm.DB, serverID uint64) (*model.OpenWrtState, error) {
	var state model.OpenWrtState
	res := tx.Where("server_id = ?", serverID).Limit(1).Find(&state)
	if res.Error != nil {
		return nil, res.Error
	}
	if res.RowsAffected == 0 {
		return &model.OpenWrtState{ServerID: serverID}, nil
	}
	return &state, nil
}

func saveOpenWrtState(tx *gorm.DB, state, orig *model.OpenWrtState) error {
	if state.ID == 0 {
		return tx.Create(state).Error
	}
	if orig != nil && orig.Boot == state.Boot && orig.Seq == state.Seq &&
		orig.CoverageFrom == state.CoverageFrom && orig.CoveredUntil == state.CoveredUntil {
		return nil
	}
	return tx.Save(state).Error
}

// 每次事务尝试独立加载。事件和快照共享刚保存的档案（含新分配的 ID）与会话状态。
type openWrtReportTx struct {
	tx       *gorm.DB
	serverID uint64
	profiles map[string]*model.OpenWrtClientProfile
	ongoing  map[string]bool
}

// 纯游标更新和重复补传不读取设备数据。会话单独查询，不能从档案的 Online 推断。
func (r *openWrtReportTx) loadClients() error {
	if r.profiles != nil {
		return nil
	}
	var profiles []model.OpenWrtClientProfile
	if err := r.tx.Where("server_id = ?", r.serverID).Find(&profiles).Error; err != nil {
		return err
	}
	var macs []string
	if err := r.tx.Model(&model.OpenWrtSession{}).
		Where("server_id = ? AND ongoing = 1", r.serverID).Pluck("mac", &macs).Error; err != nil {
		return err
	}
	r.profiles = make(map[string]*model.OpenWrtClientProfile, len(profiles))
	for i := range profiles {
		r.profiles[profiles[i].Mac] = &profiles[i]
	}
	r.ongoing = make(map[string]bool, len(macs))
	for _, mac := range macs {
		r.ongoing[mac] = true
	}
	return nil
}

func (r *openWrtReportTx) profile(mac string, at int64) *model.OpenWrtClientProfile {
	if r.profiles[mac] == nil {
		r.profiles[mac] = &model.OpenWrtClientProfile{ServerID: r.serverID, Mac: mac, FirstSeen: at}
	}
	return r.profiles[mac]
}

func openWrtPtrEqual[T comparable](a, b *T) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

func openWrtProfileChanged(orig, cur *model.OpenWrtClientProfile) bool {
	return orig.ServerID != cur.ServerID ||
		orig.Mac != cur.Mac ||
		orig.Name != cur.Name ||
		orig.IP != cur.IP ||
		orig.IPv6 != cur.IPv6 ||
		orig.Kind != cur.Kind ||
		orig.Radio != cur.Radio ||
		orig.Band != cur.Band ||
		orig.SSID != cur.SSID ||
		orig.Port != cur.Port ||
		orig.Connection != cur.Connection ||
		!openWrtPtrEqual(orig.Signal, cur.Signal) ||
		!openWrtPtrEqual(orig.Noise, cur.Noise) ||
		!openWrtPtrEqual(orig.LinkRate, cur.LinkRate) ||
		!openWrtPtrEqual(orig.RxRate, cur.RxRate) ||
		!openWrtPtrEqual(orig.TxRate, cur.TxRate) ||
		!openWrtPtrEqual(orig.RxTotal, cur.RxTotal) ||
		!openWrtPtrEqual(orig.TxTotal, cur.TxTotal) ||
		!openWrtPtrEqual(orig.Retries, cur.Retries) ||
		!openWrtPtrEqual(orig.Quality, cur.Quality) ||
		orig.Online != cur.Online ||
		orig.OnlineSince != cur.OnlineSince ||
		orig.LastSeen != cur.LastSeen ||
		orig.FirstSeen != cur.FirstSeen
}

// saveOpenWrtProfile 写入设备档案；orig 为修改前快照，字段未变化时跳过整行更新。
func saveOpenWrtProfile(tx *gorm.DB, profile, orig *model.OpenWrtClientProfile) error {
	if profile.ID == 0 {
		return tx.Create(profile).Error
	}
	if orig != nil && !openWrtProfileChanged(orig, profile) {
		openWrtNoOpProfileSkips.Add(1)
		return nil
	}
	return tx.Save(profile).Error
}

func (r *openWrtReportTx) closeSessions(mac string, at int64) error {
	if !r.ongoing[mac] {
		return nil
	}
	if err := r.tx.Model(&model.OpenWrtSession{}).
		Where("server_id = ? AND mac = ? AND ongoing = ?", r.serverID, mac, true).
		Updates(map[string]any{"ongoing": false, "ended_at": at}).Error; err != nil {
		return err
	}
	delete(r.ongoing, mac)
	return nil
}

func (r *openWrtReportTx) openSession(mac, boot string, seq uint64, at int64) error {
	if r.ongoing[mac] {
		return nil
	}
	session := model.OpenWrtSession{ServerID: r.serverID, Mac: mac, StartedAt: at, Ongoing: true, Boot: boot, Seq: seq}
	if err := r.tx.Create(&session).Error; err != nil {
		return err
	}
	r.ongoing[mac] = true
	return nil
}

func (r *openWrtReportTx) applyEvent(boot string, event *pb.OpenWrtEvent) error {
	mac := normalizeOpenWrtMac(event.GetMac())
	if mac == "" {
		return nil
	}
	at := event.GetAt()
	if err := r.loadClients(); err != nil {
		return err
	}
	profile := r.profile(mac, at)
	orig := *profile
	if value := event.GetName(); value != "" {
		profile.Name = value
	}
	if value := event.GetIp(); value != "" {
		profile.IP = value
	}
	if value := event.GetKind(); value != "" {
		profile.Kind = value
	}
	if value := event.GetRadio(); value != "" {
		profile.Radio = value
	}
	if value := event.GetBand(); value != "" {
		profile.Band = value
	}
	if value := event.GetSsid(); value != "" {
		profile.SSID = value
	}
	if value := event.GetPort(); value != "" {
		profile.Port = value
	}
	if event.GetOnline() {
		profile.Online = true
		profile.OnlineSince = at
		profile.LastSeen = at
		if err := r.openSession(mac, boot, event.GetSeq(), at); err != nil {
			return err
		}
	} else {
		profile.Online = false
		profile.OnlineSince = 0
		if err := r.closeSessions(mac, at); err != nil {
			return err
		}
	}
	return saveOpenWrtProfile(r.tx, profile, &orig)
}

func (r *openWrtReportTx) reconcileSnapshot(net *pb.OpenWrtNetwork, at int64) error {
	if err := r.loadClients(); err != nil {
		return err
	}
	seen := make(map[string]bool, len(net.GetClients()))
	for _, client := range net.GetClients() {
		mac := normalizeOpenWrtMac(client.GetMac())
		if mac == "" {
			continue
		}
		seen[mac] = true
		profile := r.profile(mac, at)
		orig := *profile
		if !client.Online && profile.ID != 0 && !profile.Online && profile.LastSeen >= client.LastSeen && profile.Connection == client.Connection {
			continue
		}
		if client.Name != "" {
			profile.Name = client.Name
		}
		if client.Ip != "" {
			profile.IP = client.Ip
		}
		if len(client.Ipv6) > 0 {
			profile.IPv6 = strings.Join(client.Ipv6, ",")
		}
		profile.Kind = client.GetKind()
		profile.Radio = client.GetRadio()
		profile.Band = client.GetBand()
		profile.SSID = client.GetSsid()
		profile.Port = client.GetPort()
		profile.Connection = client.GetConnection()
		profile.Signal = optionalInt32(client.Signal)
		profile.Noise = optionalInt32(client.Noise)
		profile.LinkRate = optionalUint64(client.LinkRate)
		profile.RxRate = optionalUint64(client.RxRate)
		profile.TxRate = optionalUint64(client.TxRate)
		profile.RxTotal = optionalUint64(client.RxTotal)
		profile.TxTotal = optionalUint64(client.TxTotal)
		profile.Retries = optionalUint32(client.Retries)
		profile.Quality = optionalUint32(client.Quality)
		openWrtApplyComputedQuality(profile)
		if client.GetFirstSeen() > 0 && (profile.FirstSeen == 0 || client.GetFirstSeen() < profile.FirstSeen) {
			profile.FirstSeen = client.GetFirstSeen()
		}
		if client.GetLastSeen() > profile.LastSeen {
			profile.LastSeen = client.GetLastSeen()
		}
		if client.GetOnline() {
			profile.Online = true
			if profile.OnlineSince == 0 || (client.OnlineSince > profile.OnlineSince && client.OnlineSince <= at) {
				if since := client.GetOnlineSince(); since > 0 && since <= at {
					profile.OnlineSince = since
				} else {
					profile.OnlineSince = at
				}
			}
			profile.LastSeen = at
			if err := r.openSession(mac, "", 0, profile.OnlineSince); err != nil {
				return err
			}
		} else {
			profile.Online = false
			profile.OnlineSince = 0
			if err := r.closeSessions(mac, at); err != nil {
				return err
			}
		}
		if err := saveOpenWrtProfile(r.tx, profile, &orig); err != nil {
			return err
		}
	}
	// 完整的一轮里没有出现的设备即为离线；采集失败的轮次不会走到这里。
	for mac, profile := range r.profiles {
		if !profile.Online || seen[mac] {
			continue
		}
		orig := *profile
		profile.Online = false
		profile.OnlineSince = 0
		if err := r.closeSessions(mac, at); err != nil {
			return err
		}
		if err := saveOpenWrtProfile(r.tx, profile, &orig); err != nil {
			return err
		}
	}
	return nil
}

// proto3 的 optional 字段在 Go 中是指针，直接复制指针即可保留"未提供"语义。
func optionalInt32(value *int32) *int32 {
	if value == nil {
		return nil
	}
	out := *value
	return &out
}

func optionalUint64(value *uint64) *uint64 {
	if value == nil {
		return nil
	}
	out := *value
	return &out
}

func optionalUint32(value *uint32) *uint32 {
	if value == nil {
		return nil
	}
	out := *value
	return &out
}

// OpenWrtIngestStats 是 OpenWrt 上报接收与落库的累计运行指标。
type OpenWrtIngestStats struct {
	ReportsOK        uint64 `json:"reports_ok"`
	ReportsFailed    uint64 `json:"reports_failed"`
	BusyRetries      uint64 `json:"busy_retries"`
	NoOpProfileSkips uint64 `json:"no_op_profile_skips"`
}

var (
	openWrtReportsOK        atomic.Uint64
	openWrtReportsFailed    atomic.Uint64
	openWrtBusyRetries      atomic.Uint64
	openWrtNoOpProfileSkips atomic.Uint64
)

// GetOpenWrtIngestStats 返回线程安全的指标快照，供健康检查接口读取。
func GetOpenWrtIngestStats() OpenWrtIngestStats {
	return OpenWrtIngestStats{
		ReportsOK:        openWrtReportsOK.Load(),
		ReportsFailed:    openWrtReportsFailed.Load(),
		BusyRetries:      openWrtBusyRetries.Load(),
		NoOpProfileSkips: openWrtNoOpProfileSkips.Load(),
	}
}

const openWrtTxMaxAttempts = 4

func isSQLiteBusyError(err error) bool {
	if err == nil {
		return false
	}
	var sqliteErr sqlite3.Error
	if errors.As(err, &sqliteErr) && (sqliteErr.Code == sqlite3.ErrBusy || sqliteErr.Code == sqlite3.ErrLocked) {
		return true
	}
	var sqliteErrPtr *sqlite3.Error
	if errors.As(err, &sqliteErrPtr) && sqliteErrPtr != nil && (sqliteErrPtr.Code == sqlite3.ErrBusy || sqliteErrPtr.Code == sqlite3.ErrLocked) {
		return true
	}
	var errNo sqlite3.ErrNo
	if errors.As(err, &errNo) && (errNo == sqlite3.ErrBusy || errNo == sqlite3.ErrLocked) {
		return true
	}
	msg := strings.ToLower(err.Error())
	for _, marker := range []string{
		"database is locked",
		"database table is locked",
		"database schema is locked",
		"sqlite_busy",
		"sqlite_locked",
	} {
		if strings.Contains(msg, marker) {
			return true
		}
	}
	return false
}

func openWrtBusyBackoff(attempt int) time.Duration {
	bases := [3]time.Duration{15 * time.Millisecond, 40 * time.Millisecond, 100 * time.Millisecond}
	idx := min(max(attempt, 0), len(bases)-1)
	base := bases[idx]
	return base + time.Duration(rand.Int64N(int64(base/2)+1))
}

// ApplyReport 接收一次 agent 上报，返回需要回执的帧（无需回执时为 nil）。
// 事件按 (boot, seq) 去重，重复补传不会产生重复会话。
func (s *OpenWrtStore) ApplyReport(serverID uint64, report *pb.OpenWrtReport) *pb.Frame {
	if report == nil || DB == nil {
		return nil
	}
	rt := s.runtime(serverID)
	rt.mu.Lock()
	defer rt.mu.Unlock()

	if report.At <= 0 || report.Boot == "" || len(report.Events) > 500 || len(report.GetNetwork().GetClients()) > 8192 {
		return nil
	}
	// A batch can be only a prefix of the replay log. Do not reconcile
	// the latest snapshot until all earlier transitions have been applied.
	var ready bool
	var ack uint64
	var err error
	for attempt := 0; attempt < openWrtTxMaxAttempts; attempt++ {
		ready = false
		err = DB.Transaction(func(tx *gorm.DB) error {
			state, err := loadOpenWrtState(tx, serverID)
			if err != nil {
				return err
			}
			stateOrig := *state
			batch := openWrtReportTx{tx: tx, serverID: serverID}
			if state.Boot != report.GetBoot() {
				// 采集进程重启：序号重新计数，旧游标不再适用。
				state.Boot = report.GetBoot()
				state.Seq = 0
			}
			explicitGap := false
			for _, event := range report.GetEvents() {
				if event.GetSeq() <= state.Seq {
					continue
				}
				if event.At > report.At || event.At <= 0 {
					return errors.New("invalid OpenWrt event timestamp")
				}
				if event.GapFrom > 0 && event.GapFrom < event.At {
					explicitGap = true
					if err := tx.Create(&model.OpenWrtGap{ServerID: serverID, StartedAt: event.GapFrom, EndedAt: event.At}).Error; err != nil {
						return err
					}
				} else if err := batch.applyEvent(state.Boot, event); err != nil {
					return err
				}
				state.Seq = event.GetSeq()
			}
			// The collector has pruned every pending transition. A fresh
			// snapshot is the new baseline even if no client changed this hour.
			if len(report.Events) == 0 && state.Seq < report.Seq && report.QueueFrom == 0 {
				state.Seq = report.Seq
			}
			ready = state.Seq >= report.Seq
			if ready && report.GetComplete() && report.GetNetwork() != nil {
				if err := batch.reconcileSnapshot(report.GetNetwork(), report.GetAt()); err != nil {
					return err
				}
				// An empty queue (or a late first transition) is not a gap.
				// The collector explicitly bounds coverage by retention and eviction.
				earliest := report.GetCoverageFrom()
				if earliest <= 0 || earliest > report.At {
					earliest = report.At
				}
				gapEnd := earliest
				if rt.failed && !explicitGap {
					gapEnd = report.At
				}
				if state.CoveredUntil > 0 && gapEnd > state.CoveredUntil {
					gap := model.OpenWrtGap{ServerID: serverID, StartedAt: state.CoveredUntil, EndedAt: gapEnd}
					if err := tx.Create(&gap).Error; err != nil {
						return err
					}
				}
				if state.CoverageFrom == 0 || earliest < state.CoverageFrom {
					state.CoverageFrom = earliest
				}
				if report.GetAt() > state.CoveredUntil {
					state.CoveredUntil = report.GetAt()
				}
			}
			if err := saveOpenWrtState(tx, state, &stateOrig); err != nil {
				return err
			}
			ack = state.Seq
			return nil
		})
		if err == nil {
			break
		}
		if !isSQLiteBusyError(err) || attempt == openWrtTxMaxAttempts-1 {
			break
		}
		openWrtBusyRetries.Add(1)
		time.Sleep(openWrtBusyBackoff(attempt))
	}
	if err != nil {
		openWrtReportsFailed.Add(1)
		log.Printf("NEZHA>> OpenWrt 上报处理失败（服务器 %d）: %v", serverID, err)
		return nil
	}
	openWrtReportsOK.Add(1)
	if ready && report.At >= rt.at {
		rt.seen = true
		rt.complete = report.Complete && report.Network != nil
		rt.failed = !rt.complete
		rt.err = report.Error
		if rt.complete {
			rt.latest = report.Network
			if report.At > rt.at {
				rt.appendSample(report.Network, report.At)
			}
		}
		rt.at = report.At
	}
	// 即使本轮没有新事件也要回执：agent 据此确认面板已收到该 boot 的上报。
	return &pb.Frame{Body: &pb.Frame_OpenwrtAck{OpenwrtAck: &pb.OpenWrtAck{Boot: report.GetBoot(), Seq: ack}}}
}

// DeleteServers 清理被删除节点的全部数据。
func (s *OpenWrtStore) DeleteServers(tx *gorm.DB, serverIDs []uint64) error {
	s.mu.Lock()
	for _, id := range serverIDs {
		delete(s.runtimes, id)
	}
	s.mu.Unlock()
	for _, table := range []any{&model.OpenWrtSession{}, &model.OpenWrtGap{}, &model.OpenWrtClientProfile{}, &model.OpenWrtState{}, &model.OpenWrtWakeTarget{}} {
		if err := tx.Where("server_id IN ?", serverIDs).Delete(table).Error; err != nil {
			return err
		}
	}
	if tx.Migrator().HasTable(&model.OpenWrtClientAlias{}) {
		if err := tx.Where("server_id IN ?", serverIDs).Delete(&model.OpenWrtClientAlias{}).Error; err != nil {
			return err
		}
	}
	return nil
}

// PruneOpenWrt 清理超出在线统计窗口的会话与缺失记录。设备档案长期保留。
func PruneOpenWrt() {
	if DB == nil {
		return
	}
	cutoff := model.OnlineHistoryWindowStart(time.Now(), openWrtRetentionDays(), Loc).Unix()
	for {
		var ids []uint64
		if err := DB.Model(&model.OpenWrtSession{}).
			Where("ongoing = ? AND ended_at < ?", false, cutoff).
			Limit(500).Pluck("id", &ids).Error; err != nil {
			log.Printf("NEZHA>> 清理 OpenWrt 会话失败: %v", err)
			return
		}
		if len(ids) == 0 {
			break
		}
		if err := DB.Unscoped().Delete(&model.OpenWrtSession{}, ids).Error; err != nil {
			log.Printf("NEZHA>> 清理 OpenWrt 会话失败: %v", err)
			return
		}
	}
	if err := DB.Where("ended_at < ?", cutoff).Delete(&model.OpenWrtGap{}).Error; err != nil {
		log.Printf("NEZHA>> 清理 OpenWrt 缺失记录失败: %v", err)
	}
	for _, table := range []any{&model.OpenWrtSession{}, &model.OpenWrtGap{}, &model.OpenWrtClientProfile{}, &model.OpenWrtState{}, &model.OpenWrtWakeTarget{}} {
		if err := DB.Where("server_id NOT IN (SELECT id FROM servers)").Delete(table).Error; err != nil {
			log.Printf("NEZHA>> 清理 OpenWrt 残留数据失败: %v", err)
		}
	}
	if DB.Migrator().HasTable(&model.OpenWrtClientAlias{}) {
		if err := DB.Where("server_id NOT IN (SELECT id FROM servers)").Delete(&model.OpenWrtClientAlias{}).Error; err != nil {
			log.Printf("NEZHA>> 清理 OpenWrt 残留别名失败: %v", err)
		}
	}
}

func openWrtRetentionDays() int {
	if Conf != nil && Conf.Config != nil && Conf.OnlineHistoryRetentionDays() > 0 {
		return Conf.OnlineHistoryRetentionDays()
	}
	return model.DefaultOnlineStatsDays
}

func openWrtTimezone() string {
	if Loc == nil {
		return "UTC"
	}
	return Loc.String()
}

func profileToView(profile model.OpenWrtClientProfile) OpenWrtClientView {
	return profileToViewWithAliases(profile, openWrtAliasesForView(DB, profile.ServerID))
}

func profileToViewWithAliases(profile model.OpenWrtClientProfile, overrides map[string]model.OpenWrtClientAlias) OpenWrtClientView {
	quality, qualitySource := openWrtPersistedOrEstimatedQuality(profile)
	category, bridged := ClassifyOpenWrtDevice(profile.Name, profile.Kind, profile.Port, profile.Radio, profile.Band, profile.Signal)
	view := OpenWrtClientView{
		Mac: profile.Mac, Name: profile.Name, IP: profile.IP, Kind: profile.Kind,
		Radio: profile.Radio, Band: profile.Band, SSID: profile.SSID, Port: profile.Port,
		Connection: profile.Connection, Online: profile.Online,
		OnlineSince: profile.OnlineSince, LastSeen: profile.LastSeen, FirstSeen: profile.FirstSeen,
		Signal: profile.Signal, Noise: profile.Noise, LinkRate: profile.LinkRate,
		RxRate: profile.RxRate, TxRate: profile.TxRate, RxTotal: profile.RxTotal, TxTotal: profile.TxTotal,
		Retries: profile.Retries, Quality: quality,
		QualitySource:  qualitySource,
		Anomalies:      DetectOpenWrtAnomalies(profile),
		DeviceCategory: category,
		Bridged:        bridged,
	}
	if !view.Online {
		view.RxRate = nil
		view.TxRate = nil
	}
	if profile.IPv6 != "" {
		view.IPv6 = strings.Split(profile.IPv6, ",")
	}
	applyOpenWrtClientAliasToView(&view, overrides)
	return view
}

// openWrtKnownUntil 返回当前可信的覆盖末端：最近一次完整上报的时间。
func openWrtKnownUntil(serverID uint64) (int64, int64) {
	if DB == nil {
		return 0, 0
	}
	var state model.OpenWrtState
	if res := DB.Where("server_id = ?", serverID).Limit(1).Find(&state); res.Error != nil || res.RowsAffected == 0 {
		return 0, 0
	}
	return state.CoverageFrom, state.CoveredUntil
}

// capOngoingOpenWrtSessions 进行中的会话只能证明到最近一次完整上报为止，
// 其后的时间按未知处理，不能把在线状态外推到查询窗口末端。
func capOngoingOpenWrtSessions(sessions []model.OpenWrtSession, coveredUntil, to int64) {
	for i := range sessions {
		if !sessions[i].Ongoing && sessions[i].EndedAt > 0 {
			continue
		}
		end := coveredUntil
		if end <= 0 || end > to {
			end = to
		}
		sessions[i].EndedAt = end
		sessions[i].Ongoing = false
	}
}

// Load all clocks for the selected day in a fixed number of queries, including
// archived clients without a single session that day.
func fillOpenWrtDay(serverID uint64, date time.Time, views []OpenWrtClientView) {
	if DB == nil || len(views) == 0 {
		return
	}
	now := time.Now()
	if date.IsZero() {
		date = now
	}
	start, end := model.OpenWrtDayBounds(date, Loc)
	from, to := start.Unix(), min(end.Unix(), now.Unix())
	var sessions []model.OpenWrtSession
	var gaps []model.OpenWrtGap
	if DB.Where("server_id = ? AND started_at < ? AND (ongoing = ? OR ended_at > ?)", serverID, to, true, from).Find(&sessions).Error != nil ||
		DB.Where("server_id = ? AND started_at < ? AND ended_at > ?", serverID, to, from).Find(&gaps).Error != nil {
		return
	}
	coverage, until := openWrtKnownUntil(serverID)
	capOngoingOpenWrtSessions(sessions, until, to)
	gaps = openWrtWindowGaps(gaps, coverage, until, from, to)
	byMac := make(map[string][]model.OpenWrtSession)
	for _, session := range sessions {
		byMac[session.Mac] = append(byMac[session.Mac], session)
	}
	for i := range views {
		view := &views[i]
		segments := model.BuildOpenWrtTimeline(byMac[view.Mac], gaps, from, to)
		summary := model.SummarizeOpenWrtDay(start.Format(time.DateOnly), from, to, segments)
		view.Day = &OpenWrtDayTimeline{Date: summary.Date, DayStart: from, DayEnd: end.Unix(), Segments: segments, Summary: summary}
		if now.Before(end) {
			view.TodayOnlineSeconds = summary.OnlineSeconds
			view.TodayUnknownSeconds = summary.UnknownSeconds
		}
	}
}

// openWrtWindowGaps 补上首尾两条隐含缺失：首次采集之前与最近一次完整上报之后。
func openWrtWindowGaps(gaps []model.OpenWrtGap, coverageFrom, coveredUntil, from, to int64) []model.OpenWrtGap {
	out := make([]model.OpenWrtGap, 0, len(gaps)+2)
	out = append(out, gaps...)
	if coverageFrom == 0 && coveredUntil == 0 {
		out = append(out, model.OpenWrtGap{StartedAt: from, EndedAt: to})
		return out
	}
	if coverageFrom > 0 {
		out = append(out, model.OpenWrtGap{StartedAt: from, EndedAt: coverageFrom})
	}
	if coveredUntil > 0 && coveredUntil < to {
		out = append(out, model.OpenWrtGap{StartedAt: coveredUntil, EndedAt: to})
	}
	return out
}

func openWrtAlerts(dashboard *OpenWrtDashboard) []OpenWrtAlert {
	alerts := make([]OpenWrtAlert, 0, 4)
	if !dashboard.Complete {
		alerts = append(alerts, OpenWrtAlert{Key: "collect_failed", Level: "warning"})
		return alerts
	}
	if dashboard.System != nil {
		if dashboard.System.GetCpu() >= 90 {
			alerts = append(alerts, OpenWrtAlert{Key: "cpu_high", Level: "warning", Value: dashboard.System.GetCpu()})
		}
		if total := dashboard.System.GetMemTotal(); total > 0 {
			used := float64(dashboard.System.GetMemUsed()) / float64(total) * 100
			if used >= 90 {
				alerts = append(alerts, OpenWrtAlert{Key: "memory_high", Level: "warning", Value: used})
			}
		}
		for _, mount := range dashboard.System.GetMounts() {
			if mount.GetTotal() == 0 {
				continue
			}
			used := float64(mount.GetUsed()) / float64(mount.GetTotal()) * 100
			if used >= 90 {
				alerts = append(alerts, OpenWrtAlert{Key: "storage_high", Level: "warning", Target: mount.GetMount(), Value: used})
			}
		}
	}
	if !dashboard.Internet {
		alerts = append(alerts, OpenWrtAlert{Key: "wan_down", Level: "critical"})
	}
	for _, radio := range dashboard.Radios {
		if !radio.GetUp() {
			alerts = append(alerts, OpenWrtAlert{Key: "radio_down", Level: "warning", Target: radio.GetName()})
		}
	}
	return alerts
}

// Dashboard 返回节点的实时仪表盘数据。
func (s *OpenWrtStore) Dashboard(serverID uint64) *OpenWrtDashboard {
	return s.DashboardDay(serverID, time.Now())
}

func (s *OpenWrtStore) DashboardDay(serverID uint64, date time.Time) *OpenWrtDashboard {
	rt := s.runtime(serverID)
	rt.mu.Lock()
	defer rt.mu.Unlock()

	dashboard := &OpenWrtDashboard{
		ServerID:      serverID,
		Available:     rt.seen,
		Now:           time.Now().Unix(),
		Complete:      rt.complete,
		Error:         rt.err,
		At:            rt.at,
		Interfaces:    []*pb.OpenWrtInterface{},
		Radios:        []*pb.OpenWrtRadio{},
		Clients:       []OpenWrtClientView{},
		Samples:       append([]OpenWrtSample{}, rt.samples...),
		Timezone:      openWrtTimezone(),
		RetentionDays: openWrtRetentionDays(),
	}
	dashboard.CoverageFrom, dashboard.CoveredUntil = openWrtKnownUntil(serverID)
	if rt.seen && rt.at > 0 {
		dashboard.Live = time.Since(time.Unix(rt.at, 0)) <= openWrtLiveWindow
	}
	if net := rt.latest; net != nil {
		dashboard.System = net.GetSystem()
		dashboard.Interfaces = net.GetInterfaces()
		dashboard.Radios = net.GetRadios()
		dashboard.RxRate = net.GetRxRate()
		dashboard.TxRate = net.GetTxRate()
		dashboard.Gateway = net.GetGateway()
		dashboard.WanIP = net.GetWanIp()
		dashboard.Internet = net.GetInternet()

	}
	var profiles []model.OpenWrtClientProfile
	if DB != nil {
		if err := DB.Where("server_id = ?", serverID).Order("online DESC, last_seen DESC").Find(&profiles).Error; err != nil {
			log.Printf("NEZHA>> 读取 OpenWrt 设备档案失败: %v", err)
		}
	}

	overrides := openWrtAliasesForView(DB, serverID)
	for _, profile := range profiles {
		if profile.Online {
			dashboard.OnlineClients++
		} else {
			dashboard.OfflineClients++
		}
		dashboard.Clients = append(dashboard.Clients, profileToViewWithAliases(profile, overrides))
	}
	dashboard.Available = dashboard.Available || len(profiles) > 0 || dashboard.CoveredUntil > 0
	fillOpenWrtDay(serverID, date, dashboard.Clients)
	dashboard.Gaps = loadOpenWrtDashboardGaps(serverID, date)
	dashboard.Alerts = openWrtAlerts(dashboard)
	return dashboard
}

// Clients 返回带筛选的客户端列表。
func (s *OpenWrtStore) Clients(serverID uint64, query OpenWrtClientQuery) *OpenWrtClientList {
	list := &OpenWrtClientList{ServerID: serverID, Clients: []OpenWrtClientView{}, Timezone: openWrtTimezone()}
	if DB == nil {
		return list
	}
	var profiles []model.OpenWrtClientProfile
	if err := DB.Where("server_id = ?", serverID).Find(&profiles).Error; err != nil {
		log.Printf("NEZHA>> 读取 OpenWrt 设备档案失败: %v", err)
		return list
	}
	search := strings.ToLower(strings.TrimSpace(query.Search))
	filtered := make([]model.OpenWrtClientProfile, 0, len(profiles))
	for _, profile := range profiles {
		switch query.Online {
		case "online":
			if !profile.Online {
				continue
			}
		case "offline":
			if profile.Online {
				continue
			}
		}
		if query.Kind != "" && profile.Kind != query.Kind {
			continue
		}
		if query.Band != "" && profile.Band != query.Band {
			continue
		}
		if search != "" {
			haystack := strings.ToLower(profile.Mac + " " + profile.Name + " " + profile.IP + " " + profile.SSID + " " + profile.Port)
			if !strings.Contains(haystack, search) {
				continue
			}
		}
		filtered = append(filtered, profile)
	}
	views := make([]OpenWrtClientView, 0, len(filtered))
	overrides := openWrtAliasesForView(DB, serverID)
	for _, profile := range filtered {
		views = append(views, profileToViewWithAliases(profile, overrides))
	}
	fillOpenWrtDay(serverID, query.Date, views)
	sort.SliceStable(views, func(i, j int) bool {
		switch query.Sort {
		case "name":
			return views[i].Name < views[j].Name
		case "last_seen":
			return views[i].LastSeen > views[j].LastSeen
		case "online":
			if views[i].Online != views[j].Online {
				return views[i].Online
			}
			return views[i].OnlineSince > views[j].OnlineSince
		default: // traffic
			left, right := uint64(0), uint64(0)
			if views[i].RxRate != nil {
				left += *views[i].RxRate
			}
			if views[i].TxRate != nil {
				left += *views[i].TxRate
			}
			if views[j].RxRate != nil {
				right += *views[j].RxRate
			}
			if views[j].TxRate != nil {
				right += *views[j].TxRate
			}
			if left != right {
				return left > right
			}
			return views[i].Online && !views[j].Online
		}
	})
	list.Total = len(views)
	if query.Offset > 0 {
		if query.Offset >= len(views) {
			return list
		}
		views = views[query.Offset:]
	}
	if query.Limit > 0 && len(views) > query.Limit {
		views = views[:query.Limit]
	}
	list.Clients = views
	return list
}

// ClientTimeline 返回某台设备在若干自然日内的 24 小时在线时钟。
func (s *OpenWrtStore) ClientTimeline(serverID uint64, mac string, date time.Time, days int) *OpenWrtClientTimeline {
	mac = normalizeOpenWrtMac(mac)
	timeline := &OpenWrtClientTimeline{ServerID: serverID, Mac: mac, Timezone: openWrtTimezone(), RetentionDays: openWrtRetentionDays()}
	if DB == nil {
		return timeline
	}
	rt := s.runtime(serverID)
	rt.mu.Lock()
	for _, sample := range rt.samples {
		if pt, ok := sample.clients[mac]; ok && pt.At >= time.Now().Unix()-300 {
			timeline.Samples = append(timeline.Samples, pt)
		}
	}
	rt.mu.Unlock()
	if days <= 0 {
		days = 1
	}
	if days > timeline.RetentionDays {
		days = timeline.RetentionDays
	}
	var profile model.OpenWrtClientProfile
	if res := DB.Where("server_id = ? AND mac = ?", serverID, mac).Limit(1).Find(&profile); res.Error == nil && res.RowsAffected > 0 {
		view := profileToView(profile)
		timeline.Client = &view
	}
	coverageFrom, coveredUntil := openWrtKnownUntil(serverID)
	firstStart, _ := model.OpenWrtDayBounds(date, Loc)
	windowStart := firstStart.AddDate(0, 0, -(days - 1))
	windowEnd := firstStart.AddDate(0, 0, 1)

	var sessions []model.OpenWrtSession
	if err := DB.Where("server_id = ? AND mac = ? AND started_at < ? AND (ongoing = ? OR ended_at > ?)",
		serverID, mac, windowEnd.Unix(), true, windowStart.Unix()).Find(&sessions).Error; err != nil {
		log.Printf("NEZHA>> 读取 OpenWrt 会话失败: %v", err)
	}
	var gaps []model.OpenWrtGap
	if err := DB.Where("server_id = ? AND started_at < ? AND ended_at > ?", serverID, windowEnd.Unix(), windowStart.Unix()).
		Find(&gaps).Error; err != nil {
		log.Printf("NEZHA>> 读取 OpenWrt 缺失记录失败: %v", err)
	}
	// 进行中的会话只能证明到最近一次完整上报为止，其后的时间按未知处理。
	capOngoingOpenWrtSessions(sessions, coveredUntil, windowEnd.Unix())
	for offset := 0; offset < days; offset++ {
		start, end := model.OpenWrtDayBounds(windowStart.AddDate(0, 0, offset), Loc)
		to := min(end.Unix(), time.Now().Unix())
		daySegments := model.BuildOpenWrtTimeline(sessions, openWrtWindowGaps(gaps, coverageFrom, coveredUntil, start.Unix(), to), start.Unix(), to)
		timeline.Days = append(timeline.Days, OpenWrtDayTimeline{
			Date:     start.Format("2006-01-02"),
			DayStart: start.Unix(),
			DayEnd:   end.Unix(),
			Segments: daySegments,
			Summary:  model.SummarizeOpenWrtDay(start.Format("2006-01-02"), start.Unix(), to, daySegments),
		})
	}
	return timeline
}
