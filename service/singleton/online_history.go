package singleton

import (
	"errors"
	"fmt"
	"log"
	"sort"
	"strings"
	"sync"
	"time"

	sqlite3 "github.com/mattn/go-sqlite3"
	"gorm.io/gorm"

	"github.com/CyL-Cly/wushang-panel/model"
)

// OnlineHistoryRecorder 维护每台服务器当前进行中的在线会话。会话的打开与
// 关闭由 agent 状态流的建立/断开驱动（service/rpc），并由定时清扫兜底关闭
// 失联（未正常断流）的会话；dashboard 重启时通过数据库中 Ongoing 会话恢复。
type OnlineHistoryRecorder struct {
	mu       sync.Mutex
	restored bool
	open     map[uint64]*onlineSessionRuntime
	// closing 是关库失败后的待关闭状态：断线边界已被观察到，会话 ID 与
	// 结束时间在此固定、不可被后续上报覆盖；重试只为旧会话完成持久化，
	// 重连不得把它续接成活跃会话（同服务器可能同时有多条待关闭会话）。
	closing map[uint64][]*onlineSessionClosing
	// Preserve the first disconnect while startup reads are unavailable.
	recoveryDisconnects map[uint64]time.Time
}

type onlineSessionRuntime struct {
	id           uint64
	lastObserved time.Time
	revision     uint64
	// lastPersist 是 LastActiveAt 最近一次成功落库时间，用于节流写库。
	lastPersist time.Time
	// persisting 表示该会话已有一笔 last_active_at 写库正在 r.mu 之外执行，
	// 用于合并并发上报产生的重叠写库，保证同一行心跳写不并发、不乱序。
	persisting bool
}

type onlineSessionClosing struct {
	id uint64
	// end 是已观察到的会话结束时刻，重试持久化时原样使用。
	end time.Time
}

var OnlineHistoryShared *OnlineHistoryRecorder

func NewOnlineHistoryRecorder() *OnlineHistoryRecorder {
	r := &OnlineHistoryRecorder{
		open:                make(map[uint64]*onlineSessionRuntime),
		closing:             make(map[uint64][]*onlineSessionClosing),
		recoveryDisconnects: make(map[uint64]time.Time),
	}
	r.mu.Lock()
	r.restoreOngoingSessions()
	r.mu.Unlock()
	return r
}

// restoreOngoingSessions 每台服务器仅允许最新且仍在在线窗口内的会话续接，
// 其余会话按最后持久化的活跃时间结转。崩溃会丢失内存中的待关闭边界，
// 恢复时采用 LastActiveAt 保守结转，不推测未持久化的断线时间。
func (r *OnlineHistoryRecorder) restoreOngoingSessions() bool {
	if DB == nil {
		return false
	}
	var ongoing []model.OnlineSession
	if err := DB.Where("ongoing = ?", true).
		Order("server_id ASC").Order("started_at DESC").Order("id DESC").Find(&ongoing).Error; err != nil {
		log.Printf("NEZHA>> Failed to load ongoing online sessions: %v", err)
		return false
	}
	now := time.Now()
	seenServers := make(map[uint64]bool)
	for _, s := range ongoing {
		// 关闭失败后重连可留下同服务器多条 Ongoing 行；直接赋值 open 会覆盖
		// 旧 ID，导致其永久脱管。按开始时间（同时间按 ID）选最新行，其余
		// 必须关闭或进入 closing 重试，即使最新行本身已经过期也不能复活旧行。
		duplicate := seenServers[s.ServerID]
		seenServers[s.ServerID] = true
		disconnect, observedDisconnect := r.recoveryDisconnects[s.ServerID]
		observedDisconnect = observedDisconnect && !duplicate && !disconnect.Before(s.StartedAt)
		if observedDisconnect || duplicate || s.LastActiveAt.Before(now.Add(-model.OnlineActiveWindow)) {
			end := s.LastActiveAt
			if observedDisconnect && disconnect.After(end) {
				end = disconnect
			}
			if end.Before(s.StartedAt) {
				end = s.StartedAt
			}
			if err := closeOnlineSessionRow(s.ID, end); err != nil {
				log.Printf("NEZHA>> Failed to close recovered online session %d: %v", s.ID, err)
				// 关库失败不能跳过，否则会留下永不闭合、也无人重试的
				// Ongoing 行；进入待关闭状态交由清扫周期重试。过期或
				// 被更新会话替代的行均不得被重连续接为活跃会话
				r.closing[s.ServerID] = append(r.closing[s.ServerID],
					&onlineSessionClosing{id: s.ID, end: end})
			}
			continue
		}
		r.open[s.ServerID] = &onlineSessionRuntime{id: s.ID, lastPersist: s.LastActiveAt, lastObserved: s.LastActiveAt}
	}
	clear(r.recoveryDisconnects)
	r.restored = true
	return true
}

// flushClosing 尽力重试关闭该服务器的待关闭会话：按入列时固定的结束时间
// 持久化，成功才移除；失败的条目原样保留，结束时间不得被后续上报改写。
func (r *OnlineHistoryRecorder) flushClosing(serverID uint64) {
	pendings, ok := r.closing[serverID]
	if !ok {
		return
	}
	kept := pendings[:0]
	for _, pc := range pendings {
		if err := closeOnlineSessionRow(pc.id, pc.end); err != nil {
			log.Printf("NEZHA>> Failed to retry closing online session %d: %v", pc.id, err)
			kept = append(kept, pc)
		}
	}
	if len(kept) == 0 {
		delete(r.closing, serverID)
	} else {
		r.closing[serverID] = kept
	}
}

// RecordOnline 记录一次状态上报：无进行中会话时开启新会话（重启遗留且仍在
// 窗口内的 Ongoing 会话直接续接）；已有会话时节流落库 LastActiveAt。
// LastActiveAt 节流写放在 r.mu 之外执行，慢写不再阻塞其他服务器的上报与关库；
// 会话打开/关闭与恢复仍全部在 r.mu 内串行完成，保证关库边界与重连语义不变。
func (r *OnlineHistoryRecorder) RecordOnline(serverID uint64, at time.Time) {
	at = at.UTC()

	r.mu.Lock()
	// A failed startup read is not an empty history: retry before accepting reports.
	if !r.restored && !r.restoreOngoingSessions() {
		r.mu.Unlock()
		return
	}
	r.flushClosing(serverID)

	// A report can arrive after expiry but before the next sweep. Close at the
	// previous observation before overwriting it, preserving failed-close retries.
	if rt := r.open[serverID]; rt != nil && at.Sub(rt.lastObserved) > model.OnlineActiveWindow {
		r.recordOfflineLocked(serverID, rt.lastObserved)
	}
	if rt, ok := r.open[serverID]; ok {
		rt.lastObserved = at
		rt.revision++
		if rt.persisting || at.Sub(rt.lastPersist) < model.OnlineActiveWindow {
			r.mu.Unlock()
			return
		}
		rt.persisting = true
		sessionID := rt.id
		r.mu.Unlock()

		err := persistOnlineSessionLastActive(sessionID, at)

		r.mu.Lock()
		rt.persisting = false
		if err == nil {
			// Only committed writes advance the throttle. Skip if the session closed
			// or was replaced by a new row while the write was in flight.
			if cur := r.open[serverID]; cur != nil && cur.id == sessionID && at.After(cur.lastPersist) {
				cur.lastPersist = at
			}
		}
		r.mu.Unlock()
		if err != nil {
			log.Printf("NEZHA>> Failed to persist online session last_active_at: %v", err)
		}
		return
	}

	// All ongoing rows are owned by open or closing after successful recovery.
	if DB == nil {
		r.mu.Unlock()
		return
	}
	s := model.OnlineSession{ServerID: serverID, StartedAt: at, LastActiveAt: at, Ongoing: true}
	if err := DB.Create(&s).Error; err != nil {
		r.mu.Unlock()
		log.Printf("NEZHA>> Failed to create online session: %v", err)
		return
	}
	r.open[serverID] = &onlineSessionRuntime{id: s.ID, lastPersist: at, lastObserved: at}
	r.mu.Unlock()
}

// RecordOffline 关闭该服务器当前进行中的会话。at 是会话结束时刻：正常断流
// 为当前时间，清扫/结转为最后一次已知活跃时间。
// 关库失败时把会话转入待关闭状态而非保留为活跃条目：会话 ID 与已观察到的
// 结束时刻（at 与 lastPersist 的较大者）就此固定，后续上报不得覆盖；重试
// 只为旧会话完成持久化，重连则开启新会话——断线后的离线间隔不得计作在线。
func (r *OnlineHistoryRecorder) RecordOffline(serverID uint64, at time.Time) {
	r.mu.Lock()
	defer r.mu.Unlock()
	// Disconnect may be the first event after startup storage recovers.
	if !r.restored && !r.restoreOngoingSessions() {
		// Retrying SELECT alone loses confirmed offline gaps on a quick reconnect.
		// Keep the first boundary; subsequent disconnected streams cannot extend it.
		if r.recoveryDisconnects == nil {
			r.recoveryDisconnects = make(map[uint64]time.Time)
		}
		if _, exists := r.recoveryDisconnects[serverID]; !exists {
			r.recoveryDisconnects[serverID] = at.UTC()
		}
		return
	}
	r.recordOfflineLocked(serverID, at)
}

func (r *OnlineHistoryRecorder) recordOfflineLocked(serverID uint64, at time.Time) {
	rt, ok := r.open[serverID]
	if !ok {
		return
	}
	end := at
	if end.Before(rt.lastPersist) {
		end = rt.lastPersist
	}
	if err := closeOnlineSessionRow(rt.id, end); err != nil {
		log.Printf("NEZHA>> Failed to close online session %d: %v", rt.id, err)
		// 结束时刻已观察到，不能因写库失败丢失，也不能把行继续当活跃
		// 会话：转待关闭状态，由 RecordOnline 冲洗与清扫周期重试
		r.closing[serverID] = append(r.closing[serverID], &onlineSessionClosing{id: rt.id, end: end})
		delete(r.open, serverID)
		return
	}
	delete(r.open, serverID)
}

// SweepStale 关闭超过在线窗口仍无状态上报的进行中会话。lastActiveFn 返回
// 服务器的运行时最后活跃时间与是否存在。
func (r *OnlineHistoryRecorder) SweepStale(now time.Time, lastActiveFn func(serverID uint64) (time.Time, bool)) {
	// Never call the runtime observer while holding mu: reports acquire the
	// runtime lease before this mutex. Snapshot identities, then revalidate them.
	r.mu.Lock()
	if !r.restored && !r.restoreOngoingSessions() {
		r.mu.Unlock()
		return
	}
	candidates := make(map[uint64]onlineSessionRuntime, len(r.open))
	for id, rt := range r.open {
		candidates[id] = *rt
	}
	for id := range r.closing {
		r.flushClosing(id)
	}
	r.mu.Unlock()
	for id, candidate := range candidates {
		lastActive, ok := lastActiveFn(id)
		r.mu.Lock()
		rt := r.open[id]
		if rt != nil && rt.id == candidate.id && rt.revision == candidate.revision {
			if lastActive.Before(rt.lastObserved) {
				lastActive = rt.lastObserved
			}
			if (!ok || lastActive.Before(now.Add(-model.OnlineActiveWindow))) && rt.lastObserved.Before(now.Add(-model.OnlineActiveWindow)) {
				r.recordOfflineLocked(id, lastActive)
			}
		}
		r.mu.Unlock()
	}

}

// SweepOnlineSessions 是定时清扫入口，接上服务器运行时的最后活跃时间。
func SweepOnlineSessions() {
	if OnlineHistoryShared == nil || ServerShared == nil || DB == nil {
		return
	}
	OnlineHistoryShared.SweepStale(time.Now(), onlineServerLastActive)
}

func onlineServerLastActive(serverID uint64) (time.Time, bool) {
	server, ok := ServerShared.Get(serverID)
	if !ok || server == nil {
		return time.Time{}, false
	}
	lastActive := server.RuntimeSnapshot().LastActive
	return lastActive, !lastActive.IsZero()
}

// PruneOnlineSessions 清理超出统计窗口的已结束会话与已删除服务器的残留记录。
// 时间列直接比较（与写入时的绑定格式同构）以走 ended_at 索引，并用分批
// DELETE 替换单条巨型删除，避免大表上长时间占用 sqlite 写锁、阻塞上报路径。
func PruneOnlineSessions() {
	if DB == nil {
		return
	}
	keepDays := Conf.OnlineHistoryRetentionDays()
	if keepDays < model.MinOnlineStatsDays || keepDays > model.MaxOnlineStatsDays {
		keepDays = model.DefaultOnlineStatsDays
	}
	cutoff := model.OnlineHistoryWindowStart(time.Now(), keepDays, Loc)
	pruneOnlineSessionsBatch("ongoing = ? AND ended_at < ?", false, cutoff)
	pruneOnlineSessionsBatch("server_id NOT IN (SELECT `id` FROM servers)")
}

// pruneOnlineSessionsBatch 按主键分批删除匹配的行，每批之间释放写锁。
func pruneOnlineSessionsBatch(where string, args ...any) {
	const batchSize = 10000
	for {
		var ids []uint64
		if err := DB.Model(&model.OnlineSession{}).Unscoped().
			Where(where, args...).Limit(batchSize).Pluck("id", &ids).Error; err != nil {
			log.Printf("NEZHA>> Failed to select online sessions for pruning: %v", err)
			return
		}
		if len(ids) == 0 {
			return
		}
		if err := DB.Unscoped().Delete(&model.OnlineSession{}, ids).Error; err != nil {
			log.Printf("NEZHA>> Failed to prune online sessions: %v", err)
			return
		}
		if len(ids) < batchSize {
			return
		}
	}
}

func closeOnlineSessionRow(id uint64, end time.Time) error {
	return withSQLiteWriteBusyRetry(func() error {
		return DB.Model(&model.OnlineSession{}).Where("id = ?", id).Updates(map[string]any{
			"ended_at": end.UTC(),
			"ongoing":  false,
		}).Error
	})
}

// persistOnlineSessionLastActive 只写 last_active_at：UpdateColumn 跳过
// updated_at 自动维护（online_sessions.updated_at 无任何读取方）与 BeforeSave
// 钩子（这里显式转 UTC 保证 SQLite 字符串时间比较一致）。ongoing = 1 条件防止
// 并发关库先提交时把已关闭会话的 last_active_at 改写到 ended_at 之后。
func persistOnlineSessionLastActive(id uint64, at time.Time) error {
	if DB == nil {
		return errors.New("online session database is nil")
	}
	at = at.UTC()
	// 单条 UPDATE 由 SQLite 原子提交，避免在 GORM 构造 SQL 前就用 BEGIN IMMEDIATE 占写锁。
	db := DB.Session(&gorm.Session{SkipDefaultTransaction: true})
	return withSQLiteWriteBusyRetry(func() error {
		return db.Model(&model.OnlineSession{}).
			Where("id = ? AND ongoing = ?", id, true).
			Where("last_active_at IS NULL OR last_active_at < ?", at).
			UpdateColumn("last_active_at", at).Error
	})
}

const sqliteWriteBusyMaxAttempts = 4

// withSQLiteWriteBusyRetry 只对瞬时 SQLite BUSY/LOCKED 错误做有限退避重试；
// 触发器 ABORT、约束冲突等确定性错误立即返回，交由调用方原有重试队列处理。
func withSQLiteWriteBusyRetry(fn func() error) error {
	var err error
	for attempt := 0; attempt < sqliteWriteBusyMaxAttempts; attempt++ {
		err = fn()
		if err == nil || !isSQLiteWriteBusy(err) {
			return err
		}
		if attempt < sqliteWriteBusyMaxAttempts-1 {
			time.Sleep(time.Duration(15*(1<<attempt)) * time.Millisecond)
		}
	}
	return err
}

func isSQLiteWriteBusy(err error) bool {
	if err == nil {
		return false
	}
	var sqliteErr sqlite3.Error
	if errors.As(err, &sqliteErr) && (sqliteErr.Code == sqlite3.ErrBusy || sqliteErr.Code == sqlite3.ErrLocked) {
		return true
	}
	var sqliteErrPtr *sqlite3.Error
	if errors.As(err, &sqliteErrPtr) && sqliteErrPtr != nil && (sqliteErrPtr.Code == sqlite3.ErrBusy || sqliteErrPtr.Code == sqlite3.ErrLocked) {
		return true
	}
	var errNo sqlite3.ErrNo
	if errors.As(err, &errNo) && (errNo == sqlite3.ErrBusy || errNo == sqlite3.ErrLocked) {
		return true
	}
	msg := strings.ToLower(err.Error())
	for _, marker := range []string{
		"database is locked",
		"database table is locked",
		"database schema is locked",
		"sqlite_busy",
		"sqlite_locked",
	} {
		if strings.Contains(msg, marker) {
			return true
		}
	}
	return false
}

// Sessions snapshots rows and volatile close boundaries under the same lock.
// Otherwise a failed close can count confirmed offline time as ongoing, or a
// successful retry can remove the boundary after the reader fetched a stale row.
func (r *OnlineHistoryRecorder) Sessions(serverID uint64, start, end time.Time) ([]model.OnlineSession, error) {
	if r != nil {
		r.mu.Lock()
		defer r.mu.Unlock()
		if !r.restored && !r.restoreOngoingSessions() {
			return nil, fmt.Errorf("online history recovery unavailable")
		}
	}
	var sessions []model.OnlineSession
	// Separate branches use (server_id, ongoing, ended_at) and
	// (server_id, ongoing, started_at), avoiding a scan of retained closed rows.
	for _, ongoing := range []bool{false, true} {
		var rows []model.OnlineSession
		q := DB.Where("server_id = ? AND ongoing = ?", serverID, ongoing)
		if ongoing {
			q = q.Where("started_at < ?", end.UTC())
		} else {
			q = q.Where("ended_at > ?", start.UTC())
		}
		if err := q.Find(&rows).Error; err != nil {
			return nil, err
		}
		sessions = append(sessions, rows...)
	}
	if r != nil {
		endings := make(map[uint64]time.Time)
		for _, pending := range r.closing[serverID] {
			endings[pending.id] = pending.end
		}
		for i := range sessions {
			if end, ok := endings[sessions[i].ID]; ok {
				sessions[i].Ongoing = false
				sessions[i].EndedAt = end
			}
		}
	}
	sort.Slice(sessions, func(i, j int) bool { return sessions[i].StartedAt.Before(sessions[j].StartedAt) })
	return sessions, nil
}
