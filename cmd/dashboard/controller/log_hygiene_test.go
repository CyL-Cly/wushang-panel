package controller

import (
	"bytes"
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/patrickmn/go-cache"
	"github.com/stretchr/testify/require"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/pkg/i18n"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

const (
	synthCode  = "SYNTHETIC_CODE_123"
	synthState = "SYNTHETIC_STATE_456"
	synthToken = "SYNTH_TOK_789"
)

var syntheticSecrets = []string{
	synthCode, synthState, synthToken,
	"SYNTH_ACCESS_TOK_111", "SYNTH_ID_TOK_222", "SYNTH_REFRESH_TOK_333",
	"SYNTH_SECRET_VAL_444", "SYNTH_PASSWORD_VAL_555", "SYNTH_KEY_VAL_666",
	"SYNTH_SIGNATURE_VAL_777", "SYNTH_SIG_VAL_888",
}

func assertNoSyntheticSecrets(t *testing.T, logs string) {
	t.Helper()
	for _, secret := range syntheticSecrets {
		require.NotContains(t, logs, secret, "synthetic secret leaked into log output: %q", logs)
	}
}

func clearMyWebEnv(t *testing.T) {
	t.Helper()
	t.Setenv("WUSHANG_MYWEB_ORIGIN", "")
	t.Setenv("WUSHANG_MYWEB_SUBJECT", "")
	t.Setenv("WUSHANG_MYWEB_SECRET", "")
	t.Setenv("WUSHANG_MYWEB_ISSUER", "")
}

func setupLogHygieneServeWeb(t *testing.T, dist fs.FS) (http.Handler, *bytes.Buffer) {
	t.Helper()

	baseCleanup := setupJWTSessionTest(t)
	originalLocalizer := singleton.Localizer
	originalCache := singleton.Cache
	originalServers := singleton.ServerShared
	if singleton.Localizer == nil {
		singleton.Localizer = i18n.NewLocalizer("en_US", "nezha", "translations", i18n.Translations)
	}
	singleton.Cache = cache.New(time.Minute, time.Minute)
	require.NoError(t, singleton.DB.AutoMigrate(&model.Server{}))
	singleton.ServerShared = singleton.NewServerClass()

	var logBuf bytes.Buffer
	prevGinWriter := gin.DefaultWriter
	prevGinMode := gin.Mode()
	gin.DefaultWriter = &logBuf

	t.Cleanup(func() {
		gin.DefaultWriter = prevGinWriter
		gin.SetMode(prevGinMode)
		singleton.Localizer = originalLocalizer
		singleton.Cache = originalCache
		singleton.ServerShared = originalServers
		baseCleanup()
	})

	singleton.Conf.JWTSecretKey = jwtSessionTestMasterKey
	singleton.Conf.JWTTimeout = 1
	singleton.Conf.UserTemplate = "user-dist"
	singleton.Conf.AdminTemplate = "admin-dist"

	t.Chdir(t.TempDir())
	h := ServeWeb(dist)
	return h, &logBuf
}

func newLogHygieneLoggerEngine(out *bytes.Buffer, register func(*gin.Engine)) *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(gin.LoggerWithConfig(gin.LoggerConfig{
		Formatter: dashboardAccessLogFormatter,
		Skip:      shouldSkipAccessLog,
		Output:    out,
	}))
	if register != nil {
		register(r)
	}
	return r
}

// TestLogHygieneOAuth2AndSSOCallbackRedaction exercises the full ServeWeb stack.
func TestLogHygieneOAuth2AndSSOCallbackRedaction(t *testing.T) {
	clearMyWebEnv(t)
	absDist, err := filepath.Abs("..")
	require.NoError(t, err)
	realDist := os.DirFS(absDist)
	_, err = fs.Stat(realDist, "user-dist/logo.svg")
	require.NoError(t, err, "expected cmd/dashboard/user-dist/logo.svg in repository")

	h, logBuf := setupLogHygieneServeWeb(t, realDist)

	do := func(method, target string) (*httptest.ResponseRecorder, string) {
		logBuf.Reset()
		w := httptest.NewRecorder()
		req := httptest.NewRequest(method, target, nil)
		h.ServeHTTP(w, req)
		return w, logBuf.String()
	}

	secretQuery := "code=" + synthCode + "&state=" + synthState + "&token=" + synthToken

	// 1. OAuth2 callback with sensitive values is logged and redacted.
	w, logs := do(http.MethodGet, "/api/v1/oauth2/callback?"+secretQuery)
	require.NotEqual(t, http.StatusInternalServerError, w.Code)
	require.Contains(t, logs, "/api/v1/oauth2/callback")
	require.Contains(t, logs, "[REDACTED]")
	assertNoSyntheticSecrets(t, logs)

	// 2. /api/sso/callback (unconfigured -> 404) is still logged, not skipped, and redacted.
	w, logs = do(http.MethodGet, "/api/sso/callback?"+secretQuery)
	require.Equal(t, http.StatusNotFound, w.Code)
	require.Contains(t, logs, "404")
	require.Contains(t, logs, "/api/sso/callback")
	require.Contains(t, logs, "[REDACTED]")
	assertNoSyntheticSecrets(t, logs)

	// 3. Generic API route with every sensitive query name plus non-sensitive diagnostics.
	pairs := [][2]string{
		{"code", synthCode},
		{"state", synthState},
		{"token", synthToken},
		{"access_token", syntheticSecrets[3]},
		{"id_token", syntheticSecrets[4]},
		{"refresh_token", syntheticSecrets[5]},
		{"secret", syntheticSecrets[6]},
		{"password", syntheticSecrets[7]},
		{"key", syntheticSecrets[8]},
		{"signature", syntheticSecrets[9]},
		{"sig", syntheticSecrets[10]},
	}
	parts := make([]string, 0, len(pairs)+2)
	for _, kv := range pairs {
		parts = append(parts, kv[0]+"="+kv[1])
	}
	parts = append(parts, "metric=cpu", "period=1d")

	w, logs = do(http.MethodGet, "/api/v1/nonexistent-endpoint?"+strings.Join(parts, "&"))
	require.Equal(t, http.StatusNotFound, w.Code)
	require.Contains(t, logs, "404")
	require.Contains(t, logs, "metric=cpu")
	require.Contains(t, logs, "period=1d")
	for _, kv := range pairs {
		require.Contains(t, logs, kv[0]+"=[REDACTED]")
	}
	assertNoSyntheticSecrets(t, logs)

	// 4. Metrics endpoint keeps non-sensitive metric & period readable, redacts token.
	_, logs = do(http.MethodGet, "/api/v1/server/7/metrics?metric=cpu&period=1d")
	require.Contains(t, logs, "metric=cpu")
	require.Contains(t, logs, "period=1d")

	_, logs = do(http.MethodGet, "/api/v1/server/7/metrics?metric=cpu&token="+synthToken+"&period=1d")
	require.Contains(t, logs, "metric=cpu")
	require.Contains(t, logs, "period=1d")
	require.Contains(t, logs, "token=[REDACTED]")
	assertNoSyntheticSecrets(t, logs)

	// 5. Non-API SPA page also redacts secrets while keeping diagnostics.
	_, logs = do(http.MethodGet, "/?code="+synthCode+"&metric=cpu")
	require.Contains(t, logs, "metric=cpu")
	assertNoSyntheticSecrets(t, logs)
}

func TestLogHygieneAuthCallbackErrorsEmitRedactedLogs(t *testing.T) {
	secretQuery := "code=" + synthCode + "&state=" + synthState + "&token=" + synthToken

	t.Run("ServeWeb SSO callback 400", func(t *testing.T) {
		t.Setenv("WUSHANG_MYWEB_ORIGIN", "https://sso.example.com")
		t.Setenv("WUSHANG_MYWEB_SUBJECT", "subject-1")
		t.Setenv("WUSHANG_MYWEB_SECRET", "synthetic-sso-client-secret")
		t.Setenv("WUSHANG_MYWEB_ISSUER", "https://sso.example.com")
		h, logBuf := setupLogHygieneServeWeb(t, fstest.MapFS{})

		w := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "https://sso.example.com/api/sso/callback?"+secretQuery, nil)
		h.ServeHTTP(w, req)

		require.Equal(t, http.StatusBadRequest, w.Code)
		logs := logBuf.String()
		require.Contains(t, logs, "400")
		require.Contains(t, logs, "/api/sso/callback")
		require.Contains(t, logs, "[REDACTED]")
		assertNoSyntheticSecrets(t, logs)
	})

	t.Run("ServeWeb OAuth2 callback 403 WAF block", func(t *testing.T) {
		clearMyWebEnv(t)
		h, logBuf := setupLogHygieneServeWeb(t, fstest.MapFS{})
		require.NoError(t, model.BlockIP(singleton.DB, "192.0.2.77", model.WAFBlockReasonTypeManual, model.BlockIDManual))

		logBuf.Reset()
		w := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "https://panel.example.com/api/v1/oauth2/callback?"+secretQuery, nil)
		req.RemoteAddr = "192.0.2.77:12345"
		h.ServeHTTP(w, req)

		require.Equal(t, http.StatusForbidden, w.Code)
		logs := logBuf.String()
		require.Contains(t, logs, "403")
		require.Contains(t, logs, "/api/v1/oauth2/callback")
		require.Contains(t, logs, "[REDACTED]")
		assertNoSyntheticSecrets(t, logs)
	})

	t.Run("500 and 401 on auth callbacks via logger middleware", func(t *testing.T) {
		var buf bytes.Buffer
		r := newLogHygieneLoggerEngine(&buf, func(r *gin.Engine) {
			r.GET("/api/v1/oauth2/callback", func(c *gin.Context) { c.AbortWithStatus(http.StatusInternalServerError) })
			r.GET("/api/sso/callback", func(c *gin.Context) { c.AbortWithStatus(http.StatusInternalServerError) })
			r.GET("/api/sso/custom-flow", func(c *gin.Context) { c.AbortWithStatus(http.StatusUnauthorized) })
		})

		for _, tc := range []struct {
			path   string
			status int
		}{
			{"/api/v1/oauth2/callback", http.StatusInternalServerError},
			{"/api/sso/callback", http.StatusInternalServerError},
			{"/api/sso/custom-flow", http.StatusUnauthorized},
		} {
			buf.Reset()
			w := httptest.NewRecorder()
			r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, tc.path+"?"+secretQuery, nil))
			require.Equal(t, tc.status, w.Code)
			logs := buf.String()
			require.Contains(t, logs, fmt.Sprintf("%d", tc.status))
			require.Contains(t, logs, tc.path)
			require.Contains(t, logs, "[REDACTED]")
			assertNoSyntheticSecrets(t, logs)
		}
	})
}

func TestRedactLogQuerySensitiveParams(t *testing.T) {
	for _, key := range []string{
		"code", "state", "token", "access_token", "id_token", "refresh_token",
		"secret", "password", "key", "signature", "sig",
	} {
		out := redactLogQuery(key+"="+synthToken+"&metric=cpu&period=1d", false)
		require.NotContains(t, out, synthToken, "key %s was not redacted", key)
		require.Contains(t, out, key+"=[REDACTED]")
		require.Contains(t, out, "metric=cpu")
		require.Contains(t, out, "period=1d")

		upper := strings.ToUpper(key)
		out = redactLogQuery(upper+"="+synthToken, false)
		require.NotContains(t, out, synthToken)
	}

	cases := []struct {
		name      string
		raw       string
		redactAll bool
		want      string
	}{
		{"empty", "", true, ""},
		{"auth callback all values redacted", "code=" + synthCode + "&state=" + synthState + "&custom_provider_param=" + synthToken, true,
			"code=[REDACTED]&state=[REDACTED]&custom_provider_param=[REDACTED]"},
		{"percent-encoded sensitive key", "%63ode=" + synthCode + "&period=1d", false, "%63ode=[REDACTED]&period=1d"},
		{"repeated sensitive keys", "token=" + synthCode + "&token=" + synthState, false, "token=[REDACTED]&token=[REDACTED]"},
		{"bare sensitive key without value", "token", false, "token=[REDACTED]"},
		{"client secret suffix", "client_secret=" + synthCode + "&github_token=" + synthState, false, "client_secret=[REDACTED]&github_token=[REDACTED]"},
		{"malformed escape fails closed", "foo=%zz&code=" + synthCode, false, "[REDACTED]"},
		{"malformed value on callback fails closed", "code=" + synthCode + "&state=%zz", true, "[REDACTED]"},
		{"semicolon smuggling fails closed", "metric=cpu;code=" + synthCode, false, "[REDACTED]"},
		{"non-sensitive untouched on generic route", "metric=cpu&period=1d", false, "metric=cpu&period=1d"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := redactLogQuery(tc.raw, tc.redactAll)
			require.Equal(t, tc.want, got)
			assertNoSyntheticSecrets(t, got)
		})
	}
}

func TestDashboardAccessLogFormatterPaths(t *testing.T) {
	base := gin.LogFormatterParams{
		Method:     http.MethodGet,
		StatusCode: http.StatusBadRequest,
		ClientIP:   "203.0.113.9",
		TimeStamp:  time.Now(),
		Latency:    2 * time.Millisecond,
	}

	p := base
	p.Path = "/api/v1/oauth2/callback?code=" + synthCode + "&state=" + synthState + "&token=" + synthToken
	out := dashboardAccessLogFormatter(p)
	require.Contains(t, out, "400")
	require.Contains(t, out, "code=[REDACTED]")
	require.Contains(t, out, "state=[REDACTED]")
	require.Contains(t, out, "token=[REDACTED]")
	assertNoSyntheticSecrets(t, out)

	p.Path = "/api/sso/anything/custom?code=" + synthCode + "&foo=" + synthState
	out = dashboardAccessLogFormatter(p)
	require.Contains(t, out, "code=[REDACTED]")
	require.Contains(t, out, "foo=[REDACTED]")
	assertNoSyntheticSecrets(t, out)

	p.Path = "/api/v1/server/7/metrics?metric=cpu&period=1d"
	out = dashboardAccessLogFormatter(p)
	require.Contains(t, out, "metric=cpu")
	require.Contains(t, out, "period=1d")
	require.NotContains(t, out, "[REDACTED]")

	p.Path = "/some/page?key=" + synthToken + "&sig=" + synthState + "&period=1d"
	out = dashboardAccessLogFormatter(p)
	require.Contains(t, out, "key=[REDACTED]")
	require.Contains(t, out, "sig=[REDACTED]")
	require.Contains(t, out, "period=1d")
	assertNoSyntheticSecrets(t, out)
}

func TestLoggerStaticAndPollingSkipRules(t *testing.T) {
	var buf bytes.Buffer
	r := newLogHygieneLoggerEngine(&buf, func(r *gin.Engine) {
		r.GET("/logo.svg", func(c *gin.Context) { c.Status(200) })
		r.GET("/manifest.json", func(c *gin.Context) { c.Status(200) })
		r.GET("/favicon.ico", func(c *gin.Context) { c.Status(200) })
		r.GET("/assets/app.123.js", func(c *gin.Context) { c.Status(200) })
		r.GET("/dashboard/assets/app.123.js", func(c *gin.Context) { c.Status(http.StatusNotModified) })
		r.GET("/api/sso/silent", func(c *gin.Context) { c.String(200, "paused") })
		r.POST("/logo.svg", func(c *gin.Context) { c.Status(200) })
		r.GET("/api/sso/callback", func(c *gin.Context) { c.Status(200) })
		r.GET("/api/v1/server/:id/metrics", func(c *gin.Context) { c.JSON(200, gin.H{"ok": true}) })
		r.GET("/missing-static", func(c *gin.Context) { c.Status(http.StatusNotFound) })
		r.GET("/api/fail", func(c *gin.Context) { c.Status(http.StatusInternalServerError) })
	})

	run := func(method, target string) string {
		buf.Reset()
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest(method, target, nil))
		return buf.String()
	}

	// Pure static asset 2xx/3xx and silent-SSO 200 polling are skipped.
	require.Empty(t, run(http.MethodGet, "/logo.svg"))
	require.Empty(t, run(http.MethodGet, "/manifest.json"))
	require.Empty(t, run(http.MethodGet, "/favicon.ico"))
	require.Empty(t, run(http.MethodGet, "/assets/app.123.js"))
	require.Empty(t, run(http.MethodGet, "/dashboard/assets/app.123.js"))
	require.Empty(t, run(http.MethodGet, "/api/sso/silent"))

	// Mutating methods, errors, auth callbacks, and API 200s stay visible.
	require.Contains(t, run(http.MethodPost, "/logo.svg"), "POST")
	require.Contains(t, run(http.MethodGet, "/api/sso/callback?code="+synthCode), "200")
	require.Contains(t, run(http.MethodGet, "/api/sso/callback?code="+synthCode), "code=[REDACTED]")
	require.NotContains(t, run(http.MethodGet, "/api/sso/callback?code="+synthCode), synthCode)
	require.Contains(t, run(http.MethodGet, "/api/v1/server/7/metrics?metric=cpu&period=1d"), "metric=cpu")
	require.Contains(t, run(http.MethodGet, "/api/v1/server/7/metrics?metric=cpu&period=1d"), "period=1d")
	require.Contains(t, run(http.MethodGet, "/missing-static"), "404")
	require.Contains(t, run(http.MethodGet, "/api/fail"), "500")
}

func TestLogHygieneRecordPathRedactsSecrets(t *testing.T) {
	gin.SetMode(gin.TestMode)
	c, _ := gin.CreateTestContext(httptest.NewRecorder())

	c.Request = httptest.NewRequest(http.MethodGet, "/api/v1/oauth2/callback?code="+synthCode+"&state="+synthState, nil)
	recordPath(c)
	mp := c.GetString("MatchedPath")
	assertNoSyntheticSecrets(t, mp)

	c.Request = httptest.NewRequest(http.MethodGet, "/api/v1/server/7/metrics?metric=cpu&token="+synthToken+"&period=1d", nil)
	recordPath(c)
	mp = c.GetString("MatchedPath")
	require.Contains(t, mp, "metric=cpu")
	require.Contains(t, mp, "period=1d")
	require.NotContains(t, mp, synthToken)
}

func TestLogHygieneLogoSVGServing(t *testing.T) {
	absRoot, err := filepath.Abs("..")
	require.NoError(t, err)
	realDist := os.DirFS(absRoot)
	userSVG, err := fs.ReadFile(realDist, "user-dist/logo.svg")
	require.NoError(t, err)
	adminSVG, err := fs.ReadFile(realDist, "admin-dist/logo.svg")
	require.NoError(t, err)

	t.Run("serves embedded user-dist logo with 200", func(t *testing.T) {
		h, logBuf := setupLogHygieneServeWeb(t, realDist)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/logo.svg", nil))
		require.Equal(t, http.StatusOK, w.Code)
		require.Contains(t, w.Header().Get("Content-Type"), "image/svg+xml")
		require.Equal(t, userSVG, w.Body.Bytes())
		// Successful /logo.svg requests are static noise and not logged.
		require.NotContains(t, logBuf.String(), "/logo.svg")

		etag := w.Header().Get("ETag")
		require.NotEmpty(t, etag)
		w2 := httptest.NewRecorder()
		req2 := httptest.NewRequest(http.MethodGet, "/logo.svg", nil)
		req2.Header.Set("If-None-Match", etag)
		h.ServeHTTP(w2, req2)
		require.Equal(t, http.StatusNotModified, w2.Code)

		w3 := httptest.NewRecorder()
		h.ServeHTTP(w3, httptest.NewRequest(http.MethodGet, "/dashboard/logo.svg", nil))
		require.Equal(t, http.StatusOK, w3.Code)
		require.Equal(t, adminSVG, w3.Body.Bytes())
	})

	t.Run("falls back to admin-dist logo when user template lacks logo.svg", func(t *testing.T) {
		const adminOnlySVG = `<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>`
		dist := fstest.MapFS{
			"admin-dist/logo.svg":   {Data: []byte(adminOnlySVG)},
			"admin-dist/index.html": {Data: []byte("<html>admin</html>")},
			"user-dist/index.html":  {Data: []byte("<html>user</html>")},
		}
		h, logBuf := setupLogHygieneServeWeb(t, dist)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/logo.svg", nil))
		require.Equal(t, http.StatusOK, w.Code)
		require.Contains(t, w.Header().Get("Content-Type"), "image/svg+xml")
		require.Equal(t, adminOnlySVG, w.Body.String())
		require.NotContains(t, logBuf.String(), "404")
	})
}
