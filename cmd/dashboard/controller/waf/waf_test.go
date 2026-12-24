package waf

import (
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

func withConf(t *testing.T, conf *model.Config) {
	t.Helper()
	prev := singleton.Conf
	if conf == nil {
		singleton.Conf = nil
	} else {
		singleton.Conf = &singleton.ConfigClass{Config: conf}
	}
	t.Cleanup(func() { singleton.Conf = prev })
}

func newRequestContext(remoteAddr, path string, headers map[string]string) *gin.Context {
	gin.SetMode(gin.TestMode)
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest(http.MethodPost, path, nil)
	c.Request.RemoteAddr = remoteAddr
	for name, value := range headers {
		c.Request.Header.Set(name, value)
	}
	return c
}

func TestTrustedProxy(t *testing.T) {
	withConf(t, nil)
	require.False(t, TrustedProxy(netip.MustParseAddr("10.0.0.1")), "no config means no trusted proxy")

	withConf(t, &model.Config{TrustedProxies: []string{"10.0.0.0/8", " 192.168.1.0/24 ", "not-a-prefix", ""}})
	require.True(t, TrustedProxy(netip.MustParseAddr("10.1.2.3")))
	require.True(t, TrustedProxy(netip.MustParseAddr("192.168.1.7")))
	require.True(t, TrustedProxy(netip.MustParseAddr("::ffff:10.1.2.3")), "v4-mapped addresses must unmap")
	require.False(t, TrustedProxy(netip.MustParseAddr("8.8.8.8")))
	require.False(t, TrustedProxy(netip.MustParseAddr("192.168.2.7")))
	require.False(t, TrustedProxy(netip.Addr{}), "invalid address is never trusted")
}

func TestRequestIPNeverTrustsAnUntrustedPeer(t *testing.T) {
	conf := &model.Config{TrustedProxies: []string{"10.0.0.0/8"}}
	// Promoted fields cannot be set inside a composite literal under the
	// module's language version, so assign them explicitly.
	conf.WebRealIPHeader = "X-Forwarded-For"
	conf.AgentRealIPHeader = "X-Agent-IP"
	withConf(t, conf)

	cases := []struct {
		name       string
		remoteAddr string
		path       string
		headers    map[string]string
		expected   string
	}{
		{
			name:       "untrusted peer cannot spoof",
			remoteAddr: "203.0.113.9:5000",
			path:       "/api/v1/login",
			headers:    map[string]string{"X-Forwarded-For": "1.2.3.4"},
			expected:   "203.0.113.9",
		},
		{
			name:       "trusted peer forwards the first untrusted hop",
			remoteAddr: "10.0.0.5:5000",
			path:       "/api/v1/login",
			headers:    map[string]string{"X-Forwarded-For": "1.2.3.4, 10.0.0.6"},
			expected:   "1.2.3.4",
		},
		{
			name:       "every hop trusted falls back to the peer",
			remoteAddr: "10.0.0.5:5000",
			path:       "/api/v1/login",
			headers:    map[string]string{"X-Forwarded-For": "10.0.0.6, 10.0.0.7"},
			expected:   "10.0.0.5",
		},
		{
			name:       "malformed hop falls back to the peer",
			remoteAddr: "10.0.0.5:5000",
			path:       "/api/v1/login",
			headers:    map[string]string{"X-Forwarded-For": "1.2.3.4, bogus"},
			expected:   "10.0.0.5",
		},
		{
			name:       "zoned hop falls back to the peer",
			remoteAddr: "10.0.0.5:5000",
			path:       "/api/v1/login",
			headers:    map[string]string{"X-Forwarded-For": "fe80::1%eth0"},
			expected:   "10.0.0.5",
		},
		{
			name:       "oversized header falls back to the peer",
			remoteAddr: "10.0.0.5:5000",
			path:       "/api/v1/login",
			headers:    map[string]string{"X-Forwarded-For": strings.Repeat("1", 5000)},
			expected:   "10.0.0.5",
		},
		{
			name:       "agent path uses the agent header",
			remoteAddr: "10.0.0.5:5000",
			path:       "/api/v2/agent/pair",
			headers:    map[string]string{"X-Forwarded-For": "1.2.3.4", "X-Agent-IP": "5.6.7.8"},
			expected:   "5.6.7.8",
		},
		{
			// net/http always supplies host:port, so this only documents the
			// fallback: gin returns an empty remote IP and nothing is derived
			// from a header.
			name:       "unparsable peer address yields no address",
			remoteAddr: "garbage",
			path:       "/api/v1/login",
			headers:    map[string]string{"X-Forwarded-For": "1.2.3.4"},
			expected:   "",
		},
	}

	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			require.Equal(t, test.expected, requestIP(newRequestContext(test.remoteAddr, test.path, test.headers)))
		})
	}

	// No configured header means the peer address is always used.
	withConf(t, &model.Config{TrustedProxies: []string{"10.0.0.0/8"}})
	require.Equal(t, "10.0.0.5",
		requestIP(newRequestContext("10.0.0.5:5000", "/api/v1/login", map[string]string{"X-Forwarded-For": "1.2.3.4"})))

	// An explicit "use the peer IP" setting disables header parsing entirely.
	peerOnly := &model.Config{TrustedProxies: []string{"10.0.0.0/8"}}
	peerOnly.WebRealIPHeader = model.ConfigUsePeerIP
	withConf(t, peerOnly)
	require.Equal(t, "10.0.0.5",
		requestIP(newRequestContext("10.0.0.5:5000", "/api/v1/login", map[string]string{"X-Forwarded-For": "1.2.3.4"})))
}

func TestWafBlocksManualBansAndScopesAutomaticBans(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.AutoMigrate(&model.WAF{}))
	prevDB := singleton.DB
	singleton.DB = db
	t.Cleanup(func() { singleton.DB = prevDB })
	withConf(t, &model.Config{})

	const (
		manualIP = "198.51.100.7"
		tokenIP  = "198.51.100.8"
		loginIP  = "198.51.100.9"
	)
	require.NoError(t, model.BlockIP(db, manualIP, model.WAFBlockReasonTypeManual, model.BlockIDManual))
	for range 5 {
		require.NoError(t, model.BlockIP(db, tokenIP, model.WAFBlockReasonTypeBruteForceToken, model.BlockIDToken))
		require.NoError(t, model.BlockIP(db, loginIP, model.WAFBlockReasonTypeLoginFail, model.BlockIDUnknownUser))
	}

	reached := false
	handler := func(c *gin.Context) {
		reached = true
		c.String(http.StatusOK, "ok")
	}
	r := gin.New()
	r.Use(RealIp)
	r.POST("/api/v1/login", Waf, handler)
	r.POST("/api/v1/oauth2/callback", Waf, handler)
	r.POST("/api/v1/settings", Waf, handler)

	do := func(ip, path string) *httptest.ResponseRecorder {
		reached = false
		w := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, path, nil)
		req.RemoteAddr = ip + ":40000"
		r.ServeHTTP(w, req)
		return w
	}

	// A manual ban applies everywhere.
	for _, path := range []string{"/api/v1/login", "/api/v1/oauth2/callback", "/api/v1/settings"} {
		w := do(manualIP, path)
		require.Equal(t, http.StatusForbidden, w.Code, path)
		require.Contains(t, w.Body.String(), "you were blocked by nezha WAF", path)
		require.False(t, reached, path)
	}

	// Repeated token failures must not block the login flow: automatic bans are
	// limited to the flow that produced them.
	w := do(tokenIP, "/api/v1/login")
	require.Equal(t, http.StatusOK, w.Code)
	require.True(t, reached)

	// Repeated login failures block the login flow only.
	w = do(loginIP, "/api/v1/login")
	require.Equal(t, http.StatusForbidden, w.Code)
	require.False(t, reached)
	w = do(loginIP, "/api/v1/settings")
	require.Equal(t, http.StatusOK, w.Code)
	require.True(t, reached)

	// An unknown address is never blocked.
	w = do("203.0.113.55", "/api/v1/login")
	require.Equal(t, http.StatusOK, w.Code)
	require.True(t, reached)
}

func TestShowBlockPage(t *testing.T) {
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	ShowBlockPage(c, nil)
	require.Equal(t, http.StatusForbidden, w.Code)
	require.Contains(t, w.Header().Get("Content-Type"), "text/html")
	require.Contains(t, w.Body.String(), "you were blocked by nezha WAF")

	w = httptest.NewRecorder()
	c, _ = gin.CreateTestContext(w)
	ShowBlockPage(c, http.ErrAbortHandler)
	require.Equal(t, http.StatusForbidden, w.Code)
	require.Contains(t, w.Body.String(), http.ErrAbortHandler.Error())
	require.True(t, c.IsAborted())
}
