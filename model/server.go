package model

import (
	"errors"
	"log"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/goccy/go-json"
	"gorm.io/gorm"
)

var runtimeHolderInitMu sync.Mutex
var nextServerReportSequence atomic.Uint64

type Server struct {
	Common

	Name                   string `json:"name"`
	UUID                   string `json:"uuid,omitempty" gorm:"unique"`
	Note                   string `json:"note,omitempty"`           // 管理员可见备注
	PublicNote             string `json:"public_note,omitempty"`    // 公开备注
	DisplayIndex           int    `json:"display_index"`            // 展示排序，越大越靠前
	HideForGuest           bool   `json:"hide_for_guest,omitempty"` // 对游客隐藏
	EnableDDNS             bool   `json:"enable_ddns,omitempty"`    // 启用DDNS
	DDNSProfilesRaw        string `gorm:"default:'[]';column:ddns_profiles_raw" json:"-"`
	OverrideDDNSDomainsRaw string `gorm:"default:'{}';column:override_ddns_domains_raw" json:"-"`

	DDNSProfiles        []uint64            `gorm:"-" json:"ddns_profiles,omitempty" validate:"optional"` // DDNS配置
	OverrideDDNSDomains map[uint64][]string `gorm:"-" json:"override_ddns_domains,omitempty" validate:"optional"`

	Host       *Host      `gorm:"-" json:"host,omitempty"`
	State      *HostState `gorm:"-" json:"state,omitempty"`
	GeoIP      *GeoIP     `gorm:"-" json:"geoip,omitempty"`
	LastActive time.Time  `gorm:"-" json:"last_active,omitempty"`
	// Online 由服务端根据 agent 会话判定，前端不再自行计算。
	Online bool `gorm:"-" json:"online"`

	runtime atomic.Pointer[serverRuntimeHolder]

	PrevTransferInSnapshot  uint64 `gorm:"-" json:"-"` // 上次数据点时的入站使用量
	PrevTransferOutSnapshot uint64 `gorm:"-" json:"-"` // 上次数据点时的出站使用量
}

type serverRuntimeHolder struct {
	mu                  sync.Mutex
	canonical           *Server
	stream              any
	generation          uint64
	state               *HostState
	host                *Host
	lastActive          time.Time
	reportSequence      uint64
	prevIn              uint64
	prevOut             uint64
	transferInitialized bool
}

func newServerRuntimeHolder(s *Server) *serverRuntimeHolder {
	return &serverRuntimeHolder{
		canonical:           s,
		state:               cloneHostState(s.State),
		host:                cloneHost(s.Host),
		lastActive:          s.LastActive,
		prevIn:              s.PrevTransferInSnapshot,
		prevOut:             s.PrevTransferOutSnapshot,
		transferInitialized: !s.LastActive.IsZero() || s.PrevTransferInSnapshot != 0 || s.PrevTransferOutSnapshot != 0,
	}
}

type StateStreamLease struct {
	holder     *serverRuntimeHolder
	generation uint64
}

func (lease StateStreamLease) Generation() uint64 {
	return lease.generation
}

type RuntimeHandle struct {
	holder *serverRuntimeHolder
}

type HostReportResult struct {
	ServerID uint64
	UUID     string
	Applied  bool
	Initial  bool
	Equal    bool
	Stale    bool
	Restart  bool
	Transfer Transfer
}

func (s *Server) RuntimeHandle() RuntimeHandle {
	runtimeHolderInitMu.Lock()
	holder := s.runtime.Load()
	if holder == nil {
		holder = newServerRuntimeHolder(s)
		s.runtime.Store(holder)
	}
	runtimeHolderInitMu.Unlock()
	return RuntimeHandle{holder: holder}
}

func (handle RuntimeHandle) ApplyHostReport(host *Host, createdAt time.Time, persist func(Transfer) error) (HostReportResult, error) {
	return handle.applyHostReport(nil, host, createdAt, persist)
}

// Agent host reports must use the same ownership generation as state reports.
// Checking only the gateway map before entering this method races with reconnect.
func (lease StateStreamLease) ApplyHostReport(host *Host, createdAt time.Time, persist func(Transfer) error) (HostReportResult, error) {
	return (RuntimeHandle{holder: lease.holder}).applyHostReport(&lease, host, createdAt, persist)
}

func (handle RuntimeHandle) applyHostReport(lease *StateStreamLease, host *Host, createdAt time.Time, persist func(Transfer) error) (HostReportResult, error) {
	if handle.holder == nil || host == nil {
		return HostReportResult{}, errors.New("invalid runtime handle")
	}
	holder := handle.holder
	holder.mu.Lock()
	defer holder.mu.Unlock()
	if lease != nil && (holder.generation != lease.generation || holder.stream == nil) {
		return HostReportResult{}, errors.New("agent host report from replaced session")
	}
	canonical := holder.canonical
	if canonical == nil {
		return HostReportResult{}, errors.New("runtime handle has no canonical server")
	}
	result := HostReportResult{ServerID: canonical.ID, UUID: canonical.UUID}
	if holder.host == nil {
		holder.host = cloneHost(host)
		canonical.Host = cloneHost(host)
		result.Applied = true
		result.Initial = true
		return result, nil
	}
	if host.BootTime < holder.host.BootTime {
		result.Stale = true
		return result, nil
	}
	if host.BootTime == holder.host.BootTime {
		holder.host = cloneHost(host)
		canonical.Host = cloneHost(host)
		result.Applied = true
		result.Equal = true
		return result, nil
	}
	result.Restart = true
	if holder.state != nil {
		result.Transfer = Transfer{Common: Common{CreatedAt: createdAt}, ServerID: canonical.ID, In: holder.state.NetInTransfer - min(holder.state.NetInTransfer, holder.prevIn), Out: holder.state.NetOutTransfer - min(holder.state.NetOutTransfer, holder.prevOut)}
	}
	if persist != nil {
		if err := persist(result.Transfer); err != nil {
			return HostReportResult{}, err
		}
	}
	holder.host = cloneHost(host)
	holder.state = &HostState{}
	holder.lastActive = time.Time{}
	holder.prevIn, holder.prevOut = 0, 0
	holder.transferInitialized = false
	canonical.Host = cloneHost(host)
	canonical.State = &HostState{}
	canonical.LastActive = time.Time{}
	canonical.PrevTransferInSnapshot = 0
	canonical.PrevTransferOutSnapshot = 0
	result.Applied = true
	return result, nil
}

func (lease StateStreamLease) UpdateState(state *HostState, lastActive time.Time) bool {
	return lease.UpdateStateWithSideEffect(state, lastActive, nil)
}

func (lease StateStreamLease) UpdateStateWithSideEffect(state *HostState, lastActive time.Time, sideEffect func() error) bool {
	return lease.updateState(nil, state, lastActive, sideEffect)
}

func (lease StateStreamLease) updateState(receiver *Server, state *HostState, lastActive time.Time, sideEffect func() error) bool {
	if lease.holder == nil {
		return false
	}
	lease.holder.mu.Lock()
	defer lease.holder.mu.Unlock()
	if lease.holder.generation != lease.generation || lease.holder.stream == nil || lease.holder.canonical == nil || (receiver != nil && lease.holder.canonical != receiver) {
		return false
	}
	canonical := lease.holder.canonical
	canonical.State = cloneHostState(state)
	canonical.LastActive = lastActive
	lease.holder.state = cloneHostState(state)
	lease.holder.lastActive = lastActive
	if !lease.holder.transferInitialized {
		lease.holder.prevIn = state.NetInTransfer
		lease.holder.prevOut = state.NetOutTransfer
		lease.holder.transferInitialized = true
	}
	canonical.PrevTransferInSnapshot = lease.holder.prevIn
	canonical.PrevTransferOutSnapshot = lease.holder.prevOut
	if sideEffect != nil {
		if err := sideEffect(); err != nil {
			return false
		}
	}
	lease.holder.reportSequence = nextServerReportSequence.Add(1)
	return true
}

func (lease StateStreamLease) Clear() bool {
	return lease.clear(nil, nil)
}

// ClearWithSideEffect serializes disconnect persistence with replacement streams.
// The callback must not acquire the runtime holder again.
func (lease StateStreamLease) ClearWithSideEffect(sideEffect func()) bool {
	return lease.clear(nil, sideEffect)
}

func (lease StateStreamLease) clear(receiver *Server, sideEffect func()) bool {
	if lease.holder == nil {
		return false
	}
	lease.holder.mu.Lock()
	defer lease.holder.mu.Unlock()
	if lease.holder.generation != lease.generation || lease.holder.stream == nil || lease.holder.canonical == nil || (receiver != nil && lease.holder.canonical != receiver) {
		return false
	}
	lease.holder.stream = nil
	lease.holder.lastActive = time.Time{}
	lease.holder.canonical.LastActive = time.Time{}
	if sideEffect != nil {
		sideEffect()
	}
	return true
}

// AttachStateStream returns the ownership generation used to serialize state
// writes with reconnect and disconnect cleanup.
func (s *Server) AttachStateStream(stream any) StateStreamLease {
	if stream == nil {
		return StateStreamLease{}
	}
	runtimeHolderInitMu.Lock()
	defer runtimeHolderInitMu.Unlock()
	holder := s.runtime.Load()
	if holder == nil {
		candidate := newServerRuntimeHolder(s)
		if s.runtime.CompareAndSwap(nil, candidate) {
			holder = candidate
		} else {
			holder = s.runtime.Load()
		}
	}
	holder.mu.Lock()
	defer holder.mu.Unlock()
	holder.generation++
	holder.stream = stream
	return StateStreamLease{holder: holder, generation: holder.generation}
}

func (s *Server) UpdateStateIfCurrent(lease StateStreamLease, state *HostState, lastActive time.Time) bool {
	return s.UpdateStateIfCurrentWithSideEffect(lease, state, lastActive, nil)
}

func (s *Server) UpdateStateIfCurrentWithSideEffect(lease StateStreamLease, state *HostState, lastActive time.Time, sideEffect func() error) bool {
	return lease.updateState(s, state, lastActive, sideEffect)
}

func (s *Server) ClearStateStreamIfCurrent(lease StateStreamLease) bool {
	return lease.clear(s, nil)
}

// RuntimeSnapshot is a deep copy of the mutable runtime state.
type RuntimeSnapshot struct {
	State                   *HostState
	Host                    *Host
	LastActive              time.Time
	Online                  bool
	ReportSequence          uint64
	PrevTransferInSnapshot  uint64
	PrevTransferOutSnapshot uint64
}

// IsOnline reports whether an agent session currently owns this server's state
// stream. It is the single source of truth for the online/offline status: the
// session is attached when the agent connects and cleared when it disconnects
// (including the read-deadline timeout), so the status never depends on
// comparing timestamps against a viewer's clock.
func (s *Server) IsOnline() bool {
	runtimeHolderInitMu.Lock()
	holder := s.runtime.Load()
	runtimeHolderInitMu.Unlock()
	if holder == nil {
		return false
	}
	holder.mu.Lock()
	defer holder.mu.Unlock()
	return holder.stream != nil
}

// lockRuntimeForSnapshot returns the initialized holder with holder.mu held.
func (s *Server) lockRuntimeForSnapshot() *serverRuntimeHolder {
	runtimeHolderInitMu.Lock()
	holder := s.runtime.Load()
	if holder == nil {
		candidate := newServerRuntimeHolder(s)
		if s.runtime.CompareAndSwap(nil, candidate) {
			holder = candidate
		} else {
			holder = s.runtime.Load()
		}
	}
	runtimeHolderInitMu.Unlock()
	holder.mu.Lock()
	if holder.canonical == s {
		if holder.state == nil {
			holder.state = cloneHostState(s.State)
		}
		if holder.host == nil {
			holder.host = cloneHost(s.Host)
		}
	}
	return holder
}

func (s *Server) RuntimeSnapshot() RuntimeSnapshot {
	holder := s.lockRuntimeForSnapshot()
	defer holder.mu.Unlock()
	return RuntimeSnapshot{State: cloneHostState(holder.state), Host: cloneHost(holder.host), LastActive: holder.lastActive, Online: holder.stream != nil, ReportSequence: holder.reportSequence, PrevTransferInSnapshot: holder.prevIn, PrevTransferOutSnapshot: holder.prevOut}
}

func (s *Server) SetTransferSnapshots(inbound, outbound uint64) bool {
	runtimeHolderInitMu.Lock()
	holder := s.runtime.Load()
	if holder == nil {
		holder = &serverRuntimeHolder{canonical: s, state: cloneHostState(s.State), lastActive: s.LastActive}
		s.runtime.Store(holder)
	}
	runtimeHolderInitMu.Unlock()
	holder.mu.Lock()
	if holder.canonical != s {
		holder.mu.Unlock()
		return false
	}
	holder.prevIn = inbound
	holder.prevOut = outbound
	holder.transferInitialized = true
	if holder.canonical != nil {
		holder.canonical.PrevTransferInSnapshot = inbound
		holder.canonical.PrevTransferOutSnapshot = outbound
	}
	holder.mu.Unlock()
	return true
}

func (s *Server) TransferSnapshotDelta() (inbound, outbound, snapshotIn, snapshotOut uint64) {
	// Only copy the counters. A full runtime snapshot clones the host, GPUs
	// and temperature samples for every server in the overview.
	holder := s.lockRuntimeForSnapshot()
	defer holder.mu.Unlock()
	if holder.state != nil {
		inbound, outbound = holder.state.NetInTransfer, holder.state.NetOutTransfer
	}
	return inbound, outbound, holder.prevIn, holder.prevOut
}

func (s *Server) TransferDeltaAndAdvance() (inbound, outbound uint64, deltaIn, deltaOut uint64) {
	runtimeHolderInitMu.Lock()
	holder := s.runtime.Load()
	if holder == nil {
		holder = newServerRuntimeHolder(s)
		s.runtime.Store(holder)
	}
	runtimeHolderInitMu.Unlock()
	holder.mu.Lock()
	defer holder.mu.Unlock()
	if holder.canonical != s || holder.state == nil {
		return 0, 0, 0, 0
	}
	inbound, outbound = holder.state.NetInTransfer, holder.state.NetOutTransfer
	// Polling an empty runtime before the first report must not consume baseline initialization.
	if !holder.transferInitialized && holder.lastActive.IsZero() && inbound == 0 && outbound == 0 {
		return
	}
	deltaIn = inbound - min(inbound, holder.prevIn)
	deltaOut = outbound - min(outbound, holder.prevOut)
	holder.prevIn, holder.prevOut = inbound, outbound
	holder.transferInitialized = true
	if holder.canonical != nil {
		holder.canonical.PrevTransferInSnapshot = inbound
		holder.canonical.PrevTransferOutSnapshot = outbound
	}
	return
}

func cloneHostState(state *HostState) *HostState {
	if state == nil {
		return nil
	}
	clone := *state
	clone.GPU = slices.Clone(state.GPU)
	clone.GPUs = slices.Clone(state.GPUs)
	clone.Temperatures = slices.Clone(state.Temperatures)
	return &clone
}

func cloneHost(host *Host) *Host {
	if host == nil {
		return nil
	}
	clone := *host
	clone.CPU = slices.Clone(host.CPU)
	clone.GPU = slices.Clone(host.GPU)
	return &clone
}

func (s *Server) SetHost(host *Host) bool {
	runtimeHolderInitMu.Lock()
	holder := s.runtime.Load()
	if holder == nil {
		holder = &serverRuntimeHolder{canonical: s, state: cloneHostState(s.State), lastActive: s.LastActive}
		s.runtime.Store(holder)
	}
	runtimeHolderInitMu.Unlock()
	holder.mu.Lock()
	if holder.canonical != s {
		holder.mu.Unlock()
		return false
	}
	holder.host = cloneHost(host)
	if holder.canonical != nil {
		holder.canonical.Host = cloneHost(host)
	}
	holder.mu.Unlock()
	return true
}

func InitServer(s *Server) {
	s.Host = &Host{}
	s.State = &HostState{}
	s.GeoIP = &GeoIP{}
	s.runtime.Store(&serverRuntimeHolder{canonical: s, state: cloneHostState(s.State), host: cloneHost(s.Host)})
}

func (s *Server) CopyFromRunningServer(old *Server) {
	runtimeHolderInitMu.Lock()
	defer runtimeHolderInitMu.Unlock()
	s.GeoIP = old.GeoIP
	holder := old.runtime.Load()
	if holder == nil {
		holder = newServerRuntimeHolder(old)
		old.runtime.CompareAndSwap(nil, holder)
		holder = old.runtime.Load()
	}
	holder.mu.Lock()
	holder.canonical = s
	s.runtime.Store(holder)
	s.State = cloneHostState(holder.state)
	s.Host = cloneHost(holder.host)
	s.LastActive = holder.lastActive
	s.PrevTransferInSnapshot = holder.prevIn
	s.PrevTransferOutSnapshot = holder.prevOut
	holder.mu.Unlock()
}

func (s *Server) AfterFind(tx *gorm.DB) error {
	if s.DDNSProfilesRaw != "" {
		if err := json.Unmarshal([]byte(s.DDNSProfilesRaw), &s.DDNSProfiles); err != nil {
			log.Println("NEZHA>> Server.AfterFind:", err)
			return nil
		}
	}
	if s.OverrideDDNSDomainsRaw != "" {
		if err := json.Unmarshal([]byte(s.OverrideDDNSDomainsRaw), &s.OverrideDDNSDomains); err != nil {
			log.Println("NEZHA>> Server.AfterFind:", err)
			return nil
		}
	}
	return nil
}

type serverJSON Server

func (s *Server) MarshalJSON() ([]byte, error) {
	// Detached copies returned by RuntimeCopy already carry a point-in-time
	// snapshot, including Online. Taking a snapshot here would lazily create an
	// empty runtime holder for the copy (stream == nil) and overwrite Online
	// with false, so every server serialized from a copy would show as offline.
	if s.runtime.Load() == nil {
		return json.Marshal((*serverJSON)(s))
	}
	return json.Marshal((*serverJSON)(s.RuntimeCopy(s.RuntimeSnapshot())))
}

func (s *Server) RuntimeCopy(runtime RuntimeSnapshot) *Server {
	return &Server{
		Common: Common{
			ID:        s.ID,
			CreatedAt: s.CreatedAt,
			UpdatedAt: s.UpdatedAt,
			UserID:    s.GetUserID(),
		},
		Name:                    s.Name,
		UUID:                    s.UUID,
		Note:                    s.Note,
		PublicNote:              s.PublicNote,
		DisplayIndex:            s.DisplayIndex,
		HideForGuest:            s.HideForGuest,
		EnableDDNS:              s.EnableDDNS,
		DDNSProfilesRaw:         s.DDNSProfilesRaw,
		OverrideDDNSDomainsRaw:  s.OverrideDDNSDomainsRaw,
		DDNSProfiles:            slices.Clone(s.DDNSProfiles),
		OverrideDDNSDomains:     s.OverrideDDNSDomains,
		Host:                    runtime.Host,
		State:                   runtime.State,
		GeoIP:                   s.GeoIP,
		LastActive:              runtime.LastActive,
		Online:                  runtime.Online,
		PrevTransferInSnapshot:  runtime.PrevTransferInSnapshot,
		PrevTransferOutSnapshot: runtime.PrevTransferOutSnapshot,
	}
}

func (s *Server) SplitList(x []*Server) ([]*Server, []*Server) {
	pri := func(s *Server) bool {
		return s.DisplayIndex == 0
	}

	i := slices.IndexFunc(x, pri)
	if i == -1 {
		return nil, x
	}

	return x[:i], x[i:]
}
