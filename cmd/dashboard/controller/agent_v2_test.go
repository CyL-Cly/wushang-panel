package controller

import (
	"bytes"
	"math"
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/fstest"
	"time"

	"github.com/CyL-Cly/wushang-panel/model"
	pb "github.com/CyL-Cly/wushang-panel/protocol"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
	"google.golang.org/protobuf/proto"
)

func TestPairingOneShotTLS(t *testing.T) {
	defer setupJWTSessionTest(t)()
	prev := singleton.ServerShared
	singleton.ServerShared = singleton.NewEmptyServerClassForTest()
	defer func() { singleton.ServerShared = prev }()
	db := singleton.DB
	require.NoError(t, db.AutoMigrate(&model.Device{}, &model.Pairing{}, &model.Server{}, &model.Operation{}))
	require.NoError(t, db.Model(&model.User{}).Where("id = ?", 100).Update("role", model.RoleAdmin).Error)
	run := func(scheme, code string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Request = httptest.NewRequest("POST", scheme+"://localhost/api/v2/agent/pair", nil)
		c.Request.Header.Set("X-Pairing-Code", code)
		pair(c)
		return w
	}
	key, expired := token(), token()
	for k, d := range map[string]time.Duration{key: time.Minute, expired: -time.Minute} {
		require.NoError(t, db.Create(&model.Pairing{ID: token()[:20], Name: "paired", Digest: digest(k), ExpiresAt: time.Now().Add(d)}).Error)
	}
	require.Equal(t, 403, run("http", key).Code)
	require.Equal(t, 401, run("https", expired).Code)
	require.Equal(t, 401, run("https", token()).Code)
	first := run("https", key)
	require.Equal(t, 201, first.Code)
	require.Len(t, first.Body.String(), 64)
	require.Equal(t, 401, run("https", key).Code)
	var dev model.Device
	require.NoError(t, db.First(&dev).Error)
	require.Equal(t, digest(first.Body.String()), dev.Digest)
}
func TestDeletePairingCodeDatabaseFailure(t *testing.T) {
	defer setupJWTSessionTest(t)()
	singleton.Conf.JWTSecretKey = jwtSessionTestMasterKey
	db := singleton.DB
	require.NoError(t, db.AutoMigrate(&model.Pairing{}))
	for _, id := range []string{"success", "blocked"} {
		require.NoError(t, db.Create(&model.Pairing{
			ID:        id,
			Digest:    digest(id),
			Name:      id,
			ExpiresAt: time.Now().Add(time.Minute),
		}).Error)
	}

	gin.SetMode(gin.TestMode)
	r := gin.New()
	registerV2(r, func(c *gin.Context) {
		c.Set(model.CtxKeyAuthorizedUser, &model.User{Role: model.RoleAdmin})
		c.Next()
	})
	csrfToken := issueCSRFToken()
	require.NotEmpty(t, csrfToken)
	request := func(id string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodDelete, "https://localhost/api/v2/pairing-codes/"+id, nil)
		req.Header.Set(csrfHeaderName, csrfToken)
		req.AddCookie(&http.Cookie{Name: csrfCookieName, Value: csrfToken})
		r.ServeHTTP(w, req)
		return w
	}
	count := func(id string) int64 {
		var n int64
		require.NoError(t, db.Model(&model.Pairing{}).Where("id = ?", id).Count(&n).Error)
		return n
	}

	require.NoError(t, db.Exec(`CREATE TRIGGER reject_pairing_delete
		BEFORE DELETE ON pairings
		WHEN OLD.id = 'blocked'
		BEGIN
			SELECT RAISE(ABORT, 'forced delete failure');
		END`).Error)
	require.Equal(t, http.StatusInternalServerError, request("blocked").Code)
	require.Equal(t, int64(1), count("blocked"))

	require.Equal(t, http.StatusNoContent, request("success").Code)
	require.Zero(t, count("success"))
	require.Equal(t, http.StatusNoContent, request("missing").Code)

	require.NoError(t, db.Exec("DROP TRIGGER reject_pairing_delete").Error)
	require.Equal(t, http.StatusNoContent, request("blocked").Code)
	require.Zero(t, count("blocked"))
}

func TestGatewayNoLegacyOrAnonymousDetails(t *testing.T) {
	defer setupJWTSessionTest(t)()
	singleton.Conf.JWTSecretKey = jwtSessionTestMasterKey
	gin.SetMode(gin.TestMode)
	r := gin.New()
	routers(r, fstest.MapFS{})
	for _, endpoint := range []string{"/api/v1/ws/terminal", "/api/v1/file", "/api/v1/nat", "/api/v1/user", "/api/v1/token", "/mcp", "/proto.NezhaService/RequestTask"} {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("GET", endpoint, nil))
		require.Equal(t, 404, w.Code, endpoint)
	}
	for _, endpoint := range []string{"/api/v2/agent/connect", "/api/v2/servers/1/processes", "/api/v2/servers/1/task-manager", "/api/v2/audit"} {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("GET", endpoint, nil))
		require.Equal(t, 401, w.Code, endpoint)
	}
}
func TestProtocolAndSnapshot(t *testing.T) {
	f := new(pb.Frame)
	require.NoError(t, proto.Unmarshal([]byte{10, 2, 8, 2}, f))
	require.EqualValues(t, 2, f.GetHello().Version)
	s := deviceSession{wanted: map[string]bool{"processes": true}, tables: map[string]*table{}, partial: map[string]*pb.Snapshot{}}
	const k = "processes"
	require.True(t, s.merge(&pb.Snapshot{Topic: k, Revision: 1, More: true, Rows: []*pb.Row{{Key: "a", Labels: map[string]string{"name": "demo", "identity": "local"}}}}))
	require.Nil(t, s.read(k, 0))
	require.True(t, s.merge(&pb.Snapshot{Topic: k, Revision: 1, Rows: []*pb.Row{{Key: "b"}}}))
	require.True(t, s.merge(&pb.Snapshot{Topic: k, Revision: 2, Delta: true, Removed: []string{"b"}, Rows: []*pb.Row{{Key: "a", Metrics: map[string]float64{"cpu": 2}}}}))
	v := s.read(k, 1)
	require.Len(t, v.Rows, 1)
	require.Equal(t, map[string]string{"name": "demo"}, v.Rows["a"].Labels)
	require.False(t, s.merge(&pb.Snapshot{Topic: k, Revision: 4, Delta: true}))
	require.False(t, s.merge(&pb.Snapshot{Topic: k, Revision: 3, Rows: []*pb.Row{{Key: "c", Metrics: map[string]float64{"cpu": math.NaN()}}}}))
}
func TestProbeLease(t *testing.T) {
	s := deviceSession{probes: map[uint64]probeLease{1: {1, time.Now().Add(time.Minute)}}}
	require.False(t, s.acceptProbe(&pb.ProbeResult{Id: 1, Type: 2}))
	require.True(t, s.acceptProbe(&pb.ProbeResult{Id: 1, Type: 1}))
	require.False(t, s.acceptProbe(&pb.ProbeResult{Id: 1, Type: 1}))
}
func TestManageRejectsUnrecognizedInput(t *testing.T) {
	for _, body := range []string{`{"action":1,"command":"no"}`, `{"id":"012345678901234567890123456789012345","action":200}`, `{} {}`} {
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Request = httptest.NewRequest("POST", "/", bytes.NewBufferString(body))
		manage("processes")(c)
		require.Equal(t, 400, w.Code)
	}
}
