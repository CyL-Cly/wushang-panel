package controller

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/goccy/go-json"

	jwt "github.com/appleboy/gin-jwt/v2"

	"github.com/gin-gonic/gin"

	"github.com/CyL-Cly/wushang-panel/cmd/dashboard/controller/waf"
	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/pkg/utils"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

func ServeWeb(frontendDist fs.FS) http.Handler {
	gin.SetMode(gin.ReleaseMode)
	r := gin.New()
	_ = r.SetTrustedProxies(nil) // Only waf.RealIp may resolve forwarded addresses.
	r.Use(gin.Recovery())
	// Hashed assets and static icon/manifest 200s are fetched on cold navigations
	// and say nothing useful in the log; keep Logger for pages and API calls.
	// Auth callbacks are always logged with sensitive query values redacted so
	// failed OAuth2/SSO attempts stay visible without leaking credentials.
	r.Use(gin.LoggerWithConfig(gin.LoggerConfig{
		Formatter: dashboardAccessLogFormatter,
		Skip:      shouldSkipAccessLog,
	}))

	if singleton.Conf.Debug {
		gin.SetMode(gin.DebugMode)
		log.Print("Debug mode enabled. Public profiling endpoints are disabled.")
	}

	usesHeader := func(header string) bool { return header != "" && header != model.ConfigUsePeerIP }
	if len(singleton.Conf.TrustedProxies) == 0 && (usesHeader(singleton.Conf.RealIPHeader(false)) || usesHeader(singleton.Conf.RealIPHeader(true))) {
		log.Print("No trusted_proxies configured. Ignoring real IP headers.")
	}
	r.Use(waf.RealIp)
	r.Use(waf.Waf)
	r.Use(recordPath)

	routers(r, frontendDist)

	return r
}

func routers(r *gin.Engine, frontendDist fs.FS) {
	authMiddleware, err := jwt.New(initParams())
	if err != nil {
		log.Fatal("JWT Error:" + err.Error())
	}
	if err := authMiddleware.MiddlewareInit(); err != nil {
		log.Fatal("authMiddleware.MiddlewareInit Error:" + err.Error())
	}
	api := r.Group("api/v1")
	api.POST("/login", authMiddleware.LoginHandler)
	api.GET("/oauth2/:provider", commonHandler(oauth2redirect))

	secureParams := initParams()
	secureParams.CookieName = secureSessionCookie
	secureParams.TokenLookup = "cookie: " + secureSessionCookie
	secureAuth, err := jwt.New(secureParams)
	if err != nil {
		log.Fatal(err)
	}
	// Choose exactly one cookie name per transport. Never fall back to an
	// unprefixed cookie on HTTPS, including during token refresh.
	byTransport := func(plain, tls gin.HandlerFunc) gin.HandlerFunc {
		return func(c *gin.Context) {
			if secured(c) {
				tls(c)
			} else {
				plain(c)
			}
		}
	}
	fallbackAuthMw := byTransport(fallbackAuthMiddleware(authMiddleware), fallbackAuthMiddleware(secureAuth))
	registerMyWeb(r, authMiddleware)
	fallbackAuth := api.Group("", fallbackAuthMw)
	fallbackAuth.GET("/setting", commonHandler(listConfig))
	fallbackAuth.GET("/oauth2/callback", commonHandler(oauth2callback(authMiddleware)))

	jwtMw := byTransport(authMiddleware.MiddlewareFunc(), secureAuth.MiddlewareFunc())

	authMw := jwtMw
	optionalAuthMw := utils.IfOr(singleton.Conf.ForceAuth, authMw, fallbackAuthMw)
	optionalAuth := api.Group("", optionalAuthMw)
	optionalAuth.GET("/overview", commonHandler(getOverview))
	optionalAuth.GET("/ws/server", commonHandler(serverStream))
	optionalAuth.GET("/server-group", commonHandler(listServerGroup))

	optionalAuth.GET("/service", commonHandlerWithETag(showService))
	optionalAuth.GET("/service/server", commonHandler(listServerWithServices))
	optionalAuth.GET("/service/:id/history", commonHandler(getServiceHistory))
	optionalAuth.GET("/server/:id/service", commonHandler(listServerServices))
	optionalAuth.GET("/server/:id/metrics", commonHandler(getServerMetrics))
	optionalAuth.GET("/server/:id/temperatures", commonHandler(getServerTemperatures))
	optionalAuth.GET("/server/:id/online-history", commonHandler(getServerOnlineHistory))

	auth := api.Group("", jwtMw, csrfMiddleware())
	auth.POST("/refresh-token", byTransport(authMiddleware.RefreshHandler, secureAuth.RefreshHandler))
	auth.GET("/profile", commonHandler(getProfile))
	auth.POST("/profile", commonHandler(updateProfile))
	auth.POST("/oauth2/:provider/bind", commonHandler(oauth2bindRedirect))
	auth.POST("/oauth2/:provider/unbind", commonHandler(unbindOauth2))
	auth.GET("/server", listHandlerWithETag(listServer))
	auth.PATCH("/server/:id", commonHandler(updateServer))
	auth.POST("/batch-delete/server", commonHandler(batchDeleteServer))
	auth.POST("/server-group", commonHandler(createServerGroup))
	auth.PATCH("/server-group/:id", commonHandler(updateServerGroup))
	auth.POST("/batch-delete/server-group", commonHandler(batchDeleteServerGroup))

	// service monitor
	auth.GET("/service/list", listHandler(listService))
	auth.POST("/service", commonHandler(createService))
	auth.PATCH("/service/:id", commonHandler(updateService))
	auth.POST("/batch-delete/service", commonHandler(batchDeleteService))

	auth.GET("/notification-group", commonHandler(listNotificationGroup))
	auth.POST("/notification-group", commonHandler(createNotificationGroup))
	auth.PATCH("/notification-group/:id", commonHandler(updateNotificationGroup))
	auth.POST("/batch-delete/notification-group", commonHandler(batchDeleteNotificationGroup))

	auth.GET("/notification", listHandler(listNotification))
	auth.POST("/notification", commonHandler(createNotification))
	auth.PATCH("/notification/:id", commonHandler(updateNotification))
	auth.POST("/batch-delete/notification", commonHandler(batchDeleteNotification))

	auth.GET("/alert-events", commonHandler(events))
	auth.PATCH("/alert-events/:id", commonHandler(editEvent))
	auth.GET("/alert-rule", listHandler(listAlertRule))
	auth.POST("/alert-rule", commonHandler(createAlertRule))
	auth.PATCH("/alert-rule/:id", commonHandler(updateAlertRule))
	auth.POST("/batch-delete/alert-rule", commonHandler(batchDeleteAlertRule))

	auth.GET("/ddns", listHandler(listDDNS))
	auth.GET("/ddns/providers", commonHandler(listProviders))
	auth.POST("/ddns", commonHandler(createDDNS))
	auth.PATCH("/ddns/:id", commonHandler(updateDDNS))
	auth.POST("/batch-delete/ddns", commonHandler(batchDeleteDDNS))

	auth.GET("/waf", pAdminHandler(listBlockedAddress))
	auth.POST("/batch-delete/waf", adminHandler(batchDeleteBlockedAddress))
	auth.GET("/online-user", pAdminHandler(listOnlineUser))
	auth.POST("/online-user/batch-block", adminHandler(batchBlockOnlineUser))
	auth.PATCH("/setting", adminHandler(updateConfig))
	auth.POST("/maintenance", adminHandler(runMaintenance))
	auth.GET("/geoip/status", adminHandler(getGeoIPStatus))
	auth.POST("/geoip/refresh", adminHandler(refreshGeoIP))

	auth.GET("/app-store/draft", serveAppStoreDraft)
	auth.GET("/app-store", adminHandler(listAppStoreApps))
	auth.POST("/app-store", adminHandler(createAppStoreApp))
	auth.PATCH("/app-store/:id", adminHandler(updateAppStoreApp))
	auth.POST("/batch-delete/app-store", adminHandler(batchDeleteAppStoreApps))

	registerV2(r, jwtMw)
	// Admin-only v2 routes using session-only JWT validation so unauthenticated
	// callers get 401 while authenticated non-admin members get 403 (not 401 from
	// initParams' admin Authorizator). CSRF + admin checks match /api/v2 semantics.
	v2SessionAuth := byTransport(sessionOnlyMiddleware(authMiddleware), sessionOnlyMiddleware(secureAuth))
	v2Admin := r.Group("/api/v2", v2SessionAuth, csrfMiddleware(), func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		if !callerIsAdmin(c) {
			c.AbortWithStatus(http.StatusForbidden)
			return
		}
		c.Next()
	})
	RegisterOpenWrtAliasRoutes(v2Admin)
	v2Admin.GET("/system/health", getSystemHealth)
	// Logout only revokes the caller's own session, so it must work for any
	// authenticated user — including members the admin authorizator rejects.
	r.POST("/api/v2/logout",
		byTransport(sessionOnlyMiddleware(authMiddleware), sessionOnlyMiddleware(secureAuth)),
		csrfMiddleware(), logoutSession)
	registerAgentInstall(r)
	registerAppStorePublic(r)
	fallback := fallbackToFrontend(frontendDist)
	r.NoRoute(func(c *gin.Context) {
		p := c.Request.URL.Path
		if strings.HasPrefix(p, "/api/") || strings.HasPrefix(p, "/mcp") || strings.HasPrefix(p, "/proto.") {
			c.AbortWithStatus(404)
			return
		}
		fallback(c)
	})
}

// isStaticAssetPath reports whether p addresses a build artifact rather than a
// page or API endpoint. Admin assets live under /dashboard/assets/, the user
// frontend's under /assets/.
func isStaticAssetPath(p string) bool {
	return strings.HasPrefix(p, "/assets/") || strings.HasPrefix(p, "/dashboard/assets/")
}

// staticNoisePaths are public root assets fetched on ordinary page loads
// (favicon, logo, manifest). Their 2xx/3xx responses carry no diagnostic value,
// whereas 4xx/5xx responses are still logged.
var staticNoisePaths = map[string]struct{}{
	"/logo.svg":                   {},
	"/favicon.ico":                {},
	"/manifest.json":              {},
	"/apple-touch-icon.png":       {},
	"/android-chrome-192x192.png": {},
}

// shouldSkipAccessLog decides whether a completed request is omitted from the
// access log. Mutating methods, non-2xx/3xx statuses, and non-static endpoints
// stay visible; only GET/HEAD static asset successes and silent-SSO polling
// 2xx/3xx responses are skipped.
func shouldSkipAccessLog(c *gin.Context) bool {
	if c.Request.Method != http.MethodGet && c.Request.Method != http.MethodHead {
		return false
	}
	if status := c.Writer.Status(); status < http.StatusOK || status >= http.StatusBadRequest {
		return false
	}
	p := c.Request.URL.Path
	if isStaticAssetPath(p) || p == "/api/sso/silent" {
		return true
	}
	_, staticNoise := staticNoisePaths[p]
	return staticNoise
}

const redactedQueryPlaceholder = "[REDACTED]"

// sensitiveLogQueryKeys are exact (case-insensitive) query parameter names
// whose values carry credentials and must never be written to logs on any route.
var sensitiveLogQueryKeys = map[string]struct{}{
	"code":          {},
	"state":         {},
	"token":         {},
	"access_token":  {},
	"id_token":      {},
	"refresh_token": {},
	"secret":        {},
	"password":      {},
	"key":           {},
	"signature":     {},
	"sig":           {},
	"client_secret": {},
	"code_verifier": {},
	"ticket":        {},
	"api_key":       {},
	"private_key":   {},
}

func isSensitiveLogQueryKey(key string) bool {
	lower := strings.ToLower(key)
	if _, ok := sensitiveLogQueryKeys[lower]; ok {
		return true
	}
	return strings.HasSuffix(lower, "_token") || strings.HasSuffix(lower, "_secret")
}

// isAuthLogPath reports SSO/OAuth2 callback endpoints whose entire query comes
// from an authorization redirect (codes, state, provider-specific assertions),
// so raw values for any parameter on them must stay out of logs.
func isAuthLogPath(p string) bool {
	p = strings.TrimSuffix(p, "/")
	if p == "/api/v1/oauth2/callback" {
		return true
	}
	return p == "/api/sso" || strings.HasPrefix(p, "/api/sso/")
}

// redactLogQuery returns a log-safe query string. When redactAll is true (auth
// callbacks / SSO endpoints) every value becomes [REDACTED]; otherwise only
// credential-bearing values are replaced, keeping diagnostics like
// ?metric=cpu&period=1d readable. Queries with bad percent escapes or semicolon
// separators are replaced wholesale because parameter boundaries are ambiguous.
func redactLogQuery(rawQuery string, redactAll bool) string {
	if rawQuery == "" {
		return ""
	}
	// ParseQuery validates percent escapes in both keys and values and rejects
	// semicolon separators; either ambiguity fails closed to a full redaction.
	if _, err := url.ParseQuery(rawQuery); err != nil {
		return redactedQueryPlaceholder
	}
	parts := strings.Split(rawQuery, "&")
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		if part == "" {
			continue
		}
		rawKey, _, _ := strings.Cut(part, "=")
		key, err := url.QueryUnescape(rawKey)
		if err != nil {
			return redactedQueryPlaceholder
		}
		if redactAll || isSensitiveLogQueryKey(key) {
			out = append(out, rawKey+"="+redactedQueryPlaceholder)
		} else {
			out = append(out, part)
		}
	}
	return strings.Join(out, "&")
}

// dashboardAccessLogFormatter mirrors accessLogFormatter's layout while
// redacting credential query parameters on every route and all query values on
// SSO/OAuth2 callback routes.
func dashboardAccessLogFormatter(param gin.LogFormatterParams) string {
	path := param.Path
	if idx := strings.IndexByte(path, '?'); idx >= 0 {
		pathOnly, rawQuery := path[:idx], path[idx+1:]
		if q := redactLogQuery(rawQuery, isAuthLogPath(pathOnly)); q != "" {
			path = pathOnly + "?" + q
		} else {
			path = pathOnly
		}
	}

	latency := param.Latency
	switch {
	case latency > time.Minute:
		latency = latency.Truncate(time.Second * 10)
	case latency > time.Second:
		latency = latency.Truncate(time.Millisecond * 10)
	case latency > time.Millisecond:
		latency = latency.Truncate(time.Microsecond * 10)
	}

	return fmt.Sprintf("[GIN] %v | %3d | %13v | %15s | %-7s %s\n%s",
		param.TimeStamp.Format("2006/01/02 - 15:04:05"),
		param.StatusCode,
		latency,
		param.ClientIP,
		param.Method,
		path,
		param.ErrorMessage,
	)
}

func recordPath(c *gin.Context) {
	u := *c.Request.URL
	u.RawQuery = redactLogQuery(u.RawQuery, isAuthLogPath(u.Path))
	raw := u.String()
	for _, p := range c.Params {
		if p.Value != "" {
			raw = strings.Replace(raw, p.Value, ":"+p.Key, 1)
		}
	}
	c.Set("MatchedPath", raw)
}

func newErrorResponse(err error) model.CommonResponse[any] {
	return model.CommonResponse[any]{
		Success: false,
		Error:   err.Error(),
	}
}

type handlerFunc[T any] func(c *gin.Context) (T, error)
type pHandlerFunc[S ~[]E, E any] func(c *gin.Context) (*model.Value[S], error)

// There are many error types in gorm, so create a custom type to represent all
// gorm errors here instead
type gormError struct {
	msg string
	a   []any
}

func newGormError(format string, args ...any) error {
	return &gormError{
		msg: format,
		a:   args,
	}
}

func (ge *gormError) Error() string {
	return fmt.Sprintf(ge.msg, ge.a...)
}

type wsError struct {
	msg string
	a   []any
}

func newWsError(format string, args ...any) error {
	return &wsError{
		msg: format,
		a:   args,
	}
}

func (we *wsError) Error() string {
	return fmt.Sprintf(we.msg, we.a...)
}

var errNoop = errors.New("wrote")

func commonHandler[T any](handler handlerFunc[T]) func(*gin.Context) {
	return func(c *gin.Context) {
		handle(c, handler)
	}
}

func adminHandler[T any](handler handlerFunc[T]) func(*gin.Context) {
	return func(c *gin.Context) {
		auth, ok := c.Get(model.CtxKeyAuthorizedUser)
		if !ok {
			c.JSON(http.StatusOK, newErrorResponse(singleton.Localizer.ErrorT("unauthorized")))
			return
		}

		user := *auth.(*model.User)
		if !user.Role.IsAdmin() {
			c.JSON(http.StatusOK, newErrorResponse(singleton.Localizer.ErrorT("permission denied")))
			return
		}

		handle(c, handler)
	}
}

func handle[T any](c *gin.Context, handler handlerFunc[T]) {
	data, err := handler(c)
	if err == nil {
		c.JSON(http.StatusOK, model.CommonResponse[T]{Success: true, Data: data})
		return
	}
	switch err.(type) {
	case *gormError:
		log.Printf("NEZHA>> gorm error: %v", err)
		c.JSON(http.StatusOK, newErrorResponse(singleton.Localizer.ErrorT("database error")))
		return
	case *wsError:
		// Connection is upgraded to WebSocket, so c.Writer is no longer usable
		if msg := err.Error(); msg != "" {
			log.Printf("NEZHA>> websocket error: %v", err)
		}
		return
	default:
		if !errors.Is(err, errNoop) {
			c.JSON(http.StatusOK, newErrorResponse(err))
		}
		return
	}
}

func listHandler[S ~[]E, E model.CommonInterface](handler handlerFunc[S]) func(*gin.Context) {
	return func(c *gin.Context) {
		data, err := handler(c)
		if err != nil {
			c.JSON(http.StatusOK, newErrorResponse(err))
			return
		}

		filtered := filter(c, data)
		c.JSON(http.StatusOK, model.CommonResponse[S]{Success: true, Data: model.SearchByIDCtx(c, filtered)})
	}
}

// listHandlerWithETag is listHandler plus a content hash ETag. Endpoints that
// clients poll on a timer (the dashboard refreshes the service list every few
// seconds) spend most of their bytes re-sending a body the browser already has;
// a 304 turns that into a couple of hundred bytes of headers.
//
// The ETag is computed from the post-filter body, so it is per-viewer by
// construction. Responses must stay uncacheable by shared caches: no
// Cache-Control is emitted beyond the validator, and Vary keeps any
// intermediary from mixing viewers.
func listHandlerWithETag[S ~[]E, E model.CommonInterface](handler handlerFunc[S]) func(*gin.Context) {
	return func(c *gin.Context) {
		data, err := handler(c)
		if err != nil {
			c.JSON(http.StatusOK, newErrorResponse(err))
			return
		}

		filtered := filter(c, data)
		body, err := json.Marshal(model.CommonResponse[S]{
			Success: true,
			Data:    model.SearchByIDCtx(c, filtered),
		})
		if err != nil {
			c.JSON(http.StatusOK, newErrorResponse(err))
			return
		}

		etag := weakETag(body)
		c.Header("ETag", etag)
		c.Header("Vary", "Authorization, Cookie")
		if etagMatches(c.Request.Header.Get("If-None-Match"), etag) {
			c.Status(http.StatusNotModified)
			return
		}
		c.Data(http.StatusOK, "application/json; charset=utf-8", body)
	}
}

// commonHandlerWithETag is commonHandler plus an ETag/304 short-circuit. Use it
// for read-only endpoints that browsers poll (see listHandlerWithETag).
func commonHandlerWithETag[T any](handler handlerFunc[T]) func(*gin.Context) {
	return func(c *gin.Context) {
		data, err := handler(c)
		if err != nil {
			c.JSON(http.StatusOK, newErrorResponse(err))
			return
		}
		body, err := json.Marshal(model.CommonResponse[T]{Success: true, Data: data})
		if err != nil {
			c.JSON(http.StatusOK, newErrorResponse(err))
			return
		}
		etag := weakETag(body)
		c.Header("ETag", etag)
		c.Header("Vary", "Authorization, Cookie")
		if etagMatches(c.Request.Header.Get("If-None-Match"), etag) {
			c.Status(http.StatusNotModified)
			return
		}
		c.Data(http.StatusOK, "application/json; charset=utf-8", body)
	}
}

func weakETag(body []byte) string {
	sum := sha256.Sum256(body)
	return `W/"` + hex.EncodeToString(sum[:16]) + `"`
}

// etagMatches implements the If-None-Match comparison for the subset of syntax
// that matters here: a single weak or strong validator, or "*".
func etagMatches(header, etag string) bool {
	if header == "" {
		return false
	}
	for _, candidate := range strings.Split(header, ",") {
		candidate = strings.TrimSpace(candidate)
		if candidate == "*" || strings.TrimPrefix(candidate, "W/") == strings.TrimPrefix(etag, "W/") {
			return true
		}
	}
	return false
}

func pCommonHandler[S ~[]E, E any](handler pHandlerFunc[S, E]) func(*gin.Context) {
	return func(c *gin.Context) {
		data, err := handler(c)
		if err != nil {
			c.JSON(http.StatusOK, newErrorResponse(err))
			return
		}

		c.JSON(http.StatusOK, model.PaginatedResponse[S, E]{Success: true, Data: data})
	}
}

func pAdminHandler[S ~[]E, E any](handler pHandlerFunc[S, E]) func(*gin.Context) {
	return func(c *gin.Context) {
		auth, ok := c.Get(model.CtxKeyAuthorizedUser)
		if !ok {
			c.JSON(http.StatusOK, newErrorResponse(singleton.Localizer.ErrorT("unauthorized")))
			return
		}
		user := *auth.(*model.User)
		if !user.Role.IsAdmin() {
			c.JSON(http.StatusOK, newErrorResponse(singleton.Localizer.ErrorT("permission denied")))
			return
		}

		data, err := handler(c)
		if err != nil {
			c.JSON(http.StatusOK, newErrorResponse(err))
			return
		}

		c.JSON(http.StatusOK, model.PaginatedResponse[S, E]{Success: true, Data: data})
	}
}

func filter[S ~[]E, E model.CommonInterface](ctx *gin.Context, s S) S {
	return slices.DeleteFunc(s, func(e E) bool {
		return !e.HasPermission(ctx)
	})
}

func getUid(c *gin.Context) uint64 {
	user, _ := c.MustGet(model.CtxKeyAuthorizedUser).(*model.User)
	return user.ID
}

func fallbackToFrontend(frontendDist fs.FS) func(*gin.Context) {
	serveFile := func(c *gin.Context, cacheKey, name string, file fs.File, customStatusCode int) bool {
		defer file.Close()
		fileStat, err := file.Stat()
		if err != nil {
			return false
		}
		if fileStat.IsDir() {
			return false
		}
		// Vite/Rolldown emit content-hashed filenames under assets/, so those can
		// be cached forever. Everything else (index.html, manifest, favicon) may
		// change without a name change: no-cache still allows a 304 via the ETag.
		if strings.HasPrefix(name, "assets/") {
			c.Header("Cache-Control", "public, max-age=31536000, immutable")
		} else {
			c.Header("Cache-Control", "no-cache")
		}
		body, etag, ok := serveCompressed(c, cacheKey+name, name, pickEncoding(c.Request), file, fileStat.ModTime())
		if !ok {
			return false
		}
		c.Header("ETag", etag)
		// Real assets (customStatusCode == 200): let ServeContent emit 200/206/304.
		// SPA fallback unknown routes need the error status preserved — ServeContent
		// always WriteHeader(200) on a full GET, which used to wipe the 404 that
		// GinCustomWriter pinned before this PR.
		writer := http.ResponseWriter(c.Writer)
		if customStatusCode != http.StatusOK {
			writer = utils.NewGinCustomWriter(c, customStatusCode)
		} else {
			c.Status(customStatusCode)
		}
		http.ServeContent(writer, c.Request, name, fileStat.ModTime(), body)
		return true
	}

	checkLocalFileOrFs := func(c *gin.Context, frontendFS fs.FS, templateRoot, filePath string, customStatusCode int) bool {
		if filePath != "" {
			localRoot, err := os.OpenRoot(templateRoot)
			if err == nil {
				defer localRoot.Close()
				// URL paths must stay inside the selected template root; never join them against the process cwd.
				if file, err := localRoot.Open(filePath); err == nil && serveFile(c, templateRoot+"|local|", filePath, file, customStatusCode) {
					return true
				}
			}
		}

		if !fs.ValidPath(filePath) {
			return false
		}
		templateFS, err := fs.Sub(frontendFS, templateRoot)
		if err != nil {
			return false
		}
		file, err := templateFS.Open(filePath)
		if err != nil {
			return false
		}
		if serveFile(c, templateRoot+"|embed|", filePath, file, customStatusCode) {
			return true
		}
		return false
	}

	frontendPageUrlRegistry := []*regexp.Regexp{
		// official user frontend
		regexp.MustCompile(`^/$`),
		regexp.MustCompile(`^/server/\d*$`),
		// backend frontend
		regexp.MustCompile(`^/dashboard/$`),
		regexp.MustCompile(`^/dashboard/login$`),
		regexp.MustCompile(`^/dashboard/servers$`),
		regexp.MustCompile(`^/dashboard/service$`),
		regexp.MustCompile(`^/dashboard/notification$`),
		regexp.MustCompile(`^/dashboard/alert-rule$`),
		regexp.MustCompile(`^/dashboard/ddns$`),
		regexp.MustCompile(`^/dashboard/server-group$`),
		regexp.MustCompile(`^/dashboard/notification-group$`),
		regexp.MustCompile(`^/dashboard/profile$`),
		regexp.MustCompile(`^/dashboard/settings$`), regexp.MustCompile(`^/dashboard/server/\d+/task-manager$`),
		regexp.MustCompile(`^/dashboard/app-store$`),
		regexp.MustCompile(`^/dashboard/settings/online-user$`),
		regexp.MustCompile(`^/dashboard/settings/waf$`),
		// 注意：这里的白名单决定哪些 URL 走 index.html fallback；漏一条就会把
		// 直接刷新该页面变成 404（HTTP 状态码层面，body 仍是 index.html，所以
		// 浏览器内 SPA 看起来正常，但 monitoring / 链接预览会以为站点挂了）。
		// 新增前端路由时必须在 admin-frontend/src/main.tsx 与这里同步加。
	}

	getFallbackStatusCode := func(path string) int {
		for _, reg := range frontendPageUrlRegistry {
			if reg.MatchString(path) {
				return http.StatusOK
			}
		}
		return http.StatusNotFound
	}

	return func(c *gin.Context) {
		if strings.HasPrefix(c.Request.URL.Path, "/api") {
			c.JSON(http.StatusNotFound, newErrorResponse(errors.New("404 Not Found")))
			return
		}

		// redirect for /dashboard to /dashboard/
		if c.Request.URL.Path == "/dashboard" {
			c.Redirect(http.StatusMovedPermanently, "/dashboard/")
			return
		}

		fallbackStatusCode := getFallbackStatusCode(c.Request.URL.Path)
		// Only /dashboard/ belongs to the admin frontend; /dashboard.. must not be trimmed into ../.
		if strings.HasPrefix(c.Request.URL.Path, "/dashboard/") {
			stripPath := strings.TrimPrefix(c.Request.URL.Path, "/dashboard/")
			if checkLocalFileOrFs(c, frontendDist, singleton.Conf.AdminTemplate, stripPath, http.StatusOK) {
				return
			}
			if !checkLocalFileOrFs(c, frontendDist, singleton.Conf.AdminTemplate, "index.html", fallbackStatusCode) {
				c.JSON(http.StatusNotFound, newErrorResponse(errors.New("404 Not Found")))
			}
			return
		}
		stripPath := strings.TrimPrefix(c.Request.URL.Path, "/")
		if checkLocalFileOrFs(c, frontendDist, singleton.Conf.UserTemplate, stripPath, http.StatusOK) {
			return
		}
		// Both frontends reference /logo.svg; if a user template omits it, serve
		// the admin bundle's icon instead of index.html with a 404 status.
		if stripPath == "logo.svg" && singleton.Conf.AdminTemplate != singleton.Conf.UserTemplate &&
			checkLocalFileOrFs(c, frontendDist, singleton.Conf.AdminTemplate, stripPath, http.StatusOK) {
			return
		}
		if !checkLocalFileOrFs(c, frontendDist, singleton.Conf.UserTemplate, "index.html", fallbackStatusCode) {
			c.JSON(http.StatusNotFound, newErrorResponse(errors.New("404 Not Found")))
		}
	}
}
