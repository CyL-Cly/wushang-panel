package controller

import (
	"bytes"
	"encoding/json"
	"log"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/CyL-Cly/wushang-panel/model"
	pb "github.com/CyL-Cly/wushang-panel/protocol"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
	"github.com/stretchr/testify/require"
	"google.golang.org/protobuf/proto"
)

type upgradeTestLogBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *upgradeTestLogBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *upgradeTestLogBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func writeUpgradeFrame(t *testing.T, conn *websocket.Conn, f *pb.Frame) {
	t.Helper()
	wire, err := proto.Marshal(f)
	require.NoError(t, err)
	require.NoError(t, conn.WriteMessage(websocket.BinaryMessage, wire))
}

func startDirectUpgradeServer(t *testing.T, id uint64, platform string, grace, retry time.Duration) (*httptest.Server, chan struct{}) {
	t.Helper()
	done := make(chan struct{}, 256)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		up := websocket.Upgrader{Subprotocols: []string{agentLegacySubprotocol}}
		conn, err := up.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		serveAgentUpgrade(conn, id, 2, platform, grace, retry)
		done <- struct{}{}
	}))
	t.Cleanup(server.Close)
	return server, done
}

func dialDirectUpgrade(t *testing.T, server *httptest.Server) *websocket.Conn {
	t.Helper()
	d := websocket.Dialer{Subprotocols: []string{agentLegacySubprotocol}}
	conn, _, err := d.Dial("ws"+strings.TrimPrefix(server.URL, "http"), nil)
	require.NoError(t, err)
	return conn
}

func upgradeHelloV2() *pb.Frame {
	return &pb.Frame{Body: &pb.Frame_Hello{Hello: &pb.Hello{
		Version: 2, Platform: "linux", Capabilities: []string{agentUpdateCapability},
	}}}
}

func TestAgentUpgradeStuckLoopBackoff(t *testing.T) {
	const agentID = uint64(16)
	clearAgentUpgradeDiagnostics(agentID)
	defer clearAgentUpgradeDiagnostics(agentID)
	gateway.Lock()
	delete(gateway.nodes, agentID)
	gateway.Unlock()

	oldServers := singleton.ServerShared
	servers := singleton.NewEmptyServerClassForTest()
	singleton.ServerShared = servers
	defer func() { singleton.ServerShared = oldServers }()
	node := &model.Server{Common: model.Common{ID: agentID}, Name: "stuck-platform", UUID: token()[:32], Host: &model.Host{Platform: "linux", Version: "2.3.6"}}
	model.InitServer(node)
	servers.Update(node, node.UUID)

	origLog := log.Writer()
	logBuf := &upgradeTestLogBuffer{}
	log.SetOutput(logBuf)
	defer log.SetOutput(origLog)

	const cycles = 15
	grace := 70 * time.Millisecond
	server, done := startDirectUpgradeServer(t, agentID, "linux", grace, 30*time.Second)
	latestTarget := "2.3.7"
	require.True(t, agentReleaseAllowed("linux", latestTarget))

	for i := 1; i <= cycles; i++ {
		conn := dialDirectUpgrade(t, server)
		writeUpgradeFrame(t, conn, upgradeHelloV2())
		welcome, err := readFrame(conn, time.Second)
		require.NoError(t, err)
		require.EqualValues(t, 2, welcome.GetWelcome().GetVersion())
		require.Empty(t, welcome.GetWelcome().GetCapabilities(), "isolated session never negotiates capabilities")

		check, err := readFrame(conn, time.Second)
		require.NoError(t, err)
		checkID := check.GetUpdateCheck().GetId()
		require.Len(t, checkID, 32)

		// Even a compliant-looking Host report on protocol 2 is discarded and
		// never promotes the session into normal reporting privileges.
		writeUpgradeFrame(t, conn, &pb.Frame{Body: &pb.Frame_Host{Host: &pb.Host{Platform: "linux", Version: latestTarget}}})
		writeUpgradeFrame(t, conn, &pb.Frame{Body: &pb.Frame_State{State: &pb.State{Cpu: 99}}})
		writeUpgradeFrame(t, conn, &pb.Frame{Body: &pb.Frame_UpdateCheckResult{UpdateCheckResult: &pb.UpdateCheckResult{
			Id: checkID, Status: "requested", Latest: latestTarget,
		}}})

		// Heartbeats are echoed but never extend the absolute grace deadline.
		heartbeatWire, merr := proto.Marshal(&pb.Frame{Body: &pb.Frame_Heartbeat{Heartbeat: 1}})
		require.NoError(t, merr)
		for {
			_ = conn.SetWriteDeadline(time.Now().Add(500 * time.Millisecond))
			if conn.WriteMessage(websocket.BinaryMessage, heartbeatWire) != nil {
				break
			}
			if _, err = readFrame(conn, 2*time.Second); err != nil {
				break
			}
			time.Sleep(10 * time.Millisecond)
		}
		_ = conn.Close()
		select {
		case <-done:
		case <-time.After(2 * time.Second):
			t.Fatalf("cycle %d server session did not finish after grace", i)
		}

		require.Nil(t, gateway.get(agentID), "cycle %d: isolated node must never get a deviceSession", i)
		require.False(t, node.IsOnline(), "cycle %d: isolated node must stay offline", i)
		snap := node.RuntimeSnapshot()
		require.NotNil(t, snap.Host)
		require.Empty(t, snap.Host.Version, "cycle %d: isolated Host frame must not be persisted", i)
		require.NotEqual(t, latestTarget, snap.Host.Version)

		d, ok := GetUpgradeDiagnostics()[agentID]
		require.True(t, ok, "cycle %d: diagnostics present", i)
		require.Equal(t, i, d.Attempts, "cycle %d: attempts counts one failed cycle per grace expiry", i)
	}

	d := GetUpgradeDiagnostics()[agentID]
	require.Equal(t, agentID, d.ServerID)
	require.False(t, d.LastCheckAt.IsZero())
	require.False(t, d.LastAckAt.IsZero())
	require.False(t, d.LastExpiredAt.IsZero())
	require.False(t, d.LastExpiredAt.Before(d.LastAckAt))
	require.Equal(t, "grace_expired_noncompliant", d.LastReason)
	require.False(t, d.NextLogAfter.IsZero())
	require.True(t, d.NextLogAfter.After(d.LastExpiredAt))
	require.False(t, d.InProgress)
	require.Equal(t, "requested", d.LastStatus)
	require.Equal(t, latestTarget, d.TargetVersion)
	require.True(t, d.CooldownUntil.After(d.LastExpiredAt))
	require.LessOrEqual(t, d.CooldownUntil.Sub(d.LastExpiredAt), upgradeCooldownMax)

	logs := logBuf.String()
	// Loud on cycles 1,2,3 then every 5th cycle (5,10,15): 6 of 15 cycles logged.
	require.Equal(t, 6, strings.Count(logs, "sent security update check via isolated protocol 2"), logs)
	require.Equal(t, 6, strings.Count(logs, "acknowledged security update; waiting for a compliant reconnect"), logs)
	require.Equal(t, 6, strings.Count(logs, "security upgrade grace expired"), logs)
	require.Contains(t, logs, "attempts=15")
	require.Contains(t, logs, "repetitive logs")
	require.Contains(t, logs, `last_status="requested"`)

	// Returned map is an independent copy.
	snapMap := GetUpgradeDiagnostics()
	d2 := snapMap[agentID]
	d2.Attempts = 999
	snapMap[agentID] = d2
	delete(snapMap, agentID)
	require.Equal(t, 15, GetUpgradeDiagnostics()[agentID].Attempts)
	_, err := json.Marshal(GetUpgradeDiagnostics())
	require.NoError(t, err)
}

func setupUpgradeHTTPTest(t *testing.T) (*httptest.Server, *model.Server, string, func()) {
	t.Helper()
	cleanupJWT := setupJWTSessionTest(t)
	oldServers := singleton.ServerShared
	singleton.ServerShared = singleton.NewEmptyServerClassForTest()
	db := singleton.DB
	require.NoError(t, db.AutoMigrate(&model.Server{}, &model.Device{}, &model.Pairing{}))
	require.NoError(t, db.Model(&model.User{}).Where("id = ?", 100).Update("role", model.RoleAdmin).Error)
	key := token()
	node := &model.Server{Name: "upgrade-node", UUID: token()[:32]}
	require.NoError(t, db.Create(node).Error)
	model.InitServer(node)
	singleton.ServerShared.Update(node, node.UUID)
	require.NoError(t, db.Create(&model.Device{ServerID: node.ID, Digest: digest(key)}).Error)
	r := gin.New()
	r.GET("/api/v2/agent/connect", connect)
	server := httptest.NewTLSServer(r)
	return server, node, key, func() {
		gateway.revoke(node.ID)
		clearAgentUpgradeDiagnostics(node.ID)
		server.Close()
		singleton.ServerShared = oldServers
		cleanupJWT()
	}
}

func dialUpgradeWS(t *testing.T, server *httptest.Server, release, protocol, key string) (*websocket.Conn, *http.Response, error) {
	t.Helper()
	d := websocket.Dialer{
		TLSClientConfig: server.Client().Transport.(*http.Transport).TLSClientConfig,
		Subprotocols:    []string{protocol},
	}
	h := http.Header{"Authorization": []string{"Device " + key}}
	if release != "" {
		h.Set(agentReleaseHeader, release)
	}
	return d.Dial("wss"+strings.TrimPrefix(server.URL, "https")+"/api/v2/agent/connect", h)
}

func TestAgentUpgradeCompliantReconnectResetsDiagnostics(t *testing.T) {
	server, node, key, cleanup := setupUpgradeHTTPTest(t)
	defer cleanup()

	// Seed a failed cycle: sets attempts and an active bounded cooldown.
	cycle := upgradeDiags.begin(node.ID)
	now := time.Now()
	upgradeDiags.recordCheck(node.ID, now, nil)
	upgradeDiags.recordResult(node.ID, now, "requested", "2.3.7", true, nil)
	upgradeDiags.expireGrace(cycle, now)
	upgradeDiags.finishSession(cycle, now)
	seeded := GetUpgradeDiagnostics()[node.ID]
	require.Equal(t, 1, seeded.Attempts)
	require.True(t, seeded.CooldownUntil.After(now))

	// Backwards-compatible status when cooling down with DB flag set and no live session.
	require.NoError(t, singleton.DB.Model(&model.Device{}).Where("server_id = ?", node.ID).Update("security_update_required", true).Error)
	st, outcome := agentUpdateForNode(t.Context(), node.ID)
	require.Equal(t, updateOutcomeOK, outcome)
	require.Equal(t, "upgrade_required", st.Status)

	// Cooldown throttles legacy protocol 2 admission with 429 + Retry-After.
	agentUpgradeAttempts.reset(strconv.FormatUint(node.ID, 10))
	throttled, res, err := dialUpgradeWS(t, server, "", agentLegacySubprotocol, key)
	require.Error(t, err)
	require.Nil(t, throttled)
	require.Equal(t, http.StatusTooManyRequests, res.StatusCode)
	require.NotEmpty(t, res.Header.Get("Retry-After"))
	res.Body.Close()
	require.Nil(t, gateway.get(node.ID))
	var dev model.Device
	require.NoError(t, singleton.DB.First(&dev, node.ID).Error)
	require.True(t, dev.SecurityUpdateRequired)

	// Admit one isolated session so compliant takeover closes it live.
	agentUpgradeAttempts.reset(strconv.FormatUint(node.ID, 10))
	upgradeDiags.clear(node.ID)
	legacy, _, err := dialUpgradeWS(t, server, "", agentLegacySubprotocol, key)
	require.NoError(t, err)
	defer legacy.Close()
	writeUpgradeFrame(t, legacy, upgradeHelloV2())
	_, err = readFrame(legacy, 2*time.Second)
	require.NoError(t, err)
	check, err := readFrame(legacy, 2*time.Second)
	require.NoError(t, err)
	writeUpgradeFrame(t, legacy, &pb.Frame{Body: &pb.Frame_UpdateCheckResult{UpdateCheckResult: &pb.UpdateCheckResult{
		Id: check.GetUpdateCheck().GetId(), Status: "requested", Latest: "2.3.7",
	}}})
	require.Eventually(t, func() bool {
		d, ok := GetUpgradeDiagnostics()[node.ID]
		return ok && !d.LastAckAt.IsZero() && d.InProgress
	}, 2*time.Second, 10*time.Millisecond)
	require.Nil(t, gateway.get(node.ID), "isolated session still has no normal privileges")
	st, outcome = agentUpdateForNode(t.Context(), node.ID)
	require.Equal(t, updateOutcomeOK, outcome)
	require.Equal(t, "upgrade_in_progress", st.Status)

	// Compliant v3 reconnect is never blocked by cooldown and resets state.
	c, _, err := dialUpgradeWS(t, server, "3/linux/2.3.7", agentSecuritySubprotocol, key)
	require.NoError(t, err)
	defer func() {
		c.Close()
		require.Eventually(t, func() bool { return gateway.get(node.ID) == nil }, 2*time.Second, 10*time.Millisecond)
	}()
	writeUpgradeFrame(t, c, &pb.Frame{Body: &pb.Frame_Hello{Hello: &pb.Hello{
		Version: agentSecurityProtocol, Platform: "linux",
	}}})
	welcome, err := readFrame(c, 2*time.Second)
	require.NoError(t, err)
	require.EqualValues(t, agentSecurityProtocol, welcome.GetWelcome().GetVersion())
	require.NotNil(t, gateway.get(node.ID))

	_, ok := GetUpgradeDiagnostics()[node.ID]
	require.False(t, ok, "compliant reconnect clears diagnostics immediately")
	require.NoError(t, singleton.DB.First(&dev, node.ID).Error)
	require.False(t, dev.SecurityUpdateRequired)

	// The old isolated socket was closed; its teardown must not resurrect state.
	_ = legacy.SetReadDeadline(time.Now().Add(2 * time.Second))
	_, _, err = legacy.ReadMessage()
	require.Error(t, err)
	require.Eventually(t, func() bool { return !gateway.upgrading(node.ID) }, 2*time.Second, 10*time.Millisecond)
	time.Sleep(50 * time.Millisecond)
	_, ok = GetUpgradeDiagnostics()[node.ID]
	require.False(t, ok, "closed pre-reset session must not recreate diagnostics")
}

func TestAgentUpgradeDisconnectAndDeletionReasons(t *testing.T) {
	const id = uint64(160099)
	defer clearAgentUpgradeDiagnostics(id)

	// Disconnect before grace expiry -> disconnected_before_upgrade.
	server, done := startDirectUpgradeServer(t, id, "linux", 5*time.Second, time.Minute)
	conn := dialDirectUpgrade(t, server)
	writeUpgradeFrame(t, conn, upgradeHelloV2())
	_, err := readFrame(conn, time.Second)
	require.NoError(t, err)
	_, err = readFrame(conn, time.Second)
	require.NoError(t, err)
	_ = conn.Close()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("disconnected session did not finish")
	}
	d := GetUpgradeDiagnostics()[id]
	require.Equal(t, 1, d.Attempts)
	require.Equal(t, "disconnected_before_upgrade", d.LastReason)
	require.True(t, d.LastExpiredAt.IsZero())
	require.False(t, d.LastCheckAt.IsZero())

	// Device deletion with an in-flight session cleans state permanently.
	clearAgentUpgradeDiagnostics(id)
	liveServer, liveDone := startDirectUpgradeServer(t, id, "linux", 5*time.Second, time.Minute)
	live := dialDirectUpgrade(t, liveServer)
	writeUpgradeFrame(t, live, upgradeHelloV2())
	_, err = readFrame(live, time.Second)
	require.NoError(t, err)
	require.Eventually(t, func() bool {
		d, ok := GetUpgradeDiagnostics()[id]
		return ok && d.InProgress
	}, time.Second, 10*time.Millisecond)
	gateway.revoke(id)
	require.Empty(t, GetUpgradeDiagnostics()[id])
	_ = live.Close()
	select {
	case <-liveDone:
	case <-time.After(2 * time.Second):
		t.Fatal("revoked session did not exit")
	}
	time.Sleep(20 * time.Millisecond)
	_, ok := GetUpgradeDiagnostics()[id]
	require.False(t, ok, "session teardown after revoke must not recreate state")
}

func TestAgentUpgradeConcurrentDiagnosticsRace(t *testing.T) {
	const sharedID = uint64(160200)
	defer clearAgentUpgradeDiagnostics(sharedID)

	var readers sync.WaitGroup
	stop := make(chan struct{})
	for r := 0; r < 4; r++ {
		readers.Add(1)
		go func() {
			defer readers.Done()
			for {
				select {
				case <-stop:
					return
				default:
				}
				m := GetUpgradeDiagnostics()
				_, _ = json.Marshal(m)
			}
		}()
	}

	// Concurrent real isolated sessions on the same device ID while diagnostics
	// are read and cleared concurrently.
	server, _ := startDirectUpgradeServer(t, sharedID, "linux", 40*time.Millisecond, time.Second)
	var writers sync.WaitGroup
	for g := 0; g < 6; g++ {
		writers.Add(1)
		go func(g int) {
			defer writers.Done()
			d := websocket.Dialer{Subprotocols: []string{agentLegacySubprotocol}}
			helloWire, _ := proto.Marshal(upgradeHelloV2())
			for i := 0; i < 4; i++ {
				conn, _, err := d.Dial("ws"+strings.TrimPrefix(server.URL, "http"), nil)
				if err != nil {
					continue
				}
				if conn.WriteMessage(websocket.BinaryMessage, helloWire) != nil {
					_ = conn.Close()
					continue
				}
				_, _, err = conn.ReadMessage()
				if err != nil {
					_ = conn.Close()
					continue
				}
				_, wire, err := conn.ReadMessage()
				if err == nil {
					chk := new(pb.Frame)
					if proto.Unmarshal(wire, chk) == nil && chk.GetUpdateCheck() != nil {
						res, _ := proto.Marshal(&pb.Frame{Body: &pb.Frame_UpdateCheckResult{UpdateCheckResult: &pb.UpdateCheckResult{
							Id: chk.GetUpdateCheck().GetId(), Status: "requested", Latest: "2.3.7",
						}}})
						_ = conn.WriteMessage(websocket.BinaryMessage, res)
					}
				}
				_ = conn.SetReadDeadline(time.Now().Add(500 * time.Millisecond))
				_, _, _ = conn.ReadMessage()
				_ = conn.Close()
			}
		}(g)
	}
	for g := 0; g < 4; g++ {
		writers.Add(1)
		go func(g int) {
			defer writers.Done()
			id := uint64(160300 + g)
			defer clearAgentUpgradeDiagnostics(id)
			for i := 0; i < 100; i++ {
				cycle := upgradeDiags.begin(id)
				now := time.Now()
				upgradeDiags.recordCheck(id, now, nil)
				upgradeDiags.recordResult(id, now, "requested", "2.3.7", true, nil)
				if i%2 == 0 {
					upgradeDiags.expireGrace(cycle, now)
				}
				upgradeDiags.finishSession(cycle, now)
				if i%10 == 0 {
					clearAgentUpgradeDiagnostics(id)
				}
			}
		}(g)
	}
	writers.Wait()
	close(stop)
	readers.Wait()
}
