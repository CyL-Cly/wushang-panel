package controller

import (
	"errors"
	"log"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/CyL-Cly/wushang-panel/model"
	pb "github.com/CyL-Cly/wushang-panel/protocol"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
	"google.golang.org/protobuf/proto"
)

const (
	agentLegacySubprotocol = "wushang-v2"
	agentUpgradeGrace      = 3 * time.Minute
	agentUpgradeRetry      = 65 * time.Second // clients have a device-wide 60-second cooldown
	maxAgentUpgrades       = 64
	upgradeFrameLimit      = 64 << 10
	agentUpdateCapability  = "update-check-v1"
)

// Consecutive failed upgrade-cycle reasons reported in AgentUpgradeDiag.
const (
	upgradeReasonGraceExpired   = "grace_expired_noncompliant"
	upgradeReasonDisconnected   = "disconnected_before_upgrade"
	upgradeReasonManualRequired = "manual_update_required"

	upgradeLogBurstCycles = 3
	upgradeLogEveryCycles = 5
	upgradeLogBackoffBase = 5 * time.Minute
	upgradeLogMaxBackoff  = 30 * time.Minute

	upgradeCooldownBase = 30 * time.Second
	upgradeCooldownMax  = 5 * time.Minute
)

var agentUpgradeAttempts = attemptWindow{limit: 1, window: time.Minute}

// AgentUpgradeDiag is a point-in-time snapshot of a device's isolated
// security-upgrade loop, safe to serialize from health/status endpoints.
type AgentUpgradeDiag struct {
	ServerID      uint64    `json:"server_id"`
	Attempts      int       `json:"attempts"`
	LastCheckAt   time.Time `json:"last_check_at"`
	LastAckAt     time.Time `json:"last_ack_at"`
	LastExpiredAt time.Time `json:"last_expired_at"`
	LastReason    string    `json:"last_reason"`
	NextLogAfter  time.Time `json:"next_log_after"`
	CooldownUntil time.Time `json:"cooldown_until"`
	InProgress    bool      `json:"in_progress"`
	LastStatus    string    `json:"last_status,omitempty"`
	TargetVersion string    `json:"target_version,omitempty"`
}

type agentUpgradeCycleToken struct {
	id       uint64
	resolved bool
	finished bool
}

type agentUpgradeDeviceState struct {
	diag       AgentUpgradeDiag
	tokens     map[*agentUpgradeCycleToken]struct{}
	logBackoff time.Duration
	suppressed int
}

// Tracks failed isolated upgrade cycles without ever granting privileges.
// Lock order: gateway.Mutex -> upgradeDiags.mu (never the reverse).
type agentUpgradeDiagTracker struct {
	mu     sync.Mutex
	states map[uint64]*agentUpgradeDeviceState
}

var upgradeDiags = &agentUpgradeDiagTracker{states: make(map[uint64]*agentUpgradeDeviceState)}

// GetUpgradeDiagnostics returns an independent snapshot of per-device upgrade
// loop diagnostics for operators and health endpoints. Keys are ServerIDs.
func GetUpgradeDiagnostics() map[uint64]AgentUpgradeDiag {
	return upgradeDiags.snapshot()
}

func (t *agentUpgradeDiagTracker) getOrCreateLocked(id uint64) *agentUpgradeDeviceState {
	st := t.states[id]
	if st == nil {
		st = &agentUpgradeDeviceState{
			diag:       AgentUpgradeDiag{ServerID: id},
			tokens:     make(map[*agentUpgradeCycleToken]struct{}),
			logBackoff: upgradeLogBackoffBase,
		}
		t.states[id] = st
	}
	return st
}

func (t *agentUpgradeDiagTracker) begin(id uint64) *agentUpgradeCycleToken {
	t.mu.Lock()
	defer t.mu.Unlock()
	st := t.getOrCreateLocked(id)
	cycle := &agentUpgradeCycleToken{id: id}
	st.tokens[cycle] = struct{}{}
	st.diag.InProgress = true
	return cycle
}

// allowLogLocked implements burst-then-backoff logging: the first
// upgradeLogBurstCycles cycles always log, afterwards at most every
// upgradeLogEveryCycles cycles or once NextLogAfter has elapsed. Counters and
// timestamps are updated by callers regardless of whether logs are emitted.
func (t *agentUpgradeDiagTracker) allowLogLocked(st *agentUpgradeDeviceState, cycleNum int, now time.Time) bool {
	if cycleNum <= upgradeLogBurstCycles ||
		cycleNum%upgradeLogEveryCycles == 0 ||
		!now.Before(st.diag.NextLogAfter) {
		st.diag.NextLogAfter = now.Add(st.logBackoff)
		st.logBackoff = min(st.logBackoff*2, upgradeLogMaxBackoff)
		return true
	}
	st.suppressed++
	return false
}

func (t *agentUpgradeDiagTracker) recordCheck(id uint64, now time.Time, emit func()) {
	t.mu.Lock()
	defer t.mu.Unlock()
	st := t.states[id]
	if st == nil {
		return
	}
	st.diag.LastCheckAt = now
	if t.allowLogLocked(st, st.diag.Attempts+1, now) && emit != nil {
		emit()
	}
}

func (t *agentUpgradeDiagTracker) recordResult(id uint64, now time.Time, status, target string, ack bool, emit func()) {
	t.mu.Lock()
	defer t.mu.Unlock()
	st := t.states[id]
	if st == nil {
		return
	}
	st.diag.LastStatus = status
	if target != "" {
		st.diag.TargetVersion = target
	}
	if ack {
		st.diag.LastAckAt = now
	}
	if t.allowLogLocked(st, st.diag.Attempts+1, now) && emit != nil {
		emit()
	}
}

func upgradeCooldownFor(attempts int) time.Duration {
	if attempts < 1 {
		return 0
	}
	d := upgradeCooldownBase
	for i := 1; i < attempts && d < upgradeCooldownMax; i++ {
		d *= 2
	}
	return min(d, upgradeCooldownMax)
}

func (t *agentUpgradeDiagTracker) recordFailureLocked(st *agentUpgradeDeviceState, reason string, now time.Time, format string, args ...any) {
	st.diag.Attempts++
	st.diag.LastReason = reason
	st.diag.CooldownUntil = now.Add(upgradeCooldownFor(st.diag.Attempts))
	if !t.allowLogLocked(st, st.diag.Attempts, now) {
		return
	}
	if format != "" {
		log.Printf(format, args...)
	}
	if st.suppressed > 0 {
		log.Printf("Agent %d security upgrade suppressed %d repetitive logs (consecutive attempts=%d, last_reason=%s, last_status=%q, target=%s, next_log_after=%s)",
			st.diag.ServerID, st.suppressed, st.diag.Attempts, st.diag.LastReason, st.diag.LastStatus, st.diag.TargetVersion, st.diag.NextLogAfter.Format(time.RFC3339))
		st.suppressed = 0
	}
}

func (t *agentUpgradeDiagTracker) expireGrace(cycle *agentUpgradeCycleToken, now time.Time) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if cycle.finished || cycle.resolved {
		return
	}
	st := t.states[cycle.id]
	if st == nil {
		return
	}
	cycle.finished = true
	st.diag.LastExpiredAt = now
	attempts := st.diag.Attempts + 1
	t.recordFailureLocked(st, upgradeReasonGraceExpired, now,
		"Agent %d security upgrade grace expired (attempts=%d reason=%s last_status=%q target=%s)",
		cycle.id, attempts, upgradeReasonGraceExpired, st.diag.LastStatus, st.diag.TargetVersion)
}

func (t *agentUpgradeDiagTracker) failManual(cycle *agentUpgradeCycleToken, now time.Time) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if cycle.finished || cycle.resolved {
		return
	}
	st := t.states[cycle.id]
	if st == nil {
		return
	}
	cycle.finished = true
	attempts := st.diag.Attempts + 1
	t.recordFailureLocked(st, upgradeReasonManualRequired, now,
		"Agent %d cannot receive update checks; manual security update required (attempts=%d)",
		cycle.id, attempts)
}

func (t *agentUpgradeDiagTracker) finishSession(cycle *agentUpgradeCycleToken, now time.Time) {
	t.mu.Lock()
	defer t.mu.Unlock()
	st := t.states[cycle.id]
	if st != nil {
		delete(st.tokens, cycle)
		st.diag.InProgress = len(st.tokens) > 0
	}
	if cycle.finished || cycle.resolved {
		return
	}
	cycle.finished = true
	if st == nil {
		return
	}
	t.recordFailureLocked(st, upgradeReasonDisconnected, now,
		"Agent %d security upgrade disconnected before compliant reconnect (attempts=%d reason=%s last_status=%q)",
		cycle.id, st.diag.Attempts+1, upgradeReasonDisconnected, st.diag.LastStatus)
}

func (t *agentUpgradeDiagTracker) cooldownRemaining(id uint64, now time.Time) time.Duration {
	t.mu.Lock()
	defer t.mu.Unlock()
	st := t.states[id]
	if st == nil {
		return 0
	}
	return max(0, st.diag.CooldownUntil.Sub(now))
}

func (t *agentUpgradeDiagTracker) snapshot() map[uint64]AgentUpgradeDiag {
	t.mu.Lock()
	defer t.mu.Unlock()
	out := make(map[uint64]AgentUpgradeDiag, len(t.states))
	for id, st := range t.states {
		d := st.diag
		d.ServerID = id
		d.InProgress = len(st.tokens) > 0
		out[id] = d
	}
	return out
}

func (t *agentUpgradeDiagTracker) clear(id uint64) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if st := t.states[id]; st != nil {
		for cycle := range st.tokens {
			cycle.resolved = true
		}
	}
	delete(t.states, id)
}

func (t *agentUpgradeDiagTracker) clearAll() {
	t.mu.Lock()
	defer t.mu.Unlock()
	for _, st := range t.states {
		for cycle := range st.tokens {
			cycle.resolved = true
		}
	}
	t.states = make(map[uint64]*agentUpgradeDeviceState)
}

// clearAgentUpgradeDiagnostics resets loop diagnostics and admission cooldown
// after a compliant v3 reconnect or when a device is deleted.
func clearAgentUpgradeDiagnostics(id uint64) {
	upgradeDiags.clear(id)
	agentUpgradeAttempts.reset(strconv.FormatUint(id, 10))
}

// Deliberately separate from deviceSession: no server state stream, snapshot
// tables, subscriptions, pending management operations or probe leases.
type agentUpgradeSession struct {
	conn *websocket.Conn // protected by gateway.Mutex
}

// Only the known legacy protocol and a well-formed below-floor current
// protocol can use the update-only path. Never negotiate an unknown protocol.
func agentUpgradeProtocol(r *http.Request) (uint32, string, string, bool) {
	protocols := websocket.Subprotocols(r)
	if len(protocols) != 1 {
		return 0, "", "", false
	}
	values := r.Header.Values(agentReleaseHeader)
	if len(values) == 0 && protocols[0] == agentLegacySubprotocol {
		return 2, agentLegacySubprotocol, "", true
	}
	if len(values) != 1 || len(values[0]) > 64 {
		return 0, "", "", false
	}
	parts := strings.Split(values[0], "/")
	if len(parts) != 3 || minimumAgentRelease[parts[1]] == "" {
		return 0, "", "", false
	}
	if _, ok := parseAgentRelease(parts[2]); !ok {
		return 0, "", "", false
	}
	if protocols[0] == agentLegacySubprotocol && parts[0] == "2" {
		return 2, agentLegacySubprotocol, parts[1], true
	}
	if protocols[0] == agentSecuritySubprotocol && parts[0] == strconv.Itoa(agentSecurityProtocol) && !agentReleaseAllowed(parts[1], parts[2]) {
		return agentSecurityProtocol, agentSecuritySubprotocol, parts[1], true
	}
	return 0, "", "", false
}

func connectAgentUpgrade(c *gin.Context, device model.Device, keyDigest string) {
	id := device.ServerID
	version, subprotocol, platform, eligible := agentUpgradeProtocol(c.Request)
	gateway.Lock()
	// An old connection can neither displace a healthy peer nor set its
	// update flag after that peer has passed the current security handshake.
	if gateway.nodes[id] != nil {
		gateway.Unlock()
		requireAgentUpgrade(c)
		return
	}
	node, device, err := recheckAgentDevice(id, keyDigest)
	if err != nil {
		gateway.Unlock()
		c.AbortWithStatus(http.StatusInternalServerError)
		return
	}
	if node == nil {
		gateway.Unlock()
		c.AbortWithStatus(http.StatusUnauthorized)
		return
	}
	if !device.SecurityUpdateRequired {
		if err := singleton.DB.Model(&device).Update("security_update_required", true).Error; err != nil {
			gateway.Unlock()
			log.Printf("Could not record security update requirement for node %d", id)
			c.AbortWithStatus(http.StatusInternalServerError)
			return
		}
	}
	if !eligible {
		gateway.Unlock()
		requireAgentUpgrade(c)
		return
	}
	now := time.Now()
	cooldown := upgradeDiags.cooldownRemaining(id, now)
	if gateway.upgrades[id] != nil || len(gateway.upgrades) >= maxAgentUpgrades || cooldown > 0 ||
		!agentUpgradeAttempts.take(strconv.FormatUint(id, 10), now) {
		gateway.Unlock()
		retryAfter := 60
		if cooldown > 0 {
			retryAfter = max(1, int((cooldown+time.Second-1)/time.Second))
		}
		c.Header("Retry-After", strconv.Itoa(retryAfter))
		c.AbortWithStatus(http.StatusTooManyRequests)
		return
	}
	slot := &agentUpgradeSession{}
	gateway.upgrades[id] = slot
	gateway.Unlock()
	defer func() {
		gateway.Lock()
		defer gateway.Unlock()
		if gateway.upgrades[id] == slot {
			gateway.closeUpgradeLocked(id)
		}
	}()
	up := websocket.Upgrader{Subprotocols: []string{subprotocol}, CheckOrigin: func(r *http.Request) bool {
		return r.Header.Get("Origin") == "" || checkSameOrigin(r)
	}}
	conn, err := up.Upgrade(c.Writer, c.Request, nil)
	if err != nil {
		return
	}
	defer conn.Close()
	gateway.Lock()
	if gateway.upgrades[id] != slot || gateway.nodes[id] != nil {
		gateway.Unlock()
		return
	}
	slot.conn = conn
	gateway.Unlock()
	serveAgentUpgrade(conn, id, version, platform, agentUpgradeGrace, agentUpgradeRetry)
}

func serveAgentUpgrade(conn *websocket.Conn, id uint64, version uint32, platform string, grace, retry time.Duration) {
	deadline := time.Now().Add(grace)
	conn.SetReadLimit(8192)
	conn.SetReadDeadline(time.Now().Add(min(10*time.Second, grace)))
	kind, wire, err := conn.ReadMessage()
	first := new(pb.Frame)
	if err != nil || kind != websocket.BinaryMessage || proto.Unmarshal(wire, first) != nil ||
		!validAgentHelloVersion(first.GetHello(), version, platform) {
		return
	}
	hello := first.GetHello()
	cycle := upgradeDiags.begin(id)
	defer func() { upgradeDiags.finishSession(cycle, time.Now()) }()
	if !slices.Contains(hello.Capabilities, agentUpdateCapability) {
		upgradeDiags.failManual(cycle, time.Now())
		_ = conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(
			websocket.ClosePolicyViolation, "security update requires manual installation"), time.Now().Add(time.Second))
		return
	}
	conn.SetReadLimit(upgradeFrameLimit)
	conn.SetReadDeadline(deadline) // absolute: heartbeat never extends grace
	send := func(f *pb.Frame) error {
		if !time.Now().Before(deadline) {
			return errors.New("security upgrade grace expired")
		}
		wire, err := proto.Marshal(f)
		if err != nil {
			return err
		}
		conn.SetWriteDeadline(minTime(time.Now().Add(4*time.Second), deadline))
		return conn.WriteMessage(websocket.BinaryMessage, wire)
	}
	// Old clients need a Welcome before processing UpdateCheck. No compression
	// capability, subscription, management command or configuration is sent.
	if send(&pb.Frame{Body: &pb.Frame_Welcome{Welcome: &pb.Welcome{Version: version, Session: token()[:32]}}}) != nil {
		return
	}
	var checkID string
	sendCheck := func() error {
		checkID = token()[:32]
		err := send(&pb.Frame{Body: &pb.Frame_UpdateCheck{UpdateCheck: &pb.UpdateCheck{Id: checkID}}})
		if err == nil {
			upgradeDiags.recordCheck(id, time.Now(), func() {
				log.Printf("Agent %d sent security update check via isolated protocol %d", id, version)
			})
		}
		return err
	}
	if sendCheck() != nil {
		return
	}
	nextRetry := time.Now().Add(retry)
	retryable := true
	budget := newAgentFrameBudget()
	defer func() {
		now := time.Now()
		if !now.Before(deadline) {
			upgradeDiags.expireGrace(cycle, now)
			_ = conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(
				websocket.ClosePolicyViolation, "security update grace expired"), time.Now().Add(time.Second))
		}
	}()
	for time.Now().Before(deadline) {
		kind, wire, err = conn.ReadMessage()
		if err != nil || kind != websocket.BinaryMessage {
			return
		}
		frame, err := decodeBudgetedFrame(wire, false, budget)
		if err != nil {
			return
		}
		switch payload := frame.Body.(type) {
		case *pb.Frame_Heartbeat:
			if send(frame) != nil {
				return
			}
		case *pb.Frame_UpdateCheckResult:
			res := payload.UpdateCheckResult
			if res == nil || res.Id != checkID {
				continue
			}
			switch res.Status {
			case "requested":
				if agentReleaseAllowed(hello.Platform, res.Latest) {
					retryable = false
					upgradeDiags.recordResult(id, time.Now(), res.Status, res.Latest, true, func() {
						log.Printf("Agent %d acknowledged security update; waiting for a compliant reconnect", id)
					})
				} else {
					upgradeDiags.recordResult(id, time.Now(), res.Status, res.Latest, false, nil)
				}
			case "disabled", "manual", "current":
				upgradeDiags.recordResult(id, time.Now(), res.Status, res.Latest, false, func() {
					log.Printf("Agent %d security update status: %s", id, res.Status)
				})
				// An old binary cannot be promoted by reporting success; only
				// a new current-protocol handshake clears the DB's update flag.
				retryable = false
			case "busy", "failed":
				retryable = true
				upgradeDiags.recordResult(id, time.Now(), res.Status, res.Latest, false, nil)
			default:
				return
			}
		case *pb.Frame_Host, *pb.Frame_State:
			// The old collector sends these automatically on Welcome.
			// Discard them; never publish or persist any old-device data.
		default:
			return
		}
		if retryable && !time.Now().Before(nextRetry) && time.Now().Before(deadline) {
			if sendCheck() != nil {
				return
			}
			nextRetry = time.Now().Add(retry)
		}
	}
}

// Keep this local to the update-only path to avoid extending its write timeout.
func minTime(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}
