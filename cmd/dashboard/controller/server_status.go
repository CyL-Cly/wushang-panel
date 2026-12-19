package controller

import (
	"sync"
	"time"

	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

// ServerStatusChange 是一台服务器在线状态的变化。
type ServerStatusChange struct {
	ID     uint64 `json:"id"`
	Online bool   `json:"online"`
}

// serverStatusFrame 是状态变更帧，用 type 与 StreamServerData 快照帧区分。
// 浏览器连接建立时从快照拿到一次状态，之后只需要应用这些变更帧。
type serverStatusFrame struct {
	Type    string               `json:"type"`
	Now     int64                `json:"now"`
	Changes []ServerStatusChange `json:"changes"`
}

const serverStatusFrameType = "status"

// serverStatusHub 把 agent 会话的上线/下线广播给所有 /ws/server 查看端。
type serverStatusHub struct {
	mu     sync.Mutex
	nextID uint64
	subs   map[uint64]chan []ServerStatusChange
}

var serverStatus = &serverStatusHub{subs: make(map[uint64]chan []ServerStatusChange)}

// subscribe 必须在发送首帧之前调用，这样连接建立期间发生的变化不会丢。
func (h *serverStatusHub) subscribe() (uint64, <-chan []ServerStatusChange) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.nextID++
	id := h.nextID
	ch := make(chan []ServerStatusChange, 32)
	h.subs[id] = ch
	return id, ch
}

func (h *serverStatusHub) unsubscribe(id uint64) {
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

func (h *serverStatusHub) publish(change ServerStatusChange) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, ch := range h.subs {
		select {
		case ch <- []ServerStatusChange{change}:
		default:
			// 订阅者跟不上时直接丢弃：下一帧快照带着服务端判定的 online，
			// 会把状态纠正回来，不会永久停留在旧值。
		}
	}
}

// statusChangesForViewer 只保留该查看者有权看到的服务器。
func statusChangesForViewer(changes []ServerStatusChange, viewerUserID uint64, viewerIsAdmin bool) []ServerStatusChange {
	out := make([]ServerStatusChange, 0, len(changes))
	for _, change := range changes {
		server, ok := singleton.ServerShared.Get(change.ID)
		if !ok || !viewerCanSeeServer(server, viewerUserID, viewerIsAdmin) {
			continue
		}
		out = append(out, change)
	}
	return out
}

func newServerStatusFrame(changes []ServerStatusChange) serverStatusFrame {
	return serverStatusFrame{
		Type:    serverStatusFrameType,
		Now:     time.Now().UnixMilli(),
		Changes: changes,
	}
}
