package controller

import (
	"bytes"
	"crypto/ed25519"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/pkg/i18n"
	"github.com/CyL-Cly/wushang-panel/pkg/storesign"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

func setupAppStoreTestRouter(t *testing.T, role *model.Role) (*gin.Engine, func()) {
	t.Helper()
	baseCleanup := setupJWTSessionTest(t)
	originalLocalizer := singleton.Localizer
	if singleton.Localizer == nil {
		singleton.Localizer = i18n.NewLocalizer("en_US", "nezha", "translations", i18n.Translations)
	}
	cleanup := func() {
		singleton.Localizer = originalLocalizer
		baseCleanup()
	}
	require.NoError(t, singleton.DB.AutoMigrate(&model.AppStoreApp{}))
	require.NoError(t, singleton.SeedDefaultAppStoreApps(singleton.DB))

	gin.SetMode(gin.TestMode)
	r := gin.New()
	registerAppStorePublic(r)
	api := r.Group("api/v1", func(c *gin.Context) {
		if role != nil {
			c.Set(model.CtxKeyAuthorizedUser, &model.User{Common: model.Common{ID: 1}, Role: *role})
		}
		c.Next()
	})
	api.GET("/app-store", adminHandler(listAppStoreApps))
	api.POST("/app-store", adminHandler(createAppStoreApp))
	api.PATCH("/app-store/:id", adminHandler(updateAppStoreApp))
	api.POST("/batch-delete/app-store", adminHandler(batchDeleteAppStoreApps))
	return r, cleanup
}

func approveTestStore(t *testing.T) {
	t.Helper()
	w := httptest.NewRecorder()
	ctx, _ := gin.CreateTestContext(w)
	ctx.Request = httptest.NewRequest("GET", "/api/v1/app-store/draft", nil)
	ctx.Set(model.CtxKeyAuthorizedUser, &model.User{Role: model.RoleAdmin})
	serveAppStoreDraft(ctx)
	require.Equal(t, 200, w.Code)
	_, key, err := ed25519.GenerateKey(nil)
	require.NoError(t, err)
	pqKey, err := storesign.GeneratePqKey()
	require.NoError(t, err)
	bundle, err := storesign.Sign(w.Body.Bytes(), key, pqKey)
	require.NoError(t, err)
	data, err := json.Marshal(bundle)
	require.NoError(t, err)
	path := t.TempDir() + "/store.json"
	require.NoError(t, os.WriteFile(path, data, 0600))
	t.Setenv("WUSHANG_STORE_SIGNATURE_FILE", path)
}

func TestAppStoreSeedAndPublicEndpoints(t *testing.T) {
	role := model.RoleAdmin
	r, cleanup := setupAppStoreTestRouter(t, &role)
	defer cleanup()

	// Re-seeding is idempotent and does not duplicate apps.
	require.NoError(t, singleton.SeedDefaultAppStoreApps(singleton.DB))
	var count int64
	require.NoError(t, singleton.DB.Model(&model.AppStoreApp{}).Count(&count).Error)
	require.Equal(t, int64(2), count)

	t.Setenv("WUSHANG_STORE_SIGNATURE_FILE", "")
	unsigned := httptest.NewRecorder()
	r.ServeHTTP(unsigned, httptest.NewRequest("GET", "/app-store/apps.json", nil))
	require.Equal(t, 503, unsigned.Code)
	approveTestStore(t)
	// Request headers cannot change the signed origin.
	req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:5500/app-store/apps.json", nil)
	req.Host = "untrusted.invalid"
	req.Header.Set("X-Forwarded-Proto", "http")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	require.Equal(t, http.StatusOK, w.Code)
	require.Contains(t, w.Header().Get("Content-Type"), "application/json")
	etag := w.Header().Get("ETag")
	require.NotEmpty(t, etag)

	var catalog model.AppStoreCatalog
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &catalog))
	require.Equal(t, 2, catalog.SchemaVersion)
	require.Len(t, w.Header().Get("X-Wushang-Signature"), 128)
	require.Len(t, catalog.Apps, 2)
	require.Equal(t, "codexrm-server", catalog.Apps[0].ID)
	require.Equal(t, "https://wushang.dagongren.tech/app-store/scripts/codexrm-server.sh", catalog.Apps[0].InstallScriptURL)
	require.Equal(t, "codexrm-agent", catalog.Apps[1].ID)
	require.Equal(t, []string{"amd64", "arm64"}, catalog.Apps[1].Arch)

	// Conditional ETag returns 304.
	req304 := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:5500/app-store/apps.json", nil)
	req304.Host = "wushang.dagongren.tech"
	req304.Header.Set("X-Forwarded-Proto", "https")
	req304.Header.Set("If-None-Match", etag)
	w304 := httptest.NewRecorder()
	r.ServeHTTP(w304, req304)
	require.Equal(t, http.StatusNotModified, w304.Code)

	// Public scripts return executable bash scripts.
	for _, slug := range []string{"codexrm-server.sh", "codexrm-agent.sh", "codexrm-agent"} {
		ws := httptest.NewRecorder()
		r.ServeHTTP(ws, httptest.NewRequest(http.MethodGet, "/app-store/scripts/"+slug, nil))
		require.Equal(t, http.StatusOK, ws.Code)
		require.Equal(t, "sandbox", ws.Header().Get("Content-Security-Policy"))
		require.Len(t, ws.Header().Get("X-Wushang-Signature"), 128)
		require.True(t, strings.HasPrefix(ws.Body.String(), "#!/usr/bin/env bash\n"))
		require.Contains(t, ws.Header().Get("Content-Type"), "text/x-shellscript")
	}

	// Unknown or traversal slug returns 404.
	wnf := httptest.NewRecorder()
	r.ServeHTTP(wnf, httptest.NewRequest(http.MethodGet, "/app-store/scripts/does-not-exist.sh", nil))
	require.Equal(t, http.StatusNotFound, wnf.Code)
}

func TestAppStoreAdminCRUDAndValidation(t *testing.T) {
	role := model.RoleMember
	r, cleanup := setupAppStoreTestRouter(t, &role)
	defer cleanup()

	doReq := func(method, target string, payload any) model.CommonResponse[json.RawMessage] {
		var body []byte
		if payload != nil {
			var err error
			body, err = json.Marshal(payload)
			require.NoError(t, err)
		}
		req := httptest.NewRequest(method, target, bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		require.Equal(t, http.StatusOK, w.Code)
		var resp model.CommonResponse[json.RawMessage]
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
		return resp
	}

	// Non-admin is denied.
	resp := doReq(http.MethodGet, "/api/v1/app-store", nil)
	require.False(t, resp.Success)

	// Switch to admin.
	role = model.RoleAdmin
	resp = doReq(http.MethodGet, "/api/v1/app-store", nil)
	require.True(t, resp.Success)

	// Validation rejects bad slug and bad check_path.
	bad := map[string]any{
		"slug":            "Bad Slug!",
		"name":            "Demo",
		"version":         "1.0.0",
		"install_command": "echo hi",
	}
	require.False(t, doReq(http.MethodPost, "/api/v1/app-store", bad).Success)

	badPath := map[string]any{
		"slug":            "demo-tool",
		"name":            "Demo",
		"version":         "1.0.0",
		"install_command": "echo hi",
		"check_path":      "/usr/bin/../etc/passwd",
	}
	require.False(t, doReq(http.MethodPost, "/api/v1/app-store", badPath).Success)

	// Create valid app.
	enabledFalse := false
	createPayload := map[string]any{
		"slug":            "demo-tool",
		"name":            "Demo Tool",
		"version":         "1.2.3",
		"category":        "工具",
		"arch":            "AMD64, arm64",
		"install_type":    "command",
		"install_command": "echo installing demo",
		"check_path":      "/usr/local/bin/demo-tool",
		"service_name":    "demo-tool",
		"enabled":         true,
	}
	resp = doReq(http.MethodPost, "/api/v1/app-store", createPayload)
	require.True(t, resp.Success, resp.Error)
	var id uint64
	require.NoError(t, json.Unmarshal(resp.Data, &id))
	require.NotZero(t, id)

	// Duplicate slug rejected.
	require.False(t, doReq(http.MethodPost, "/api/v1/app-store", createPayload).Success)

	// Script without shebang gets shebang prepended.
	ws := httptest.NewRecorder()
	approveTestStore(t)
	r.ServeHTTP(ws, httptest.NewRequest(http.MethodGet, "/app-store/scripts/demo-tool.sh", nil))
	require.Equal(t, http.StatusOK, ws.Code)
	require.True(t, strings.HasPrefix(ws.Body.String(), "#!/usr/bin/env bash\nset -euo pipefail\necho installing demo\n"))

	// Disable app -> hidden from apps.json and 404 on script endpoint.
	updatePayload := map[string]any{
		"slug":            "demo-tool",
		"name":            "Demo Tool",
		"version":         "1.2.4",
		"install_type":    "command",
		"install_command": "echo updated",
		"enabled":         enabledFalse,
	}
	resp = doReq(http.MethodPatch, fmt.Sprintf("/api/v1/app-store/%d", id), updatePayload)
	require.True(t, resp.Success, resp.Error)

	stale := httptest.NewRecorder()
	r.ServeHTTP(stale, httptest.NewRequest("GET", "/app-store/apps.json", nil))
	require.Equal(t, 503, stale.Code)
	approveTestStore(t)
	wc := httptest.NewRecorder()
	r.ServeHTTP(wc, httptest.NewRequest(http.MethodGet, "/app-store/apps.json", nil))
	require.Equal(t, http.StatusOK, wc.Code)
	require.NotContains(t, wc.Body.String(), "demo-tool")

	ws2 := httptest.NewRecorder()
	r.ServeHTTP(ws2, httptest.NewRequest(http.MethodGet, "/app-store/scripts/demo-tool.sh", nil))
	require.Equal(t, http.StatusNotFound, ws2.Code)

	// Batch delete removes the app.
	resp = doReq(http.MethodPost, "/api/v1/batch-delete/app-store", []uint64{id})
	require.True(t, resp.Success, resp.Error)
}

func TestFallbackToFrontendIncludesAppStoreRoute(t *testing.T) {
	t.Chdir(t.TempDir())
	router := newFrontendFallbackTestRouter(t)

	w := performFrontendFallbackRequest(t, router, "/dashboard/app-store")
	require.Equal(t, http.StatusOK, w.Code)
	require.Contains(t, w.Body.String(), "admin index")
}
