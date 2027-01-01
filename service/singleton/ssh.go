package singleton

import (
	"fmt"
	"log"
	"net/netip"
	"strings"
	"sync"
	"time"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/pkg/geoip"
	"gorm.io/gorm"
)

var (
	SSHRegions = geoip.NewRegionDBs()
	regionMu   sync.RWMutex
	regionDir  string
)

// InitRegions stores the ip2region directory, loads any existing valid databases
// synchronously, and registers an optional callback invoked when a database finishes downloading.
func InitRegions(dir string, onReady func()) {
	regionMu.Lock()
	regionDir = dir
	regionMu.Unlock()
	for _, d := range SSHRegions {
		if onReady != nil {
			d.AddOnReady(onReady)
		}
		d.LoadExisting(dir)
	}
}

// LookupRegion queries the ip2region database for addr.
// When the database for addr's IP family is not ready yet, it triggers a non-blocking download.
func LookupRegion(addr netip.Addr) (string, bool) {
	if !addr.IsValid() {
		return "", false
	}
	addr = addr.Unmap()
	d := SSHRegions[0]
	if !addr.Is4() {
		d = SSHRegions[1]
	}
	if region, ready := d.Lookup(addr); ready {
		return region, true
	}
	regionMu.RLock()
	dir := regionDir
	regionMu.RUnlock()
	if dir != "" {
		d.Ensure(dir)
	}
	return "", false
}

func locationKey(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	for _, suffix := range []string{"特别行政区", "壮族自治区", "回族自治区", "维吾尔自治区", "自治区", "省", "市"} {
		if strings.HasSuffix(s, suffix) && len(s) > len(suffix) {
			return strings.TrimSuffix(s, suffix)
		}
	}
	return s
}

func sshStatus(locations, region string) string {
	if region == "" || region == "未知" {
		return "unknown"
	}
	if locations == "" {
		return "unconfigured"
	}
	for _, place := range strings.Split(locations, "\n") {
		for _, part := range strings.Split(region, " / ") {
			if locationKey(place) == locationKey(part) {
				return "usual"
			}
		}
	}
	return "away"
}

var sshCGNATPrefix = netip.MustParsePrefix("100.64.0.0/10")

func isPublicSSHAddr(ip netip.Addr) bool {
	return ip.IsGlobalUnicast() && !ip.IsPrivate() && !sshCGNATPrefix.Contains(ip)
}

// ensureSSHIndexes 在 StartSSHAnalysis 启动时（AutoMigrate 之后、HTTP 服务启动之前）
// 为轮询队列补齐 (status, retry_at, id) 与 (delivery, retry_at, id) 复合索引。
// 单列索引只过滤 status/delivery，geoip 未就绪或通知重试积压时会有大量 retry_at
// 在未来的行被反复读出并排序，触发 SLOW SQL；复合索引在索引内直接裁剪 retry_at，
// 只访问到期行。不在 5s 轮询函数内执行 DDL，保持热路径纯查询/批量更新。
func ensureSSHIndexes(db *gorm.DB) error {
	if db == nil {
		return nil
	}
	if !db.Migrator().HasTable(&model.SSHLogin{}) {
		return nil
	}
	for _, stmt := range []string{
		"CREATE INDEX IF NOT EXISTS idx_ssh_logins_status_retry ON ssh_logins(status, retry_at, id)",
		"CREATE INDEX IF NOT EXISTS idx_ssh_logins_delivery_retry ON ssh_logins(delivery, retry_at, id)",
	} {
		sqlStmt := stmt
		if err := withSQLiteWriteBusyRetry(func() error { return db.Exec(sqlStmt).Error }); err != nil {
			return err
		}
	}
	return nil
}

func analyzeSSH(db *gorm.DB, lookup func(netip.Addr) (string, bool)) error {
	if db == nil {
		return nil
	}
	var rows []model.SSHLogin
	now := time.Now().Unix()
	if err := db.Where("status=? AND retry_at<=?", "pending", now).Order("id").Limit(200).Find(&rows).Error; err != nil {
		return err
	}
	if len(rows) == 0 {
		return nil
	}

	ips := make([]netip.Addr, len(rows))
	serverSet := make(map[uint64]struct{})
	for i, r := range rows {
		ip, err := netip.ParseAddr(r.IP)
		if err != nil {
			return err
		}
		ips[i] = ip
		if isPublicSSHAddr(ip) {
			serverSet[r.ServerID] = struct{}{}
		}
	}

	// 批量预取 SSHSetting（主键 IN 查询 + Find），替代逐行 LIMIT 1 的 N+1 查询；
	// 未配置的 server_id 不在 map 中，取零值 cfg，与原逻辑完全一致。
	settings := make(map[uint64]model.SSHSetting, len(serverSet))
	if len(serverSet) > 0 {
		serverIDs := make([]uint64, 0, len(serverSet))
		for id := range serverSet {
			serverIDs = append(serverIDs, id)
		}
		var cfgs []model.SSHSetting
		if err := db.Where("server_id IN ?", serverIDs).Find(&cfgs).Error; err != nil {
			return err
		}
		for _, cfg := range cfgs {
			settings[cfg.ServerID] = cfg
		}
	}

	type analysisKey struct {
		status, region, delivery string
		retryAt                  int64
	}
	groups := make(map[analysisKey][]uint64)
	var order []analysisKey
	for i, r := range rows {
		key := analysisKey{status: r.Status, region: r.Region, delivery: r.Delivery}
		if !isPublicSSHAddr(ips[i]) {
			key.status = "local"
		} else if region, ready := lookup(ips[i]); ready {
			cfg := settings[r.ServerID]
			key.region = region
			key.status = sshStatus(cfg.Locations, region)
			if key.status == "away" && cfg.Enabled && cfg.GroupID > 0 && r.At >= cfg.NotifySince {
				key.delivery = "queued"
			}
		} else {
			key.retryAt = now + 15
		}
		if _, seen := groups[key]; !seen {
			order = append(order, key)
		}
		groups[key] = append(groups[key], r.ID)
	}

	// 相同目标字段的行合并为一条 UPDATE ... WHERE id IN (...)，整批只开一个写事务，
	// 把原来每轮最多 200 次独立写事务降为 1 次提交，显著缩短 SQLite 写锁占用。
	// 仅对瞬时 BUSY/LOCKED 重试整个事务（幂等），非 BUSY 错误立即回滚返回。
	return withSQLiteWriteBusyRetry(func() error {
		return db.Transaction(func(tx *gorm.DB) error {
			for _, key := range order {
				if err := tx.Model(&model.SSHLogin{}).
					Where("id IN ? AND status = ?", groups[key], "pending").
					Updates(map[string]any{
						"status":   key.status,
						"region":   key.region,
						"delivery": key.delivery,
						"retry_at": key.retryAt,
					}).Error; err != nil {
					return err
				}
			}
			return nil
		})
	})
}

// A single sender retries independently of location lookups and WebSocket heartbeats.
func deliverSSH(db *gorm.DB, send func(uint64, string, string, ...*model.Server) bool) error {
	if db == nil {
		return nil
	}
	var rows []model.SSHLogin
	now := time.Now().Unix()
	if err := db.Where("delivery IN ? AND retry_at<=?", []string{"queued", "retry"}, now).Order("id").Limit(50).Find(&rows).Error; err != nil {
		return err
	}
	if len(rows) == 0 {
		return nil
	}

	serverIDs := make([]uint64, 0, len(rows))
	seenServer := make(map[uint64]bool, len(rows))
	for _, r := range rows {
		if !seenServer[r.ServerID] {
			seenServer[r.ServerID] = true
			serverIDs = append(serverIDs, r.ServerID)
		}
	}
	var cfgs []model.SSHSetting
	if err := db.Where("server_id IN ?", serverIDs).Find(&cfgs).Error; err != nil {
		return err
	}
	settings := make(map[uint64]model.SSHSetting, len(cfgs))
	for _, cfg := range cfgs {
		settings[cfg.ServerID] = cfg
	}

	needServers := make(map[uint64]bool)
	for _, r := range rows {
		cfg := settings[r.ServerID]
		if cfg.Enabled && cfg.GroupID > 0 && r.At >= cfg.NotifySince &&
			now-r.At <= 86400 && sshStatus(cfg.Locations, r.Region) == "away" {
			needServers[r.ServerID] = true
		}
	}
	servers := make(map[uint64]*model.Server, len(needServers))
	if len(needServers) > 0 {
		ids := make([]uint64, 0, len(needServers))
		for id := range needServers {
			ids = append(ids, id)
		}
		var srvs []*model.Server
		if err := db.Where("id IN ?", ids).Find(&srvs).Error; err != nil {
			return err
		}
		for _, s := range srvs {
			if s != nil {
				servers[s.ID] = s
			}
		}
	}

	loc := Loc
	if loc == nil {
		loc = time.Local
	}
	type deliveryKey struct {
		delivery string
		retryAt  int64
	}
	updates := make(map[deliveryKey][]uint64)
	var order []deliveryKey

	// 通知发送可能走外部网络，放在数据库事务之外执行，绝不占着 SQLite 写锁等网络。
	for _, r := range rows {
		cfg := settings[r.ServerID]
		key := deliveryKey{delivery: "cancelled", retryAt: r.RetryAt}
		if cfg.Enabled && cfg.GroupID > 0 && r.At >= cfg.NotifySince && sshStatus(cfg.Locations, r.Region) == "away" {
			switch {
			case now-r.At > 86400:
				key.delivery = "expired"
			default:
				server := servers[r.ServerID]
				if server == nil {
					// 服务器已删除：跳过发送并标记 cancelled，避免 First 触发
					// ErrRecordNotFound 日志并中断整批后续服务器的通知。
					break
				}
				stamp := time.Unix(r.At, 0).In(loc).Format("2006-01-02 15:04:05 MST")
				message := fmt.Sprintf("SSH 异地登录 · %s (#%d)\n时间 %s\n用户 %s · %s\n来源 %s · %s", server.Name, r.ServerID, stamp, r.User, r.Method, r.IP, r.Region)
				if send(cfg.GroupID, message, fmt.Sprintf("ssh-login-%d", r.ID), server) {
					key.delivery = "sent"
				} else {
					key.delivery = "retry"
					key.retryAt = now + 300
				}
			}
		}
		if _, seen := updates[key]; !seen {
			order = append(order, key)
		}
		updates[key] = append(updates[key], r.ID)
	}

	return withSQLiteWriteBusyRetry(func() error {
		return db.Transaction(func(tx *gorm.DB) error {
			for _, key := range order {
				if err := tx.Model(&model.SSHLogin{}).
					Where("id IN ?", updates[key]).
					Updates(map[string]any{
						"delivery": key.delivery,
						"retry_at": key.retryAt,
					}).Error; err != nil {
					return err
				}
			}
			return nil
		})
	})
}

// One round trip and three covering index probes per idle tick. Queued work
// must still drain when a setting has been disabled or removed.
const sshPollSQL = `SELECT
	EXISTS(SELECT 1 FROM ssh_settings WHERE enabled = 1),
	EXISTS(SELECT 1 FROM ssh_logins WHERE status = 'pending' AND retry_at <= ?),
	EXISTS(SELECT 1 FROM ssh_logins WHERE delivery IN ('queued', 'retry') AND retry_at <= ?)`

type sshWork struct {
	enabled, pending, delivery bool
}

func pollSSH(db *gorm.DB, now int64) (sshWork, error) {
	var work sshWork
	err := db.Raw(sshPollSQL, now, now).Row().Scan(&work.enabled, &work.pending, &work.delivery)
	return work, err
}

func StartSSHAnalysis(dir string) {
	if err := ensureSSHIndexes(DB); err != nil {
		log.Printf("SSH 索引初始化失败: %v", err)
	}
	// Coalesce wakeups while a slow notification is in flight.
	deliver := make(chan struct{}, 1)
	go func() {
		for range deliver {
			if err := deliverSSH(DB, NotificationShared.SendNotification); err != nil {
				log.Printf("SSH 通知失败: %v", err)
			}
		}
	}()
	go func() {
		for ; ; time.Sleep(5 * time.Second) {
			work, err := pollSSH(DB, time.Now().Unix())
			if err != nil {
				log.Printf("SSH 轮询失败: %v", err)
				continue
			}
			if work.delivery {
				select {
				case deliver <- struct{}{}:
				default:
				}
			}
			if work.enabled {
				for _, d := range SSHRegions {
					d.Ensure(dir)
				}
			}
			if !work.pending {
				continue
			}
			if err := analyzeSSH(DB, func(addr netip.Addr) (string, bool) {
				if addr.Is4() {
					return SSHRegions[0].Lookup(addr)
				}
				return SSHRegions[1].Lookup(addr)
			}); err != nil {
				log.Printf("SSH 分析失败: %v", err)
			}
		}
	}()
}
