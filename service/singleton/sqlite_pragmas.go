package singleton

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"sync"
	"time"

	sqlite3 "github.com/mattn/go-sqlite3"
	"gorm.io/gorm"
)

const (
	sqliteWALDriverName = "sqlite3_wushang_wal"

	sqliteBusyTimeoutMS      = 10000
	sqliteJournalSizeLimit   = 67108864 // 64 MiB
	sqliteCacheSizeKiB       = -16384   // 16 MiB per connection page cache
	sqliteCheckpointMinBytes = 2 << 20
	sqliteCheckpointTimeout  = 2 * time.Second

	// Bounded pool: WAL readers run concurrently without blocking each other, while
	// _txlock=immediate serializes writers with busy_timeout backoff. Capping open
	// connections avoids connection storms and bounds C-level page cache memory.
	sqliteMaxOpenConns = 8
	sqliteMaxIdleConns = 4

	sqliteConnectPragmas = "PRAGMA busy_timeout = 10000; PRAGMA synchronous = NORMAL; " +
		"PRAGMA cache_size = -16384; PRAGMA journal_size_limit = 67108864; PRAGMA foreign_keys = OFF;"
)

var registerSQLiteWALDriverOnce sync.Once

func registerSQLiteWALDriver() {
	registerSQLiteWALDriverOnce.Do(func() {
		sql.Register(sqliteWALDriverName, &sqlite3.SQLiteDriver{
			ConnectHook: func(conn *sqlite3.SQLiteConn) error {
				_, err := conn.Exec(sqliteConnectPragmas, nil)
				return err
			},
		})
	})
}

func isSQLiteMemoryDSN(path string) bool {
	trimmed := strings.TrimSpace(path)
	if trimmed == ":memory:" {
		return true
	}
	lower := strings.ToLower(trimmed)
	return strings.Contains(lower, "mode=memory") && !strings.Contains(lower, "cache=shared")
}

func buildSQLiteWALDSN(path string) string {
	base := path
	rawQuery := ""
	if idx := strings.IndexRune(path, '?'); idx >= 0 {
		base = path[:idx]
		rawQuery = path[idx+1:]
	}

	params, err := url.ParseQuery(rawQuery)
	if err != nil {
		params = url.Values{}
	}

	// Remove go-sqlite3 short aliases first: its Open() prefers aliases like _timeout
	// and _journal over the canonical _busy_timeout and _journal_mode keys.
	for _, alias := range []string{"_journal", "_sync", "_timeout", "_fk", "_locking", "_locking_mode"} {
		params.Del(alias)
	}
	params.Set("_journal_mode", "WAL")
	params.Set("_synchronous", "NORMAL")
	params.Set("_busy_timeout", fmt.Sprint(sqliteBusyTimeoutMS))
	params.Set("_foreign_keys", "off")
	// BEGIN IMMEDIATE acquires the write lock at transaction start, before any read
	// snapshot is taken. Deferred read-to-write upgrades can fail immediately with
	// SQLITE_BUSY_SNAPSHOT without invoking busy_timeout; immediate avoids that.
	params.Set("_txlock", "immediate")
	params.Set("_cache_size", fmt.Sprint(sqliteCacheSizeKiB))

	return base + "?" + params.Encode()
}

func configureSQLitePool(sqlDB *sql.DB, path string) {
	if sqlDB == nil {
		return
	}
	maxOpen := sqliteMaxOpenConns
	if isSQLiteMemoryDSN(path) {
		// Plain ":memory:" databases are per-connection; keep one connection so
		// pooled queries never land on an uninitialized schema.
		maxOpen = 1
	}
	maxIdle := sqliteMaxIdleConns
	if maxOpen < maxIdle {
		maxIdle = maxOpen
	}
	sqlDB.SetMaxOpenConns(maxOpen)
	sqlDB.SetMaxIdleConns(maxIdle)
	sqlDB.SetConnMaxLifetime(0)
}

func applySQLitePostOpenPragmas(db *gorm.DB, path string) error {
	if db == nil {
		return errors.New("sqlite pragmas: nil db")
	}
	sqlDB, err := db.DB()
	if err != nil {
		return fmt.Errorf("sqlite pragmas: get sql.DB: %w", err)
	}
	configureSQLitePool(sqlDB, path)

	for _, stmt := range []string{
		fmt.Sprintf("PRAGMA busy_timeout = %d", sqliteBusyTimeoutMS),
		"PRAGMA synchronous = NORMAL",
		"PRAGMA foreign_keys = OFF",
		fmt.Sprintf("PRAGMA cache_size = %d", sqliteCacheSizeKiB),
		fmt.Sprintf("PRAGMA journal_size_limit = %d", sqliteJournalSizeLimit),
	} {
		if err := db.Exec(stmt).Error; err != nil {
			return fmt.Errorf("sqlite pragmas: %s: %w", stmt, err)
		}
	}

	var journalMode string
	if err := db.Raw("PRAGMA journal_mode = WAL").Row().Scan(&journalMode); err != nil {
		return fmt.Errorf("sqlite pragmas: enable WAL: %w", err)
	}
	if !isSQLiteMemoryDSN(path) && !strings.EqualFold(journalMode, "wal") {
		return fmt.Errorf("sqlite pragmas: expected wal journal_mode, got %q", journalMode)
	}
	return nil
}

// CheckpointSQLiteIfNeeded is the periodic maintenance path. Check the live
// file, not the cached snapshot. PASSIVE copies frames without waiting for
// readers or writers and leaves the allocated WAL available for reuse.
func CheckpointSQLiteIfNeeded(ctx context.Context, db *gorm.DB) error {
	if db == nil {
		return nil
	}
	pool, err := db.DB()
	if err != nil {
		return err
	}
	m := monitorForSQLite(pool)
	if !m.checkpoint.TryLock() {
		return nil
	}
	defer m.checkpoint.Unlock()

	ctx, cancel := context.WithTimeout(ctx, sqliteCheckpointTimeout)
	defer cancel()
	conn, err := pool.Conn(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	path, err := mainSQLiteFilePath(ctx, conn)
	if err != nil {
		return err
	}
	if path == "" || fileSizeOr(path+"-wal", 0) < sqliteCheckpointMinBytes {
		return nil
	}
	return m.recordCheckpoint(conn.QueryRowContext(ctx, "PRAGMA main.wal_checkpoint(PASSIVE)"))
}

func (m *sqliteMonitor) recordCheckpoint(row *sql.Row) error {
	var result SQLiteCheckpointHealth
	if err := row.Scan(&result.Busy, &result.LogPages, &result.CheckpointedPages); err != nil {
		return err
	}
	result.AtUnix = time.Now().Unix()
	m.mu.Lock()
	m.health.LastCheckpoint = result
	m.sampledAt = time.Time{} // DB and WAL sizes may have changed, including after TRUNCATE.
	m.mu.Unlock()
	return nil
}

// CheckpointSQLite runs PRAGMA wal_checkpoint with the given mode.
// Empty mode defaults to PASSIVE, which checkpoints frames without waiting on
// concurrent readers. TRUNCATE is suitable on graceful shutdown when writers
// have stopped; neither mode blocks readers from reading the database.
func CheckpointSQLite(db *gorm.DB, mode string) error {
	if db == nil {
		return errors.New("sqlite checkpoint: nil db")
	}

	normalized := strings.ToUpper(strings.TrimSpace(mode))
	if normalized == "" {
		normalized = "PASSIVE"
	}
	switch normalized {
	case "PASSIVE", "FULL", "RESTART", "TRUNCATE":
	default:
		return fmt.Errorf("sqlite checkpoint: unsupported mode %q", mode)
	}

	pool, err := db.DB()
	if err != nil {
		return err
	}
	row := db.Raw("PRAGMA wal_checkpoint(" + normalized + ")").Row()
	if err := monitorForSQLite(pool).recordCheckpoint(row); err != nil {
		return fmt.Errorf("sqlite checkpoint %s: %w", normalized, err)
	}
	return nil
}
