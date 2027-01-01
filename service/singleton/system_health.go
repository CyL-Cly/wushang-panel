package singleton

import (
	"context"
	"database/sql"
	"math"
	"os"
	"runtime"
	"runtime/debug"
	"strings"
	"sync"
	"time"
	"weak"

	"gorm.io/gorm"

	"github.com/CyL-Cly/wushang-panel/model"
)

const healthBytesPerMiB = 1024 * 1024

// RuntimeHealth is a point-in-time snapshot of Go runtime memory and scheduler
// state. GoMemLimitMB uses 0 to mean unlimited, matching Config.Memory.
type RuntimeHealth struct {
	Goroutines   int     `json:"goroutines"`
	HeapAllocMB  float64 `json:"heap_alloc_mb"`
	HeapSysMB    float64 `json:"heap_sys_mb"`
	GoMemLimitMB int64   `json:"go_mem_limit_mb"`
	NumGC        uint32  `json:"num_gc"`
}

// SQLiteHealth contains only aggregate counters. File paths stay local to
// the sampler and polling this snapshot never initiates a checkpoint.
type SQLiteHealth struct {
	JournalMode        string                 `json:"journal_mode"`
	PageCount          int64                  `json:"page_count"`
	FreelistCount      int64                  `json:"freelist_count"`
	DBBytes            int64                  `json:"db_bytes"`
	WALBytes           int64                  `json:"wal_bytes"`
	SHMBytes           int64                  `json:"shm_bytes"`
	AccessIPRows       int64                  `json:"access_ips_rows"`
	OnlineSessionRows  int64                  `json:"online_sessions_rows"`
	OpenWrtSessionRows int64                  `json:"open_wrt_sessions_rows"`
	LastCheckpoint     SQLiteCheckpointHealth `json:"last_checkpoint"`
}

// SQLiteCheckpointHealth is the last explicit WAL checkpoint result. AtUnix
// is zero before the first attempt. PASSIVE can leave pages even with busy=0.
type SQLiteCheckpointHealth struct {
	AtUnix            int64 `json:"at_unix"`
	Busy              int   `json:"busy"`
	LogPages          int64 `json:"log_pages"`
	CheckpointedPages int64 `json:"checkpointed_pages"`
}

// TSDBHealth reports whether the TSDB is queryable and currently accepting writes.
type TSDBHealth struct {
	Enabled  bool `json:"enabled"`
	Writable bool `json:"writable"`
}

// FleetHealth summarizes registered servers, live session status, and paired devices.
type FleetHealth struct {
	TotalServers   int64 `json:"total_servers"`
	OnlineServers  int64 `json:"online_servers"`
	OfflineServers int64 `json:"offline_servers"`
	PairedDevices  int64 `json:"paired_devices"`
}

// CollectRuntimeHealth reads Go runtime counters without altering memory limits.
func CollectRuntimeHealth() RuntimeHealth {
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)

	limitBytes := debug.SetMemoryLimit(-1)
	var limitMB int64
	if limitBytes > 0 && limitBytes < math.MaxInt64 {
		limitMB = limitBytes / healthBytesPerMiB
	}
	if Conf != nil && Conf.Config != nil && Conf.Memory.GoMemLimitMB > 0 {
		limitMB = Conf.Memory.GoMemLimitMB
	}

	return RuntimeHealth{
		Goroutines:   runtime.NumGoroutine(),
		HeapAllocMB:  roundMiB(ms.HeapAlloc),
		HeapSysMB:    roundMiB(ms.HeapSys),
		GoMemLimitMB: limitMB,
		NumGC:        ms.NumGC,
	}
}

func roundMiB(bytes uint64) float64 {
	return math.Round(float64(bytes)/healthBytesPerMiB*100) / 100
}

const (
	sqliteHealthTTL     = 20 * time.Second
	sqliteHealthTimeout = 250 * time.Millisecond
)

type sqliteMonitor struct {
	checkpoint sync.Mutex
	mu         sync.Mutex
	refreshing bool
	sampledAt  time.Time
	health     SQLiteHealth
}

// GORM sessions share a pool. Keep their snapshots and checkpoint guard
// together without retaining closed pools or mixing different databases.
var sqliteMonitors sync.Map // weak.Pointer[sql.DB] -> *sqliteMonitor

func monitorForSQLite(pool *sql.DB) *sqliteMonitor {
	id := weak.Make(pool)
	if m, ok := sqliteMonitors.Load(id); ok {
		return m.(*sqliteMonitor)
	}
	m, loaded := sqliteMonitors.LoadOrStore(id, &sqliteMonitor{})
	if !loaded {
		runtime.AddCleanup(pool, func(id weak.Pointer[sql.DB]) { sqliteMonitors.Delete(id) }, id)
	}
	return m.(*sqliteMonitor)
}

// CollectSQLiteHealth serves the previous snapshot while one caller refreshes
// it. Neither pool contention nor a slow count can queue concurrent pollers.
func CollectSQLiteHealth(db *gorm.DB) SQLiteHealth {
	if db == nil {
		return SQLiteHealth{}
	}
	pool, err := db.DB()
	if err != nil {
		return SQLiteHealth{}
	}
	m := monitorForSQLite(pool)
	m.mu.Lock()
	if m.refreshing || time.Since(m.sampledAt) < sqliteHealthTTL {
		out := m.health
		m.mu.Unlock()
		return out
	}
	m.refreshing = true
	m.sampledAt = time.Now()
	m.mu.Unlock()

	ctx, cancel := context.WithTimeout(context.Background(), sqliteHealthTimeout)
	defer cancel()
	sample, err := sampleSQLiteHealth(ctx, pool)
	m.mu.Lock()
	defer m.mu.Unlock()
	m.refreshing = false
	if err != nil {
		m.sampledAt = time.Time{}
		return m.health
	}
	sample.LastCheckpoint = m.health.LastCheckpoint
	m.health = sample
	return m.health
}

func sampleSQLiteHealth(ctx context.Context, pool *sql.DB) (SQLiteHealth, error) {
	var out SQLiteHealth
	conn, err := pool.Conn(ctx)
	if err != nil {
		return out, err
	}
	defer conn.Close()

	dbFile, err := mainSQLiteFilePath(ctx, conn)
	if err != nil {
		return out, err
	}
	var pageSize int64
	err = conn.QueryRowContext(ctx, `SELECT journal_mode, page_count, freelist_count, page_size
		FROM pragma_journal_mode, pragma_page_count, pragma_freelist_count, pragma_page_size`).
		Scan(&out.JournalMode, &out.PageCount, &out.FreelistCount, &pageSize)
	if err != nil {
		return out, err
	}
	out.JournalMode = strings.ToLower(strings.TrimSpace(out.JournalMode))
	out.DBBytes = fileSizeOr(dbFile, out.PageCount*pageSize)
	if dbFile != "" {
		out.WALBytes = fileSizeOr(dbFile+"-wal", 0)
		out.SHMBytes = fileSizeOr(dbFile+"-shm", 0)
	}
	// A partial schema may lack a table. For other failures keep the last
	// good sample instead of reporting a spurious drop to zero rows.
	for _, counter := range []struct {
		query string
		rows  *int64
	}{
		{"SELECT count(*) FROM main.access_ips", &out.AccessIPRows},
		{"SELECT count(*) FROM main.online_sessions", &out.OnlineSessionRows},
		{"SELECT count(*) FROM main.open_wrt_sessions", &out.OpenWrtSessionRows},
	} {
		err := conn.QueryRowContext(ctx, counter.query).Scan(counter.rows)
		if err != nil && !strings.HasPrefix(err.Error(), "no such table:") {
			return out, err
		}
	}
	return out, ctx.Err()
}

func mainSQLiteFilePath(ctx context.Context, conn *sql.Conn) (string, error) {
	var path string
	err := conn.QueryRowContext(ctx, "SELECT file FROM pragma_database_list WHERE name = 'main'").Scan(&path)
	return path, err
}

func fileSizeOr(path string, fallback int64) int64 {
	if fallback < 0 {
		fallback = 0
	}
	if path == "" {
		return fallback
	}
	info, err := os.Stat(path)
	if err != nil || info.Size() < 0 {
		return fallback
	}
	return info.Size()
}

// CollectTSDBHealth reports TSDB query and write availability.
func CollectTSDBHealth() TSDBHealth {
	return TSDBHealth{
		Enabled:  TSDBEnabled(),
		Writable: TSDBWritable(),
	}
}

// CollectFleetHealth aggregates registered server counts from SQLite, online
// status from the live ServerShared inventory (single source of truth for
// online/offline state), and paired agent devices from the devices table.
func CollectFleetHealth(db *gorm.DB) FleetHealth {
	var out FleetHealth
	if db != nil {
		if db.Migrator().HasTable(&model.Server{}) {
			_ = db.Model(&model.Server{}).Count(&out.TotalServers).Error
		}
		if db.Migrator().HasTable(&model.Device{}) {
			_ = db.Model(&model.Device{}).Count(&out.PairedDevices).Error
		}
	}

	var liveTotal int64
	if ServerShared != nil {
		for _, s := range ServerShared.GetList() {
			if s == nil {
				continue
			}
			liveTotal++
			if s.IsOnline() {
				out.OnlineServers++
			}
		}
	}
	if out.TotalServers < liveTotal {
		out.TotalServers = liveTotal
	}
	if out.TotalServers < out.OnlineServers {
		out.TotalServers = out.OnlineServers
	}
	out.OfflineServers = out.TotalServers - out.OnlineServers
	return out
}
