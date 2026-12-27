package controller

import (
	"strconv"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/goccy/go-json"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

// overviewCacheTTL is short enough that traffic/latency/alert badges stay live
// while collapsing bursts of concurrent polls into a single SQLite aggregation
// and JSON serialization per viewer scope.
const overviewCacheTTL = 2 * time.Second

type overviewCacheEntry struct {
	body      []byte
	etag      string
	expiresAt time.Time
}

var overviewResponseCache = struct {
	sync.RWMutex
	entries map[string]overviewCacheEntry
}{entries: make(map[string]overviewCacheEntry)}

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

func overviewCacheKey(uid uint64, admin bool) string {
	return "overview::" + strconv.FormatBool(admin) + "::" + strconv.FormatUint(uid, 10)
}

func clearOverviewResponseCache() {
	overviewResponseCache.Lock()
	overviewResponseCache.entries = make(map[string]overviewCacheEntry)
	overviewResponseCache.Unlock()
}

func lookupOverviewCache(key string, now time.Time) (overviewCacheEntry, bool) {
	overviewResponseCache.RLock()
	entry, ok := overviewResponseCache.entries[key]
	overviewResponseCache.RUnlock()
	if !ok || !now.Before(entry.expiresAt) {
		return overviewCacheEntry{}, false
	}
	return entry, true
}

func loadOverviewCacheEntry(uid uint64, admin bool) (overviewCacheEntry, error) {
	key := overviewCacheKey(uid, admin)
	if entry, ok := lookupOverviewCache(key, time.Now()); ok {
		return entry, nil
	}

	// Hold the write lock across build+marshal: concurrent misses for any scope
	// coalesce (single-flight) and slow callers reuse the freshly built entry.
	overviewResponseCache.Lock()
	defer overviewResponseCache.Unlock()

	now := time.Now()
	if entry, ok := overviewResponseCache.entries[key]; ok && now.Before(entry.expiresAt) {
		return entry, nil
	}

	out, err := buildOverview(uid, admin)
	if err != nil {
		return overviewCacheEntry{}, err
	}
	body, err := json.Marshal(model.CommonResponse[map[uint64]singleton.Overview]{Success: true, Data: out})
	if err != nil {
		return overviewCacheEntry{}, err
	}
	entry := overviewCacheEntry{
		body:      body,
		etag:      weakETag(body),
		expiresAt: now.Add(overviewCacheTTL),
	}
	if len(overviewResponseCache.entries) >= 512 {
		for k, e := range overviewResponseCache.entries {
			if !now.Before(e.expiresAt) {
				delete(overviewResponseCache.entries, k)
			}
		}
	}
	overviewResponseCache.entries[key] = entry
	return entry, nil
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
