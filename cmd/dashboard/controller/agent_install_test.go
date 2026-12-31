package controller

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/CyL-Cly/wushang-panel/service/singleton"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

func TestAgentInstallScriptsArePublic(t *testing.T) {
	defer setupJWTSessionTest(t)()
	singleton.Conf.JWTSecretKey = jwtSessionTestMasterKey
	gin.SetMode(gin.TestMode)
	r := gin.New()
	routers(r, fstest.MapFS{})
	for _, tc := range []struct {
		path        string
		contentType string
		asset       string
	}{
		{"/install.sh", "text/x-shellscript; charset=utf-8", "wushang-agent-linux-amd64.tar.gz"},
		{"/install.ps1", "text/plain; charset=utf-8", "wushang-agent-windows-amd64.zip"},
	} {
		t.Run(tc.path, func(t *testing.T) {
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			c.Request = httptest.NewRequest(http.MethodGet, tc.path, nil)
			r.ServeHTTP(w, c.Request)
			require.Equal(t, http.StatusOK, w.Code)
			require.Equal(t, tc.contentType, w.Header().Get("Content-Type"))
			require.Equal(t, "nosniff", w.Header().Get("X-Content-Type-Options"))
			require.Equal(t, "private, max-age=60", w.Header().Get("Cache-Control"))
			body := w.Body.String()
			require.Contains(t, body, "https://github.com/CyL-Cly/wushang-agent/releases")
			require.Contains(t, body, "https://gh-proxy.com/")
			require.Contains(t, body, "latest/download")
			require.NotContains(t, body, "cnb.cool")
			require.Contains(t, body, tc.asset)
			require.NotContains(t, body, "0123456789abcdef0123456789abcdef")
			require.True(t, strings.HasPrefix(body, "#!") || strings.HasPrefix(body, "param("))
		})
	}
}

func TestInstallerRegionAndVersionedArchive(t *testing.T) {
	for country, region := range map[string]string{"cn": "cn", "us": "direct", "": "auto"} {
		require.Contains(t, installerForCountry(posixAgentInstall, country), "defaultRegion='"+region+"'")
		require.Contains(t, installerForCountry(windowsAgentInstall, country), "defaultRegion='"+region+"'")
	}
	require.Contains(t, posixAgentInstall, "download/$platform-v$3")
	require.Contains(t, windowsAgentInstall, "download/windows-v$($fields[2])")
}

func TestInstallerSecurityFloorMatchesGateway(t *testing.T) {
	require.Contains(t, posixAgentInstall, "minimum_agent_version="+minimumAgentRelease["linux"])
	require.Contains(t, posixAgentInstall, "minimum_agent_version="+minimumAgentRelease["openwrt"])
	require.Contains(t, windowsAgentInstall, "$minimumAgentVersion = '"+minimumAgentRelease["windows"]+"'")
	require.Less(t, strings.Index(posixAgentInstall, "security_version_allowed \"$3\""), strings.Index(posixAgentInstall, "tar -xzf"))
	require.Less(t, strings.Index(windowsAgentInstall, "Test-SecurityVersion $fields[2]"), strings.Index(windowsAgentInstall, "Expand-Archive"))
}
