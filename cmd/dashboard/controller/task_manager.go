package controller

import (
	"encoding/json"
	"io"
	"maps"
	"math"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/CyL-Cly/wushang-panel/model"
	pb "github.com/CyL-Cly/wushang-panel/protocol"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
	"github.com/gin-gonic/gin"
	"google.golang.org/protobuf/proto"
)

var topics = []string{"processes", "performance", "services", "startup", "connections"}

type viewRequest struct {
	Topics  []string `json:"topics"`
	Seconds uint32   `json:"seconds"`
	Refresh bool     `json:"refresh"`
}
type table struct {
	bytes    int64
	peakRows int
	Rows     map[string]*pb.Row `json:"rows"`
	Rev      uint64             `json:"revision"`
	Error    string             `json:"unavailable,omitempty"`
	At       int64              `json:"at"`
}

func (s *deviceSession) subscribe(id string, q viewRequest) bool {
	s.Lock()
	defer s.Unlock()
	if len(q.Topics) > 5 {
		return false
	}
	for _, t := range q.Topics {
		if !slices.Contains(topics, t) {
			return false
		}
	}
	if len(q.Topics) == 0 {
		delete(s.viewers, id)
	} else {
		s.viewers[id] = q
	}
	seconds := uint32(10)
	want := map[string]bool{}
	for _, v := range s.viewers {
		seconds = min(seconds, max(1, v.Seconds))
		for _, t := range v.Topics {
			want[t] = true
		}
	}
	if !q.Refresh && maps.Equal(want, s.wanted) && seconds == s.clock {
		return true
	}
	for k := range s.wanted {
		if !want[k] {
			s.dropSnapshotLocked(k)
		}
	}
	s.wanted = want
	s.clock = seconds
	return s.send(&pb.Frame{Body: &pb.Frame_Subscription{Subscription: &pb.Subscription{Topics: slices.Sorted(maps.Keys(want)), Seconds: seconds}}}) == nil
}

// Charge a conservative estimate of retained Go objects, not only protobuf
// wire bytes (which severely undercount maps containing short keys/values).
const (
	snapshotTableLimit  = int64(64 << 20)
	snapshotNodeLimit   = int64(128 << 20)
	snapshotGlobalLimit = int64(512 << 20)
)

var snapshotBudget struct {
	sync.Mutex
	used int64
}

func (s *deviceSession) adjustSnapshotBytes(delta int64) bool {
	snapshotBudget.Lock()
	defer snapshotBudget.Unlock()
	if delta > 0 && (delta > snapshotNodeLimit-s.snapshotBytes || delta > snapshotGlobalLimit-snapshotBudget.used) {
		return false
	}
	s.snapshotBytes += delta
	snapshotBudget.used += delta
	return true
}

func rowBytes(r *pb.Row) int64 {
	return 256 + 2*int64(proto.Size(r)) + 128*int64(len(r.Labels)+len(r.Metrics)+len(r.Allowed))
}

func snapshotBytes(p *pb.Snapshot) int64 {
	n := int64(256 + 2*len(p.Topic) + 2*len(p.Unavailable))
	for _, r := range p.Rows {
		if r == nil {
			n += 16
			continue
		}
		n += rowBytes(r)
	}
	for _, id := range p.Removed {
		n += 64 + 2*int64(len(id))
	}
	return n
}

func (s *deviceSession) dropSnapshotLocked(k string) {
	if t := s.tables[k]; t != nil {
		s.adjustSnapshotBytes(-t.bytes)
	}
	s.adjustSnapshotBytes(-s.partialBytes[k])
	delete(s.tables, k)
	delete(s.partial, k)
	delete(s.partialBytes, k)
}

func (s *deviceSession) releaseSnapshotsLocked() {
	s.adjustSnapshotBytes(-s.snapshotBytes)
	clear(s.tables)
	clear(s.partial)
	clear(s.partialBytes)
}

func (s *deviceSession) merge(p *pb.Snapshot) bool {
	s.Lock()
	defer s.Unlock()
	if p == nil {
		return false
	}
	k := p.Topic
	if !s.wanted[k] {
		return true
	}
	prev := s.partial[k]
	partialCost := s.partialBytes[k]
	if prev != nil && (prev.Revision != p.Revision || prev.Delta != p.Delta) {
		return false
	}
	// Validate the incoming fragment before appending it to retained state.
	if len(p.Rows)+len(p.Removed) > 50000 || proto.Size(p) > 32<<20 {
		return false
	}
	for _, r := range p.Rows {
		if r == nil || r.Key == "" || len(r.Key) > 1024 || len(r.Labels) > 128 || len(r.Metrics) > 4096 {
			return false
		}
		for _, v := range r.Metrics {
			if math.IsNaN(v) || math.IsInf(v, 0) {
				return false
			}
		}
	}
	for _, id := range p.Removed {
		if len(id) > 1024 {
			return false
		}
	}
	charge := snapshotBytes(p)
	if partialCost+charge > snapshotTableLimit || !s.adjustSnapshotBytes(charge) {
		return false
	}
	if prev != nil {
		if len(prev.Rows)+len(prev.Removed)+len(p.Rows)+len(p.Removed) > 50000 ||
			proto.Size(prev)+proto.Size(p) > 32<<20 {
			s.adjustSnapshotBytes(-charge)
			return false
		}
		prev.Rows = append(prev.Rows, p.Rows...)
		prev.Removed = append(prev.Removed, p.Removed...)
		prev.More = p.More
		p = prev
	}
	partialCost += charge
	if p.More {
		if s.partialBytes == nil {
			s.partialBytes = make(map[string]int64)
		}
		s.partial[k] = p
		s.partialBytes[k] = partialCost
		return true
	}
	delete(s.partial, k)
	delete(s.partialBytes, k)
	// Release the staging reservation even on rejection. Commit only after
	// validating the full resulting table and reserving its persistent bytes.
	defer s.adjustSnapshotBytes(-partialCost)
	t := s.tables[k]
	if p.Delta && (t == nil || p.Revision != t.Rev+1) {
		return false
	}
	if p.Revision == 0 || (t != nil && p.Revision <= t.Rev) {
		return false
	}
	oldCost, count, cost := int64(0), 0, int64(256+2*len(p.Unavailable))
	var oldRows map[string]*pb.Row
	if t != nil {
		oldCost = t.bytes
		if p.Delta {
			oldRows = t.Rows
			count = len(t.Rows)
			cost += t.bytes - int64(256+2*len(t.Error))
		}
	}
	changed := make(map[string]*pb.Row, len(p.Rows))
	for _, r := range p.Rows {
		old := oldRows[r.Key]
		if staged, ok := changed[r.Key]; ok {
			old = staged
		}
		if p.Delta && old != nil && len(r.Labels) == 0 {
			r.Labels = old.Labels
		} else {
			delete(r.Labels, "identity")
		}
		if k == "connections" {
			if r.Metrics == nil {
				r.Metrics = map[string]float64{}
			}
			r.Metrics["first"] = float64(time.Now().Unix())
			if old != nil {
				r.Metrics["first"] = old.Metrics["first"]
			}
		}
		if old != nil {
			cost -= rowBytes(old)
		} else {
			count++
		}
		cost += rowBytes(r)
		changed[r.Key] = r
	}
	removed := make(map[string]bool, len(p.Removed))
	for _, id := range p.Removed {
		if removed[id] {
			continue
		}
		removed[id] = true
		old := oldRows[id]
		if staged, ok := changed[id]; ok {
			old = staged
		}
		if old != nil {
			count--
			cost -= rowBytes(old)
		}
	}
	if count > 50000 || cost > snapshotTableLimit || !s.adjustSnapshotBytes(cost-oldCost) {
		return false
	}
	if !p.Delta {
		t = &table{Rows: make(map[string]*pb.Row, count)}
		s.tables[k] = t
	}
	for id := range removed {
		delete(t.Rows, id)
	}
	for id, r := range changed {
		if !removed[id] {
			t.Rows[id] = r
		}
	}
	// Go maps do not shrink automatically. If most rows were removed, reallocate
	// the map before releasing their logical memory charge.
	if len(t.Rows) < t.peakRows/2 {
		compact := make(map[string]*pb.Row, len(t.Rows))
		maps.Copy(compact, t.Rows)
		t.Rows = compact
		t.peakRows = len(t.Rows)
	}
	t.peakRows = max(t.peakRows, len(t.Rows))
	t.bytes = cost
	t.Rev = p.Revision
	t.Error = p.Unavailable
	t.At = time.Now().UnixMilli()
	return true
}
func (s *deviceSession) read(topic string, after uint64) *table {
	s.Lock()
	defer s.Unlock()
	t := s.tables[topic]
	if t == nil || t.Rev == after {
		return nil
	}
	v := *t
	v.Rows = maps.Clone(t.Rows)
	return &v
}
func snapshot(c *gin.Context, topic string) {
	s := gateway.get(nodeID(c))
	if s == nil {
		c.AbortWithStatus(503)
		return
	}
	id := token()
	defer s.subscribe(id, viewRequest{})
	s.subscribe(id, viewRequest{Topics: []string{topic}, Seconds: 3})
	for i := 0; i < 50; i++ {
		if t := s.read(topic, 0); t != nil {
			c.JSON(200, t)
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	c.AbortWithStatus(504)
}
func watch(c *gin.Context) {
	userID, keyID, valid := adminSession(c)
	s := gateway.get(nodeID(c))
	if !valid || s == nil || !strings.HasPrefix(c.GetHeader("Origin"), "https://") || !checkSameOrigin(c.Request) {
		c.AbortWithStatus(403)
		return
	}
	w, e := upgrader.Upgrade(c.Writer, c.Request, nil)
	if e != nil {
		return
	}
	defer w.Close()
	w.SetReadLimit(2048)
	id := token()
	defer s.subscribe(id, viewRequest{})
	updates := make(chan viewRequest, 1)
	done := make(chan struct{})
	defer close(done)
	go func() {
		defer close(updates)
		for {
			var q viewRequest
			w.SetReadDeadline(time.Now().Add(40 * time.Second))
			if w.ReadJSON(&q) != nil {
				return
			}
			select {
			case updates <- q:
			case <-done:
				return
			}
		}
	}()
	tick := time.NewTicker(250 * time.Millisecond)
	defer tick.Stop()
	auth := time.NewTicker(time.Second)
	defer auth.Stop()
	var q viewRequest
	rev := map[string]uint64{}
	var last time.Time
	for {
		select {
		case req, ok := <-updates:
			if !ok || !sessionStillValid(keyID, userID, true) || !s.subscribe(id, req) {
				return
			}
			if req.Refresh || !slices.Equal(q.Topics, req.Topics) {
				clear(rev)
			}
			q = req
			last = time.Time{}
		case <-auth.C:
			if gateway.get(s.id) != s || !sessionStillValid(keyID, userID, true) {
				return
			}
		case <-tick.C:
			if len(q.Topics) == 0 || time.Since(last) < time.Duration(max(1, min(10, q.Seconds)))*time.Second {
				continue
			}
			if !sessionStillValid(keyID, userID, true) {
				return
			}
			last = time.Now()
			node, ok := singleton.ServerShared.Get(s.id)
			if !ok {
				return
			}
			r := node.RuntimeSnapshot()
			out := map[string]*table{}
			for _, k := range q.Topics {
				if t := s.read(k, rev[k]); t != nil {
					out[k] = t
					rev[k] = t.Rev
				}
			}
			w.SetWriteDeadline(time.Now().Add(4 * time.Second))
			if w.WriteJSON(gin.H{"session": s.session, "name": node.Name, "hello": s.hello, "host": r.Host, "state": r.State, "tables": out, "at": time.Now().UnixMilli()}) != nil {
				return
			}
		}
	}
}

var allowedByTopic = map[string][]pb.Action{"processes": {pb.Action_TERMINATE}, "services": {pb.Action_START, pb.Action_STOP, pb.Action_RESTART}, "startup": {pb.Action_ENABLE, pb.Action_DISABLE}}

type pendingOperation struct {
	action pb.Action
	timer  *time.Timer
}

func (s *deviceSession) completeLocked(id, status string) {
	p, ok := s.pending[id]
	if !ok {
		return
	}
	if p.action == pb.Action_WAKE_ON_LAN {
		// "sent" only acknowledges the frame. Keep the timeout and session
		// binding until the LAN check completes or the peer disconnects.
		op := singleton.DB.Model(&model.Operation{}).Where("id=? AND server_id=?", id, s.id)
		if status == "sent" {
			op.Where("status=?", "pending").Update("status", status)
			return
		}
		p.timer.Stop()
		delete(s.pending, id)
		if !slices.Contains([]string{"busy", "denied", "failed", "unsupported", "lan_unavailable", "verified", "unconfirmed"}, status) {
			status = "unknown"
		}
		op.Where("status IN ?", []string{"pending", "sent"}).Update("status", status)
		return
	}
	p.timer.Stop()
	delete(s.pending, id)
	installStatus := p.action == pb.Action_INSTALL_QWENWORK && slices.Contains([]string{"busy", "download_failed", "verify_failed", "launch_failed", "install_failed"}, status)
	if !installStatus && !slices.Contains([]string{"ok", "denied", "missing", "changed", "protected", "failed", "unsupported", "unknown"}, status) {
		status = "unknown"
	}
	singleton.DB.Model(&model.Operation{}).Where("id=? AND server_id=? AND status=?", id, s.id, "pending").Update("status", status)
}

var requestID = regexp.MustCompile(`^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$`)

func manage(topic string) gin.HandlerFunc {
	return func(c *gin.Context) {
		var q struct {
			ID, Session, Key string
			Action           pb.Action
		}
		d := json.NewDecoder(c.Request.Body)
		d.DisallowUnknownFields()
		if d.Decode(&q) != nil || d.Decode(new(any)) != io.EOF || !requestID.MatchString(q.ID) || !slices.Contains(allowedByTopic[topic], q.Action) {
			c.AbortWithStatus(400)
			return
		}
		s := gateway.get(nodeID(c))
		if s == nil {
			c.AbortWithStatus(503)
			return
		}
		s.Lock()
		defer s.Unlock()
		if gateway.get(s.id) != s || !s.hello.Management || s.session != q.Session || len(s.pending) >= 16 {
			c.AbortWithStatus(403)
			return
		}
		t := s.tables[topic]
		if t == nil || t.Error != "" || t.Rows[q.Key] == nil || !slices.Contains(t.Rows[q.Key].Allowed, q.Action) {
			c.AbortWithStatus(409)
			return
		}
		s.dispatchLocked(c, &pb.ManagementAction{Id: q.ID, Key: q.Key, Session: q.Session, Action: q.Action}, t.Rows[q.Key].Labels["name"], 15*time.Second)
	}
}

func (s *deviceSession) dispatchLocked(c *gin.Context, a *pb.ManagementAction, target string, timeout time.Duration) {
	op := model.Operation{ID: a.Id, ServerID: s.id, Action: a.Action.String(), Target: target, Status: "pending"}
	if singleton.DB.Create(&op).Error != nil {
		c.AbortWithStatus(409)
		return
	}
	timer := time.AfterFunc(timeout, func() {
		s.Lock()
		defer s.Unlock()
		s.completeLocked(a.Id, "unknown")
	})
	s.pending[a.Id] = pendingOperation{action: a.Action, timer: timer}
	if s.send(&pb.Frame{Body: &pb.Frame_Action{Action: a}}) != nil {
		s.completeLocked(a.Id, "unknown")
		op.Status = "unknown"
	}
	c.JSON(202, op)
}

func installQwenWork(c *gin.Context) {
	var q struct{ ID string }
	d := json.NewDecoder(c.Request.Body)
	d.DisallowUnknownFields()
	if d.Decode(&q) != nil || d.Decode(new(any)) != io.EOF || !requestID.MatchString(q.ID) {
		c.AbortWithStatus(400)
		return
	}
	s := gateway.get(nodeID(c))
	if s == nil {
		c.AbortWithStatus(503)
		return
	}
	s.Lock()
	defer s.Unlock()
	if gateway.get(s.id) != s {
		c.AbortWithStatus(503)
		return
	}
	if s.hello.Platform != "windows" || !slices.Contains(s.hello.Capabilities, "install-qwenwork-v1") {
		c.JSON(200, gin.H{"status": "unsupported"})
		return
	}
	if !s.hello.Management {
		c.JSON(200, gin.H{"status": "denied"})
		return
	}
	busy := len(s.pending) >= 16
	for _, p := range s.pending {
		busy = busy || p.action == pb.Action_INSTALL_QWENWORK
	}
	if busy {
		c.JSON(200, gin.H{"status": "busy"})
		return
	}
	s.dispatchLocked(c, &pb.ManagementAction{Id: q.ID, Session: s.session, Action: pb.Action_INSTALL_QWENWORK}, "千问办公", 45*time.Minute)
}
