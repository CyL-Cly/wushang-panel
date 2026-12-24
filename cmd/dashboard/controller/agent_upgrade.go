package controller

import (
	"errors"
	"log"
	"net/http"
	"slices"
	"strconv"
	"strings"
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

var agentUpgradeAttempts = attemptWindow{limit: 1, window: time.Minute}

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
	if _, ok := singleton.ServerShared.Get(id); !ok ||
		singleton.DB.First(&device, "server_id = ? AND digest = ?", id, keyDigest).Error != nil {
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
	if gateway.upgrades[id] != nil || len(gateway.upgrades) >= maxAgentUpgrades ||
		!agentUpgradeAttempts.take(strconv.FormatUint(id, 10), time.Now()) {
		gateway.Unlock()
		c.Header("Retry-After", "60")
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
	if !slices.Contains(hello.Capabilities, agentUpdateCapability) {
		log.Printf("Agent %d cannot receive update checks; manual security update required", id)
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
			log.Printf("Agent %d sent security update check via isolated protocol %d", id, version)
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
		if !time.Now().Before(deadline) {
			log.Printf("Agent %d security upgrade grace expired", id)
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
					log.Printf("Agent %d acknowledged security update; waiting for a compliant reconnect", id)
					retryable = false
				}
			case "disabled", "manual", "current":
				log.Printf("Agent %d security update status: %s", id, res.Status)
				// An old binary cannot be promoted by reporting success; only
				// a new current-protocol handshake clears the DB's update flag.
				retryable = false
			case "busy", "failed":
				retryable = true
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
