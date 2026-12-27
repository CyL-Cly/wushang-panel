package controller

import (
	"encoding/json"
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
	frame, err := readFrame(client, legacyReadTimeout)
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

func TestCheckAllAgentUpdatesStreamsResults(t *testing.T) {
	defer setupJWTSessionTest(t)()
	// Plain sqlite ":memory:" databases are per-connection. This test queries the
	// DB concurrently (WebSocket sessionStillValid vs runUpdateBatch goroutines),
	// so pin the pool to one connection; otherwise new pool connections get empty
	// databases and fail with "no such table: jwt_sessions" / "devices".
	sqlDB, err := singleton.DB.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1)
	require.NoError(t, singleton.DB.AutoMigrate(&model.Server{}, &model.Device{}))
	singleton.Conf.JWTSecretKey = jwtSessionTestMasterKey
	originalServers := singleton.ServerShared
	servers := singleton.NewServerClass()
	singleton.ServerShared = servers
	defer func() { singleton.ServerShared = originalServers }()
	for _, item := range []struct {
		id   uint64
		name string
	}{{11, "在线"}, {12, "离线"}, {13, "不支持"}} {
		node := &model.Server{Common: model.Common{ID: item.id}, Name: item.name, UUID: token()[:32]}
		model.InitServer(node)
		servers.Update(node, node.UUID)
	}

	admin := model.User{Common: model.Common{ID: 101}, Username: "stream-admin", Role: model.RoleAdmin, TokenVersion: 7}
	require.NoError(t, singleton.DB.Create(&admin).Error)
	const streamKey = "test-admin-stream"
	require.NoError(t, singleton.DB.Create(&model.JWTSession{KeyID: streamKey, UserID: admin.ID, TokenVersion: 7, ExpiresAt: time.Now().Add(time.Hour)}).Error)
	r := gin.New()
	registerV2(r, func(c *gin.Context) {
		c.Set(model.CtxKeyAuthorizedUser, &admin)
		c.Set(jwtClaimKeyID, streamKey)
		c.Next()
	})
	web := httptest.NewServer(r)
	defer web.Close()
	InitUpgrader()

	origin := "https://" + strings.TrimPrefix(web.URL, "http://")
	headers := http.Header{"Origin": []string{origin}, "X-Forwarded-Proto": []string{"https"}}
	stream, _, err := websocket.DefaultDialer.Dial(
		"ws"+strings.TrimPrefix(web.URL, "http")+"/api/v2/ws/update-checks", headers,
	)
	require.NoError(t, err)
	defer stream.Close()

	csrf := issueCSRFToken()
	postBatch := func(payload string, auth bool) *httptest.ResponseRecorder {
		req := httptest.NewRequest("POST", "https://localhost/api/v2/servers/check-update", strings.NewReader(payload))
		if auth {
			req.Header.Set(csrfHeaderName, csrf)
			req.AddCookie(&http.Cookie{Name: csrfCookieName, Value: csrf})
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}
	const batch = "1208b155-7b58-4e02-a72b-b08e3bf097cc"
	require.Equal(t, 403, postBatch(`{"id":"`+batch+`"}`, false).Code)
	require.Equal(t, 400, postBatch(`{"id":"bad"}`, true).Code)

	conns := make(chan *websocket.Conn, 1)
	agentServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		up := websocket.Upgrader{}
		conn, _ := up.Upgrade(w, r, nil)
		conns <- conn
	}))
	defer agentServer.Close()
	agentClient, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(agentServer.URL, "http"), nil)
	require.NoError(t, err)
	defer agentClient.Close()

	// 11：在线且支持更新检查，等测试主动回复；12：离线；13：不支持主动检查。
	s11 := &deviceSession{id: 11, session: token(), conn: <-conns, hello: &pb.Hello{Capabilities: []string{"update-check-v1"}}}
	defer s11.conn.Close()
	s13 := &deviceSession{id: 13, session: token(), hello: &pb.Hello{}}
	gateway.Lock()
	gateway.nodes[s11.id] = s11
	gateway.nodes[s13.id] = s13
	gateway.Unlock()
	defer func() {
		gateway.Lock()
		delete(gateway.nodes, s11.id)
		delete(gateway.nodes, s13.id)
		gateway.Unlock()
	}()

	w := postBatch(`{"id":"`+batch+`"}`, true)
	require.Equal(t, http.StatusAccepted, w.Code)
	require.JSONEq(t, `{"id":"`+batch+`","total":3}`, w.Body.String())

	type event struct {
		Type     string `json:"type"`
		ID       string `json:"id"`
		ServerID uint64 `json:"server_id"`
		Name     string `json:"name"`
		Status   string `json:"status"`
		Latest   string `json:"latest"`
		Done     int    `json:"done"`
		Total    int    `json:"total"`
	}
	readEvent := func() event {
		t.Helper()
		stream.SetReadDeadline(time.Now().Add(2 * time.Second))
		_, data, err := stream.ReadMessage()
		require.NoError(t, err)
		var ev event
		require.NoError(t, json.Unmarshal(data, &ev))
		return ev
	}

	// 11 还在等待 Agent 回复时，另外两台的结果已经逐条推送过来。
	early := map[uint64]event{}
	doneSeen := map[int]bool{}
	for range 2 {
		ev := readEvent()
		require.Equal(t, "update-check", ev.Type)
		require.Equal(t, batch, ev.ID)
		require.Equal(t, 3, ev.Total)
		early[ev.ServerID] = ev
		doneSeen[ev.Done] = true
	}
	require.Equal(t, "offline", early[12].Status)
	require.Equal(t, "离线", early[12].Name)
	require.Equal(t, "unsupported", early[13].Status)
	require.True(t, doneSeen[1] && doneSeen[2])

	frame, err := readFrame(agentClient, legacyReadTimeout)
	require.NoError(t, err)
	checkID := frame.GetUpdateCheck().GetId()
	require.Len(t, checkID, 32)
	s11.handleUpdateResult(&pb.UpdateCheckResult{Id: checkID, Status: "requested", Latest: "2.2.0"})

	third := readEvent()
	require.Equal(t, "update-check", third.Type)
	require.Equal(t, uint64(11), third.ServerID)
	require.Equal(t, "requested", third.Status)
	require.Equal(t, "2.2.0", third.Latest)
	require.Equal(t, 3, third.Done)

	done := readEvent()
	require.Equal(t, "update-check-done", done.Type)
	require.Equal(t, batch, done.ID)
	require.Equal(t, 3, done.Total)

	// A live admin stream must not send another event once privileges change.
	require.NoError(t, singleton.DB.Model(&model.User{}).Where("id = ?", admin.ID).Update("role", model.RoleMember).Error)
	updateChecks.publish(updateCheckEvent{Type: updateCheckEventResult, ID: "after-demotion"})
	stream.SetReadDeadline(time.Now().Add(2 * time.Second))
	_, _, err = stream.ReadMessage()
	require.Error(t, err)
}

func TestUpdateChecksHubPublishesToSubscribers(t *testing.T) {
	hub := &updateCheckHub{subs: make(map[uint64]chan updateCheckEvent)}
	id, events := hub.subscribe()
	hub.publish(updateCheckEvent{Type: updateCheckEventResult, ID: "batch", ServerID: 7, Status: "current"})
	select {
	case ev := <-events:
		require.Equal(t, uint64(7), ev.ServerID)
		require.Equal(t, "current", ev.Status)
	default:
		t.Fatal("subscriber received nothing")
	}
	hub.unsubscribe(id)
	if _, ok := <-events; ok {
		t.Fatal("channel must be closed after unsubscribe")
	}
}
