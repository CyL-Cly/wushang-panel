package singleton

import (
	"math"
	"os"
	"runtime"
	"runtime/debug"
	"strings"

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

// SQLiteHealth reports read-only SQLite page/WAL metrics and file sizes. It
// intentionally never exposes database file paths.
type SQLiteHealth struct {
	JournalMode   string `json:"journal_mode"`
	PageCount     int64  `json:"page_count"`
	FreelistCount int64  `json:"freelist_count"`
	DBBytes       int64  `json:"db_bytes"`
	WALBytes      int64  `json:"wal_bytes"`
	SHMBytes      int64  `json:"shm_bytes"`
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

// CollectSQLiteHealth queries read-only PRAGMAs and stats sqlite.db, -wal, and
// -shm sizes. Filesystem paths obtained from PRAGMA database_list are only used
// locally for os.Stat and never returned. db may be nil (returns zero values).
func CollectSQLiteHealth(db *gorm.DB) SQLiteHealth {
	var out SQLiteHealth
	if db == nil {
		return out
	}

	_ = db.Raw("PRAGMA journal_mode").Row().Scan(&out.JournalMode)
	out.JournalMode = strings.ToLower(strings.TrimSpace(out.JournalMode))
	_ = db.Raw("PRAGMA page_count").Row().Scan(&out.PageCount)
	_ = db.Raw("PRAGMA freelist_count").Row().Scan(&out.FreelistCount)

	var pageSize int64
	_ = db.Raw("PRAGMA page_size").Row().Scan(&pageSize)
	dbFile := mainSQLiteFilePath(db)
	out.DBBytes = fileSizeOr(dbFile, out.PageCount*pageSize)
	if dbFile != "" {
		out.WALBytes = fileSizeOr(dbFile+"-wal", 0)
		out.SHMBytes = fileSizeOr(dbFile+"-shm", 0)
	}
	if out.PageCount < 0 {
		out.PageCount = 0
	}
	if out.FreelistCount < 0 {
		out.FreelistCount = 0
	}
	return out
}

func mainSQLiteFilePath(db *gorm.DB) string {
	rows, err := db.Raw("PRAGMA database_list").Rows()
	if err != nil {
		return ""
	}
	defer rows.Close()
	for rows.Next() {
		var seq int
		var name, file string
		if rows.Scan(&seq, &name, &file) == nil && name == "main" {
			return file
		}
	}
	return ""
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
