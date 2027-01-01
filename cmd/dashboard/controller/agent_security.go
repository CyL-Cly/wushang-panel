package controller

import (
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	pb "github.com/CyL-Cly/wushang-panel/protocol"
	"github.com/gin-gonic/gin"
	"golang.org/x/time/rate"
	"google.golang.org/protobuf/proto"
)

// Bump the security protocol and these per-platform release floors whenever a
// mandatory security release is cut. Never make this a configurable bypass.
const (
	agentSecurityProtocol    = 3
	agentSecuritySubprotocol = "wushang-v3"
	agentReleaseHeader       = "X-Wushang-Agent-Release"
)

var agentReconnectAttempts = attemptWindow{limit: 20, window: time.Minute}
var agentAuthAttempts = attemptWindow{limit: 1200, window: time.Minute}

// Bound decompressed work before inflation, plus high-frequency persistence.
// Recovery bursts accommodate fragmented initial snapshots and legitimate
// one-second monitoring, but reconnects cannot reset the per-device admission cap.
type agentFrameBudget struct {
	frames, bytes, hosts, states *rate.Limiter
}

func newAgentFrameBudget() *agentFrameBudget {
	return &agentFrameBudget{
		frames: rate.NewLimiter(256, 512),
		bytes:  rate.NewLimiter(8<<20, 32<<20),
		hosts:  rate.NewLimiter(1, 3),
		states: rate.NewLimiter(2, 4),
	}
}
func (b *agentFrameBudget) allowWire(now time.Time, size int) bool {
	return b == nil || (b.frames.AllowN(now, 1) && b.bytes.AllowN(now, size))
}
func (b *agentFrameBudget) allowInflate(now time.Time, size int) bool {
	return b == nil || b.bytes.AllowN(now, size)
}

var minimumAgentRelease = map[string]string{
	"windows": "2.2.12",
	"linux":   "2.3.7",
	"openwrt": "2.2.13",
}

func parseAgentRelease(v string) ([3]uint64, bool) {
	var out [3]uint64
	parts := strings.Split(v, ".")
	if len(parts) != len(out) {
		return out, false
	}
	for i, part := range parts {
		if len(part) == 0 || len(part) > 10 || (len(part) > 1 && part[0] == '0') {
			return out, false
		}
		for _, c := range part {
			if c < '0' || c > '9' {
				return out, false
			}
		}
		n, err := strconv.ParseUint(part, 10, 32)
		if err != nil {
			return out, false
		}
		out[i] = n
	}
	return out, true
}

func agentReleaseAllowed(platform, version string) bool {
	minimum, ok := minimumAgentRelease[platform]
	if !ok {
		return false
	}
	floor, ok := parseAgentRelease(minimum)
	v, valid := parseAgentRelease(version)
	return ok && valid && slices.Compare(v[:], floor[:]) >= 0
}

func agentRelease(r *http.Request) (platform, version string, ok bool) {
	values := r.Header.Values(agentReleaseHeader)
	if len(values) != 1 || len(values[0]) > 64 {
		return "", "", false
	}
	parts := strings.Split(values[0], "/")
	if len(parts) != 3 || parts[0] != strconv.Itoa(agentSecurityProtocol) {
		return "", "", false
	}
	return parts[1], parts[2], agentReleaseAllowed(parts[1], parts[2])
}

func requireAgentUpgrade(c *gin.Context) {
	agentRejects.add(rejectUpgradeRequired)
	c.Header("Cache-Control", "no-store")
	// This is an application/software upgrade, not HTTP Upgrade. Reverse proxies
	// must not forward a connection-specific Upgrade header into HTTP/2.
	c.Header("X-Wushang-Security-Protocol", strconv.Itoa(agentSecurityProtocol))
	c.AbortWithStatusJSON(http.StatusUpgradeRequired, gin.H{
		"error":                  "agent_security_update_required",
		"message":                "Upgrade the agent to at least the minimum version listed for your platform, then retry.",
		"minimum_agent_versions": minimumAgentRelease,
		"security_protocol":      agentSecurityProtocol,
	})
}

// Only one in-flight handshake per authenticated device and at most 64
// globally. A slow peer must not monopolize unbounded buffers/goroutines.
var agentHandshakes = struct {
	sync.Mutex
	active map[uint64]bool
}{active: make(map[uint64]bool)}

func reserveAgentHandshake(id uint64) bool {
	agentHandshakes.Lock()
	defer agentHandshakes.Unlock()
	if len(agentHandshakes.active) >= 64 || agentHandshakes.active[id] {
		return false
	}
	agentHandshakes.active[id] = true
	return true
}

func releaseAgentHandshake(id uint64) {
	agentHandshakes.Lock()
	delete(agentHandshakes.active, id)
	agentHandshakes.Unlock()
}

func validAgentHello(h *pb.Hello, platform string) bool {
	return validAgentHelloVersion(h, agentSecurityProtocol, platform)
}

func validAgentHelloVersion(h *pb.Hello, version uint32, platform string) bool {
	if h == nil || h.Version != version || (platform != "" && h.Platform != platform) ||
		minimumAgentRelease[h.Platform] == "" || len(h.Capabilities) > 32 {
		return false
	}
	seen := make(map[string]bool)
	for _, c := range h.Capabilities {
		if len(c) == 0 || len(c) > 64 || seen[c] {
			return false
		}
		seen[c] = true
	}
	return true
}

func validHostReport(h *pb.Host, platform, version string) bool {
	if h == nil || h.Platform != platform || h.Version != version || proto.Size(h) > 64<<10 ||
		len(h.Cpu) > 512 || len(h.Gpu) > 128 {
		return false
	}
	for _, v := range []string{h.PlatformVersion, h.Arch, h.Virtualization, h.Hostname} {
		if len(v) > 1024 {
			return false
		}
	}
	for _, values := range [][]string{h.Cpu, h.Gpu} {
		for _, v := range values {
			if len(v) > 1024 {
				return false
			}
		}
	}
	return true
}

func finiteAgentMetric(v float64) bool { return !math.IsNaN(v) && !math.IsInf(v, 0) && v >= 0 }

func validStateReport(s *pb.State) bool {
	if s == nil || proto.Size(s) > 64<<10 || len(s.Temperatures) > 512 || len(s.Gpu) > 128 || len(s.Gpus) > 128 {
		return false
	}
	for _, v := range []float64{s.Cpu, s.Load1, s.Load5, s.Load15, s.GetDiskRead(), s.GetDiskWrite()} {
		if !finiteAgentMetric(v) {
			return false
		}
	}
	for _, v := range s.Gpu {
		if !finiteAgentMetric(v) {
			return false
		}
	}
	for _, g := range s.Gpus {
		if g == nil || !finiteAgentMetric(g.Utilization) {
			return false
		}
	}
	for _, t := range s.Temperatures {
		if t == nil || len(t.Name) > 256 || math.IsNaN(t.Temperature) || math.IsInf(t.Temperature, 0) {
			return false
		}
	}
	return true
}
