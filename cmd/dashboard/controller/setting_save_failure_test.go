package controller

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/pkg/i18n"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

func TestUpdateConfigSaveFailureRollsBackAllRuntimeSettings(t *testing.T) {
	t.Setenv(model.JWTSecretEnvKey, "local-isolated-test-value")
	originalConf := singleton.Conf
	originalTemplates := singleton.FrontendTemplates
	originalLocalizer := singleton.Localizer
	if singleton.Localizer == nil {
		singleton.Localizer = i18n.NewLocalizer("en_US", "nezha", "translations", i18n.Translations)
	}
	t.Cleanup(func() {
		singleton.Conf = originalConf
		singleton.FrontendTemplates = originalTemplates
		singleton.Localizer = originalLocalizer
	})

	templates := []model.FrontendTemplate{{Path: "user-dist", IsAdmin: false}}
	singleton.FrontendTemplates = templates
	conf := &singleton.ConfigClass{Config: &model.Config{}}
	configPath := filepath.Join(t.TempDir(), "config.yaml")
	require.NoError(t, conf.Read(configPath, templates))
	singleton.Conf = conf
	conf.ConfigForGuests = model.ConfigForGuests{
		Language:            "en_US",
		SiteName:            "before-site",
		CustomCode:          "before-user-code",
		CustomCodeDashboard: "before-dashboard-code",
	}
	conf.ConfigDashboard = model.ConfigDashboard{
		DashboardHost:               "before.example.test",
		WebRealIPHeader:             "X-Before-Web",
		AgentRealIPHeader:           "X-Before-Agent",
		UserTemplate:                "user-dist",
		AdminTemplate:               "admin-dist",
		EnablePlainIPInNotification: true,
		EnableIPChangeNotification:  true,
		IPChangeNotificationGroupID: 11,
		Cover:                       model.ConfigCoverAll,
		IgnoredIPNotification:       "1,2",
		DNSServers:                  "before-dns",
		ReservedHosts:               "before-reserved",
		OnlineStatsDays:             30,
	}
	conf.SetJWTIPChangeAllowed(true)
	require.NoError(t, conf.Save())
	beforeGuests := conf.ConfigForGuests
	beforeDashboard := conf.ConfigDashboard

	// A directory at the config filename makes the subsequent atomic settings
	// save fail without relying on platform-specific permission behavior.
	require.NoError(t, os.Remove(configPath))
	require.NoError(t, os.Mkdir(configPath, 0o750))
	form := map[string]any{
		"language":                        "zh-CN",
		"site_name":                       "after-site",
		"custom_code":                     "after-user-code",
		"custom_code_dashboard":           "after-dashboard-code",
		"dashboard_host":                  "after.example.test",
		"reserved_hosts":                  "after-reserved",
		"web_real_ip_header":              "X-After-Web",
		"agent_real_ip_header":            "X-After-Agent",
		"user_template":                   "user-dist",
		"enable_plain_ip_in_notification": false,
		"enable_ip_change_notification":   false,
		"ip_change_notification_group_id": 99,
		"cover":                           model.ConfigCoverIgnoreAll,
		"ignored_ip_notification":         "3,4",
		"dns_servers":                     "after-dns",
		"allow_jwt_ip_change":             false,
		"online_stats_days":               7,
	}
	body, err := json.Marshal(form)
	require.NoError(t, err)
	gin.SetMode(gin.TestMode)
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest(http.MethodPatch, "/api/v1/setting", bytes.NewReader(body))
	c.Request.Header.Set("Content-Type", "application/json")

	_, err = updateConfig(c)

	require.Error(t, err)
	require.Equal(t, beforeGuests, conf.ConfigForGuests)
	require.Equal(t, beforeDashboard, conf.ConfigDashboard)
	require.True(t, conf.JWTIPChangeAllowed())
	require.Equal(t, map[uint64]bool{1: true, 2: true}, conf.IgnoredIPNotificationServerIDs)

	// Persist the rolled-back state and verify that a fresh runtime reload sees
	// exactly the same public fields and atomic JWT policy.
	require.NoError(t, os.Remove(configPath))
	require.NoError(t, conf.Save())
	reloaded := &singleton.ConfigClass{Config: &model.Config{}}
	require.NoError(t, reloaded.Read(configPath, templates))
	require.Equal(t, beforeGuests, reloaded.ConfigForGuests)
	require.Equal(t, beforeDashboard, reloaded.ConfigDashboard)
	require.True(t, reloaded.JWTIPChangeAllowed())
}
