package controller

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/CyL-Cly/wushang-panel/model"
	pb "github.com/CyL-Cly/wushang-panel/protocol"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
	"github.com/stretchr/testify/require"
)

func TestOpenWrtWakeAdmin(t *testing.T) {
	defer setupJWTSessionTest(t)()
	db := singleton.DB
	require.NoError(t, db.AutoMigrate(&model.Operation{}, &model.OpenWrtWakeTarget{}, &model.OpenWrtClientProfile{}))
	singleton.Conf.JWTSecretKey = jwtSessionTestMasterKey
	r := gin.New()
	admin := true
	registerV2(r, func(c *gin.Context) {
		if admin {
			c.Set(model.CtxKeyAuthorizedUser, &model.User{Role: model.RoleAdmin})
		}
		c.Next()
	})
	const base = "https://localhost/api/v2/servers/948/"
	csrf := issueCSRFToken()
	call := func(method, path, body string, auth bool) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, base+path, strings.NewReader(body))
		if auth {
			req.Header.Set(csrfHeaderName, csrf)
			req.AddCookie(&http.Cookie{Name: csrfCookieName, Value: csrf})
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}
	const url = "openwrt/wol"
	const item = `{"name":"PC","mac":"02-AA-bb-CC-dd-01"}`
	const mac = "02:aa:bb:cc:dd:01"
	const id = "1208b155-7b58-4e02-a72b-b08e3bf097cc"
	const payload = `{"id":"` + id + `","mac":"` + mac + `"}`
	const wake = url + "/1/wake"
	s := &deviceSession{id: 948, session: token(), hello: &pb.Hello{Platform: "openwrt"}, pending: map[string]pendingOperation{}}
	gateway.Lock()
	gateway.nodes[s.id] = s
	gateway.Unlock()
	defer func() { gateway.Lock(); delete(gateway.nodes, s.id); gateway.Unlock() }()
	admin = false
	require.Equal(t, 403, call("GET", url, "", true).Code)
	admin = true
	require.Equal(t, 403, call("POST", url, item, false).Code)
	for _, invalid := range []string{"00:00:00:00:00:00", "ff:ff:ff:ff:ff:ff", "01:11:11:11:11:11", "bad"} {
		require.Equal(t, 400, call("POST", url, `{"mac":"`+invalid+`"}`, true).Code)
	}
	s.hello.Platform = "linux"
	require.Equal(t, 404, call("POST", url, item, true).Code)
	s.hello.Platform = "openwrt"
	require.Equal(t, 200, call("POST", url, item, true).Code)
	require.Equal(t, 409, call("POST", url, `{"mac":"02aabbccdd01"}`, true).Code)
	require.Equal(t, 200, call("PUT", url+"/1", strings.Replace(item, "PC", "NAS", 1), true).Code)
	require.Contains(t, call("GET", url, "", true).Body.String(), "NAS")
	require.NoError(t, db.Create(&model.OpenWrtWakeTarget{ServerID: 949, Mac: mac}).Error)
	require.Equal(t, 404, call("DELETE", url+"/2", "", true).Code)
	require.Equal(t, 422, call("POST", wake, payload, true).Code)
	s.hello.Capabilities = []string{wolCapability}
	require.Equal(t, 409, call("POST", wake, strings.Replace(payload, mac, "02:aa:bb:cc:dd:02", 1), true).Code)
	require.Equal(t, 400, call("POST", wake, strings.Replace(payload, "}", `,"ip":"1.2.3.4"}`, 1), true).Code)
	require.NoError(t, db.Create(&model.OpenWrtClientProfile{ServerID: s.id, Mac: mac, IP: "192.168.1.23"}).Error)
	conns := make(chan *websocket.Conn, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		up := websocket.Upgrader{}
		conn, _ := up.Upgrade(w, r, nil)
		conns <- conn
	}))
	defer srv.Close()
	client, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http"), nil)
	require.NoError(t, err)
	defer client.Close()
	s.conn = <-conns
	defer s.conn.Close()
	require.False(t, s.hello.Management)
	require.Equal(t, 202, call("POST", wake, payload, true).Code)
	frame, err := readFrame(client, legacyReadTimeout)
	require.NoError(t, err)
	a := frame.GetAction()
	require.Equal(t, pb.Action_WAKE_ON_LAN, a.GetAction())
	require.Equal(t, mac, a.GetKey())
	require.Equal(t, s.session, a.GetSession())
	require.Equal(t, "192.168.1.23", a.GetWolIpv4())
	require.Equal(t, 429, call("POST", wake, payload, true).Code)
	for _, status := range []string{"sent", "verified"} {
		s.Lock()
		s.completeLocked(id, status)
		s.Unlock()
		require.Contains(t, call("GET", "operations/"+id, "", true).Body.String(), `"status":"`+status+`"`)
	}
	require.Empty(t, s.pending)
	// Disconnect and unsupported responses cannot turn an intermediate send
	// acknowledgement into a positive confirmation.
	for _, terminal := range []string{"unconfirmed", "unknown", "ok"} {
		key := "wake-" + terminal
		require.NoError(t, db.Create(&model.Operation{ID: key, ServerID: s.id, Status: "pending", Action: pb.Action_WAKE_ON_LAN.String()}).Error)
		s.pending[key] = pendingOperation{action: pb.Action_WAKE_ON_LAN, timer: time.NewTimer(time.Minute)}
		s.completeLocked(key, "sent")
		s.completeLocked(key, terminal)
		s.completeLocked(key, "verified")
		want := terminal
		if want == "ok" {
			want = "unknown"
		}
		require.Contains(t, call("GET", "operations/"+key, "", true).Body.String(), `"status":"`+want+`"`)
	}
	require.Empty(t, s.pending)
	require.NoError(t, db.Model(&model.Operation{}).Where("id=?", id).Update("created_at", time.Now().Add(-time.Minute)).Error)
	require.Equal(t, 409, call("POST", wake, payload, true).Code)
	require.Equal(t, 204, call("DELETE", url+"/1", "", true).Code)
	require.NotContains(t, call("GET", url, "", true).Body.String(), mac)
}
