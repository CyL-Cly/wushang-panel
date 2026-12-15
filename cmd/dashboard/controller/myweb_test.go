package controller

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
	jwt "github.com/appleboy/gin-jwt/v2"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
	"sfhk/sso"
)

func TestMyWebLogin(t *testing.T) {
	defer setupJWTSessionTest(t)()
	const origin = "https://panel.example"
	const secret = "demo-secret"
	t.Setenv("WUSHANG_MYWEB_SUBJECT", "owner")
	singleton.Conf.JWTSecretKey = jwtSessionTestMasterKey
	mw, err := jwt.New(initParams())
	require.NoError(t, err)
	require.NoError(t, singleton.DB.Create(&model.User{Common: model.Common{ID: 1}, Username: "admin", Role: model.RoleAdmin}).Error)
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/oauth/token":
			v := sha256.Sum256([]byte(r.FormValue("code_verifier")))
			if r.FormValue("client_secret") != secret || r.FormValue("redirect_uri") != origin+"/api/sso/callback" || r.FormValue("code") != base64.RawURLEncoding.EncodeToString(v[:]) {
				w.WriteHeader(400)
				return
			}
			_, _ = w.Write([]byte(`{"access_token":"sample","token_type":"Bearer","expires_in":3600}`))
		case "/api/oauth/userinfo":
			if r.Header.Get("Authorization") != "Bearer sample" {
				w.WriteHeader(401)
				return
			}
			_, _ = w.Write([]byte(`{"user_id":"owner","username":"different-name"}`))
		default:
			w.WriteHeader(404)
		}
	}))
	defer provider.Close()
	client, err := sso.NewClient(sso.Config{Issuer: provider.URL, ClientID: "wushang", ClientSecret: secret})
	require.NoError(t, err)
	m := &myWeb{client: client, jwt: mw, origin: origin, subject: "other", secret: secret, logout: sso.BackchannelLogoutHandler(client, sso.NewSessionStore(0))}
	r := gin.New()
	r.GET("/api/sso/silent", m.start)
	r.GET("/api/sso/callback", m.callback)
	r.POST("/api/sso/backchannel-logout", m.backchannel)
	get := func(path string, cookies ...*http.Cookie) *httptest.ResponseRecorder {
		req := httptest.NewRequest("GET", origin+path, nil)
		req.Header.Set("Sec-Fetch-Site", "same-origin")
		for _, c := range cookies {
			req.AddCookie(c)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}
	require.Equal(t, "paused", get("/api/sso/silent", &http.Cookie{Name: myWebPause, Value: "1"}).Body.String())
	attempt := func() *httptest.ResponseRecorder {
		init := get("/api/sso/silent")
		u, err := url.Parse(init.Header().Get("Location"))
		require.NoError(t, err)
		q := u.Query()
		require.Equal(t, "none", q.Get("prompt"))
		require.Equal(t, "S256", q.Get("code_challenge_method"))
		callback := "/api/sso/callback?state=" + q.Get("state") + "&code=" + q.Get("code_challenge")
		require.Equal(t, 400, get(callback).Code)
		return get(callback, init.Result().Cookies()...)
	}
	require.Equal(t, "guest", attempt().Body.String())
	m.subject = "owner"
	ok := attempt()
	require.Equal(t, "authenticated", ok.Body.String())
	require.Contains(t, ok.Header().Values("Set-Cookie")[2], "nz-jwt=")
	var sess model.JWTSession
	require.NoError(t, singleton.DB.Where("my_web_subject = ?", "owner").First(&sess).Error)
	require.NoError(t, singleton.DB.Create(&model.JWTSession{KeyID: "password", UserID: 1}).Error)
	body, _ := json.Marshal(gin.H{"version": 1, "client_id": "wushang", "user_id": "owner", "event_id": strings.Repeat("a", 64), "issued_at": time.Now().UnixMilli()})
	logout := func(key string) int {
		req := httptest.NewRequest("POST", origin+"/api/sso/backchannel-logout", strings.NewReader(string(body)))
		mac := hmac.New(sha256.New, []byte(key))
		mac.Write(body)
		req.Header.Set("X-SSO-Signature", hex.EncodeToString(mac.Sum(nil)))
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w.Code
	}
	require.Equal(t, 401, logout("wrong"))
	require.Equal(t, 204, logout(secret))
	require.Equal(t, 204, logout(secret))
	var stillActive []string
	require.NoError(t, singleton.DB.Model(&model.JWTSession{}).Where("revoked_at IS NULL").Pluck("key_id", &stillActive).Error)
	require.Equal(t, []string{"password"}, stillActive)
}
