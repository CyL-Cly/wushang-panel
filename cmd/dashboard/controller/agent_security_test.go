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
		{"", "wushang-v2"}, {"2/windows/2.2.12", "wushang-v2"}, {"3/windows/2.2.11", agentSecuritySubprotocol}, {"3/windows/2.2.12", "wushang-v2"},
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
