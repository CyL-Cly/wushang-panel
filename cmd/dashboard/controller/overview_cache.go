package controller

import (
	"crypto/sha256"
	"encoding/binary"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/goccy/go-json"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

// overviewCacheTTL is short enough that traffic/latency/alert badges stay live
// while collapsing bursts of concurrent polls into one build per viewer scope.
const overviewCacheTTL = 2 * time.Second

type overviewCacheEntry struct {
	body      []byte
	etag      string
	expiresAt time.Time
}

type overviewScope struct {
	uid   uint64
	admin bool
}

type overviewBuild struct {
	result func() (overviewCacheEntry, error)
}

// Each request counts as one hit or miss. Misses include callers waiting
// for another builder in the same scope. Builds count actual attempts.
var overviewCacheStats struct {
	hits, misses, builds atomic.Uint64
}

var overviewResponseCache = struct {
	sync.RWMutex
	revision uint64
	entries  map[overviewScope]overviewCacheEntry
	pending  map[overviewScope]*overviewBuild
}{
	entries: make(map[overviewScope]overviewCacheEntry),
	pending: make(map[overviewScope]*overviewBuild),
}

// overviewViewer extracts the exact identity pair used by the visibility filter
// in buildOverview, guaranteeing cache keys and visibility rules never diverge.
func overviewViewer(c *gin.Context) (uid uint64, admin bool) {
	admin = callerIsAdmin(c)
	if u, ok := c.Get(model.CtxKeyAuthorizedUser); ok {
		if user, _ := u.(*model.User); user != nil {
			uid = user.ID
		}
	}
	return uid, admin
}

// Bind the validator to the viewer even when two scopes currently have
// identical JSON. Keep the user ID out of the emitted validator.
func (s overviewScope) etag(body []byte) string {
	var scoped [9 + sha256.Size]byte
	binary.LittleEndian.PutUint64(scoped[:8], s.uid)
	if s.admin {
		scoped[8] = 1
	}
	sum := sha256.Sum256(body)
	copy(scoped[9:], sum[:])
	return weakETag(scoped[:])
}

func clearOverviewResponseCache() {
	overviewResponseCache.Lock()
	resetOverviewCacheLocked(singleton.OverviewRevision())
	overviewResponseCache.Unlock()
}

func resetOverviewCacheLocked(revision uint64) {
	overviewResponseCache.revision = revision
	clear(overviewResponseCache.entries)
	// Detach in-flight builders so they cannot publish an old snapshot or
	// remove a newer builder for the same scope.
	clear(overviewResponseCache.pending)
}

func loadOverviewCacheEntry(uid uint64, admin bool) (overviewCacheEntry, error) {
	key := overviewScope{uid, admin}
	cache := &overviewResponseCache
	cache.RLock()
	entry, ok := cache.entries[key]
	valid := ok && cache.revision == singleton.OverviewRevision() && time.Now().Before(entry.expiresAt)
	cache.RUnlock()
	if valid {
		overviewCacheStats.hits.Add(1)
		return entry, nil
	}

	cache.Lock()
	if revision := singleton.OverviewRevision(); cache.revision != revision {
		resetOverviewCacheLocked(revision)
	}
	if entry, ok := cache.entries[key]; ok && time.Now().Before(entry.expiresAt) {
		cache.Unlock()
		overviewCacheStats.hits.Add(1)
		return entry, nil
	}
	overviewCacheStats.misses.Add(1)
	pending := cache.pending[key]
	if pending == nil {
		pending = &overviewBuild{}
		// OnceValues also releases waiters if a build panics. Always retire
		// the flight so the next request can retry a failed build.
		pending.result = sync.OnceValues(func() (entry overviewCacheEntry, err error) {
			defer func() { finishOverviewBuild(key, pending, entry) }()
			overviewCacheStats.builds.Add(1)
			return buildOverviewCacheEntry(key)
		})
		cache.pending[key] = pending
	}
	cache.Unlock()
	return pending.result()
}

func finishOverviewBuild(key overviewScope, pending *overviewBuild, entry overviewCacheEntry) {
	cache := &overviewResponseCache
	cache.Lock()
	defer cache.Unlock()
	if cache.pending[key] != pending {
		return
	}
	delete(cache.pending, key)
	if entry.body == nil || cache.revision != singleton.OverviewRevision() {
		return
	}
	if len(cache.entries) >= 512 {
		now := time.Now()
		for k, e := range cache.entries {
			if !now.Before(e.expiresAt) {
				delete(cache.entries, k)
			}
		}
	}
	cache.entries[key] = entry
}

func buildOverviewCacheEntry(key overviewScope) (overviewCacheEntry, error) {
	out, err := buildOverview(key.uid, key.admin)
	if err != nil {
		return overviewCacheEntry{}, err
	}
	body, err := json.Marshal(model.CommonResponse[map[uint64]singleton.Overview]{Success: true, Data: out})
	if err != nil {
		return overviewCacheEntry{}, err
	}
	return overviewCacheEntry{
		body:      body,
		etag:      key.etag(body),
		expiresAt: time.Now().Add(overviewCacheTTL),
	}, nil
}

func serveOverviewCached(c *gin.Context) error {
	uid, admin := overviewViewer(c)
	entry, err := loadOverviewCacheEntry(uid, admin)
	if err != nil {
		return err
	}
	writeETagBodyWithTag(c, entry.body, entry.etag, "no-cache")
	return errNoop
}
