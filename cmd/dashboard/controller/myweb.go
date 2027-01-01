package controller

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
	jwt "github.com/appleboy/gin-jwt/v2"
	"github.com/gin-gonic/gin"
	"sfhk/sso"
)

const (
	myWebPause = "__Host-wushang-pause"
	myWebFlow  = "__Host-wushang-pkce"
)

type myWeb struct {
	client                  *sso.Client
	jwt                     *jwt.GinJWTMiddleware
	origin, subject, secret string
	logout                  http.Handler
	mu                      sync.Mutex
	cutoff                  int64
}

// Construct once at registration so both callback stages share idle connections.
func newMyWebHTTPClient() *http.Client {
	return &http.Client{
		Timeout: 6 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
		Transport: &http.Transport{
			Proxy:                 http.ProxyFromEnvironment,
			DialContext:           (&net.Dialer{Timeout: 3 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
			ForceAttemptHTTP2:     true,
			MaxIdleConns:          32,
			MaxIdleConnsPerHost:   8,
			IdleConnTimeout:       90 * time.Second,
			TLSHandshakeTimeout:   3 * time.Second,
			ExpectContinueTimeout: time.Second,
		},
	}
}

func logSlowMyWebStage(stage string, start time.Time) {
	if elapsed := time.Since(start); elapsed >= 250*time.Millisecond {
		log.Printf("myweb stage=%s duration_ms=%d", stage, elapsed.Milliseconds())
	}
}

func registerMyWeb(r *gin.Engine, mw *jwt.GinJWTMiddleware) {
	origin := os.Getenv("WUSHANG_MYWEB_ORIGIN")
	subject := os.Getenv("WUSHANG_MYWEB_SUBJECT")
	secret := os.Getenv("WUSHANG_MYWEB_SECRET")
	issuer := os.Getenv("WUSHANG_MYWEB_ISSUER")
	valid := func(s string) bool {
		u, err := url.Parse(s)
		return err == nil && u.Scheme == "https" && u.Host != "" && u.User == nil && s == "https://"+u.Host
	}
	client, err := sso.NewClient(sso.Config{
		Issuer: issuer, ClientID: "wushang", ClientSecret: secret,
		HTTPClient: newMyWebHTTPClient(),
	})
	if err != nil || !valid(origin) || !valid(issuer) || subject == "" {
		if origin+issuer+secret+subject != "" {
			log.Print("MyWeb SSO disabled: incomplete or invalid configuration")
		}
		r.GET("/api/sso/silent", func(c *gin.Context) { c.Header("Cache-Control", "no-store"); c.String(200, "disabled") })
		return
	}
	m := &myWeb{client: client, jwt: mw, origin: origin, subject: subject, secret: secret,
		logout: sso.BackchannelLogoutHandler(client, sso.NewSessionStore(0))}
	group := r.Group("/api/sso", func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		c.Header("Referrer-Policy", "no-referrer")
		c.Header("Content-Security-Policy", "default-src 'none'; frame-ancestors 'self'")
		if !secured(c) || "https://"+c.Request.Host != origin {
			c.AbortWithStatus(403)
		}
	})
	group.GET("/silent", m.start)
	group.GET("/login", m.start)
	group.GET("/callback", m.callback)
	group.POST("/backchannel-logout", m.backchannel)
}

func pauseMyWeb(c *gin.Context) {
	if secured(c) && os.Getenv("WUSHANG_MYWEB_SUBJECT") != "" {
		c.SetSameSite(http.SameSiteLaxMode)
		c.SetCookie(myWebPause, "1", 0, "/", "", true, true)
	}
}

// Bind the timestamp and interaction mode to the browser's HttpOnly verifier.
// The verifier and the client secret never travel in the authorization URL.
func (m *myWeb) state(flow, verifier string) string {
	mac := hmac.New(sha256.New, []byte(m.secret))
	mac.Write([]byte(flow + "." + verifier))
	return flow + "." + hex.EncodeToString(mac.Sum(nil))
}
func (m *myWeb) start(c *gin.Context) {
	silent := c.Request.URL.Path == "/api/sso/silent"
	mode := "login"
	if silent {
		if paused, _ := c.Cookie(myWebPause); paused != "" {
			c.String(200, "paused")
			return
		}
		if c.GetHeader("Sec-Fetch-Site") != "same-origin" {
			c.AbortWithStatus(403)
			return
		}
		mode = "silent"
	}
	pair, err := sso.NewPKCE()
	if err != nil {
		c.AbortWithStatus(503)
		return
	}
	flow := mode + "." + strconv.FormatInt(time.Now().UnixMilli(), 10)
	target, _, err := m.client.AuthCodeURL(m.state(flow, pair.Verifier), m.origin+"/api/sso/callback", pair)
	if err != nil {
		c.AbortWithStatus(503)
		return
	}
	if silent {
		target += "&prompt=none"
	}
	c.SetSameSite(http.SameSiteLaxMode)
	c.SetCookie(myWebFlow+"-"+mode, pair.Verifier, 300, "/", "", true, true)
	c.Redirect(http.StatusFound, target)
}

func invalidMyWebCallback(c *gin.Context) {
	c.Abort()
	c.String(http.StatusBadRequest, "登录请求无效或已过期，请返回登录页重试。")
}

func (m *myWeb) callback(c *gin.Context) {
	state := c.Query("state")
	parts := strings.Split(state, ".")
	if len(parts) != 3 || (parts[0] != "silent" && parts[0] != "login") {
		invalidMyWebCallback(c)
		return
	}
	mode := parts[0]
	started, err := strconv.ParseInt(parts[1], 10, 64)
	age := time.Now().UnixMilli() - started
	name := myWebFlow + "-" + mode
	verifier, _ := c.Cookie(name)
	if err != nil || age < 0 || age > 300000 || len(verifier) != 43 ||
		!hmac.Equal([]byte(state), []byte(m.state(mode+"."+parts[1], verifier))) {
		invalidMyWebCallback(c)
		return
	}
	c.SetSameSite(http.SameSiteLaxMode)
	c.SetCookie(name, "", -1, "/", "", true, true)
	paused, _ := c.Cookie(myWebPause)
	ok := false
	if code := c.Query("code"); code != "" && c.Query("error") == "" && (mode == "login" || paused == "") {
		ok = m.signIn(c, started, code, verifier)
	}
	if mode == "silent" {
		if ok {
			c.String(200, "authenticated")
		} else {
			c.String(200, "guest")
		}
		return
	}
	if ok {
		c.Redirect(303, "/")
	} else {
		c.Redirect(303, "/dashboard/login?myweb=denied")
	}
}

func (m *myWeb) signIn(c *gin.Context, started int64, code, verifier string) bool {
	ctx := c.Request.Context()
	stageStart := time.Now()
	tok, err := m.client.Exchange(ctx, code, m.origin+"/api/sso/callback", &sso.PKCE{Verifier: verifier})
	logSlowMyWebStage("exchange", stageStart)
	if err != nil {
		return false
	}
	stageStart = time.Now()
	id, err := m.client.UserInfo(ctx, tok)
	logSlowMyWebStage("userinfo", stageStart)
	if err != nil || id.UserID != m.subject {
		return false
	}
	// Serialize issuance and revocation so an in-flight callback cannot undo logout.
	m.mu.Lock()
	defer m.mu.Unlock()
	if started <= m.cutoff {
		return false
	}
	var user model.User
	if singleton.DB.Where("id = ? AND role = ?", 1, model.RoleAdmin).First(&user).Error != nil {
		return false
	}
	claims, err := issueSession(c, &user, singleton.Conf.JWTTimeout, m.subject)
	if err != nil {
		return false
	}
	signed, exp, err := m.jwt.TokenGenerator(claims)
	if err != nil {
		return false
	}
	c.SetCookie(myWebPause, "", -1, "/", "", true, true)
	setSessionCookie(c, signed, exp)
	return true
}

// Let the SDK verify signature, client, event ID and expiry before applying the
// notification to the panel's persistent sessions. Password sessions are separate.
type logoutStatus struct {
	http.ResponseWriter
	code int
}

func (w *logoutStatus) WriteHeader(code int) { w.code = code }
func (m *myWeb) backchannel(c *gin.Context) {
	body, err := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, 4096))
	if err != nil {
		c.AbortWithStatus(400)
		return
	}
	c.Request.Body = io.NopCloser(bytes.NewReader(body))
	w := &logoutStatus{ResponseWriter: c.Writer}
	m.logout.ServeHTTP(w, c.Request)
	if w.code != 204 {
		c.AbortWithStatus(w.code)
		return
	}
	var event struct {
		UserID   string `json:"user_id"`
		IssuedAt int64  `json:"issued_at"`
	}
	if json.Unmarshal(body, &event) != nil || event.UserID != m.subject {
		c.Status(204)
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.cutoff = max(m.cutoff, event.IssuedAt)
	until := time.UnixMilli(event.IssuedAt + 1)
	if singleton.DB.Model(&model.JWTSession{}).Where("my_web_subject = ? AND created_at < ? AND revoked_at IS NULL", event.UserID, until).Update("revoked_at", time.Now()).Error != nil {
		c.AbortWithStatus(500)
		return
	}
	c.Status(204)
}
