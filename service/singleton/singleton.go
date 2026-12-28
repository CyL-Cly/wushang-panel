package singleton

import (
	_ "embed"
	"fmt"
	"iter"
	"log"
	"maps"
	"slices"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/patrickmn/go-cache"
	"gorm.io/gorm"
	"sigs.k8s.io/yaml"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/pkg/utils"
)

var Version = "2.0.10"

// BuildFlavor identifies this as the wushang second-party build. It is
// surfaced through the settings API so the admin UI can label itself honestly
// instead of presenting as an official Nezha release.
const BuildFlavor = "wushang-panel"

var (
	Cache             *cache.Cache
	DB                *gorm.DB
	Loc               *time.Location
	FrontendTemplates []model.FrontendTemplate
	DashboardBootTime = uint64(time.Now().Unix())

	ServerShared          *ServerClass
	ServiceSentinelShared *ServiceSentinel
	DDNSShared            *DDNSClass
	NotificationShared    *NotificationClass
	CronShared            *CronClass
)

//go:embed frontend-templates.yaml
var frontendTemplatesYAML []byte

func InitTimezoneAndCache() error {
	var err error
	Loc, err = time.LoadLocation(Conf.Location)
	if err != nil {
		return err
	}

	Cache = cache.New(5*time.Minute, 10*time.Minute)
	return nil
}

// LoadSingleton 加载子服务并执行
func LoadSingleton(bus chan<- *model.Service) (err error) {
	initI18n() // 加载本地化服务
	initUser() // 加载用户ID绑定表
	DDNSShared = NewDDNSClass()
	NotificationShared = NewNotificationClass()
	ServerShared = NewServerClass()
	CronShared = NewCronClass()
	OnlineHistoryShared = NewOnlineHistoryRecorder()
	// 最后初始化 ServiceSentinel
	ServiceSentinelShared, err = NewServiceSentinel(bus)
	return
}

// InitFrontendTemplates 从内置文件中加载FrontendTemplates
func InitFrontendTemplates() error {
	err := yaml.Unmarshal(frontendTemplatesYAML, &FrontendTemplates)
	if err != nil {
		return err
	}
	return nil
}

// InitDBFromPath 从给出的文件路径中加载数据库
func InitDBFromPath(path string) error {
	var err error
	DB, err = gorm.Open(openSQLiteDialector(path), &gorm.Config{
		CreateBatchSize: 200,
	})
	if err != nil {
		return err
	}
	if Conf.Debug {
		DB = DB.Debug()
	}
	if DB.Migrator().HasTable("servers") && !DB.Migrator().HasTable(&model.Device{}) {
		return fmt.Errorf("legacy database: migrate to a separate v2 directory first")
	}
	if err := applySQLitePostOpenPragmas(DB, path); err != nil {
		return err
	}
	err = DB.AutoMigrate(model.Device{}, model.Pairing{}, model.Operation{}, model.Server{}, model.User{}, model.ServerGroup{}, model.NotificationGroup{},
		model.Notification{}, model.AlertRule{}, model.AlertEvent{}, model.Service{}, model.NotificationGroupNotification{},
		model.Transfer{}, model.ServerGroupServer{},
		model.DDNSProfile{}, model.NotificationGroupNotification{},
		model.WAF{}, model.Oauth2Bind{}, model.JWTSession{},
		model.OnlineSession{}, model.AccessIP{}, model.AccessSetting{}, model.SSHSetting{}, model.SSHLogin{},
		model.OpenWrtClientProfile{}, model.OpenWrtSession{}, model.OpenWrtGap{}, model.OpenWrtState{}, model.OpenWrtWakeTarget{},
		model.AppStoreApp{}, model.OpenWrtClientAlias{})
	if err != nil {
		return err
	}
	if err := DB.Unscoped().Delete(&model.Oauth2Bind{}, "open_id IS NULL OR TRIM(open_id) = ''").Error; err != nil {
		return fmt.Errorf("remove invalid empty OAuth2 bindings: %w", err)
	}
	if err := SeedDefaultAppStoreApps(DB); err != nil {
		return err
	}

	return nil
}

// RecordTransferHourlyUsage 对流量记录进行打点
func RecordTransferHourlyUsage(servers ...*model.Server) {
	now := time.Now()
	// At the hour boundary the delta belongs to the preceding hour.
	bucket := now
	if len(servers) == 0 && now.Minute() == 0 {
		bucket = now.Add(-time.Minute)
	}
	nowTrimSeconds := time.Date(bucket.Year(), bucket.Month(), bucket.Day(), bucket.Hour(), 0, 0, 0, bucket.Location())

	var txs []model.Transfer
	var slist iter.Seq[*model.Server]
	if len(servers) > 0 {
		slist = slices.Values(servers)
	} else {
		slist = utils.Seq2To1(ServerShared.Range)
	}

	for server := range slist {
		_, _, deltaIn, deltaOut := server.TransferDeltaAndAdvance()
		tx := model.Transfer{
			ServerID: server.ID,
			In:       deltaIn,
			Out:      deltaOut,
		}
		if tx.In == 0 && tx.Out == 0 {
			continue
		}
		tx.CreatedAt = nowTrimSeconds
		txs = append(txs, tx)
	}

	if len(txs) == 0 {
		return
	}
	log.Printf("NEZHA>> Saved traffic metrics to database. Affected %d row(s), Error: %v", len(txs), DB.Create(txs).Error)
	trafficCache.Lock()
	trafficCache.at = time.Time{}
	trafficCache.Unlock()
}

func PersistTransfer(transfer model.Transfer) error {
	if transfer.In == 0 && transfer.Out == 0 {
		return nil
	}
	err := DB.Create(&transfer).Error
	trafficCache.Lock()
	trafficCache.at = time.Time{}
	trafficCache.Unlock()
	return err
}

// CleanMonitorHistory 清理流量记录（TSDB 有自己的保留策略）
func CleanMonitorHistory() {
	now := time.Now()
	cleanHistorySince(time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, now.Location()))
}

// Always keep the current calendar month for the overview, even without cycle rules.
func cleanHistorySince(monthStart time.Time) {
	if DB.Migrator().HasTable(&model.Operation{}) {
		DB.Where("created_at < ?", time.Now().AddDate(0, 0, -90)).Delete(&model.Operation{})
	}
	if DB.Migrator().HasTable(&model.Pairing{}) {
		DB.Where("expires_at <= ?", time.Now()).Delete(&model.Pairing{})
	}
	// 清理已被删除的服务器的流量记录
	DB.Unscoped().Delete(&model.Transfer{}, "server_id NOT IN (SELECT `id` FROM servers)")
	// Merge every rule covering a server before deleting anything. A shorter
	// server-specific cycle must not discard samples still needed by a longer
	// global cycle, and each global rule has its own exclusion set.
	var serverIDs []uint64
	if err := DB.Model(&model.Server{}).Pluck("id", &serverIDs).Error; err != nil {
		log.Printf("NEZHA>> Failed to load servers while cleaning transfer history: %v", err)
		return
	}
	serverKeep := make(map[uint64]time.Time)
	keepBefore := func(id uint64, boundary time.Time) {
		if current, ok := serverKeep[id]; !ok || current.After(boundary) {
			serverKeep[id] = boundary
		}
	}
	for _, id := range serverIDs {
		keepBefore(id, monthStart.UTC())
	}
	var alerts []model.AlertRule
	if err := DB.Find(&alerts).Error; err != nil {
		log.Printf("NEZHA>> Failed to load alert rules while cleaning transfer history: %v", err)
		return
	}
	for _, alert := range alerts {
		for _, rule := range alert.Rules {
			if !rule.HasSafeCycleConfiguration() {
				continue
			}
			boundary := rule.GetTransferDurationStart().UTC()
			switch rule.Cover {
			case model.RuleCoverAll:
				for _, id := range serverIDs {
					if !rule.Ignore[id] {
						keepBefore(id, boundary)
					}
				}
			case model.RuleCoverIgnoreAll:
				for id, included := range rule.Ignore {
					if included {
						keepBefore(id, boundary)
					}
				}
			}
		}
	}
	for _, id := range serverIDs {
		if boundary, ok := serverKeep[id]; ok {
			DB.Unscoped().Delete(&model.Transfer{}, "server_id = ? AND datetime(`created_at`) < datetime(?)", id, boundary)
		} else {
			DB.Unscoped().Delete(&model.Transfer{}, "server_id = ?", id)
		}
	}
}

// PerformMaintenance 执行系统维护（SQLite VACUUM 和 TSDB 维护）
func PerformMaintenance() {
	log.Println("NEZHA>> Starting system maintenance...")

	// 1. SQLite 维护
	if DB != nil {
		log.Println("NEZHA>> SQLite: Starting VACUUM...")
		if err := DB.Exec("VACUUM").Error; err != nil {
			log.Printf("NEZHA>> SQLite: VACUUM failed: %v", err)
		} else {
			log.Println("NEZHA>> SQLite: VACUUM completed")
		}
	}

	// 2. TSDB 维护
	if TSDBEnabled() {
		TSDBShared.Maintenance()
	}

	log.Println("NEZHA>> System maintenance completed")
}

// IPDesensitize 根据设置选择是否对IP进行打码处理 返回处理后的IP(关闭打码则返回原IP)
func IPDesensitize(ip string) string {
	if Conf.EnablePlainIPInNotification {
		return ip
	}
	return utils.IPDesensitize(ip)
}

type class[K comparable, V model.CommonInterface] struct {
	list   map[K]V
	listMu sync.RWMutex

	sortedList   []V
	sortedListMu sync.RWMutex
}

func (c *class[K, V]) Get(id K) (s V, ok bool) {
	c.listMu.RLock()
	defer c.listMu.RUnlock()

	s, ok = c.list[id]
	return
}

func (c *class[K, V]) GetList() map[K]V {
	c.listMu.RLock()
	defer c.listMu.RUnlock()

	return maps.Clone(c.list)
}

func (c *class[K, V]) GetSortedList() []V {
	c.sortedListMu.RLock()
	defer c.sortedListMu.RUnlock()

	return slices.Clone(c.sortedList)
}

func (c *class[K, V]) Range(fn func(k K, v V) bool) {
	c.listMu.RLock()
	defer c.listMu.RUnlock()

	for k, v := range c.list {
		if !fn(k, v) {
			break
		}
	}
}

func (c *class[K, V]) CheckPermission(ctx *gin.Context, idList iter.Seq[K]) bool {
	c.listMu.RLock()
	defer c.listMu.RUnlock()

	for id := range idList {
		if s, ok := c.list[id]; ok {
			if !s.HasPermission(ctx) {
				return false
			}
		}
	}
	return true
}
