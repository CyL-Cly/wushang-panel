package controller

import (
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/goccy/go-json"
	"github.com/gorilla/websocket"
	"github.com/hashicorp/go-uuid"
	"golang.org/x/sync/singleflight"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/pkg/utils"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

var upgrader *websocket.Upgrader

func InitUpgrader() {
	var checkOrigin func(r *http.Request) bool

	// Allow CORS from loopback addresses in debug mode
	if singleton.Conf.Debug {
		checkOrigin = func(r *http.Request) bool {
			if checkSameOrigin(r) {
				return true
			}
			hostAddr := r.Host
			host, _, err := net.SplitHostPort(hostAddr)
			if err != nil {
				return false
			}
			if ip := net.ParseIP(host); ip != nil {
				if ip.IsLoopback() {
					return true
				}
			} else {
				// Handle domains like "localhost"
				ip, err := net.LookupHost(host)
				if err != nil || len(ip) == 0 {
					return false
				}
				if netIP := net.ParseIP(ip[0]); netIP != nil && netIP.IsLoopback() {
					return true
				}
			}
			return false
		}
	}

	upgrader = &websocket.Upgrader{
		ReadBufferSize:  32768,
		WriteBufferSize: 32768,
		CheckOrigin:     checkOrigin,
	}
}

func equalASCIIFold(s, t string) bool {
	for s != "" && t != "" {
		sr, size := utf8.DecodeRuneInString(s)
		s = s[size:]
		tr, size := utf8.DecodeRuneInString(t)
		t = t[size:]
		if sr == tr {
			continue
		}
		if 'A' <= sr && sr <= 'Z' {
			sr = sr + 'a' - 'A'
		}
		if 'A' <= tr && tr <= 'Z' {
			tr = tr + 'a' - 'A'
		}
		if sr != tr {
			return false
		}
	}
	return s == t
}

func checkSameOrigin(r *http.Request) bool {
	origin := r.Header["Origin"]
	if len(origin) == 0 {
		return true
	}
	u, err := url.Parse(origin[0])
	if err != nil {
		return false
	}
	return equalASCIIFold(u.Host, r.Host)
}

// serverStream keeps a long-lived connection alive, so it must bound every
// direction: writes get a deadline, a read loop detects dead or stalled peers,
// and the authorizing session is re-checked while the stream is open.
const (
	wsWriteTimeout    = 10 * time.Second
	wsReadTimeout     = 60 * time.Second
	wsRevalidateEvery = 10 * time.Second
	wsReadLimit       = 4096
)

// sessionStillValid re-checks the session that authorized a long-lived
// connection. Revocation, expiry, a rotated token version, a deleted user or a
// role change must end the stream instead of letting the connection keep the
// privileges it had when it was opened.
func sessionStillValid(keyID string, userID uint64, isAdmin bool) bool {
	if keyID == "" {
		// Only a true guest stream (no user identity, not admin) has no session
		// to revoke. An authenticated stream without a session key must fail.
		return userID == 0 && !isAdmin
	}
	if singleton.DB == nil {
		return false
	}

	var sess model.JWTSession
	if err := singleton.DB.First(&sess, "key_id = ?", keyID).Error; err != nil {
		return false
	}
	if sess.RevokedAt != nil || !time.Now().Before(sess.ExpiresAt) || sess.UserID != userID ||
		(sess.MyWebSubject != "" && sess.MyWebSubject != os.Getenv("WUSHANG_MYWEB_SUBJECT")) {
		return false
	}

	var user model.User
	if err := singleton.DB.First(&user, sess.UserID).Error; err != nil {
		return false
	}
	if user.TokenVersion != sess.TokenVersion {
		return false
	}
	// A demotion must not keep admin-only data flowing on this connection.
	return user.Role.IsAdmin() == isAdmin
}

// Administrative streams must have an authenticated admin session; the
// guest-stream exception in sessionStillValid must never authorize them.
func adminSession(c *gin.Context) (uint64, string, bool) {
	u, ok := c.Get(model.CtxKeyAuthorizedUser)
	user, typed := u.(*model.User)
	key := c.GetString(jwtClaimKeyID)
	if !ok || !typed || user == nil || !user.Role.IsAdmin() || key == "" {
		return 0, "", false
	}
	return user.ID, key, sessionStillValid(key, user.ID, true)
}

type wsStreamTimings struct {
	writeTimeout    time.Duration
	readTimeout     time.Duration
	revalidateEvery time.Duration
	snapshotEvery   time.Duration
	pingEvery       int
}

func defaultWSServerStreamTimings() wsStreamTimings {
	return wsStreamTimings{
		writeTimeout:    wsWriteTimeout,
		readTimeout:     wsReadTimeout,
		revalidateEvery: wsRevalidateEvery,
		snapshotEvery:   2 * time.Second,
		pingEvery:       4,
	}
}

func (t wsStreamTimings) withDefaults() wsStreamTimings {
	d := defaultWSServerStreamTimings()
	if t.writeTimeout <= 0 {
		t.writeTimeout = d.writeTimeout
	}
	if t.readTimeout <= 0 {
		t.readTimeout = d.readTimeout
	}
	if t.revalidateEvery <= 0 {
		t.revalidateEvery = d.revalidateEvery
	}
	if t.snapshotEvery <= 0 {
		t.snapshotEvery = d.snapshotEvery
	}
	if t.pingEvery <= 0 {
		t.pingEvery = d.pingEvery
	}
	return t
}

// Websocket server stream
// @Summary Websocket server stream
// @tags common
// @Schemes
// @Description Websocket server stream
// @security BearerAuth
// @Produce json
// @Success 200 {object} model.StreamServerData
// @Router /ws/server [get]
func serverStream(c *gin.Context) (any, error) {
	return serverStreamWithTimings(c, defaultWSServerStreamTimings())
}

func serverStreamWithTimings(c *gin.Context, timings wsStreamTimings) (any, error) {
	timings = timings.withDefaults()
	connId, err := uuid.GenerateUUID()
	if err != nil {
		return nil, newWsError("%v", err)
	}

	conn, err := upgrader.Upgrade(c.Writer, c.Request, nil)
	if err != nil {
		return nil, newWsError("%v", err)
	}
	defer conn.Close()

	userIp := c.GetString(model.CtxKeyRealIPStr)
	if userIp == "" {
		userIp = c.RemoteIP()
	}

	u, isMember := c.Get(model.CtxKeyAuthorizedUser)
	var (
		userId  uint64
		isAdmin bool
	)
	if isMember {
		if user, ok := u.(*model.User); ok && user != nil {
			userId = user.ID
			isAdmin = user.Role.IsAdmin()
		}
	}
	keyID := c.GetString(jwtClaimKeyID)

	singleton.AddOnlineUser(connId, &model.OnlineUser{
		UserID:      userId,
		IP:          userIp,
		ConnectedAt: time.Now(),
		Conn:        conn,
	})
	defer singleton.RemoveOnlineUser(connId)

	// A read loop is required for the Pong handler to run and for dead or
	// stalled peers to be detected: without it a client that stops reading keeps
	// its goroutine, subscription and online-user entry alive indefinitely.
	peerGone := make(chan struct{})
	go func() {
		defer close(peerGone)
		conn.SetReadLimit(wsReadLimit)
		_ = conn.SetReadDeadline(time.Now().Add(timings.readTimeout))
		conn.SetPongHandler(func(string) error {
			return conn.SetReadDeadline(time.Now().Add(timings.readTimeout))
		})
		for {
			if _, _, err := conn.ReadMessage(); err != nil {
				return
			}
		}
	}()

	// 先订阅再发首帧：连接建立期间发生的状态变化会排队，在首帧之后送达。
	subID, changes := serverStatus.subscribe()
	defer serverStatus.unsubscribe(subID)

	write := func(messageType int, data []byte) error {
		if err := conn.SetWriteDeadline(time.Now().Add(timings.writeTimeout)); err != nil {
			return err
		}
		return conn.WriteMessage(messageType, data)
	}

	count := 0
	sendSnapshot := func() error {
		stat, err := getServerStat(count == 0, userId, isAdmin)
		if err != nil {
			// 序列化失败时跳过这一帧，等下一个 tick，避免空转。
			return nil
		}
		if err := write(websocket.TextMessage, stat); err != nil {
			return err
		}
		count += 1
		if count%timings.pingEvery == 0 {
			if err := write(websocket.PingMessage, []byte{}); err != nil {
				return err
			}
		}
		return nil
	}

	// 连接建立时下发一次全量状态（每台服务器的 online 由服务端判定）。
	if err := sendSnapshot(); err != nil {
		return nil, newWsError("")
	}

	ticker := time.NewTicker(timings.snapshotEvery)
	defer ticker.Stop()

	revalidate := time.NewTicker(timings.revalidateEvery)
	defer revalidate.Stop()

	for {
		select {
		case <-peerGone:
			return nil, newWsError("")
		case <-revalidate.C:
			if !sessionStillValid(keyID, userId, isAdmin) {
				return nil, newWsError("session no longer valid")
			}
		case <-ticker.C:
			// 快照继续按 2s 推送指标，并作为状态变更帧的兜底纠正。
			if err := sendSnapshot(); err != nil {
				return nil, newWsError("")
			}
		case batch, ok := <-changes:
			if !ok {
				return nil, newWsError("")
			}
			// 把同一时刻排队的变更合并成一帧。
			for drained := false; !drained; {
				select {
				case more, moreOK := <-changes:
					if !moreOK {
						return nil, newWsError("")
					}
					batch = append(batch, more...)
				default:
					drained = true
				}
			}
			visible := statusChangesForViewer(batch, userId, isAdmin)
			if len(visible) == 0 {
				continue
			}
			body, err := json.Marshal(newServerStatusFrame(visible))
			if err != nil {
				continue
			}
			// 状态变更立即推送，不等下一个快照周期。
			if err := write(websocket.TextMessage, body); err != nil {
				return nil, newWsError("")
			}
		}
	}
}

var requestGroup singleflight.Group

// getServerStat returns the websocket frame the viewer is allowed to see.
// The cache key must include the viewer's identity because the projection
// depends on per-server ownership: prior to GHSA-hvv7-hfrh-7gxj this function
// used a single isMember flag and leaked HideForGuest servers plus full Host
// (PlatformVersion, agent Version, GPU) to every authenticated user.
func getServerStat(withPublicNote bool, viewerUserID uint64, viewerIsAdmin bool) ([]byte, error) {
	cacheKey := fmt.Sprintf("serverStats::%t::%t::%d", withPublicNote, viewerIsAdmin, viewerUserID)
	v, err, _ := requestGroup.Do(cacheKey, func() (any, error) {
		servers := filterServersForViewer(
			singleton.ServerShared.GetSortedList(),
			viewerUserID, viewerIsAdmin, withPublicNote,
		)
		return json.Marshal(model.StreamServerData{
			Now:     time.Now().Unix() * 1000,
			Online:  singleton.GetOnlineUserCount(),
			Servers: servers,
		})
	})
	if err != nil {
		return nil, err
	}

	return v.([]byte), nil
}

func viewerIsOwnerOrAdmin(server *model.Server, viewerUserID uint64, viewerIsAdmin bool) bool {
	return viewerIsAdmin || (viewerUserID != 0 && server.GetUserID() == viewerUserID)
}

func viewerCanSeeServer(server *model.Server, viewerUserID uint64, viewerIsAdmin bool) bool {
	return !server.HideForGuest || viewerIsOwnerOrAdmin(server, viewerUserID, viewerIsAdmin)
}

func filterServersForViewer(servers []*model.Server, viewerUserID uint64, viewerIsAdmin bool, withPublicNote bool) []model.StreamServer {
	out := make([]model.StreamServer, 0, len(servers))
	for _, server := range servers {
		runtime := server.RuntimeSnapshot()
		isOwnerOrAdmin := viewerIsOwnerOrAdmin(server, viewerUserID, viewerIsAdmin)
		if server.HideForGuest && !isOwnerOrAdmin {
			continue
		}
		var countryCode, province string
		if server.GeoIP != nil {
			countryCode = server.GeoIP.CountryCode
			province = server.GeoIP.Province
		}
		publicHost := runtime.Host
		if publicHost != nil && !isOwnerOrAdmin {
			publicHost = publicHost.Filter()
		}
		out = append(out, model.StreamServer{
			ID:           server.ID,
			Name:         server.Name,
			PublicNote:   utils.IfOr(withPublicNote, server.PublicNote, ""),
			DisplayIndex: server.DisplayIndex,
			Host:         publicHost,
			State:        runtime.State,
			CountryCode:  countryCode,
			Province:     province,
			LastActive:   runtime.LastActive,
			Online:       runtime.Online,
		})
	}
	return out
}
