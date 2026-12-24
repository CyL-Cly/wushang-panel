package controller

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/patrickmn/go-cache"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/pkg/i18n"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

// OAuth2 callback 测试核心安全语义：state CSRF、provider 校验、解绑权限。
//
// 这些测试用 verifyState 的私有路径直接构造场景，因为 callback 的完整链路涉及
// 真实 IdP HTTP 调用；safety-critical 的 state 校验本身可以单测。

func setupOAuth2Test(t *testing.T) func() {
	t.Helper()
	originalDB := singleton.DB
	originalConf := singleton.Conf
	originalCache := singleton.Cache
	originalLocalizer := singleton.Localizer
	if singleton.Localizer == nil {
		singleton.Localizer = i18n.NewLocalizer("en_US", "nezha", "translations", i18n.Translations)
	}
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.AutoMigrate(&model.User{}, &model.Oauth2Bind{}, &model.WAF{}, &model.JWTSession{}))
	singleton.DB = db
	singleton.Conf = &singleton.ConfigClass{Config: &model.Config{
		ConfigDashboard: model.ConfigDashboard{DashboardHost: "panel.example.com"},
		Oauth2: map[string]*model.Oauth2Config{
			"github": {ClientID: "x", ClientSecret: "y"},
		},
	}}
	singleton.Cache = cache.New(time.Minute, time.Minute)

	return func() {
		singleton.DB = originalDB
		singleton.Conf = originalConf
		singleton.Cache = originalCache
		singleton.Localizer = originalLocalizer
	}
}

func newOAuth2Ctx(t *testing.T) (*gin.Context, *httptest.ResponseRecorder) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest("GET", "https://panel.example.com/api/v1/oauth2/callback", nil)
	c.Set(model.CtxKeyRealIPStr, "1.2.3.4")
	return c, w
}

func TestOAuth2_VerifyState_RejectsMissingCookie(t *testing.T) {
	defer setupOAuth2Test(t)()
	c, _ := newOAuth2Ctx(t)

	_, err := verifyState(c, "any-state-value")
	require.Error(t, err, "missing nz-o2s cookie must be rejected")
}

func TestOAuth2_VerifyState_RejectsUnknownCookie(t *testing.T) {
	defer setupOAuth2Test(t)()
	c, _ := newOAuth2Ctx(t)
	c.Request.AddCookie(&http.Cookie{Name: oauth2StateCookieName, Value: "never-issued-key"})

	_, err := verifyState(c, "any-state")
	require.Error(t, err, "unknown state key (no cache entry) must be rejected")
}

func TestOAuth2_VerifyState_RejectsStateMismatch(t *testing.T) {
	defer setupOAuth2Test(t)()
	c, _ := newOAuth2Ctx(t)

	stateKey := "k-1"
	singleton.Cache.Set(
		fmt.Sprintf("%s%s", model.CacheKeyOauth2State, stateKey),
		&model.Oauth2State{RedirectURL: "https://panel.example.com/api/v1/oauth2/callback", State: "real-state", Provider: "github"},
		cache.DefaultExpiration,
	)
	c.Request.AddCookie(&http.Cookie{Name: oauth2StateCookieName, Value: stateKey})

	_, err := verifyState(c, "forged-state")
	require.Error(t, err, "attacker-supplied state that differs from cached must be rejected (CSRF defense)")
}

func TestOAuth2_VerifyState_HappyPath(t *testing.T) {
	defer setupOAuth2Test(t)()
	c, _ := newOAuth2Ctx(t)

	stateKey := "k-ok"
	singleton.Cache.Set(
		fmt.Sprintf("%s%s", model.CacheKeyOauth2State, stateKey),
		&model.Oauth2State{RedirectURL: "https://panel.example.com/api/v1/oauth2/callback", State: "good-state", Provider: "github", Action: model.RTypeLogin},
		cache.DefaultExpiration,
	)
	c.Request.AddCookie(&http.Cookie{Name: oauth2StateCookieName, Value: stateKey})

	st, err := verifyState(c, "good-state")
	require.NoError(t, err)
	require.Equal(t, "github", st.Provider)
	require.Equal(t, model.RTypeLogin, st.Action)
	_, err = verifyState(c, "good-state")
	require.Error(t, err, "state can only be consumed once")
}

func setRedirectHostConf(t *testing.T, dashboardHost, reservedHosts string) {
	t.Helper()
	prev := singleton.Conf
	singleton.Conf = &singleton.ConfigClass{Config: &model.Config{ConfigDashboard: model.ConfigDashboard{
		DashboardHost: dashboardHost, ReservedHosts: reservedHosts,
	}}}
	t.Cleanup(func() { singleton.Conf = prev })
}
func TestOAuth2RedirectRequiresExactConfiguredOrigin(t *testing.T) {
	setRedirectHostConf(t, "panel.example.com", "alt.example.com:8443")
	for _, tc := range []struct{ host, want string }{
		{"panel.example.com", "https://panel.example.com/api/v1/oauth2/callback"},
		{"alt.example.com:8443", "https://alt.example.com:8443/api/v1/oauth2/callback"},
		{"alt.example.com", ""}, {"panel.example.com:444", ""}, {"evil.attacker.test", ""}, {"panel.example.com@evil.test", ""},
	} {
		c, _ := newOAuth2Ctx(t)
		c.Request.Host = tc.host
		require.Equal(t, tc.want, getRedirectURL(c))
	}
}
func TestOAuth2RedirectRejectsUnconfiguredHost(t *testing.T) {
	setRedirectHostConf(t, "", "")
	c, _ := newOAuth2Ctx(t)
	require.Empty(t, getRedirectURL(c))
}
func TestOAuth2RedirectTrustsOnlyExplicitTLSProxy(t *testing.T) {
	setRedirectHostConf(t, "panel.example.com", "")
	c, _ := newOAuth2Ctx(t)
	c.Request = httptest.NewRequest("GET", "http://panel.example.com", nil)
	c.Request.RemoteAddr = "127.0.0.1:1234"
	c.Request.Header.Set("Referer", "https://panel.example.com")
	c.Request.Header.Set("X-Forwarded-Proto", "https")
	require.Empty(t, getRedirectURL(c))
	singleton.Conf.TrustedProxies = []string{"127.0.0.1/32"}
	require.Equal(t, "https://panel.example.com/api/v1/oauth2/callback", getRedirectURL(c))
	c.Request.Header.Add("X-Forwarded-Proto", "https")
	require.Empty(t, getRedirectURL(c))
}
func TestOAuth2StateRejectsDifferentAllowedOrigin(t *testing.T) {
	defer setupOAuth2Test(t)()
	singleton.Conf.ReservedHosts = "other.example.com"
	const key = "origin-bound"
	singleton.Cache.Set(model.CacheKeyOauth2State+key, &model.Oauth2State{Action: model.RTypeLogin, State: "test", RedirectURL: "https://panel.example.com/api/v1/oauth2/callback"}, cache.DefaultExpiration)
	c, _ := newOAuth2Ctx(t)
	c.Request.Host = "other.example.com"
	c.Request.AddCookie(&http.Cookie{Name: oauth2StateCookieName, Value: key})
	_, err := verifyState(c, "test")
	require.Error(t, err)
	c.Request.Host = "panel.example.com"
	_, err = verifyState(c, "test")
	require.NoError(t, err)
}

func TestOAuth2_Unbind_UnknownProviderRejected(t *testing.T) {
	defer setupOAuth2Test(t)()

	c, _ := newOAuth2Ctx(t)
	c.Params = gin.Params{{Key: "provider", Value: "unknown-provider"}}
	c.Set(model.CtxKeyAuthorizedUser, &model.User{Common: model.Common{ID: 1}})

	_, err := unbindOauth2(c)
	require.Error(t, err)
	require.Contains(t, err.Error(), "provider not found")
}

func TestOAuth2_Unbind_BlocksLastBindWhenRejectPassword(t *testing.T) {
	defer setupOAuth2Test(t)()

	require.NoError(t, singleton.DB.Create(&model.Oauth2Bind{
		UserID:   42,
		Provider: "github",
		OpenID:   "openid-only-one",
	}).Error)

	c, _ := newOAuth2Ctx(t)
	c.Params = gin.Params{{Key: "provider", Value: "github"}}
	c.Set(model.CtxKeyAuthorizedUser, &model.User{
		Common:         model.Common{ID: 42},
		RejectPassword: true,
	})

	_, err := unbindOauth2(c)
	require.Error(t, err,
		"user with reject_password=true must NOT be able to unbind their last OAuth2 provider (would lock them out)")
}

func TestOAuth2_Unbind_AllowsWhenPasswordLoginPossible(t *testing.T) {
	defer setupOAuth2Test(t)()

	require.NoError(t, singleton.DB.Create(&model.Oauth2Bind{
		UserID:   42,
		Provider: "github",
		OpenID:   "openid-1",
	}).Error)

	c, _ := newOAuth2Ctx(t)
	c.Params = gin.Params{{Key: "provider", Value: "github"}}
	c.Set(model.CtxKeyAuthorizedUser, &model.User{
		Common:         model.Common{ID: 42},
		RejectPassword: false,
	})

	_, err := unbindOauth2(c)
	require.NoError(t, err)

	var cnt int64
	require.NoError(t, singleton.DB.Model(&model.Oauth2Bind{}).
		Where("user_id = ? AND provider = ?", 42, "github").Count(&cnt).Error)
	require.Equal(t, int64(0), cnt, "binding must be deleted")
}

func TestOAuth2_Unbind_OnlyAffectsOwnBindings(t *testing.T) {
	defer setupOAuth2Test(t)()

	require.NoError(t, singleton.DB.Create(&model.Oauth2Bind{
		UserID: 42, Provider: "github", OpenID: "mine",
	}).Error)
	require.NoError(t, singleton.DB.Create(&model.Oauth2Bind{
		UserID: 999, Provider: "github", OpenID: "victim",
	}).Error)

	c, _ := newOAuth2Ctx(t)
	c.Params = gin.Params{{Key: "provider", Value: "github"}}
	c.Set(model.CtxKeyAuthorizedUser, &model.User{Common: model.Common{ID: 42}})

	_, err := unbindOauth2(c)
	require.NoError(t, err)

	var victim model.Oauth2Bind
	require.NoError(t, singleton.DB.
		Where("user_id = ? AND provider = ?", 999, "github").
		First(&victim).Error,
		"another user's binding must not be touched")
	require.Equal(t, "victim", victim.OpenID)
}

func TestOAuth2BindingRequiresOriginatingAdminSession(t *testing.T) {
	defer setupOAuth2Test(t)()
	user := model.User{Common: model.Common{ID: 42}, Role: model.RoleAdmin, TokenVersion: 3}
	require.NoError(t, singleton.DB.Create(&user).Error)
	for _, key := range []string{"origin", "other"} {
		require.NoError(t, singleton.DB.Create(&model.JWTSession{KeyID: key, UserID: user.ID, TokenVersion: 3, ExpiresAt: time.Now().Add(time.Hour)}).Error)
	}
	stateKey := "binding-state-key"
	cacheKey := model.CacheKeyOauth2State + stateKey
	singleton.Cache.Set(cacheKey, &model.Oauth2State{RedirectURL: "https://panel.example.com/api/v1/oauth2/callback", Action: model.RTypeBind, UserID: user.ID, SessionKey: "origin", State: "state", Provider: "github"}, cache.DefaultExpiration)
	c, _ := newOAuth2Ctx(t)
	c.Request.AddCookie(&http.Cookie{Name: oauth2StateCookieName, Value: stateKey})
	_, err := verifyState(c, "state")
	require.Error(t, err)
	c.Set(model.CtxKeyAuthorizedUser, &user)
	c.Set(jwtClaimKeyID, "other")
	_, err = verifyState(c, "state")
	require.Error(t, err)
	c.Set(jwtClaimKeyID, "origin")
	require.NoError(t, singleton.DB.Model(&user).Update("token_version", 4).Error)
	_, err = verifyState(c, "state")
	require.Error(t, err)
	require.NoError(t, singleton.DB.Model(&user).Update("token_version", 3).Error)
	_, err = verifyState(c, "state")
	require.NoError(t, err)
	_, err = verifyState(c, "state")
	require.Error(t, err)
}

func TestOAuth2PublicRedirectCannotStartBinding(t *testing.T) {
	defer setupOAuth2Test(t)()
	c, _ := newOAuth2Ctx(t)
	c.Params = gin.Params{{Key: "provider", Value: "github"}}
	c.Request = httptest.NewRequest(http.MethodGet, "/oauth2/github?type=2", nil)
	_, err := oauth2redirect(c)
	require.Error(t, err)
}

func TestAdminStreamSessionRechecksRoleAndVersion(t *testing.T) {
	defer setupOAuth2Test(t)()
	user := model.User{Common: model.Common{ID: 42}, Role: model.RoleAdmin, TokenVersion: 3}
	require.NoError(t, singleton.DB.Create(&user).Error)
	require.NoError(t, singleton.DB.Create(&model.JWTSession{KeyID: "admin", UserID: user.ID, TokenVersion: 3, ExpiresAt: time.Now().Add(time.Hour)}).Error)
	c, _ := newOAuth2Ctx(t)
	c.Set(model.CtxKeyAuthorizedUser, &user)
	c.Set(jwtClaimKeyID, "admin")
	_, _, ok := adminSession(c)
	require.True(t, ok)
	require.NoError(t, singleton.DB.Model(&user).Update("role", model.RoleMember).Error)
	require.False(t, sessionStillValid("admin", user.ID, true))
	require.NoError(t, singleton.DB.Model(&user).Updates(map[string]any{"role": model.RoleAdmin, "token_version": 4}).Error)
	require.False(t, sessionStillValid("admin", user.ID, true))
}

func TestOAuth2StateConcurrentConsume(t *testing.T) {
	defer setupOAuth2Test(t)()
	const key = "concurrent"
	singleton.Cache.Set(model.CacheKeyOauth2State+key, &model.Oauth2State{RedirectURL: "https://panel.example.com/api/v1/oauth2/callback", Action: model.RTypeLogin, State: "challenge"}, cache.DefaultExpiration)
	var wg sync.WaitGroup
	errs := make(chan error, 2)
	start := make(chan struct{})
	for range 2 {
		c, _ := newOAuth2Ctx(t)
		c.Request.AddCookie(&http.Cookie{Name: oauth2StateCookieName, Value: key})
		wg.Add(1)
		go func() { defer wg.Done(); <-start; _, err := verifyState(c, "challenge"); errs <- err }()
	}
	close(start)
	wg.Wait()
	close(errs)
	success := 0
	for err := range errs {
		if err == nil {
			success++
		}
	}
	require.Equal(t, 1, success)
}
