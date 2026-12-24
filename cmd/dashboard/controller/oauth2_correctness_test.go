package controller

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/patrickmn/go-cache"
	"github.com/stretchr/testify/require"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

func runLocalOAuth2Callback(t *testing.T, action model.Oauth2LoginType, status int, userInfoBody string) (*httptest.ResponseRecorder, error) {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/token":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"access_token":"local-test-token","token_type":"Bearer"}`))
		case "/userinfo":
			w.WriteHeader(status)
			_, _ = w.Write([]byte(userInfoBody))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(server.Close)

	singleton.Conf.Oauth2["github"] = &model.Oauth2Config{
		ClientID:     "local-test-client",
		ClientSecret: "local-test-secret",
		Endpoint: model.Oauth2Endpoint{
			TokenURL: server.URL + "/token",
		},
		UserInfoURL: server.URL + "/userinfo",
		UserIDPath:  "id",
	}
	var user model.User
	var sessionKey string
	if action == model.RTypeBind {
		user = model.User{Common: model.Common{ID: 42}, Role: model.RoleAdmin}
		require.NoError(t, singleton.DB.Create(&user).Error)
		sessionKey = "test-binding-session"
		require.NoError(t, singleton.DB.Create(&model.JWTSession{KeyID: sessionKey, UserID: user.ID, ExpiresAt: time.Now().Add(time.Hour)}).Error)
	}
	stateKey := fmt.Sprintf("state-key-%d", time.Now().UnixNano())
	singleton.Cache.Set(fmt.Sprintf("%s%s", model.CacheKeyOauth2State, stateKey), &model.Oauth2State{RedirectURL: "https://panel.example.com/api/v1/oauth2/callback",
		Action:     action,
		UserID:     user.ID,
		SessionKey: sessionKey,
		Provider:   "github",
		State:      "local-state",
	}, cache.DefaultExpiration)

	c, recorder := newOAuth2Ctx(t)
	c.Request = httptest.NewRequest(http.MethodGet, "https://panel.example.com/api/v1/oauth2/callback?state=local-state&code=local-code", nil)
	c.Request.AddCookie(&http.Cookie{Name: oauth2StateCookieName, Value: stateKey})
	if action == model.RTypeBind {
		c.Set(model.CtxKeyAuthorizedUser, &user)
		c.Set(jwtClaimKeyID, sessionKey)
	}
	_, err := oauth2callback(nil)(c)
	return recorder, err
}

func requireNoOAuth2Session(t *testing.T, recorder *httptest.ResponseRecorder, existing int64) {
	t.Helper()
	for _, cookie := range recorder.Result().Cookies() {
		require.NotEqual(t, "nz-jwt", cookie.Name)
	}
	var sessionCount int64
	require.NoError(t, singleton.DB.Model(&model.JWTSession{}).Count(&sessionCount).Error)
	require.Equal(t, existing, sessionCount)
}

func TestOAuth2CallbackRejectsInvalidUserInfoWithoutBindingOrSession(t *testing.T) {
	tests := []struct {
		name       string
		status     int
		body       string
		errorMatch string
	}{
		{name: "http_500", status: http.StatusInternalServerError, body: `{"id":"42"}`, errorMatch: "HTTP status 500"},
		{name: "error_json", status: http.StatusOK, body: `{"error":"temporarily unavailable"}`, errorMatch: "non-empty user ID"},
		{name: "missing_id", status: http.StatusOK, body: `{"name":"local-user"}`, errorMatch: "non-empty user ID"},
		{name: "empty_id", status: http.StatusOK, body: `{"id":"  "}`, errorMatch: "non-empty user ID"},
		{name: "malformed_json", status: http.StatusOK, body: `{`, errorMatch: "non-empty user ID"},
		{name: "oversized_response", status: http.StatusOK, body: strings.Repeat(" ", (1<<20)+1), errorMatch: "exceeds"},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			defer setupOAuth2Test(t)()
			require.NoError(t, singleton.DB.AutoMigrate(&model.JWTSession{}))

			recorder, err := runLocalOAuth2Callback(t, model.RTypeBind, test.status, test.body)

			require.ErrorContains(t, err, test.errorMatch)
			var bindCount int64
			require.NoError(t, singleton.DB.Model(&model.Oauth2Bind{}).Count(&bindCount).Error)
			require.Zero(t, bindCount)
			requireNoOAuth2Session(t, recorder, 1)
		})
	}
}

func TestOAuth2CallbackCannotUsePreexistingEmptyBinding(t *testing.T) {
	defer setupOAuth2Test(t)()
	require.NoError(t, singleton.DB.AutoMigrate(&model.JWTSession{}))
	require.NoError(t, singleton.DB.Create(&model.Oauth2Bind{UserID: 42, Provider: "github", OpenID: ""}).Error)

	recorder, err := runLocalOAuth2Callback(t, model.RTypeLogin, http.StatusInternalServerError, `{"error":"down"}`)

	require.ErrorContains(t, err, "HTTP status 500")
	requireNoOAuth2Session(t, recorder, 0)
	var bindCount int64
	require.NoError(t, singleton.DB.Model(&model.Oauth2Bind{}).Count(&bindCount).Error)
	require.EqualValues(t, 1, bindCount, "the invalid fixture remains inert until startup cleanup removes it")
}

func TestOAuth2UnbindAllowsAnotherProviderToRemain(t *testing.T) {
	defer setupOAuth2Test(t)()
	singleton.Conf.Oauth2["gitlab"] = &model.Oauth2Config{}
	require.NoError(t, singleton.DB.Create(&[]model.Oauth2Bind{
		{UserID: 42, Provider: "github", OpenID: "github-id"},
		{UserID: 42, Provider: "gitlab", OpenID: "gitlab-id"},
	}).Error)
	c, _ := newOAuth2Ctx(t)
	c.Params = gin.Params{{Key: "provider", Value: "github"}}
	c.Set(model.CtxKeyAuthorizedUser, &model.User{Common: model.Common{ID: 42}, RejectPassword: true})

	_, err := unbindOauth2(c)

	require.NoError(t, err)
	var remaining []model.Oauth2Bind
	require.NoError(t, singleton.DB.Where("user_id = ?", 42).Find(&remaining).Error)
	require.Len(t, remaining, 1)
	require.Equal(t, "gitlab", remaining[0].Provider)
}

func TestOAuth2UnbindRejectsRemovingOnlyProviderWithMultipleIDs(t *testing.T) {
	defer setupOAuth2Test(t)()
	require.NoError(t, singleton.DB.Create(&[]model.Oauth2Bind{
		{UserID: 42, Provider: "github", OpenID: "github-id-1"},
		{UserID: 42, Provider: "github", OpenID: "github-id-2"},
	}).Error)
	c, _ := newOAuth2Ctx(t)
	c.Params = gin.Params{{Key: "provider", Value: "github"}}
	c.Set(model.CtxKeyAuthorizedUser, &model.User{Common: model.Common{ID: 42}, RejectPassword: true})

	_, err := unbindOauth2(c)

	require.ErrorContains(t, err, "operation not permitted")
	var bindCount int64
	require.NoError(t, singleton.DB.Model(&model.Oauth2Bind{}).Where("user_id = ?", 42).Count(&bindCount).Error)
	require.EqualValues(t, 2, bindCount)
}

func TestOAuth2ConcurrentUnbindKeepsOneLoginMethod(t *testing.T) {
	defer setupOAuth2Test(t)()
	singleton.Conf.Oauth2["gitlab"] = &model.Oauth2Config{}
	sqlDB, err := singleton.DB.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1)
	require.NoError(t, singleton.DB.Create(&[]model.Oauth2Bind{
		{UserID: 42, Provider: "github", OpenID: "github-id"},
		{UserID: 42, Provider: "gitlab", OpenID: "gitlab-id"},
	}).Error)

	start := make(chan struct{})
	errs := make(chan error, 2)
	var workers sync.WaitGroup
	for _, provider := range []string{"github", "gitlab"} {
		c, _ := newOAuth2Ctx(t)
		c.Params = gin.Params{{Key: "provider", Value: provider}}
		c.Set(model.CtxKeyAuthorizedUser, &model.User{Common: model.Common{ID: 42}, RejectPassword: true})
		workers.Add(1)
		go func() {
			defer workers.Done()
			<-start
			_, unbindErr := unbindOauth2(c)
			errs <- unbindErr
		}()
	}
	close(start)
	workers.Wait()
	close(errs)

	var successes, rejected int
	for unbindErr := range errs {
		if unbindErr == nil {
			successes++
		} else {
			rejected++
			require.ErrorContains(t, unbindErr, "operation not permitted")
		}
	}
	require.Equal(t, 1, successes)
	require.Equal(t, 1, rejected)
	var bindCount int64
	require.NoError(t, singleton.DB.Model(&model.Oauth2Bind{}).Where("user_id = ?", 42).Count(&bindCount).Error)
	require.EqualValues(t, 1, bindCount)
}

func TestOAuth2BindCommitsWithoutReplacingExistingSession(t *testing.T) {
	defer setupOAuth2Test(t)()
	recorder, err := runLocalOAuth2Callback(t, model.RTypeBind, http.StatusOK, `{"id":"external-user"}`)
	require.ErrorIs(t, err, errNoop)
	require.Equal(t, http.StatusFound, recorder.Code)
	var bind model.Oauth2Bind
	require.NoError(t, singleton.DB.First(&bind).Error)
	require.Equal(t, uint64(42), bind.UserID)
	require.Equal(t, "github", bind.Provider)
	require.Equal(t, "external-user", bind.OpenID)
	requireNoOAuth2Session(t, recorder, 1)
}
