package controller

import (
	"context"
	"encoding/pem"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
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

func TestAgentSecurityReleaseFloor(t *testing.T) {
	for platform, versions := range map[string][]string{
		"windows": {"2.2.11", "2.2.12", "2.10.0"},
		"linux":   {"2.3.6", "2.3.7", "3.0.0"},
		"openwrt": {"2.2.12", "2.2.13", "2.2.14"},
	} {
		require.False(t, agentReleaseAllowed(platform, versions[0]))
		require.True(t, agentReleaseAllowed(platform, versions[1]))
		require.True(t, agentReleaseAllowed(platform, versions[2]))
		for _, v := range []string{"", "2.3", "+3.1.0", "03.1.0", "4294967296.0.0", "3.1.0-beta"} {
			require.False(t, agentReleaseAllowed(platform, v), v)
		}
	}
	require.False(t, agentReleaseAllowed("unknown", "99.0.0"))
	r := httptest.NewRequest("GET", "https://example.test", nil)
	r.Header.Add(agentReleaseHeader, "3/windows/2.2.12")
	r.Header.Add(agentReleaseHeader, "3/windows/2.2.12")
	_, _, ok := agentRelease(r)
	require.False(t, ok)
}

func TestAgentSecurityGateTLS(t *testing.T) {
	defer setupJWTSessionTest(t)()
	old := singleton.ServerShared
	singleton.ServerShared = singleton.NewEmptyServerClassForTest()
	defer func() { singleton.ServerShared = old }()
	db := singleton.DB
	require.NoError(t, db.AutoMigrate(&model.Server{}, &model.Device{}, &model.Pairing{}))
	require.NoError(t, db.Model(&model.User{}).Where("id = ?", 100).Update("role", model.RoleAdmin).Error)
	key := token()
	node := &model.Server{Name: "test", UUID: token()[:32]}
	require.NoError(t, db.Create(node).Error)
	model.InitServer(node)
	singleton.ServerShared.Update(node, node.UUID)
	require.NoError(t, db.Create(&model.Device{ServerID: node.ID, Digest: digest(key)}).Error)
	code := token()
	require.NoError(t, db.Create(&model.Pairing{ID: token()[:20], Name: "new", Digest: digest(code), ExpiresAt: time.Now().Add(time.Minute)}).Error)
	r := gin.New()
	r.POST("/api/v2/agent/pair", pair)
	r.GET("/api/v2/agent/connect", connect)
	server := httptest.NewTLSServer(r)
	defer server.Close()
	// Old Agents cannot consume a new pairing code.
	req := httptest.NewRequest("POST", "https://localhost/api/v2/agent/pair", nil)
	req.Header.Set("X-Pairing-Code", code)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	require.Equal(t, http.StatusUpgradeRequired, w.Code)
	var count int64
	require.NoError(t, db.Model(&model.Pairing{}).Where("digest = ?", digest(code)).Count(&count).Error)
	require.EqualValues(t, 1, count)
	client := server.Client()
	dial := func(release, protocol, credential string) (*websocket.Conn, *http.Response, error) {
		d := websocket.Dialer{TLSClientConfig: client.Transport.(*http.Transport).TLSClientConfig, Subprotocols: []string{protocol}}
		h := http.Header{"Authorization": []string{"Device " + credential}}
		if release != "" {
			h.Set(agentReleaseHeader, release)
		}
		return d.Dial("wss"+strings.TrimPrefix(server.URL, "https")+"/api/v2/agent/connect", h)
	}
	for _, tc := range []struct{ release, protocol string }{
		{"3/windows/2.2.12", "wushang-v2"}, {"bogus", "wushang-v2"}, {"", agentSecuritySubprotocol},
	} {
		c, res, err := dial(tc.release, tc.protocol, key)
		require.Error(t, err)
		require.Nil(t, c)
		require.Equal(t, http.StatusUpgradeRequired, res.StatusCode)
		require.Empty(t, res.Header.Get("Upgrade"))
		require.Equal(t, "3", res.Header.Get("X-Wushang-Security-Protocol"))
		res.Body.Close()
		require.Nil(t, gateway.get(node.ID))
	}
	status, outcome := agentUpdateForNode(context.Background(), node.ID)
	require.Equal(t, updateOutcomeOK, outcome)
	require.Equal(t, "upgrade_required", status.Status)
	_, res, err := dial("", "wushang-v2", token())
	require.Error(t, err)
	require.Equal(t, http.StatusUnauthorized, res.StatusCode)
	res.Body.Close()

	// The paired legacy Agent receives an update request, but is not
	// registered as an online device and cannot upload monitoring data.
	agentUpgradeAttempts.reset(strconv.FormatUint(node.ID, 10))
	defer agentUpgradeAttempts.reset(strconv.FormatUint(node.ID, 10))
	legacy, _, err := dial("", agentLegacySubprotocol, key)
	require.NoError(t, err)
	defer legacy.Close()
	send := func(conn *websocket.Conn, f *pb.Frame) {
		wire, err := proto.Marshal(f)
		require.NoError(t, err)
		require.NoError(t, conn.WriteMessage(websocket.BinaryMessage, wire))
	}
	send(legacy, &pb.Frame{Body: &pb.Frame_Hello{Hello: &pb.Hello{Version: 2, Platform: "windows", Capabilities: []string{agentUpdateCapability, "frame-zlib-v1"}}}})
	welcome, err := readFrame(legacy, time.Second)
	require.NoError(t, err)
	require.EqualValues(t, 2, welcome.GetWelcome().GetVersion())
	require.Empty(t, welcome.GetWelcome().GetCapabilities())
	check, err := readFrame(legacy, time.Second)
	require.NoError(t, err)
	require.Len(t, check.GetUpdateCheck().GetId(), 32)
	require.Nil(t, gateway.get(node.ID))
	status, outcome = agentUpdateForNode(context.Background(), node.ID)
	require.Equal(t, updateOutcomeOK, outcome)
	require.Equal(t, "upgrade_in_progress", status.Status)
	send(legacy, &pb.Frame{Body: &pb.Frame_Host{Host: &pb.Host{Platform: "windows", Version: "2.2.11"}}})
	send(legacy, &pb.Frame{Body: &pb.Frame_State{State: &pb.State{Cpu: 99}}})
	send(legacy, &pb.Frame{Body: &pb.Frame_UpdateCheckResult{UpdateCheckResult: &pb.UpdateCheckResult{Id: check.GetUpdateCheck().GetId(), Status: "requested", Latest: "2.2.13"}}})
	send(legacy, &pb.Frame{Body: &pb.Frame_Heartbeat{Heartbeat: 1}})
	heartbeat, err := readFrame(legacy, time.Second)
	require.NoError(t, err)
	require.EqualValues(t, 1, heartbeat.GetHeartbeat())
	require.Nil(t, gateway.get(node.ID))
	require.False(t, node.IsOnline())
	if host := node.RuntimeSnapshot().Host; host != nil {
		require.NotEqual(t, "2.2.11", host.Version)
	}
	var recovering model.Device
	require.NoError(t, db.First(&recovering, node.ID).Error)
	require.True(t, recovering.SecurityUpdateRequired)
	_, res, err = dial("", agentLegacySubprotocol, key)
	require.Error(t, err)
	require.Equal(t, http.StatusTooManyRequests, res.StatusCode)
	res.Body.Close()
	c, _, err := dial("3/windows/2.2.12", agentSecuritySubprotocol, key)
	require.NoError(t, err)
	// A second pending hello is rejected; no slow-peer unbounded handshake.
	_, res, err = dial("3/windows/2.2.12", agentSecuritySubprotocol, key)
	require.Error(t, err)
	require.Equal(t, http.StatusTooManyRequests, res.StatusCode)
	res.Body.Close()
	bad, _ := proto.Marshal(&pb.Frame{Body: &pb.Frame_Hello{Hello: &pb.Hello{Version: 2, Platform: "windows"}}})
	require.NoError(t, c.WriteMessage(websocket.BinaryMessage, bad))
	c.SetReadDeadline(time.Now().Add(time.Second))
	_, _, err = c.ReadMessage()
	require.Error(t, err)
	c.Close()
	require.Eventually(t, func() bool {
		agentHandshakes.Lock()
		defer agentHandshakes.Unlock()
		return !agentHandshakes.active[node.ID]
	}, time.Second, time.Millisecond)
	require.Nil(t, gateway.get(node.ID))
	c, _, err = dial("3/windows/2.2.12", agentSecuritySubprotocol, key)
	require.NoError(t, err)
	defer func() {
		c.Close()
		require.Eventually(t, func() bool { return gateway.get(node.ID) == nil }, time.Second, time.Millisecond)
	}()
	hello, _ := proto.Marshal(&pb.Frame{Body: &pb.Frame_Hello{Hello: &pb.Hello{Version: agentSecurityProtocol, Platform: "windows"}}})
	require.NoError(t, c.WriteMessage(websocket.BinaryMessage, hello))
	f, err := readFrame(c, time.Second)
	require.NoError(t, err)
	require.EqualValues(t, agentSecurityProtocol, f.GetWelcome().GetVersion())
	require.Len(t, f.GetWelcome().GetSession(), 32)
	require.NotNil(t, gateway.get(node.ID))
	require.False(t, gateway.upgrading(node.ID))
	legacy.SetReadDeadline(time.Now().Add(time.Second))
	_, _, err = legacy.ReadMessage()
	require.Error(t, err, "new security handshake closes the isolated old socket")
	// A stale peer cannot evict or mark an admitted current session.
	_, res, err = dial("", agentLegacySubprotocol, key)
	require.Error(t, err)
	require.Equal(t, http.StatusUpgradeRequired, res.StatusCode)
	res.Body.Close()
	require.NotNil(t, gateway.get(node.ID))
	var dev model.Device
	require.NoError(t, db.First(&dev, node.ID).Error)
	require.False(t, dev.SecurityUpdateRequired)
	// A report claiming a different release cannot overwrite the admitted version.
	host, _ := proto.Marshal(&pb.Frame{Body: &pb.Frame_Host{Host: &pb.Host{Platform: "windows", Version: "2.2.11"}}})
	require.NoError(t, c.WriteMessage(websocket.BinaryMessage, host))
	c.SetReadDeadline(time.Now().Add(time.Second))
	_, _, err = c.ReadMessage()
	require.Error(t, err)
}

func TestAgentReportBounds(t *testing.T) {
	require.True(t, validHostReport(&pb.Host{Platform: "linux", Version: "2.3.7", Cpu: []string{"cpu"}}, "linux", "2.3.7"))
	require.False(t, validHostReport(&pb.Host{Platform: "linux", Version: "2.3.7", Cpu: make([]string, 513)}, "linux", "2.3.7"))
	require.False(t, validHostReport(&pb.Host{Platform: "linux", Version: "2.3.7", Hostname: strings.Repeat("a", 1025)}, "linux", "2.3.7"))
	require.True(t, validStateReport(&pb.State{Cpu: 12, Temperatures: []*pb.State_SensorTemperature{{Name: "cold", Temperature: -10}}}))
	require.False(t, validStateReport(&pb.State{Cpu: math.NaN()}))
	require.False(t, validStateReport(&pb.State{Gpu: []float64{math.Inf(1)}}))
	require.False(t, validStateReport(&pb.State{Temperatures: make([]*pb.State_SensorTemperature, 513)}))
}

// Optional local integration test: uses only an isolated temporary config,
// self-signed loopback TLS and an actual built Agent. No service installation.
func TestAgentSecurityBinaryTLS(t *testing.T) {
	binary := os.Getenv("WUSHANG_SECURITY_TEST_AGENT")
	if binary == "" {
		t.Skip("set WUSHANG_SECURITY_TEST_AGENT to a built agent")
	}
	defer setupJWTSessionTest(t)()
	old := singleton.ServerShared
	singleton.ServerShared = singleton.NewEmptyServerClassForTest()
	defer func() { singleton.ServerShared = old }()
	db := singleton.DB
	require.NoError(t, db.AutoMigrate(&model.Server{}, &model.Device{}, &model.Pairing{}, &model.AccessSetting{}, &model.SSHSetting{}, &model.Transfer{}))
	require.NoError(t, db.Model(&model.User{}).Where("id = ?", 100).Update("role", model.RoleAdmin).Error)
	code := token()
	require.NoError(t, db.Create(&model.Pairing{ID: token()[:20], Name: "local-test", Digest: digest(code), ExpiresAt: time.Now().Add(time.Minute)}).Error)
	r := gin.New()
	r.POST("/api/v2/agent/pair", pair)
	r.GET("/api/v2/agent/connect", connect)
	server := httptest.NewTLSServer(r)
	defer server.Close()
	dir := t.TempDir()
	put := func(name, data string) {
		require.NoError(t, os.WriteFile(filepath.Join(dir, name), []byte(data), 0600))
	}
	put("test.pem", string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: server.Certificate().Raw})))
	put("config.toml", fmt.Sprintf("auto_update=false\n[[servers]]\nhost='127.0.0.1'\nport=%s\nca='test.pem'\ntoken='device.token'\nmanagement=false\n", strings.Split(server.URL, ":")[2]))
	cmd := exec.Command(binary, "pair")
	cmd.Dir = dir
	cmd.Stdin = strings.NewReader(code + "\n")
	out, err := cmd.CombinedOutput()
	require.NoError(t, err, string(out))
	var node model.Server
	require.NoError(t, db.Where("name = ?", "local-test").First(&node).Error)
	cmd = exec.Command(binary, "run")
	cmd.Dir = dir
	cmd.Stderr = os.Stderr
	require.NoError(t, cmd.Start())
	defer func() {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		require.Eventually(t, func() bool { return gateway.get(node.ID) == nil }, 5*time.Second, 20*time.Millisecond)
	}()
	require.Eventually(t, func() bool {
		live, ok := singleton.ServerShared.Get(node.ID)
		if !ok || gateway.get(node.ID) == nil {
			return false
		}
		snap := live.RuntimeSnapshot()
		return snap.Online && snap.Host != nil && agentReleaseAllowed(snap.Host.Platform, snap.Host.Version) && !snap.LastActive.IsZero()
	}, 15*time.Second, 50*time.Millisecond)
}

func TestAgentFrameBudgetRejectsExcessBeforeInflate(t *testing.T) {
	b := newAgentFrameBudget()
	now := time.Now()
	require.True(t, b.allowWire(now, 1024))
	require.True(t, b.allowInflate(now, 31<<20))
	require.False(t, b.allowInflate(now, 2<<20))
	require.True(t, b.allowInflate(now.Add(time.Second), 2<<20))
	require.True(t, b.hosts.AllowN(now, 3))
	require.False(t, b.hosts.AllowN(now, 1))
	require.True(t, b.states.AllowN(now, 4))
	require.False(t, b.states.AllowN(now, 1))
}

func TestAgentUpgradeAbsoluteTimeoutDespiteHeartbeat(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		up := websocket.Upgrader{Subprotocols: []string{agentLegacySubprotocol}}
		conn, err := up.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		serveAgentUpgrade(conn, 0, 2, "windows", 300*time.Millisecond, 65*time.Second)
	}))
	defer server.Close()
	dial := websocket.Dialer{Subprotocols: []string{agentLegacySubprotocol}}
	c, _, err := dial.Dial("ws"+strings.TrimPrefix(server.URL, "http"), nil)
	require.NoError(t, err)
	defer c.Close()
	send := func(f *pb.Frame) error {
		b, err := proto.Marshal(f)
		if err != nil {
			return err
		}
		return c.WriteMessage(websocket.BinaryMessage, b)
	}
	require.NoError(t, send(&pb.Frame{Body: &pb.Frame_Hello{Hello: &pb.Hello{Version: 2, Platform: "windows", Capabilities: []string{agentUpdateCapability}}}}))
	_, err = readFrame(c, time.Second)
	require.NoError(t, err)
	check, err := readFrame(c, time.Second)
	require.NoError(t, err)
	require.NoError(t, send(&pb.Frame{Body: &pb.Frame_UpdateCheckResult{UpdateCheckResult: &pb.UpdateCheckResult{Id: check.GetUpdateCheck().GetId(), Status: "requested", Latest: "2.2.13"}}}))
	start := time.Now()
	for {
		require.Less(t, time.Since(start), 2*time.Second, "heartbeat must not extend grace")
		if send(&pb.Frame{Body: &pb.Frame_Heartbeat{Heartbeat: 1}}) != nil {
			break
		}
		_, err = readFrame(c, time.Second)
		if err != nil {
			require.Less(t, time.Since(start), time.Second)
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestAgentUpgradeProtocolSelection(t *testing.T) {
	for _, tc := range []struct {
		header, protocol string
		version          uint32
		platform         string
		ok               bool
	}{
		{"", agentLegacySubprotocol, 2, "", true},
		{"2/linux/2.3.6", agentLegacySubprotocol, 2, "linux", true},
		{"3/windows/2.2.11", agentSecuritySubprotocol, 3, "windows", true},
		{"3/windows/2.2.12", agentSecuritySubprotocol, 0, "", false},
		{"3/windows/2.2.12", agentLegacySubprotocol, 0, "", false},
		{"3/windows/0.0.1", "unknown", 0, "", false},
		{"3/windows/bogus", agentSecuritySubprotocol, 0, "", false},
	} {
		req := httptest.NewRequest("GET", "https://localhost", nil)
		req.Header.Set("Sec-WebSocket-Protocol", tc.protocol)
		if tc.header != "" {
			req.Header.Set(agentReleaseHeader, tc.header)
		}
		version, _, platform, ok := agentUpgradeProtocol(req)
		require.Equal(t, tc.ok, ok)
		require.Equal(t, tc.version, version)
		require.Equal(t, tc.platform, platform)
	}
}
