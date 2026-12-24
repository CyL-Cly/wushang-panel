package controller

import (
	"context"
	"github.com/CyL-Cly/wushang-panel/model"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	pb "github.com/CyL-Cly/wushang-panel/protocol"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
	"github.com/gin-gonic/gin"
	"github.com/goccy/go-json"
	"github.com/gorilla/websocket"
)

type pendingUpdate struct {
	id    string
	reply chan *pb.UpdateCheckResult
}

var agentReleaseVersion = regexp.MustCompile(`^[0-9]{1,10}\.[0-9]{1,10}\.[0-9]{1,10}$`)

func (s *deviceSession) handleUpdateResult(result *pb.UpdateCheckResult) {
	s.Lock()
	defer s.Unlock()
	if s.update == nil || s.update.id != result.GetId() {
		return
	}
	select {
	case s.update.reply <- result:
	default:
	}
}

type agentUpdateOutcome int

const (
	updateOutcomeOK agentUpdateOutcome = iota
	// updateOutcomeOffline：设备不在线，或下发帧时会话已断开。
	updateOutcomeOffline
	// updateOutcomeBadGateway：Agent 回复了无法识别的结果。
	updateOutcomeBadGateway
	// updateOutcomeCanceled：调用方已取消等待（例如浏览器断开了单台检查请求）。
	updateOutcomeCanceled
)

type agentUpdateStatus struct {
	Status string
	Latest string
}

// runAgentUpdate sends one UpdateCheck to the live agent session and waits for
// its validated reply. Single-server and batch checks both go through here so
// capability negotiation, the per-session single-flight guard and reply
// validation stay identical.
func runAgentUpdate(ctx context.Context, s *deviceSession) (agentUpdateStatus, agentUpdateOutcome) {
	if s == nil {
		return agentUpdateStatus{}, updateOutcomeOffline
	}
	if !slices.Contains(s.hello.GetCapabilities(), "update-check-v1") {
		return agentUpdateStatus{Status: "unsupported"}, updateOutcomeOK
	}
	req := &pendingUpdate{id: token()[:32], reply: make(chan *pb.UpdateCheckResult, 1)}
	s.Lock()
	if s.update != nil {
		s.Unlock()
		return agentUpdateStatus{Status: "busy"}, updateOutcomeOK
	}
	s.update = req
	s.Unlock()
	defer func() {
		s.Lock()
		s.update = nil
		s.Unlock()
	}()
	// Never forward browser input. The Agent chooses and verifies the release.
	frame := &pb.Frame{Body: &pb.Frame_UpdateCheck{UpdateCheck: &pb.UpdateCheck{Id: req.id}}}
	if gateway.get(s.id) != s || s.send(frame) != nil {
		return agentUpdateStatus{}, updateOutcomeOffline
	}
	select {
	case res, ok := <-req.reply:
		if !ok || res == nil {
			return agentUpdateStatus{Status: "unknown"}, updateOutcomeOK
		}
		switch res.Status {
		case "current", "manual", "requested":
			if agentReleaseVersion.MatchString(res.Latest) {
				return agentUpdateStatus{Status: res.Status, Latest: res.Latest}, updateOutcomeOK
			}
		case "disabled", "busy", "failed":
			return agentUpdateStatus{Status: res.Status}, updateOutcomeOK
		}
		return agentUpdateStatus{}, updateOutcomeBadGateway
	case <-time.After(20 * time.Second):
		return agentUpdateStatus{Status: "unknown"}, updateOutcomeOK
	case <-ctx.Done():
		return agentUpdateStatus{}, updateOutcomeCanceled
	}
}

func agentUpdateForNode(ctx context.Context, id uint64) (agentUpdateStatus, agentUpdateOutcome) {
	if s := gateway.get(id); s != nil {
		return runAgentUpdate(ctx, s)
	}
	if gateway.upgrading(id) {
		return agentUpdateStatus{Status: "upgrade_in_progress"}, updateOutcomeOK
	}
	var dev model.Device
	if singleton.DB.Where("server_id = ? AND security_update_required = ?", id, true).Take(&dev).Error == nil {
		return agentUpdateStatus{Status: "upgrade_required"}, updateOutcomeOK
	}
	return agentUpdateStatus{}, updateOutcomeOffline
}
func checkAgentUpdate(c *gin.Context) {
	result, outcome := agentUpdateForNode(c.Request.Context(), nodeID(c))
	switch outcome {
	case updateOutcomeCanceled:
		return
	case updateOutcomeOffline:
		c.AbortWithStatus(http.StatusServiceUnavailable)
	case updateOutcomeBadGateway:
		c.AbortWithStatus(http.StatusBadGateway)
	default:
		body := gin.H{"status": result.Status}
		if result.Latest != "" {
			body["latest"] = result.Latest
		}
		c.JSON(http.StatusOK, body)
	}
}

// updateCheckEvent 是经 WSS 推送给管理端浏览器的单台检查结果 / 批次结束标记。
type updateCheckEvent struct {
	Type     string `json:"type"`
	ID       string `json:"id"`
	ServerID uint64 `json:"server_id,omitempty"`
	Name     string `json:"name,omitempty"`
	Status   string `json:"status,omitempty"`
	Latest   string `json:"latest,omitempty"`
	Done     int    `json:"done"`
	Total    int    `json:"total"`
}

const (
	updateCheckEventResult = "update-check"
	updateCheckEventDone   = "update-check-done"
)

// updateCheckHub 把批量检查的逐台结果实时广播给已订阅的管理端 WebSocket。
type updateCheckHub struct {
	mu     sync.Mutex
	nextID uint64
	subs   map[uint64]chan updateCheckEvent
}

var updateChecks = &updateCheckHub{subs: make(map[uint64]chan updateCheckEvent)}

func (h *updateCheckHub) subscribe() (uint64, <-chan updateCheckEvent) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.nextID++
	id := h.nextID
	ch := make(chan updateCheckEvent, 1024)
	h.subs[id] = ch
	return id, ch
}

func (h *updateCheckHub) unsubscribe(id uint64) {
	h.mu.Lock()
	defer h.mu.Unlock()
	ch, ok := h.subs[id]
	if !ok {
		return
	}
	delete(h.subs, id)
	// 发送方与这里共用同一把锁，关闭之后不会再有写入。
	close(ch)
}

func (h *updateCheckHub) publish(ev updateCheckEvent) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, ch := range h.subs {
		select {
		case ch <- ev:
		default:
			// 订阅端严重阻塞时不拖住后台检查；前端有超时兜底。
		}
	}
}

type updateBatchTarget struct {
	id   uint64
	name string
}

// runUpdateBatch 并发向批次内的每台设备下发检查，并逐台推送结果。
func runUpdateBatch(id string, targets []updateBatchTarget) {
	total := len(targets)
	var done atomic.Int64
	var wg sync.WaitGroup
	for _, target := range targets {
		wg.Add(1)
		go func(target updateBatchTarget) {
			defer wg.Done()
			result, outcome := agentUpdateForNode(context.Background(), target.id)
			status := result.Status
			latest := result.Latest
			switch outcome {
			case updateOutcomeOffline:
				status = "offline"
			case updateOutcomeBadGateway:
				status = "failed"
			case updateOutcomeCanceled:
				status = "unknown"
			}
			updateChecks.publish(updateCheckEvent{
				Type:     updateCheckEventResult,
				ID:       id,
				ServerID: target.id,
				Name:     target.name,
				Status:   status,
				Latest:   latest,
				Done:     int(done.Add(1)),
				Total:    total,
			})
		}(target)
	}
	wg.Wait()
	updateChecks.publish(updateCheckEvent{
		Type:  updateCheckEventDone,
		ID:    id,
		Done:  total,
		Total: total,
	})
}

// checkAllAgentUpdates 启动后端批量检查并立即返回批次号；结果经
// /api/v2/ws/update-checks 逐台推送，避免浏览器为每台服务器各发一个请求。
func checkAllAgentUpdates(c *gin.Context) {
	var q struct {
		ID string `json:"id"`
	}
	if c.ShouldBindJSON(&q) != nil || !requestID.MatchString(q.ID) {
		c.AbortWithStatus(http.StatusBadRequest)
		return
	}
	servers := singleton.ServerShared.GetSortedList()
	targets := make([]updateBatchTarget, 0, len(servers))
	for _, server := range servers {
		targets = append(targets, updateBatchTarget{id: server.ID, name: server.Name})
	}
	go runUpdateBatch(q.ID, targets)
	c.JSON(http.StatusAccepted, gin.H{"id": q.ID, "total": len(targets)})
}

// updateCheckStream 向管理端浏览器推送批量检查结果。每条结果独立成帧，
// 前端收到后立即更新进度。
func updateCheckStream(c *gin.Context) {
	userID, keyID, valid := adminSession(c)
	if !valid || !strings.HasPrefix(c.GetHeader("Origin"), "https://") || !checkSameOrigin(c.Request) {
		c.AbortWithStatus(http.StatusForbidden)
		return
	}
	// 先订阅再升级：握手完成到 POST 触发批次之间下发的首批结果不会丢失。
	subID, events := updateChecks.subscribe()
	conn, err := upgrader.Upgrade(c.Writer, c.Request, nil)
	if err != nil {
		updateChecks.unsubscribe(subID)
		return
	}
	defer conn.Close()
	conn.SetReadLimit(512)
	defer updateChecks.unsubscribe(subID)

	closed := make(chan struct{})
	go func() {
		defer close(closed)
		for {
			if _, _, err := conn.ReadMessage(); err != nil {
				return
			}
		}
	}()

	ping := time.NewTicker(20 * time.Second)
	defer ping.Stop()
	auth := time.NewTicker(5 * time.Second)
	defer auth.Stop()

	writeEvent := func(ev updateCheckEvent) error {
		body, err := json.Marshal(ev)
		if err != nil {
			return err
		}
		conn.SetWriteDeadline(time.Now().Add(4 * time.Second))
		return conn.WriteMessage(websocket.TextMessage, body)
	}

	for {
		select {
		case <-closed:
			return
		case ev := <-events:
			if !sessionStillValid(keyID, userID, true) || writeEvent(ev) != nil {
				return
			}
		case <-ping.C:
			conn.SetWriteDeadline(time.Now().Add(4 * time.Second))
			if conn.WriteMessage(websocket.PingMessage, nil) != nil {
				return
			}
		case <-auth.C:
			if !sessionStillValid(keyID, userID, true) {
				return
			}
		}
	}
}
