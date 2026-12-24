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

func analyzeSSH(db *gorm.DB, lookup func(netip.Addr) (string, bool)) error {
	var rows []model.SSHLogin
	now := time.Now().Unix()
	if err := db.Where("status=? AND retry_at<=?", "pending", now).Order("id").Limit(200).Find(&rows).Error; err != nil {
		return err
	}
	for _, r := range rows {
		ip, err := netip.ParseAddr(r.IP)
		if err != nil {
			return err
		}
		r.RetryAt = 0
		if !ip.IsGlobalUnicast() || ip.IsPrivate() || netip.MustParsePrefix("100.64.0.0/10").Contains(ip) {
			r.Status = "local"
		} else if region, ready := lookup(ip); ready {
			var cfg model.SSHSetting
			if err := db.Where("server_id=?", r.ServerID).Limit(1).Find(&cfg).Error; err != nil {
				return err
			}
			r.Region = region
			r.Status = sshStatus(cfg.Locations, region)
			if r.Status == "away" && cfg.Enabled && cfg.GroupID > 0 && r.At >= cfg.NotifySince {
				r.Delivery = "queued"
			}
		} else {
			r.RetryAt = now + 15
		}
		if err := db.Model(&r).Where("status=?", "pending").Select("status", "region", "delivery", "retry_at").Updates(&r).Error; err != nil {
			return err
		}
	}
	return nil
}

// A single sender retries independently of location lookups and WebSocket heartbeats.
func deliverSSH(db *gorm.DB, send func(uint64, string, string, ...*model.Server) bool) error {
	var rows []model.SSHLogin
	now := time.Now().Unix()
	if err := db.Where("delivery IN ? AND retry_at<=?", []string{"queued", "retry"}, now).Order("id").Limit(50).Find(&rows).Error; err != nil {
		return err
	}
	for _, r := range rows {
		var cfg model.SSHSetting
		if err := db.Where("server_id=?", r.ServerID).Limit(1).Find(&cfg).Error; err != nil {
			return err
		}
		r.Delivery = "cancelled"
		if cfg.Enabled && cfg.GroupID > 0 && r.At >= cfg.NotifySince && sshStatus(cfg.Locations, r.Region) == "away" {
			var server model.Server
			if err := db.First(&server, r.ServerID).Error; err != nil {
				return err
			}
			stamp := time.Unix(r.At, 0).In(Loc).Format("2006-01-02 15:04:05 MST")
			message := fmt.Sprintf("SSH 异地登录 · %s (#%d)\n时间 %s\n用户 %s · %s\n来源 %s · %s", server.Name, r.ServerID, stamp, r.User, r.Method, r.IP, r.Region)
			switch {
			case now-r.At > 86400:
				r.Delivery = "expired"
			case send(cfg.GroupID, message, fmt.Sprintf("ssh-login-%d", r.ID), &server):
				r.Delivery = "sent"
			default:
				r.Delivery = "retry"
				r.RetryAt = time.Now().Unix() + 300
			}
		}
		if err := db.Model(&r).Select("delivery", "retry_at").Updates(&r).Error; err != nil {
			return err
		}
	}
	return nil
}

func StartSSHAnalysis(dir string) {
	go func() {
		for {
			var enabled int64
			if err := DB.Model(&model.SSHSetting{}).Where("enabled=?", true).Count(&enabled).Error; err != nil {
				log.Printf("SSH 设置读取失败: %v", err)
			} else if enabled > 0 {
				for _, d := range SSHRegions {
					d.Ensure(dir)
				}
			}
			if err := analyzeSSH(DB, func(addr netip.Addr) (string, bool) {
				if addr.Is4() {
					return SSHRegions[0].Lookup(addr)
				}
				return SSHRegions[1].Lookup(addr)
			}); err != nil {
				log.Printf("SSH 分析失败: %v", err)
			}
			time.Sleep(5 * time.Second)
		}
	}()
	go func() {
		for {
			if err := deliverSSH(DB, NotificationShared.SendNotification); err != nil {
				log.Printf("SSH 通知失败: %v", err)
			}
			time.Sleep(5 * time.Second)
		}
	}()
}
