package singleton

import (
	"database/sql"
	"errors"
	"fmt"
	"maps"
	"net"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/CyL-Cly/wushang-panel/model"
)

const (
	OpenWrtAliasMaxRunes = 64
	OpenWrtNoteMaxRunes  = 256
)

var (
	ErrOpenWrtAliasInvalid       = errors.New("invalid OpenWrt client alias")
	ErrOpenWrtAliasDBUnavailable = errors.New("OpenWrt alias database is not initialized")
)

// OpenWrtAliasValidationError 是字段级校验错误，可通过 errors.As 或 errors.Is(err, ErrOpenWrtAliasInvalid) 识别。
type OpenWrtAliasValidationError struct {
	Field string
	Msg   string
}

func (e *OpenWrtAliasValidationError) Error() string {
	if e.Field != "" {
		return fmt.Sprintf("%s: %s", e.Field, e.Msg)
	}
	return e.Msg
}

func (e *OpenWrtAliasValidationError) Unwrap() error { return ErrOpenWrtAliasInvalid }

func openWrtAliasInvalid(field, msg string) error {
	return &OpenWrtAliasValidationError{Field: field, Msg: msg}
}

// IsValidOpenWrtAliasCategory 判断是否为允许的分类覆盖值（空字符串表示不覆盖自动分类）。
func IsValidOpenWrtAliasCategory(category string) bool {
	switch category {
	case "", OpenWrtCategorySmartHome, OpenWrtCategorySpeaker, OpenWrtCategoryPhone,
		OpenWrtCategoryTablet, OpenWrtCategoryLaptop, OpenWrtCategoryNetwork, OpenWrtCategoryUnknown:
		return true
	default:
		return false
	}
}

func normalizeAndValidateOpenWrtAliasMAC(raw string) (string, error) {
	s := normalizeOpenWrtMac(raw)
	if s == "" {
		return "", openWrtAliasInvalid("mac", "mac is required")
	}
	if len(s) == 12 && !strings.ContainsAny(s, ":-.") {
		s = strings.Join([]string{s[0:2], s[2:4], s[4:6], s[6:8], s[8:10], s[10:12]}, ":")
	}
	mac, err := net.ParseMAC(s)
	if err != nil || len(mac) != 6 || mac[0]&1 != 0 {
		return "", openWrtAliasInvalid("mac", "must be a 6-byte unicast MAC address")
	}
	allZero := true
	for _, b := range mac {
		if b != 0 {
			allZero = false
			break
		}
	}
	if allZero {
		return "", openWrtAliasInvalid("mac", "all-zero MAC is not allowed")
	}
	return normalizeOpenWrtMac(mac.String()), nil
}

func validateOpenWrtAliasText(field, value string, maxRunes int) (string, error) {
	trimmed := strings.TrimSpace(value)
	if !utf8.ValidString(trimmed) {
		return "", openWrtAliasInvalid(field, "must be valid UTF-8")
	}
	for _, r := range trimmed {
		if unicode.IsControl(r) {
			return "", openWrtAliasInvalid(field, "must not contain control characters")
		}
	}
	if utf8.RuneCountInString(trimmed) > maxRunes {
		return "", openWrtAliasInvalid(field, fmt.Sprintf("must be at most %d characters", maxRunes))
	}
	return trimmed, nil
}

func validateOpenWrtAliasValues(alias, category, note string) (string, string, string, error) {
	cleanAlias, err := validateOpenWrtAliasText("alias", alias, OpenWrtAliasMaxRunes)
	if err != nil {
		return "", "", "", err
	}
	cleanCategory := strings.ToLower(strings.TrimSpace(category))
	if !IsValidOpenWrtAliasCategory(cleanCategory) {
		return "", "", "", openWrtAliasInvalid("category", "unsupported category")
	}
	cleanNote, err := validateOpenWrtAliasText("note", note, OpenWrtNoteMaxRunes)
	if err != nil {
		return "", "", "", err
	}
	if cleanAlias == "" && cleanCategory == "" && cleanNote == "" {
		return "", "", "", openWrtAliasInvalid("", "alias, category and note cannot all be empty; use DELETE to remove an override")
	}
	return cleanAlias, cleanCategory, cleanNote, nil
}

// --- 懒加载建表与缓存失效回调 ---

var (
	openWrtAliasMigrateMu sync.Mutex

	openWrtAliasCallbackMu  sync.Mutex
	openWrtAliasCallbackSet = make(map[any]bool)
)

// EnsureOpenWrtAliasTable 幂等地创建 open_wrt_client_aliases 表，供未修改 singleton.go 的部署懒加载使用。
// 按实际传入的 db 检查表是否存在，因此跨多个 *gorm.DB 实例（含测试中的独立库）都能安全调用。
func EnsureOpenWrtAliasTable(db *gorm.DB) error {
	if db == nil {
		return ErrOpenWrtAliasDBUnavailable
	}
	if db.Migrator().HasTable(&model.OpenWrtClientAlias{}) {
		openWrtAliasEnsureCacheCallbacks(db)
		return nil
	}
	openWrtAliasMigrateMu.Lock()
	defer openWrtAliasMigrateMu.Unlock()
	if !db.Migrator().HasTable(&model.OpenWrtClientAlias{}) {
		if err := db.AutoMigrate(&model.OpenWrtClientAlias{}); err != nil {
			return err
		}
	}
	openWrtAliasEnsureCacheCallbacks(db)
	return nil
}

func openWrtAliasEnsureCacheCallbacks(db *gorm.DB) {
	cbs := db.Callback()
	openWrtAliasCallbackMu.Lock()
	defer openWrtAliasCallbackMu.Unlock()
	if openWrtAliasCallbackSet[cbs] {
		return
	}
	openWrtAliasCallbackSet[cbs] = true
	// 回调仅失效缓存（绝不预写未提交数据），即使外层事务回滚也安全，同时覆盖测试里直接 db.Create 写入的场景。
	_ = db.Callback().Create().After("gorm:create").Register("wushang:openwrt_alias_invalidate_create", openWrtAliasCacheInvalidateCallback)
	_ = db.Callback().Update().After("gorm:update").Register("wushang:openwrt_alias_invalidate_update", openWrtAliasCacheInvalidateCallback)
	_ = db.Callback().Delete().After("gorm:delete").Register("wushang:openwrt_alias_invalidate_delete", openWrtAliasCacheInvalidateCallback)
}

func openWrtAliasCacheInvalidateCallback(tx *gorm.DB) {
	if tx == nil || tx.Statement == nil || tx.Statement.Table != (&model.OpenWrtClientAlias{}).TableName() {
		return
	}
	sqlDB, err := tx.DB()
	if err != nil || sqlDB == nil {
		return
	}
	openWrtAliasCacheLock.Lock()
	delete(openWrtAliasCache.byDB, sqlDB)
	openWrtAliasCacheLock.Unlock()
}

// --- 进程内只读缓存（写后失效 + 回源加载；SQLite 为持久层真源） ---

var (
	openWrtAliasCacheLock sync.Mutex
	openWrtAliasCache     = struct {
		byDB map[*sql.DB]map[uint64]map[string]model.OpenWrtClientAlias
	}{byDB: make(map[*sql.DB]map[uint64]map[string]model.OpenWrtClientAlias)}
)

func openWrtAliasCacheInvalidateServer(sqlDB *sql.DB, serverID uint64) {
	if sqlDB == nil {
		return
	}
	openWrtAliasCacheLock.Lock()
	if byServer := openWrtAliasCache.byDB[sqlDB]; byServer != nil {
		delete(byServer, serverID)
	}
	openWrtAliasCacheLock.Unlock()
}

func resolveOpenWrtAliasDB(db *gorm.DB) *gorm.DB {
	if db != nil {
		return db
	}
	return DB
}

func loadOpenWrtClientAliasesMap(db *gorm.DB, serverID uint64) (map[string]model.OpenWrtClientAlias, error) {
	db = resolveOpenWrtAliasDB(db)
	if db == nil {
		return nil, ErrOpenWrtAliasDBUnavailable
	}
	sqlDB, err := db.DB()
	if err != nil {
		sqlDB = nil
	}
	if sqlDB != nil {
		openWrtAliasCacheLock.Lock()
		if byServer := openWrtAliasCache.byDB[sqlDB]; byServer != nil {
			if cached, ok := byServer[serverID]; ok {
				out := maps.Clone(cached)
				openWrtAliasCacheLock.Unlock()
				return out, nil
			}
		}
		openWrtAliasCacheLock.Unlock()
	}

	// 回源时持有锁直至快照写入缓存，保证与并发失效互斥，不会把旧快照覆盖到已失效标记之后。
	openWrtAliasCacheLock.Lock()
	defer openWrtAliasCacheLock.Unlock()
	if sqlDB != nil {
		if byServer := openWrtAliasCache.byDB[sqlDB]; byServer != nil {
			if cached, ok := byServer[serverID]; ok {
				return maps.Clone(cached), nil
			}
		}
	}
	if err := EnsureOpenWrtAliasTable(db); err != nil {
		return nil, err
	}
	var rows []model.OpenWrtClientAlias
	if err := db.Where("server_id = ?", serverID).Find(&rows).Error; err != nil {
		return nil, err
	}
	m := make(map[string]model.OpenWrtClientAlias, len(rows))
	for _, row := range rows {
		m[normalizeOpenWrtMac(row.Mac)] = row
	}
	if sqlDB != nil {
		if openWrtAliasCache.byDB[sqlDB] == nil {
			openWrtAliasCache.byDB[sqlDB] = make(map[uint64]map[string]model.OpenWrtClientAlias)
		}
		openWrtAliasCache.byDB[sqlDB][serverID] = m
	}
	return maps.Clone(m), nil
}

// openWrtAliasesForView 供 profileToView 合并使用：读失败或未配置 DB 时降级为空覆盖，不影响主面板可用性。
func openWrtAliasesForView(db *gorm.DB, serverID uint64) map[string]model.OpenWrtClientAlias {
	if resolveOpenWrtAliasDB(db) == nil || serverID == 0 {
		return nil
	}
	m, err := loadOpenWrtClientAliasesMap(db, serverID)
	if err != nil {
		return nil
	}
	return m
}

func applyOpenWrtClientAliasToView(view *OpenWrtClientView, overrides map[string]model.OpenWrtClientAlias) {
	if view == nil || len(overrides) == 0 {
		return
	}
	rec, ok := overrides[normalizeOpenWrtMac(view.Mac)]
	if !ok {
		return
	}
	// Name 始终保留路由器上报的原始 DHCP 主机名，仅叠加 alias/note 并按显式选择覆盖 device_category。
	view.Alias = rec.Alias
	view.Note = rec.Note
	if rec.Category != "" {
		view.DeviceCategory = rec.Category
	}
}

func openWrtAliasWriteWithRetry(fn func() error) error {
	var err error
	for attempt := 0; attempt < openWrtTxMaxAttempts; attempt++ {
		err = fn()
		if err == nil || !isSQLiteBusyError(err) {
			return err
		}
		time.Sleep(openWrtBusyBackoff(attempt))
	}
	return err
}

// UpsertOpenWrtClientAlias 创建或更新一台客户端的别名/分类/备注，按 (server_id, mac) 唯一约束落库。
// 三个字段全空时返回 *OpenWrtAliasValidationError（清除标注请调用 DeleteOpenWrtClientAlias）。
func UpsertOpenWrtClientAlias(db *gorm.DB, serverID uint64, mac, alias, category, note string) (*model.OpenWrtClientAlias, error) {
	db = resolveOpenWrtAliasDB(db)
	if db == nil {
		return nil, ErrOpenWrtAliasDBUnavailable
	}
	if serverID == 0 {
		return nil, openWrtAliasInvalid("server_id", "server id must be positive")
	}
	normMAC, err := normalizeAndValidateOpenWrtAliasMAC(mac)
	if err != nil {
		return nil, err
	}
	cleanAlias, cleanCategory, cleanNote, err := validateOpenWrtAliasValues(alias, category, note)
	if err != nil {
		return nil, err
	}
	if err := EnsureOpenWrtAliasTable(db); err != nil {
		return nil, err
	}
	sqlDB, _ := db.DB()
	err = openWrtAliasWriteWithRetry(func() error {
		now := time.Now()
		item := model.OpenWrtClientAlias{
			ServerID: serverID, Mac: normMAC,
			Alias: cleanAlias, Category: cleanCategory, Note: cleanNote,
			CreatedAt: now, UpdatedAt: now,
		}
		return db.Clauses(clause.OnConflict{
			Columns: []clause.Column{{Name: "server_id"}, {Name: "mac"}},
			DoUpdates: clause.Assignments(map[string]any{
				"alias": cleanAlias, "category": cleanCategory, "note": cleanNote, "updated_at": now,
			}),
		}).Create(&item).Error
	})
	if err != nil {
		return nil, err
	}
	openWrtAliasCacheInvalidateServer(sqlDB, serverID)
	var saved model.OpenWrtClientAlias
	if err := db.Where("server_id = ? AND mac = ?", serverID, normMAC).Limit(1).First(&saved).Error; err != nil {
		return nil, err
	}
	return &saved, nil
}

// DeleteOpenWrtClientAlias 删除指定客户端的自定义标注；幂等，目标不存在时同样返回 nil。
func DeleteOpenWrtClientAlias(db *gorm.DB, serverID uint64, mac string) error {
	db = resolveOpenWrtAliasDB(db)
	if db == nil {
		return ErrOpenWrtAliasDBUnavailable
	}
	if serverID == 0 {
		return openWrtAliasInvalid("server_id", "server id must be positive")
	}
	normMAC, err := normalizeAndValidateOpenWrtAliasMAC(mac)
	if err != nil {
		return err
	}
	if err := EnsureOpenWrtAliasTable(db); err != nil {
		return err
	}
	sqlDB, _ := db.DB()
	if err := openWrtAliasWriteWithRetry(func() error {
		return db.Where("server_id = ? AND mac = ?", serverID, normMAC).Delete(&model.OpenWrtClientAlias{}).Error
	}); err != nil {
		return err
	}
	openWrtAliasCacheInvalidateServer(sqlDB, serverID)
	return nil
}

// ListOpenWrtClientAliases 按 MAC 排序返回指定服务器的全部自定义标注（无记录时返回非 nil 空切片）。
func ListOpenWrtClientAliases(db *gorm.DB, serverID uint64) ([]model.OpenWrtClientAlias, error) {
	db = resolveOpenWrtAliasDB(db)
	if db == nil {
		return nil, ErrOpenWrtAliasDBUnavailable
	}
	if serverID == 0 {
		return nil, openWrtAliasInvalid("server_id", "server id must be positive")
	}
	if err := EnsureOpenWrtAliasTable(db); err != nil {
		return nil, err
	}
	items := make([]model.OpenWrtClientAlias, 0)
	if err := db.Where("server_id = ?", serverID).Order("mac ASC").Find(&items).Error; err != nil {
		return nil, err
	}
	return items, nil
}

// GetOpenWrtClientAliasesMap 返回以规范化 MAC 为键的自定义标注映射副本（带进程内缓存加速）。
func GetOpenWrtClientAliasesMap(db *gorm.DB, serverID uint64) (map[string]model.OpenWrtClientAlias, error) {
	if serverID == 0 {
		return nil, openWrtAliasInvalid("server_id", "server id must be positive")
	}
	return loadOpenWrtClientAliasesMap(db, serverID)
}
