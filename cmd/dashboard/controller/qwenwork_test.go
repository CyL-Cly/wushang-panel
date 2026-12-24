package controller

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/CyL-Cly/wushang-panel/model"
	pb "github.com/CyL-Cly/wushang-panel/protocol"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
	"github.com/stretchr/testify/require"
)

func TestInstallQwenWork(t *testing.T) {
	defer setupJWTSessionTest(t)()
	require.NoError(t, singleton.DB.AutoMigrate(&model.Operation{}))
	singleton.Conf.JWTSecretKey = jwtSessionTestMasterKey
	r := gin.New()
	registerV2(r, func(c *gin.Context) {
		c.Set(model.CtxKeyAuthorizedUser, &model.User{Role: model.RoleAdmin})
		c.Next()
	})
	const id = "1208b155-7b58-4e02-a72b-b08e3bf097cc"
	const body = `{"id":"` + id + `"}`
	const base = "https://localhost/api/v2/servers/948/"
	csrf := issueCSRFToken()
	post := func(payload string, auth bool) *httptest.ResponseRecorder {
		req := httptest.NewRequest("POST", base+"install-qwenwork", strings.NewReader(payload))
		if auth {
			req.Header.Set(csrfHeaderName, csrf)
			req.AddCookie(&http.Cookie{Name: csrfCookieName, Value: csrf})
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}
	require.Equal(t, 403, post(body, false).Code)
	require.Equal(t, 400, post(`{"id":"`+id+`","url":"https://example.org"}`, true).Code)
	require.Equal(t, 400, post(`{"id":"bad"}`, true).Code)
	require.Equal(t, 503, post(body, true).Code)
	s := &deviceSession{id: 948, session: token(), hello: &pb.Hello{Platform: "windows"}, pending: map[string]pendingOperation{}}
	gateway.Lock()
	gateway.nodes[s.id] = s
	gateway.Unlock()
	defer func() { gateway.Lock(); delete(gateway.nodes, s.id); gateway.Unlock() }()
	require.JSONEq(t, `{"status":"unsupported"}`, post(body, true).Body.String())
	s.hello.Capabilities = []string{"install-qwenwork-v1"}
	require.JSONEq(t, `{"status":"denied"}`, post(body, true).Body.String())
	s.hello.Management = true
	s.hello.Platform = "linux"
	require.JSONEq(t, `{"status":"unsupported"}`, post(body, true).Body.String())
	s.hello.Platform = "windows"
	conns := make(chan *websocket.Conn, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		up := websocket.Upgrader{}
		conn, _ := up.Upgrade(w, r, nil)
		conns <- conn
	}))
	defer server.Close()
	client, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http"), nil)
	require.NoError(t, err)
	defer client.Close()
	s.conn = <-conns
	defer s.conn.Close()
	require.Equal(t, 202, post(body, true).Code)
	frame, err := readFrame(client, legacyReadTimeout)
	require.NoError(t, err)
	a := frame.GetAction()
	require.Equal(t, pb.Action_INSTALL_QWENWORK, a.GetAction())
	require.Equal(t, s.session, a.GetSession())
	require.Empty(t, a.GetKey())
	require.Equal(t, id, a.GetId())
	require.JSONEq(t, `{"status":"busy"}`, post(body, true).Body.String())
	s.Lock()
	s.completeLocked(id, "verify_failed")
	s.completeLocked(id, "ok")
	s.Unlock()
	require.Equal(t, 409, post(body, true).Code)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest("GET", base+"operations/"+id, nil))
	require.Equal(t, 200, w.Code)
	require.Contains(t, w.Body.String(), `"action":"INSTALL_QWENWORK"`)
	require.Contains(t, w.Body.String(), `"status":"verify_failed"`)
}
