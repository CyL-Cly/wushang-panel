package singleton

import (
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/CyL-Cly/wushang-panel/model"
	sqlite3 "github.com/mattn/go-sqlite3"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func isHeartbeatUpdateStmt(db *gorm.DB) bool {
	dest, ok := db.Statement.Dest.(map[string]any)
	if !ok {
		return false
	}
	_, hasLastActive := dest["last_active_at"]
	_, hasOngoing := dest["ongoing"]
	return hasLastActive && !hasOngoing
}

func getOnlineRuntimePersist(id uint64, r *OnlineHistoryRecorder) (uint64, time.Time, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	rt := r.open[id]
	if rt == nil {
		return 0, time.Time{}, false
	}
	return rt.id, rt.lastPersist, rt.persisting
}

func TestOnlineHistoryHeartbeatUsesUpdateColumnWithoutUpdatedAt(t *testing.T) {
	setupOnlineHistoryTestDB(t)
	r := NewOnlineHistoryRecorder()
	start := time.Now().UTC().Truncate(time.Second)

	r.RecordOnline(1, start)
	r.RecordOnline(1, start.Add(5*time.Second)) // refresh lastObserved inside 30s window without persisting
	_, lastPersist, persisting := getOnlineRuntimePersist(1, r)
	require.Equal(t, start, lastPersist)
	require.False(t, persisting)

	r.mu.Lock()
	id := r.open[1].id
	r.mu.Unlock()

	staleUpdatedAt := start.Add(-time.Hour)
	require.NoError(t, DB.Exec("UPDATE online_sessions SET updated_at = ? WHERE id = ?", staleUpdatedAt, id).Error)

	var setColumns []string
	require.NoError(t, DB.Callback().Update().Before("gorm:update").Register("capture_hb_columns", func(db *gorm.DB) {
		if isHeartbeatUpdateStmt(db) {
			dest := db.Statement.Dest.(map[string]any)
			for k := range dest {
				setColumns = append(setColumns, k)
			}
		}
	}))
	t.Cleanup(func() { _ = DB.Callback().Update().Remove("capture_hb_columns") })

	at := start.Add(model.OnlineActiveWindow + time.Second)
	r.RecordOnline(1, at)

	require.Equal(t, []string{"last_active_at"}, setColumns, "heartbeat write must only SET last_active_at")
	stored := getOnlineSession(t, id)
	require.True(t, stored.LastActiveAt.Equal(at), "last_active_at should persist once throttle window elapses")
	require.WithinDuration(t, staleUpdatedAt, stored.UpdatedAt, time.Millisecond, "UpdateColumn must not bump updated_at")

	sid, lastPersist, persisting := getOnlineRuntimePersist(1, r)
	require.Equal(t, id, sid)
	require.Equal(t, at, lastPersist)
	require.False(t, persisting)
}

func TestOnlineHistoryHeartbeatWriteRunsOutsideRecorderLock(t *testing.T) {
	setupOnlineHistoryTestDB(t)
	r := NewOnlineHistoryRecorder()
	start := time.Now().UTC().Truncate(time.Second)
	r.RecordOnline(1, start)
	r.RecordOnline(1, start.Add(5*time.Second))
	r.mu.Lock()
	id1 := r.open[1].id
	r.mu.Unlock()

	entered := make(chan struct{})
	release := make(chan struct{})
	var enteredOnce, releaseOnce sync.Once
	// Block before gorm:begin_transaction so no SQLite write lock is held while the
	// test simulates pre-write latency; this isolates r.mu hold time specifically.
	require.NoError(t, DB.Callback().Update().Before("gorm:begin_transaction").Register("block_heartbeat_io", func(db *gorm.DB) {
		if isHeartbeatUpdateStmt(db) {
			enteredOnce.Do(func() { close(entered) })
			<-release
		}
	}))
	releaseAll := func() { releaseOnce.Do(func() { close(release) }) }
	t.Cleanup(func() {
		releaseAll()
		_ = DB.Callback().Update().Remove("block_heartbeat_io")
	})

	hbAt := start.Add(model.OnlineActiveWindow + time.Second)
	hbDone := make(chan struct{})
	go func() {
		defer close(hbDone)
		r.RecordOnline(1, hbAt)
	}()

	select {
	case <-entered:
	case <-time.After(5 * time.Second):
		t.Fatal("heartbeat update never reached DB callback")
	}

	// Slow heartbeat write is still in-flight; other servers must be able to open
	// and close sessions without waiting on the heartbeat DB write.
	otherDone := make(chan struct{})
	go func() {
		r.RecordOnline(2, start.Add(31*time.Second))
		r.RecordOffline(2, start.Add(40*time.Second))
		close(otherDone)
	}()
	select {
	case <-otherDone:
	case <-time.After(3 * time.Second):
		releaseAll()
		<-hbDone
		t.Fatal("r.mu was held across slow heartbeat DB write")
	}

	// Closing the same session while its heartbeat write is blocked must succeed
	// and must not be undone or clobbered by the late heartbeat completion.
	closeAt := start.Add(32 * time.Second)
	r.RecordOffline(1, closeAt)

	releaseAll()
	select {
	case <-hbDone:
	case <-time.After(5 * time.Second):
		t.Fatal("heartbeat write did not finish after release")
	}

	closed := getOnlineSession(t, id1)
	require.False(t, closed.Ongoing, "concurrent close must not be lost")
	require.True(t, closed.EndedAt.Equal(closeAt), "close boundary must be preserved")
	require.True(t, closed.LastActiveAt.Equal(start), "late heartbeat must not rewrite an already-closed row")

	_, _, ok := getOnlineRuntimePersist(1, r)
	require.False(t, ok, "closed server must not remain in open map")
	r.mu.Lock()
	require.Empty(t, r.closing)
	r.mu.Unlock()
	require.Equal(t, int64(0), countOnlineSessions(t, "ongoing = ?", true))
}

func TestOnlineHistoryLastPersistAdvancesOnlyOnCommittedSuccess(t *testing.T) {
	setupOnlineHistoryTestDB(t)
	r := NewOnlineHistoryRecorder()
	start := time.Now().UTC().Truncate(time.Second)
	r.RecordOnline(1, start)
	r.mu.Lock()
	id := r.open[1].id
	r.mu.Unlock()

	var mode atomic.Int32 // 1 = non-busy failure, 2 = sqlite busy failure, 0 = succeed
	mode.Store(1)
	var inFlight atomic.Int32
	var maxInFlight atomic.Int32
	var attempts atomic.Int32

	require.NoError(t, DB.Callback().Update().Before("gorm:begin_transaction").Register("controlled_hb_failure", func(db *gorm.DB) {
		if !isHeartbeatUpdateStmt(db) {
			return
		}
		cur := inFlight.Add(1)
		defer inFlight.Add(-1)
		for {
			maxPrev := maxInFlight.Load()
			if cur <= maxPrev || maxInFlight.CompareAndSwap(maxPrev, cur) {
				break
			}
		}
		m := mode.Load()
		if m == 0 {
			return
		}
		attempts.Add(1)
		time.Sleep(2 * time.Millisecond)
		if m == 2 {
			db.AddError(sqlite3.Error{Code: sqlite3.ErrBusy})
		} else {
			db.AddError(errors.New("injected heartbeat failure"))
		}
	}))
	t.Cleanup(func() { _ = DB.Callback().Update().Remove("controlled_hb_failure") })

	// Use at == start + 30s (exact OnlineActiveWindow, not >): never triggers the
	// expiry split while lastPersist stays at start, yet at - lastPersist == 30s
	// satisfies the throttle condition on every non-coalesced report.
	hbAt := start.Add(model.OnlineActiveWindow)
	runConcurrentReports := func() {
		var wg sync.WaitGroup
		for g := 0; g < 6; g++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for i := 1; i <= 8; i++ {
					r.RecordOnline(1, hbAt)
				}
			}()
		}
		wg.Wait()
	}

	// Non-busy failure: never advance lastPersist, never overlap writes per row.
	runConcurrentReports()
	_, lastPersist, persisting := getOnlineRuntimePersist(1, r)
	require.Equal(t, start, lastPersist, "failed heartbeat must not advance lastPersist")
	require.False(t, persisting, "persisting flag must be cleared after failure")
	require.LessOrEqual(t, maxInFlight.Load(), int32(1), "same session heartbeat writes must be coalesced, never concurrent")
	require.True(t, getOnlineSession(t, id).LastActiveAt.Equal(start))

	// Transient SQLITE_BUSY: retried internally, still never advances lastPersist on failure.
	mode.Store(2)
	attemptsBeforeBusy := attempts.Load()
	maxInFlight.Store(0)
	runConcurrentReports()
	require.Greater(t, attempts.Load(), attemptsBeforeBusy, "busy error path must be exercised")
	_, lastPersist, persisting = getOnlineRuntimePersist(1, r)
	require.Equal(t, start, lastPersist, "busy failure after retries must not advance lastPersist")
	require.False(t, persisting)
	require.True(t, getOnlineSession(t, id).LastActiveAt.Equal(start))

	// Recovery: next report past throttle window succeeds and advances lastPersist once.
	mode.Store(0)
	recoveryAt := start.Add(45 * time.Second)
	r.RecordOnline(1, recoveryAt)
	_, lastPersist, persisting = getOnlineRuntimePersist(1, r)
	require.Equal(t, recoveryAt, lastPersist)
	require.False(t, persisting)
	require.True(t, getOnlineSession(t, id).LastActiveAt.Equal(recoveryAt))
}

func TestOnlineHistoryConcurrentStressZeroLostCloses(t *testing.T) {
	setupOnlineHistoryTestDB(t)
	r := NewOnlineHistoryRecorder()
	base := time.Now().UTC().Add(-time.Hour).Truncate(time.Second)

	// Global monotonic clock (in seconds) so start/end/heartbeat instants are ordered.
	var seq atomic.Int64
	nextAt := func(step int64) time.Time {
		return base.Add(time.Duration(seq.Add(step)) * time.Second)
	}

	const servers = 24
	var wg sync.WaitGroup

	for g := 0; g < 16; g++ {
		wg.Add(1)
		go func(g int) {
			defer wg.Done()
			step := int64(3 + (g%5)*9) // mix of sub-window and >30s report intervals
			for i := 0; i < 150; i++ {
				sid := uint64((g+i)%servers + 1)
				r.RecordOnline(sid, nextAt(step))
			}
		}(g)
	}
	for g := 0; g < 6; g++ {
		wg.Add(1)
		go func(g int) {
			defer wg.Done()
			for i := 0; i < 60; i++ {
				sid := uint64((g*3+i)%servers + 1)
				r.RecordOffline(sid, nextAt(2))
			}
		}(g)
	}
	for g := 0; g < 2; g++ {
		wg.Add(1)
		go func(g int) {
			defer wg.Done()
			for i := 0; i < 40; i++ {
				sweepAt := nextAt(35)
				r.SweepStale(sweepAt, func(uint64) (time.Time, bool) {
					return sweepAt, true
				})
				_, _ = r.Sessions(uint64(g+1), base, sweepAt)
			}
		}(g)
	}

	wg.Wait()

	// Force a window of close failures so pending closes accumulate in `closing`,
	// then verify recovery retries complete with zero lost closes.
	injectCloseUpdateFailure(t)
	for sid := uint64(1); sid <= servers; sid++ {
		r.RecordOnline(sid, nextAt(35))
		r.RecordOffline(sid, nextAt(10))
	}
	r.mu.Lock()
	pendingCloses := len(r.closing)
	r.mu.Unlock()
	require.Greater(t, pendingCloses, 0, "close failures should populate closing retry map")

	dropCloseUpdateFailure(t)
	finalNow := nextAt(3600)
	r.SweepStale(finalNow, func(uint64) (time.Time, bool) { return finalNow, true })

	r.mu.Lock()
	require.Empty(t, r.open, "no session should remain open after final stale sweep")
	require.Empty(t, r.closing, "no pending close should remain after trigger removal")
	r.mu.Unlock()

	require.Equal(t, int64(0), countOnlineSessions(t, "ongoing = ?", true), "zero lost closes: no row left ongoing")

	var all []model.OnlineSession
	require.NoError(t, DB.Find(&all).Error)
	require.NotEmpty(t, all)
	for _, s := range all {
		require.False(t, s.Ongoing)
		require.False(t, s.EndedAt.IsZero(), "closed session %d has zero ended_at", s.ID)
		require.False(t, s.EndedAt.Before(s.StartedAt), "ended_at before started_at for session %d", s.ID)
		require.False(t, s.LastActiveAt.After(s.EndedAt), "last_active_at after ended_at for session %d", s.ID)
	}
}
