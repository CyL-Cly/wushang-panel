package controller

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
	"golang.org/x/crypto/bcrypt"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

func seedSystemHealthUpgradeDiags(t *testing.T) {
	t.Helper()
	upgradeDiags.mu.Lock()
	saved := upgradeDiags.states
	upgradeDiags.states = map[uint64]*agentUpgradeDeviceState{
		16: {
			diag: AgentUpgradeDiag{
				ServerID:      16,
				Attempts:      4,
				LastCheckAt:   time.Now().Add(-2 * time.Minute),
				LastReason:    upgradeReasonGraceExpired,
				LastStatus:    "failed",
				TargetVersion: "2.3.0",
				CooldownUntil: time.Now().Add(3 * time.Minute),
				LastAckAt:     time.Now().Add(-90 * time.Second),
			},
			tokens:     make(map[*agentUpgradeCycleToken]struct{}),
			logBackoff: upgradeLogBackoffBase,
		},
		7: {
			diag:       AgentUpgradeDiag{ServerID: 7, Attempts: 1, LastStatus: "upgraded"},
			tokens:     make(map[*agentUpgradeCycleToken]struct{}),
			logBackoff: upgradeLogBackoffBase,
		},
	}
	upgradeDiags.mu.Unlock()
	t.Cleanup(func() {
		upgradeDiags.mu.Lock()
		upgradeDiags.states = saved
		upgradeDiags.mu.Unlock()
	})
}

func TestSystemHealthEndpointAuthSchemaAndSecrets(t *testing.T) {
	defer setupJWTSessionTest(t)()
	sqlDB, err := singleton.DB.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1)

	singleton.Conf.JWTSecretKey = jwtSessionTestMasterKey
	require.NoError(t, singleton.DB.AutoMigrate(&model.Server{}, &model.Device{}, &model.OpenWrtClientAlias{},
		&model.AccessIP{}, &model.OnlineSession{}, &model.OpenWrtSession{}))
	require.NoError(t, singleton.DB.Create(&model.AccessIP{ServerID: 1, IP: "192.0.2.1", Visits: 17}).Error)
	require.NoError(t, singleton.DB.Create(&model.OnlineSession{ServerID: 1}).Error)
	require.NoError(t, singleton.DB.Create(&model.OpenWrtSession{ServerID: 1}).Error)
	require.NoError(t, singleton.DB.Create(&model.Server{Common: model.Common{ID: 1}, Name: "router-a", UUID: "health-router-a"}).Error)
	require.NoError(t, singleton.DB.Create(&model.Device{ServerID: 1, Digest: "health-digest-1"}).Error)

	memberHash, err := bcrypt.GenerateFromPassword([]byte("member-password-123"), bcrypt.MinCost)
	require.NoError(t, err)
	require.NoError(t, singleton.DB.Model(&model.User{}).Where("id = ?", 100).Updates(map[string]any{
		"password": string(memberHash),
	}).Error)

	adminHash, err := bcrypt.GenerateFromPassword([]byte("admin-password-1234"), bcrypt.MinCost)
	require.NoError(t, err)
	admin := model.User{
		Common:       model.Common{ID: 101},
		Username:     "health-admin",
		Password:     string(adminHash),
		Role:         model.RoleAdmin,
		TokenVersion: 5,
	}
	require.NoError(t, singleton.DB.Create(&admin).Error)

	seedSystemHealthUpgradeDiags(t)
	singleton.DashboardBootTime = uint64(time.Now().Add(-90 * time.Second).Unix())

	gin.SetMode(gin.TestMode)
	r := ServeWeb(fstest.MapFS{})

	login := func(scheme, username, password, cookieName string) []*http.Cookie {
		body := `{"username":"` + username + `","password":"` + password + `"}`
		req := httptest.NewRequest(http.MethodPost, scheme+"://localhost/api/v1/login", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		require.Equal(t, http.StatusOK, w.Code, w.Body.String())
		cookies := w.Result().Cookies()
		var found *http.Cookie
		var csrf *http.Cookie
		for _, c := range cookies {
			if c.Name == cookieName {
				found = c
			}
			if c.Name == csrfCookieName {
				csrf = c
			}
		}
		require.NotNil(t, found, "login must set session cookie: %s", w.Body.String())
		require.NotNil(t, csrf, "login must set CSRF cookie")
		return []*http.Cookie{found, csrf}
	}

	adminSecureCookies := login("https", "health-admin", "admin-password-1234", secureSessionCookie)
	memberSecureCookies := login("https", "victim", "member-password-123", secureSessionCookie)
	adminPlainCookies := login("http", "health-admin", "admin-password-1234", "nz-jwt")
	memberPlainCookies := login("http", "victim", "member-password-123", "nz-jwt")

	call := func(method, scheme, path, body string, cookies []*http.Cookie, withCSRF bool) *httptest.ResponseRecorder {
		var reader *strings.Reader
		reader = strings.NewReader(body)
		req := httptest.NewRequest(method, scheme+"://localhost"+path, reader)
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		var csrfToken string
		for _, c := range cookies {
			req.AddCookie(&http.Cookie{Name: c.Name, Value: c.Value})
			if c.Name == csrfCookieName {
				csrfToken = c.Value
			}
		}
		if withCSRF && csrfToken != "" {
			req.Header.Set(csrfHeaderName, csrfToken)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}

	// 1. Strict auth on /api/v2/system/health.
	wUnauth := call(http.MethodGet, "https", "/api/v2/system/health", "", nil, false)
	require.Equal(t, http.StatusUnauthorized, wUnauth.Code)
	require.Equal(t, http.StatusForbidden, call(http.MethodGet, "https", "/api/v2/system/health", "", memberSecureCookies, false).Code)
	require.Equal(t, http.StatusForbidden, call(http.MethodGet, "http", "/api/v2/system/health", "", memberPlainCookies, false).Code)

	// 2. Admin 200 on both HTTPS (__Host cookie) and plain HTTP (nz-jwt cookie) transports.
	for _, tc := range []struct {
		scheme  string
		cookies []*http.Cookie
	}{{"https", adminSecureCookies}, {"http", adminPlainCookies}} {
		w := call(http.MethodGet, tc.scheme, "/api/v2/system/health", "", tc.cookies, false)
		require.Equal(t, http.StatusOK, w.Code, w.Body.String())
		require.Equal(t, "no-store", w.Header().Get("Cache-Control"))

		var payload SystemHealthResponse
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &payload))
		require.Equal(t, singleton.Version, payload.Version)
		require.GreaterOrEqual(t, payload.UptimeSec, int64(80))
		require.Positive(t, payload.Runtime.Goroutines)
		require.Positive(t, payload.Runtime.HeapAllocMB)
		require.Positive(t, payload.Runtime.HeapSysMB)
		require.GreaterOrEqual(t, payload.Runtime.NumGC, uint32(0))
		require.NotEmpty(t, payload.SQLite.JournalMode)
		require.Positive(t, payload.SQLite.PageCount)
		require.GreaterOrEqual(t, payload.SQLite.FreelistCount, int64(0))
		require.GreaterOrEqual(t, payload.SQLite.DBBytes, int64(0))
		require.Equal(t, int64(1), payload.SQLite.AccessIPRows)
		require.Equal(t, int64(1), payload.SQLite.OnlineSessionRows)
		require.Equal(t, int64(1), payload.SQLite.OpenWrtSessionRows)
		require.Zero(t, payload.SQLite.LastCheckpoint)
		require.Equal(t, singleton.TSDBEnabled(), payload.TSDB.Enabled)
		require.Equal(t, singleton.TSDBWritable(), payload.TSDB.Writable)
		require.GreaterOrEqual(t, payload.Fleet.TotalServers, int64(1))
		require.Equal(t, payload.Fleet.TotalServers, payload.Fleet.OnlineServers+payload.Fleet.OfflineServers)
		require.Equal(t, int64(1), payload.Fleet.PairedDevices)

		// Exact top-level and nested JSON field names from the API contract.
		var top map[string]json.RawMessage
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &top))
		for _, k := range []string{"version", "uptime_sec", "runtime", "sqlite", "tsdb", "fleet", "openwrt_ingest", "upgrade_diagnostics"} {
			require.Contains(t, top, k)
		}
		for _, pair := range []struct {
			obj  json.RawMessage
			keys []string
		}{
			{top["runtime"], []string{"goroutines", "heap_alloc_mb", "heap_sys_mb", "go_mem_limit_mb", "num_gc"}},
			{top["sqlite"], []string{"journal_mode", "page_count", "freelist_count", "db_bytes", "wal_bytes", "shm_bytes",
				"access_ips_rows", "online_sessions_rows", "open_wrt_sessions_rows", "last_checkpoint"}},
			{top["tsdb"], []string{"enabled", "writable"}},
			{top["fleet"], []string{"total_servers", "online_servers", "offline_servers", "paired_devices"}},
			{top["openwrt_ingest"], []string{"reports_ok", "reports_failed", "busy_retries", "noop_profile_skips"}},
		} {
			var m map[string]json.RawMessage
			require.NoError(t, json.Unmarshal(pair.obj, &m))
			for _, k := range pair.keys {
				require.Contains(t, m, k)
			}
		}

		var storage map[string]json.RawMessage
		require.NoError(t, json.Unmarshal(top["sqlite"], &storage))
		var checkpoint map[string]int64
		require.NoError(t, json.Unmarshal(storage["last_checkpoint"], &checkpoint))
		for _, name := range []string{"at_unix", "busy", "log_pages", "checkpointed_pages"} {
			require.Contains(t, checkpoint, name)
		}

		require.NotEqual(t, "null", string(top["upgrade_diagnostics"]))
		require.Len(t, payload.UpgradeDiagnostics, 2)
		require.Equal(t, uint64(7), payload.UpgradeDiagnostics[0].ServerID)
		require.Equal(t, uint64(16), payload.UpgradeDiagnostics[1].ServerID)
		require.Equal(t, 4, payload.UpgradeDiagnostics[1].Attempts)
		require.Equal(t, "failed", payload.UpgradeDiagnostics[1].LastStatus)
		require.Equal(t, upgradeReasonGraceExpired, payload.UpgradeDiagnostics[1].LastReason)
		require.False(t, payload.UpgradeDiagnostics[1].CooldownUntil.IsZero())

		// Zero secrets or filesystem paths in serialized payload.
		bodyStr := w.Body.String()
		require.NotContains(t, bodyStr, jwtSessionTestMasterKey)
		require.NotContains(t, strings.ToLower(bodyStr), "sqlite.db")
		require.NotContains(t, bodyStr, "data-v2")
	}
}

func TestSystemHealthRouteWiringAliasAndWildcardCompatibility(t *testing.T) {
	defer setupJWTSessionTest(t)()
	sqlDB, err := singleton.DB.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1)
	singleton.Conf.JWTSecretKey = jwtSessionTestMasterKey
	require.NoError(t, singleton.DB.AutoMigrate(&model.Server{}, &model.OpenWrtClientAlias{}))
	require.NoError(t, singleton.DB.Create(&model.Server{Common: model.Common{ID: 42}, Name: "router-w", UUID: "health-router-42"}).Error)

	gin.SetMode(gin.TestMode)
	// ServeWeb registers the full production middleware chain, so Gin panics on
	// any wildcard conflict and requests exercise real JWT/CSRF/admin wiring.
	r2 := ServeWeb(fstest.MapFS{})
	adminHash, err := bcrypt.GenerateFromPassword([]byte("admin-password-1234"), bcrypt.MinCost)
	require.NoError(t, err)
	require.NoError(t, singleton.DB.Create(&model.User{
		Common: model.Common{ID: 102}, Username: "alias-admin", Password: string(adminHash), Role: model.RoleAdmin, TokenVersion: 2,
	}).Error)
	memberHash, err := bcrypt.GenerateFromPassword([]byte("member-password-123"), bcrypt.MinCost)
	require.NoError(t, err)
	require.NoError(t, singleton.DB.Model(&model.User{}).Where("id = ?", 100).Update("password", string(memberHash)).Error)

	loginCookies := func(username, password string) ([]*http.Cookie, string) {
		req := httptest.NewRequest(http.MethodPost, "https://localhost/api/v1/login", strings.NewReader(`{"username":"`+username+`","password":"`+password+`"}`))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		r2.ServeHTTP(w, req)
		require.Equal(t, http.StatusOK, w.Code)
		var session, csrf *http.Cookie
		for _, c := range w.Result().Cookies() {
			switch c.Name {
			case secureSessionCookie:
				session = c
			case csrfCookieName:
				csrf = c
			}
		}
		require.NotNil(t, session)
		require.NotNil(t, csrf)
		return []*http.Cookie{session, csrf}, csrf.Value
	}
	adminCookies, adminCSRF := loginCookies("alias-admin", "admin-password-1234")
	memberCookies, _ := loginCookies("victim", "member-password-123")

	send := func(method, path, body string, cookies []*http.Cookie, withCSRF bool) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "https://localhost"+path, strings.NewReader(body))
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		for _, c := range cookies {
			req.AddCookie(c)
		}
		if withCSRF {
			req.Header.Set(csrfHeaderName, adminCSRF)
		}
		w := httptest.NewRecorder()
		r2.ServeHTTP(w, req)
		return w
	}

	base := "/api/v2/servers/42/openwrt"
	aliasPath := base + "/clients/6e:5a:d4:aa:00:09/alias"

	// Unauthenticated and member requests cannot reach alias handlers.
	require.Contains(t, []int{401, 403}, send(http.MethodGet, base+"/aliases", "", nil, false).Code)
	require.Equal(t, http.StatusForbidden, send(http.MethodGet, base+"/aliases", "", memberCookies, false).Code)
	require.Equal(t, http.StatusForbidden, send(http.MethodPut, aliasPath, `{"alias":"灯"}`, memberCookies, true).Code)

	// Admin alias GET/PUT/DELETE work on JWT + CSRF chain; missing CSRF is rejected.
	require.Equal(t, http.StatusOK, send(http.MethodGet, base+"/aliases", "", adminCookies, false).Code)
	require.Equal(t, http.StatusForbidden, send(http.MethodPut, aliasPath, `{"alias":"灯"}`, adminCookies, false).Code)
	require.Equal(t, http.StatusForbidden, send(http.MethodDelete, aliasPath, "", adminCookies, false).Code)

	put := send(http.MethodPut, aliasPath, `{"alias":"客厅灯","category":"smart_home"}`, adminCookies, true)
	require.Equal(t, http.StatusOK, put.Code, put.Body.String())
	require.Contains(t, put.Header().Get("Cache-Control"), "no-store")
	listBody := send(http.MethodGet, base+"/aliases", "", adminCookies, false).Body.String()
	require.Contains(t, listBody, "客厅灯")

	// Existing /servers/:id/openwrt/* routes still coexist without wildcard conflicts.
	require.Equal(t, http.StatusOK, send(http.MethodGet, base+"/clients", "", adminCookies, false).Code)
	require.Equal(t, http.StatusNoContent, send(http.MethodDelete, aliasPath, "", adminCookies, true).Code)
}
