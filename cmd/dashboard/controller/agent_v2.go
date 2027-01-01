package controller

import (
	"bytes"
	"compress/zlib"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"log"
	"net/http"
	"net/netip"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
	"google.golang.org/protobuf/proto"
	"gorm.io/gorm"

	"github.com/CyL-Cly/wushang-panel/cmd/dashboard/controller/waf"
	"github.com/CyL-Cly/wushang-panel/model"
	pb "github.com/CyL-Cly/wushang-panel/protocol"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

func token() string            { var b [32]byte; rand.Read(b[:]); return hex.EncodeToString(b[:]) }
func digest(key string) string { h := sha256.Sum256([]byte(key)); return hex.EncodeToString(h[:]) }
func secured(c *gin.Context) bool {
	if c.Request.TLS != nil {
		return true
	}
	peer, _ := netip.ParseAddr(c.RemoteIP())
	proto := c.Request.Header.Values("X-Forwarded-Proto")
	return len(proto) == 1 && proto[0] == "https" && (peer.IsLoopback() || waf.TrustedProxy(peer))
}
func newPairing(c *gin.Context) {
	if !secured(c) {
		c.AbortWithStatus(403)
		return
	}
	var q struct {
		Name string `json:"name"`
	}
	if c.ShouldBindJSON(&q) != nil || strings.TrimSpace(q.Name) == "" || len(q.Name) > 128 {
		c.AbortWithStatus(400)
		return
	}
	key := token()
	row := model.Pairing{ID: token()[:20], Name: q.Name, Digest: digest(key), ExpiresAt: time.Now().Add(10 * time.Minute)}
	db := singleton.DB
	db.Where("expires_at <= ?", time.Now()).Delete(&model.Pairing{})
	if db.Create(&row).Error != nil {
		c.AbortWithStatus(500)
		return
	}
	c.JSON(201, gin.H{"code": key, "id": row.ID, "expires_at": row.ExpiresAt})
}
func pair(c *gin.Context) {
	if !secured(c) {
		c.AbortWithStatus(403)
		return
	}
	c.Header("Cache-Control", "no-store")
	if _, _, ok := agentRelease(c.Request); !ok {
		requireAgentUpgrade(c)
		return
	}
	ip := c.GetString(model.CtxKeyRealIPStr)
	if ip == "" {
		ip = c.RemoteIP()
	}
	if !pairAttempts.take(ip, time.Now()) {
		c.AbortWithStatus(http.StatusTooManyRequests)
		return
	}
	failPair := func() {
		log.Printf("Agent pairing failed for %q", ip)
		_ = model.BlockIP(singleton.DB, ip, model.WAFBlockReasonTypeAgentAuthFail, model.BlockIDPairing)
		c.AbortWithStatus(http.StatusUnauthorized)
	}
	code := c.GetHeader("X-Pairing-Code")
	if len(code) != 64 {
		failPair()
		return
	}
	key := token()
	node := model.Server{UUID: token()[:32]}
	invalidPairing := errors.New("invalid pairing")
	e := silentAgentDB(singleton.DB).Transaction(func(tx *gorm.DB) error {
		var p model.Pairing
		result := tx.Where("digest = ? AND expires_at > ?", digest(code), time.Now()).Limit(1).Find(&p)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return invalidPairing
		}
		result = tx.Delete(&p)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return invalidPairing
		}
		var admin model.User
		if err := tx.Where("role = ?", model.RoleAdmin).Take(&admin).Error; err != nil {
			return err
		}
		node.UserID = admin.ID
		node.Name = p.Name
		if err := tx.Create(&node).Error; err != nil {
			return err
		}
		return tx.Create(&model.Device{ServerID: node.ID, Digest: digest(key)}).Error
	})
	if e != nil {
		if errors.Is(e, invalidPairing) {
			failPair()
		} else {
			c.AbortWithStatus(http.StatusInternalServerError)
		}
		return
	}
	_ = model.UnblockIP(singleton.DB, ip, model.BlockIDPairing)
	model.InitServer(&node)
	singleton.ServerShared.Update(&node, node.UUID)
	c.String(201, "%s", key)
}

type registry struct {
	sync.Mutex
	nodes    map[uint64]*deviceSession
	upgrades map[uint64]*agentUpgradeSession
}

var gateway = registry{nodes: make(map[uint64]*deviceSession), upgrades: make(map[uint64]*agentUpgradeSession)}

func (g *registry) get(id uint64) *deviceSession { g.Lock(); defer g.Unlock(); return g.nodes[id] }
func (g *registry) upgrading(id uint64) bool {
	g.Lock()
	defer g.Unlock()
	return g.upgrades[id] != nil
}

// Called with the registry locked. A recovery socket is never a deviceSession.
func (g *registry) closeUpgradeLocked(id uint64) {
	if u := g.upgrades[id]; u != nil {
		delete(g.upgrades, id)
		if u.conn != nil {
			u.conn.Close()
		}
	}
}
func (g *registry) revoke(id uint64) {
	g.Lock()
	defer g.Unlock()
	clearAgentUpgradeDiagnostics(id)
	g.closeUpgradeLocked(id)
	if s := g.nodes[id]; s != nil {
		delete(g.nodes, id)
		s.conn.Close()
	}
}
func CloseGateway() {
	defer agentRejects.flush()
	gateway.Lock()
	defer gateway.Unlock()
	upgradeDiags.clearAll()
	for _, s := range gateway.nodes {
		s.conn.Close()
	}
	for id := range gateway.upgrades {
		gateway.closeUpgradeLocked(id)
	}
}

type deviceSession struct {
	sync.Mutex
	id            uint64
	session       string
	hello         *pb.Hello
	compress      bool
	readTimeout   time.Duration
	conn          *websocket.Conn
	writeMu       sync.Mutex
	viewers       map[string]viewRequest
	wanted        map[string]bool
	clock         uint32
	tables        map[string]*table
	partial       map[string]*pb.Snapshot
	partialBytes  map[string]int64
	snapshotBytes int64
	pending       map[string]pendingOperation
	update        *pendingUpdate
	probes        map[uint64]probeLease
	accessMu      sync.Mutex
	accessChina   bool
	accessReady   bool
	sshMu         sync.Mutex
	sshReady      bool
}

const (
	capFrameZlib     = "frame-zlib-v1"
	capIdleHeartbeat = "idle-heartbeat-v1"
	// Frames below this size are never worth a compression pass.
	compressMinBytes = 512
	// A packed frame must save at least this many bytes over the raw encoding.
	compressGainBytes = 16
	inflateLimit      = 2 << 20
	legacyReadTimeout = 22 * time.Second
	idleReadTimeout   = 55 * time.Second
)

// dashboardCapabilities are the transport features this panel can enable; only
// the ones the agent also declares are echoed back in Welcome.
var dashboardCapabilities = []string{capFrameZlib, capIdleHeartbeat}

func negotiateCapabilities(agent []string) []string {
	echo := make([]string, 0, len(dashboardCapabilities))
	for _, c := range dashboardCapabilities {
		if slices.Contains(agent, c) {
			echo = append(echo, c)
		}
	}
	return echo
}

var zlibWriters = sync.Pool{New: func() any {
	w, _ := zlib.NewWriterLevel(io.Discard, zlib.BestSpeed)
	return w
}}

// A reader is only returned to the pool after a clean full read, so a truncated
// or oversized stream never leaks its state into the next frame.
type pooledReader struct{ zr io.ReadCloser }

var zlibReaders sync.Pool

func acquireReader(data []byte) (*pooledReader, error) {
	if p, ok := zlibReaders.Get().(*pooledReader); ok {
		if p.zr.(zlib.Resetter).Reset(bytes.NewReader(data), nil) == nil {
			return p, nil
		}
	}
	zr, err := zlib.NewReader(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	return &pooledReader{zr: zr}, nil
}

func encodeFrame(f *pb.Frame, compress bool) ([]byte, error) {
	b, err := proto.Marshal(f)
	if err != nil || !compress || len(b) < compressMinBytes {
		return b, err
	}
	var buf bytes.Buffer
	w := zlibWriters.Get().(*zlib.Writer)
	w.Reset(&buf)
	_, err = w.Write(b)
	if cerr := w.Close(); err == nil {
		err = cerr
	}
	zlibWriters.Put(w)
	if err != nil || buf.Len()+compressGainBytes >= len(b) {
		return b, nil
	}
	return proto.Marshal(&pb.Frame{Body: &pb.Frame_Compressed{Compressed: &pb.CompressedFrame{Data: buf.Bytes(), RawSize: uint32(len(b))}}})
}

func decodeFrame(b []byte) (*pb.Frame, error) {
	return decodeBudgetedFrame(b, true, nil)
}
func decodeBudgetedFrame(b []byte, compress bool, budget *agentFrameBudget) (*pb.Frame, error) {
	now := time.Now()
	if !budget.allowWire(now, len(b)) {
		return nil, errors.New("agent frame budget exceeded")
	}
	f := new(pb.Frame)
	if proto.Unmarshal(b, f) != nil {
		return nil, errors.New("invalid protocol")
	}
	c := f.GetCompressed()
	if c == nil {
		return f, nil
	}
	if !compress || c.RawSize == 0 || c.RawSize > inflateLimit || !budget.allowInflate(now, int(c.RawSize)) {
		return nil, errors.New("compressed frame too large")
	}
	r, err := acquireReader(c.Data)
	if err != nil {
		return nil, errors.New("invalid compressed frame")
	}
	raw, err := io.ReadAll(io.LimitReader(r.zr, inflateLimit+1))
	if err != nil || len(raw) != int(c.RawSize) {
		return nil, errors.New("invalid compressed frame")
	}
	zlibReaders.Put(r)
	inner := new(pb.Frame)
	if proto.Unmarshal(raw, inner) != nil || inner.GetCompressed() != nil {
		return nil, errors.New("invalid protocol")
	}
	return inner, nil
}

func (s *deviceSession) send(f *pb.Frame) error {
	b, e := encodeFrame(f, s.compress)
	if e != nil {
		return e
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	s.conn.SetWriteDeadline(time.Now().Add(4 * time.Second))
	err := s.conn.WriteMessage(websocket.BinaryMessage, b)
	if err != nil {
		s.conn.Close()
	}
	return err
}
func readFrame(conn *websocket.Conn, timeout time.Duration) (*pb.Frame, error) {
	return readBudgetedFrame(conn, timeout, true, nil)
}
func readBudgetedFrame(conn *websocket.Conn, timeout time.Duration, compress bool, budget *agentFrameBudget) (*pb.Frame, error) {
	conn.SetReadDeadline(time.Now().Add(timeout))
	t, b, e := conn.ReadMessage()
	if e != nil {
		return nil, e
	}
	if t != websocket.BinaryMessage {
		return nil, errors.New("invalid protocol")
	}
	return decodeBudgetedFrame(b, compress, budget)
}
func connect(c *gin.Context) {
	key, ok := strings.CutPrefix(c.GetHeader("Authorization"), "Device ")
	if !secured(c) || !ok || len(key) != 64 {
		agentRejects.add(rejectBadAuthHeader)
		c.AbortWithStatus(http.StatusUnauthorized)
		return
	}
	ip := c.GetString(model.CtxKeyRealIPStr)
	if ip == "" {
		ip = c.RemoteIP()
	}
	if !agentAuthAttempts.take(ip, time.Now()) {
		c.AbortWithStatus(http.StatusTooManyRequests)
		return
	}
	keyDigest := digest(key)
	dev, found, err := findDeviceByDigest(singleton.DB, keyDigest)
	if err != nil {
		c.AbortWithStatus(http.StatusInternalServerError)
		return
	}
	if !found {
		agentRejects.add(rejectUnknownDevice)
		c.AbortWithStatus(http.StatusUnauthorized)
		return
	}
	platform, version, allowed := agentRelease(c.Request)
	if !allowed || !slices.Equal(websocket.Subprotocols(c.Request), []string{agentSecuritySubprotocol}) {
		connectAgentUpgrade(c, dev, keyDigest)
		return
	}
	id := dev.ServerID
	if !agentReconnectAttempts.take(strconv.FormatUint(id, 10), time.Now()) || !reserveAgentHandshake(id) {
		c.AbortWithStatus(http.StatusTooManyRequests)
		return
	}
	handshakeReserved := true
	defer func() {
		if handshakeReserved {
			releaseAgentHandshake(id)
		}
	}()
	up := websocket.Upgrader{Subprotocols: []string{agentSecuritySubprotocol}, CheckOrigin: func(r *http.Request) bool { return r.Header.Get("Origin") == "" || checkSameOrigin(r) }}
	conn, e := up.Upgrade(c.Writer, c.Request, nil)
	if e != nil {
		return
	}
	defer conn.Close()
	conn.SetReadLimit(8192)
	conn.SetReadDeadline(time.Now().Add(10 * time.Second))
	kind, wire, e := conn.ReadMessage()
	first := new(pb.Frame)
	if e != nil || kind != websocket.BinaryMessage || conn.Subprotocol() != agentSecuritySubprotocol ||
		proto.Unmarshal(wire, first) != nil || !validAgentHello(first.GetHello(), platform) {
		return
	}
	conn.SetReadLimit(2 << 20)
	enabled := negotiateCapabilities(first.GetHello().GetCapabilities())
	s := &deviceSession{id: id, session: token()[:32], hello: first.GetHello(), compress: slices.Contains(enabled, capFrameZlib), readTimeout: legacyReadTimeout, conn: conn, viewers: map[string]viewRequest{}, tables: map[string]*table{}, partial: map[string]*pb.Snapshot{}, pending: map[string]pendingOperation{}, probes: map[uint64]probeLease{}}
	if slices.Contains(enabled, capIdleHeartbeat) {
		s.readTimeout = idleReadTimeout
	}
	gateway.Lock()
	node, dev, err := recheckAgentDevice(id, keyDigest)
	if err != nil || node == nil {
		gateway.Unlock()
		return
	}
	if dev.SecurityUpdateRequired {
		if err := singleton.DB.Model(&dev).Update("security_update_required", false).Error; err != nil {
			gateway.Unlock()
			return
		}
	}
	clearAgentUpgradeDiagnostics(id)
	gateway.closeUpgradeLocked(id)
	if old := gateway.nodes[id]; old != nil {
		old.conn.Close()
	}
	lease := node.AttachStateStream(s)
	gateway.nodes[id] = s
	gateway.Unlock()
	releaseAgentHandshake(id)
	handshakeReserved = false
	// 会话接管状态流即上线，立即通知所有查看端。
	serverStatus.publish(ServerStatusChange{ID: id, Online: true})
	defer func() {
		gateway.Lock()
		if gateway.nodes[id] == s {
			delete(gateway.nodes, id)
		}
		gateway.Unlock()
		// 只有真正持有状态流的会话断开才算下线；被新会话顶替的旧会话不会误报。
		if lease.ClearWithSideEffect(func() {
			if singleton.OnlineHistoryShared != nil {
				singleton.OnlineHistoryShared.RecordOffline(id, time.Now())
			}
		}) {
			serverStatus.publish(ServerStatusChange{ID: id, Online: false})
		}
		s.Lock()
		defer s.Unlock()
		s.releaseSnapshotsLocked()
		if s.update != nil {
			close(s.update.reply)
		}
		for k := range s.pending {
			s.completeLocked(k, "unknown")
		}
	}()
	if s.send(&pb.Frame{Body: &pb.Frame_Welcome{Welcome: &pb.Welcome{Version: agentSecurityProtocol, Session: s.session, Capabilities: enabled}}}) != nil {
		return
	}
	_ = recordAddress(id, c.GetString(model.CtxKeyRealIPStr))
	s.initAccess(c.GetString(model.CtxKeyRealIPStr))
	s.syncSSH(true)
	// 能力协商：agent 声明支持网络仪表盘后由面板显式开启，采集才会启动。
	if s.hello.Platform == "openwrt" && slices.Contains(first.GetHello().Capabilities, singleton.OpenWrtCapability) {
		if s.send(&pb.Frame{Body: &pb.Frame_OpenwrtSettings{OpenwrtSettings: &pb.OpenWrtSettings{Enabled: true}}}) != nil {
			return
		}
	}
	budget := newAgentFrameBudget()
	for {
		f, e := readBudgetedFrame(conn, s.readTimeout, s.compress, budget)
		if e != nil || gateway.get(id) != s {
			return
		}
		switch p := f.Body.(type) {
		case *pb.Frame_Host:
			if !budget.hosts.Allow() || !validHostReport(p.Host, platform, version) {
				return
			}
			h := model.PB2Host(p.Host)
			if _, e = lease.ApplyHostReport(&h, time.Now(), singleton.PersistTransfer); e != nil {
				return
			}
		case *pb.Frame_State:
			if !budget.states.Allow() || !validStateReport(p.State) {
				return
			}
			if !recordState(lease, id, model.PB2State(p.State)) {
				return
			}
		case *pb.Frame_Snapshot:
			if !s.merge(p.Snapshot) {
				return
			}
		case *pb.Frame_Heartbeat:
			if s.send(f) != nil {
				return
			}
		case *pb.Frame_Result:
			s.Lock()
			s.completeLocked(p.Result.Id, p.Result.Status)
			s.Unlock()
		case *pb.Frame_UpdateCheckResult:
			s.handleUpdateResult(p.UpdateCheckResult)
		case *pb.Frame_Report:
			if s.acceptProbe(p.Report) {
				singleton.ServiceSentinelShared.Dispatch(singleton.ReportData{Data: p.Report, Reporter: id})
			}
		case *pb.Frame_AccessReport:
			s.receiveAccess(p.AccessReport)
		case *pb.Frame_OpenwrtReport:
			if s.hello.Platform != "openwrt" || !slices.Contains(s.hello.Capabilities, singleton.OpenWrtCapability) {
				return
			}
			if ack := singleton.OpenWrtShared.ApplyReport(id, p.OpenwrtReport); ack != nil {
				if s.send(ack) != nil {
					return
				}
			}
		case *pb.Frame_SshReport:
			if !s.supportsSSH() || persistSSH(singleton.DB, s.id, p.SshReport) != nil {
				return
			}
		default:
			return
		}
	}
}
func DispatchProbes(bus <-chan *model.Service) {
	for svc := range bus {
		p := svc.PB()
		if p == nil {
			continue
		}
		for id := range singleton.ServerShared.GetList() {
			if svc.Cover == model.ServiceCoverAll && !svc.SkipServers[id] || svc.Cover == model.ServiceCoverIgnoreAll && svc.SkipServers[id] {
				if s := gateway.get(id); s != nil {
					s.requestProbe(p)
				}
			}
		}
	}
}
func nodeID(c *gin.Context) uint64 { id, _ := strconv.ParseUint(c.Param("id"), 10, 64); return id }

// logoutSession revokes the session that authenticated this request.
//
// It is registered outside the admin-only v2 group: any authenticated user must
// be able to end the session it was issued, otherwise a member can log in but
// never log out. The session key comes from the validated token, so a caller can
// only ever revoke its own session.
func logoutSession(c *gin.Context) {
	k := c.GetString(jwtClaimKeyID)
	if k == "" {
		c.AbortWithStatus(http.StatusUnauthorized)
		return
	}
	if singleton.DB.Model(&model.JWTSession{}).Where("key_id = ?", k).Update("revoked_at", time.Now()).Error != nil {
		c.AbortWithStatus(500)
		return
	}
	c.SetCookie(sessionCookieName(c), "", -1, "/", "", secured(c), true)
	pauseMyWeb(c)
	c.Status(204)
}

func registerV2(r *gin.Engine, jwt gin.HandlerFunc) {
	r.POST("/api/v2/agent/pair", pair)
	r.GET("/api/v2/agent/connect", connect)
	api := r.Group("/api/v2", jwt, csrfMiddleware(), func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		if !callerIsAdmin(c) || !secured(c) {
			c.AbortWithStatus(403)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 4096)
	})
	api.POST("/pairing-codes", newPairing)
	api.POST("/servers/check-update", checkAllAgentUpdates)
	api.GET("/ws/update-checks", updateCheckStream)
	api.DELETE("/pairing-codes/:code", func(c *gin.Context) {
		if singleton.DB.Where("id = ?", c.Param("code")).Delete(&model.Pairing{}).Error != nil {
			c.AbortWithStatus(500)
			return
		}
		c.Status(204)
	})
	api.GET("/audit", func(c *gin.Context) {
		var a []model.Operation
		singleton.DB.Order("created_at desc").Limit(200).Find(&a)
		c.JSON(200, a)
	})
	api.GET("/access-map", accessMap)
	nodes := api.Group("/servers/:id")
	nodes.GET("/history", commonHandler(getServerMetrics))
	openWrt := nodes.Group("/openwrt", requireOpenWrtServer)
	registerWakeRoutes(openWrt)
	openWrt.GET("/dashboard", openWrtDashboard)
	openWrt.GET("/clients", openWrtClients)
	openWrt.GET("/clients/:mac", openWrtClientTimeline)
	openWrt.GET("/clients/:mac/timeline", openWrtClientTimeline)
	nodes.GET("/ssh-logins", sshLogins)
	nodes.PUT("/ssh-logins", sshLogins)
	nodes.GET("/access-ips", accessList)
	nodes.GET("/access-ips/settings", accessSettings)
	nodes.PUT("/access-ips/settings", accessSettings)
	nodes.GET("/task-manager", watch)
	nodes.POST("/check-update", checkAgentUpdate)
	nodes.POST("/install-qwenwork", installQwenWork)
	nodes.GET("/capabilities", func(c *gin.Context) {
		s := gateway.get(nodeID(c))
		if s == nil {
			c.AbortWithStatus(503)
			return
		}
		c.JSON(200, s.hello)
	})
	nodes.GET("/operations/:requestId", func(c *gin.Context) {
		var op model.Operation
		res := silentAgentDB(singleton.DB).Where("id=? AND server_id=?", c.Param("requestId"), nodeID(c)).Limit(1).Find(&op)
		if res.Error != nil {
			c.AbortWithStatus(http.StatusInternalServerError)
			return
		}
		if res.RowsAffected == 0 {
			c.AbortWithStatus(http.StatusNotFound)
			return
		}
		c.JSON(200, op)
	})
	for _, topic := range topics {
		nodes.GET("/"+topic, func(c *gin.Context) { snapshot(c, topic) })
	}
	nodes.POST("/processes/terminate", manage("processes"))
	nodes.POST("/services/action", manage("services"))
	nodes.POST("/startup/toggle", manage("startup"))
}

// Results are only meaningful for a probe sent to this particular session.
type probeLease struct {
	kind    uint64
	expires time.Time
}

func (s *deviceSession) requestProbe(p *pb.Probe) {
	s.Lock()
	now := time.Now()
	for id, q := range s.probes {
		if !now.Before(q.expires) {
			delete(s.probes, id)
		}
	}
	if _, busy := s.probes[p.Id]; busy || len(s.probes) >= 128 {
		s.Unlock()
		return
	}
	s.probes[p.Id] = probeLease{p.Type, now.Add(20 * time.Second)}
	s.Unlock()
	s.send(&pb.Frame{Body: &pb.Frame_Probe{Probe: p}})
}
func (s *deviceSession) acceptProbe(r *pb.ProbeResult) bool {
	s.Lock()
	defer s.Unlock()
	q, ok := s.probes[r.Id]
	if !ok || q.kind != r.Type || !time.Now().Before(q.expires) || !model.IsServiceMonitorType(r.Type) || len(r.Data) >= 1024 || !(r.Delay >= 0 && r.Delay <= 20000) {
		return false
	}
	delete(s.probes, r.Id)
	return true
}
