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

func TestAgentUpdateRequest(t *testing.T) {
	defer setupJWTSessionTest(t)()
	singleton.Conf.JWTSecretKey = jwtSessionTestMasterKey
	r := gin.New()
	registerV2(r, func(c *gin.Context) {
		c.Set(model.CtxKeyAuthorizedUser, &model.User{Role: model.RoleAdmin})
		c.Next()
	})
	csrf := issueCSRFToken()
	post := func(auth bool) *httptest.ResponseRecorder {
		req := httptest.NewRequest("POST", "https://localhost/api/v2/servers/937/check-update", nil)
		if auth {
			req.Header.Set(csrfHeaderName, csrf)
			req.AddCookie(&http.Cookie{Name: csrfCookieName, Value: csrf})
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}
	require.Equal(t, 403, post(false).Code)
	require.Equal(t, 503, post(true).Code)
	s := &deviceSession{id: 937, hello: &pb.Hello{}}
	gateway.Lock()
	gateway.nodes[s.id] = s
	gateway.Unlock()
	defer func() { gateway.Lock(); delete(gateway.nodes, s.id); gateway.Unlock() }()
	require.JSONEq(t, `{"status":"unsupported"}`, post(true).Body.String())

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
	s.hello.Capabilities = []string{"update-check-v1"}
	done := make(chan *httptest.ResponseRecorder, 1)
	go func() { done <- post(true) }()
	frame, err := readFrame(client)
	require.NoError(t, err)
	id := frame.GetUpdateCheck().GetId()
	require.Len(t, id, 32)
	require.JSONEq(t, `{"status":"busy"}`, post(true).Body.String())
	s.handleUpdateResult(&pb.UpdateCheckResult{Id: "expired", Status: "failed"})
	s.handleUpdateResult(&pb.UpdateCheckResult{Id: id, Status: "requested", Latest: "2.2.0"})
	select {
	case w := <-done:
		require.JSONEq(t, `{"status":"requested","latest":"2.2.0"}`, w.Body.String())
	case <-time.After(time.Second):
		t.Fatal("no update reply")
	}
	require.Nil(t, s.update)
}
