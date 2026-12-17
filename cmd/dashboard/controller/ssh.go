package controller

import (
	"errors"
	"net/netip"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/CyL-Cly/wushang-panel/model"
	pb "github.com/CyL-Cly/wushang-panel/protocol"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func (s *deviceSession) supportsSSH() bool {
	return s != nil && slices.Contains(s.hello.GetCapabilities(), "ssh-logins-v1")
}

func (s *deviceSession) syncSSH(initial bool) {
	if !s.supportsSSH() {
		return
	}
	s.sshMu.Lock()
	defer s.sshMu.Unlock()
	s.sshReady = s.sshReady || initial
	if !s.sshReady {
		return
	}
	var v model.SSHSetting
	if err := singleton.DB.Where("server_id=?", s.id).Limit(1).Find(&v).Error; err != nil {
		s.conn.Close()
		return
	}
	msg := &pb.SSHSettings{}
	if v.Enabled {
		msg.Revision = v.Revision
		msg.Since = max(v.Since, v.Scanned-10, time.Now().Unix()-86400)
	}
	s.send(&pb.Frame{Body: &pb.Frame_SshSettings{SshSettings: msg}})
}

func persistSSH(db *gorm.DB, id uint64, r *pb.SSHReport) error {
	invalid := errors.New("invalid SSH report")
	now := time.Now().Unix()
	if r == nil || r.Revision == "" || len(r.Revision) > 64 || len(r.Warning) > 512 || len(r.Rows) > 500 || r.Scanned < 0 || r.Scanned > now+300 {
		return invalid
	}
	valid := func(s string) bool {
		return len(s) > 0 && len(s) <= 128 && strings.IndexFunc(s, func(c rune) bool { return c <= 32 || c > 126 }) < 0
	}
	rows := make([]model.SSHLogin, 0, len(r.Rows))
	for _, item := range r.Rows {
		ip, err := netip.ParseAddr(item.GetIp())
		if err != nil || ip.Zone() != "" || item.Port == 0 || item.Port > 65535 || !valid(item.User) || !valid(item.Method) || item.At > now+300 || item.At < now-86700 {
			return invalid
		}
		rows = append(rows, model.SSHLogin{ServerID: id, At: item.At, IP: ip.Unmap().String(), Port: item.Port, User: item.User, Method: item.Method, Status: "pending"})
	}
	return db.Transaction(func(tx *gorm.DB) error {
		res := tx.Model(&model.SSHSetting{}).Where("server_id=? AND enabled=? AND revision=?", id, true, r.Revision).Updates(map[string]any{"scanned": gorm.Expr("max(scanned,?)", r.Scanned), "warning": r.Warning})
		// Frames already in flight when the administrator changed settings are obsolete.
		if res.Error != nil || res.RowsAffected == 0 || len(rows) == 0 {
			return res.Error
		}
		var cfg model.SSHSetting
		if err := tx.First(&cfg, id).Error; err != nil {
			return err
		}
		for _, row := range rows {
			if row.At < cfg.Since {
				return invalid
			}
		}
		return tx.Clauses(clause.OnConflict{DoNothing: true}).CreateInBatches(&rows, 50).Error
	})
}

func parseLocations(raw string) (string, bool) {
	var result []string
	for _, part := range strings.FieldsFunc(raw, func(r rune) bool { return strings.ContainsRune(",，、;；\n", r) }) {
		s := strings.TrimSpace(part)
		if s == "" || slices.Contains(result, s) {
			continue
		}
		if len(s) > 128 || len(result) >= 32 || strings.IndexFunc(s, unicode.IsControl) >= 0 || strings.IndexFunc(s, unicode.IsLetter) < 0 {
			return "", false
		}
		result = append(result, s)
	}
	return strings.Join(result, "\n"), true
}

func sshLogins(c *gin.Context) {
	id := accessNode(c)
	if id == 0 {
		return
	}
	db := singleton.DB
	var cfg model.SSHSetting
	if err := db.Where("server_id=?", id).Limit(1).Find(&cfg).Error; err != nil {
		c.Status(500)
		return
	}
	if c.Request.Method == "PUT" {
		var input struct {
			Enabled   *bool  `json:"enabled"`
			Locations string `json:"locations"`
			GroupID   uint64 `json:"group_id"`
		}
		if c.ShouldBindJSON(&input) != nil || input.Enabled == nil {
			c.Status(400)
			return
		}
		places, ok := parseLocations(input.Locations)
		if !ok || input.GroupID != 0 && places == "" {
			c.JSON(400, gin.H{"error": "请填写常用地，最多 32 个，每项不超过 128 字节"})
			return
		}
		if *input.Enabled && input.GroupID != 0 {
			var count int64
			if err := db.Model(&model.NotificationGroup{}).Where("id=? AND id IN (?)", input.GroupID, db.Model(&model.NotificationGroupNotification{}).Select("notification_group_id")).Count(&count).Error; err != nil {
				c.Status(500)
				return
			}
			if count == 0 {
				c.JSON(400, gin.H{"error": "请先选择包含通知渠道的通知组"})
				return
			}
		}
		now := time.Now().Unix()
		if !cfg.Enabled || cfg.GroupID != input.GroupID || cfg.Locations != places {
			cfg.NotifySince = now
		}
		if !cfg.Enabled {
			cfg.Since = now
			cfg.Scanned = 0
			cfg.Warning = ""
		}
		cfg.ServerID = id
		cfg.Enabled = *input.Enabled
		cfg.GroupID = input.GroupID
		cfg.Locations = places
		cfg.Revision = token()
		if err := db.Transaction(func(tx *gorm.DB) error {
			var n int64
			if err := tx.Model(&model.Server{}).Where("id=?", id).Count(&n).Error; err != nil {
				return err
			}
			if n == 0 {
				return gorm.ErrRecordNotFound
			}
			return tx.Clauses(clause.OnConflict{UpdateAll: true}).Create(&cfg).Error
		}); err != nil {
			c.Status(500)
			return
		}
		gateway.get(id).syncSSH(false)
		c.Status(204)
		return
	}
	page, _ := strconv.Atoi(c.Query("page"))
	if page < 1 || page > 1000000 {
		page = 1
	}
	var rows []model.SSHLogin
	root := db.Where("server_id=?", id)
	if c.Query("away") == "true" {
		root = root.Where("status=?", "away")
	}
	if err := root.Order("at DESC,id DESC").Offset((page - 1) * 50).Limit(51).Find(&rows).Error; err != nil {
		c.Status(500)
		return
	}
	s := gateway.get(id)
	c.JSON(200, gin.H{"data": gin.H{"setting": cfg, "online": s != nil, "supported": s.supportsSSH(), "v4": singleton.SSHRegions[0].Status(), "v6": singleton.SSHRegions[1].Status(), "more": len(rows) > 50, "rows": rows[:min(len(rows), 50)]}})
}
