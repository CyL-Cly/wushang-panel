package controller

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
	"golang.org/x/crypto/bcrypt"

	"github.com/CyL-Cly/wushang-panel/cmd/dashboard/controller/waf"
	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

func TestTrustedProxyChain(t *testing.T) {
	defer setupJWTSessionTest(t)()
	singleton.Conf.WebRealIPHeader = "X-Forwarded-For"
	singleton.Conf.AgentRealIPHeader = "X-Agent-Forwarded"
	get := func(path, peer, header string, vals ...string) string {
		c, _ := gin.CreateTestContext(httptest.NewRecorder())
		c.Request = httptest.NewRequest("GET", path, nil)
		c.Request.RemoteAddr = peer + ":80"
		for _, v := range vals {
			c.Request.Header.Add(header, v)
		}
		waf.RealIp(c)
		return c.GetString(model.CtxKeyRealIPStr)
	}
	const xff = "X-Forwarded-For"
	require.Equal(t, "10.1.2.3", get("/", "10.1.2.3", xff, "8.8.8.8"))
	singleton.Conf.TrustedProxies = []string{"10.0.0.0/8", "fd00::/8"}
	require.Equal(t, "192.0.2.1", get("/", "192.0.2.1", xff, "8.8.8.8"))
	require.Equal(t, "192.0.2.1", get("/", "10.1.2.3", xff, "8.8.8.8", "192.0.2.1, fd00::1"))
	require.Equal(t, "10.1.2.3", get("/", "10.1.2.3", xff, "192.0.2.1, invalid"))
	require.Equal(t, "10.1.2.3", get("/api/v2/agent/pair", "10.1.2.3", xff, "8.8.8.8"))
	require.Equal(t, "8.8.8.8", get("/api/v2/agent/pair", "10.1.2.3", "X-Agent-Forwarded", "8.8.8.8"))
}

func TestScopedWAFCapAndManualBan(t *testing.T) {
	defer setupJWTSessionTest(t)()
	db := singleton.DB
	ip := "192.0.2.12"
	for i := 0; i < 5; i++ {
		require.NoError(t, model.CheckIP(db, ip))
		require.NoError(t, model.BlockIP(db, ip, model.WAFBlockReasonTypeLoginFail, model.BlockIDUnknownUser))
	}
	require.Error(t, model.CheckIP(db, ip, model.WAFBlockReasonTypeLoginFail))
	require.NoError(t, model.CheckIP(db, ip, model.WAFBlockReasonTypeAgentAuthFail))
	require.NoError(t, db.Model(&model.WAF{}).Where("block_identifier = ?", model.BlockIDUnknownUser).Updates(map[string]any{"count": 10000, "block_timestamp": time.Now().Unix() - 1801}).Error)
	require.NoError(t, model.CheckIP(db, ip))
	require.NoError(t, model.BlockIP(db, ip, model.WAFBlockReasonTypeManual, model.BlockIDManual))
	require.Error(t, model.CheckIP(db, ip, 0))
}

func TestAccountAttemptsAcrossIPs(t *testing.T) {
	defer setupJWTSessionTest(t)()
	hash, err := bcrypt.GenerateFromPassword([]byte("correct"), bcrypt.MinCost)
	require.NoError(t, err)
	require.NoError(t, singleton.DB.Model(&model.User{}).Where("id = 100").Updates(map[string]any{"username": "audit-test", "password": string(hash)}).Error)
	defer accountAttempts.reset(digest("audit-test"))
	for i := 0; i <= accountAttempts.limit; i++ {
		c := newCtxForUser(0, fmt.Sprintf("192.0.2.%d", i+1), "ua")
		password := "wrong"
		if i == accountAttempts.limit {
			password = "correct"
		}
		c.Request = httptest.NewRequest("POST", "/api/v1/login", strings.NewReader(fmt.Sprintf(`{"username":"audit-test","password":%q}`, password)))
		c.Request.Header.Set("Content-Type", "application/json")
		_, err := authenticator()(c)
		require.Error(t, err)
	}
}

func TestSecureSessionAndDebugRoutes(t *testing.T) {
	defer setupJWTSessionTest(t)()
	singleton.Conf.Debug = true
	singleton.Conf.JWTSecretKey = jwtSessionTestMasterKey
	hash, err := bcrypt.GenerateFromPassword([]byte("correct"), bcrypt.MinCost)
	require.NoError(t, err)
	require.NoError(t, singleton.DB.Model(&model.User{}).Where("id = 100").Updates(map[string]any{"role": model.RoleAdmin, "password": string(hash)}).Error)
	r := ServeWeb(fstest.MapFS{})
	run := func(method, path, body string, cookies ...*http.Cookie) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		req := httptest.NewRequest(method, "https://localhost"+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		for _, cookie := range cookies {
			req.AddCookie(cookie)
		}
		r.ServeHTTP(w, req)
		return w
	}
	require.Equal(t, 404, run("GET", "/debug/pprof/heap", "").Code)
	w := run("POST", "/api/v1/login", `{"username":"victim","password":"correct"}`)
	var session *http.Cookie
	for _, cookie := range w.Result().Cookies() {
		if cookie.Name == secureSessionCookie {
			session = cookie
		}
	}
	require.NotNil(t, session, w.Body.String())
	require.True(t, session.Secure && session.HttpOnly && session.Path == "/" && session.Domain == "")
	legacy := &http.Cookie{Name: "nz-jwt", Value: session.Value}
	require.Equal(t, 401, run("GET", "/api/v2/audit", "", legacy).Code)
	require.NoError(t, singleton.DB.AutoMigrate(&model.Operation{}))
	require.Equal(t, 200, run("GET", "/api/v2/audit", "", session).Code)
	legacy.Value = "garbage"
	require.Equal(t, 200, run("GET", "/api/v2/audit", "", legacy, session).Code)
}

func TestPairFailuresConfinedToPairing(t *testing.T) {
	defer setupJWTSessionTest(t)()
	singleton.Conf.JWTSecretKey = jwtSessionTestMasterKey
	r := ServeWeb(fstest.MapFS{})
	for i := 0; i < 6; i++ {
		w := httptest.NewRecorder()
		req := httptest.NewRequest("POST", "https://localhost/api/v2/agent/pair", nil)
		req.RemoteAddr = "192.0.2.123:1234"
		req.Header.Set(agentReleaseHeader, "3/windows/2.2.12")
		r.ServeHTTP(w, req)
		if i < 5 {
			require.Equal(t, 401, w.Code)
		} else {
			require.Equal(t, 403, w.Code)
		}
	}
	require.NoError(t, model.CheckIP(singleton.DB, "192.0.2.123", 0))
}
