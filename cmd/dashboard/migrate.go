package main

import (
	"errors"
	"fmt"
	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
	"net/url"
	"os"
	"path/filepath"
	"sigs.k8s.io/yaml"
	"strings"
)

// The source is an offline backup, never the active data directory. Only the
// new schema's fields are read; old tokens, streams and nodes have no mapping.
func migrate(src, dest string, adminID uint64, apply bool) error {
	path, err := filepath.Abs(filepath.Join(src, "sqlite.db"))
	if err != nil {
		return err
	}
	path = filepath.ToSlash(path)
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	uri := url.URL{Scheme: "file", Path: path, RawQuery: "mode=ro&_query_only=1"}
	old, err := gorm.Open(sqlite.Open(uri.String()), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		return err
	}
	handle, err := old.DB()
	if err != nil {
		return err
	}
	defer handle.Close()
	if old.Migrator().HasTable(&model.Device{}) {
		return errors.New("expected legacy backup")
	}
	var admins []model.User
	if err = old.Where("role = ?", model.RoleAdmin).Find(&admins).Error; err != nil {
		return err
	}
	for _, admin := range admins {
		fmt.Printf("administrator id=%d name=%q\n", admin.ID, admin.Username)
	}
	if adminID == 0 && len(admins) == 1 {
		adminID = admins[0].ID
	}
	var admin model.User
	for _, a := range admins {
		if a.ID == adminID {
			admin = a
		}
	}
	if admin.ID == 0 {
		return errors.New("select one existing administrator with -admin-id")
	}
	admin.TokenVersion++
	cfg := map[string]any{"listen_host": "127.0.0.1"}
	if input, e := os.ReadFile(filepath.Join(src, "config.yaml")); e == nil {
		var settings map[string]any
		if e = yaml.Unmarshal(input, &settings); e != nil {
			return e
		}
		for _, key := range []string{"language", "site_name", "location", "force_auth", "dashboard_host", "reserved_hosts", "oauth2", "jwt_timeout", "online_stats_days", "dns_servers", "avg_ping_count"} {
			if v, ok := settings[key]; ok {
				cfg[key] = v
			}
		}
	} else if !os.IsNotExist(e) {
		return e
	}
	if admin.RejectPassword && cfg["oauth2"] == nil {
		return errors.New("OAuth-only account requires provider configuration")
	}
	config, err := yaml.Marshal(cfg)
	if err != nil {
		return err
	}
	fmt.Printf("selected admin %d; nodes and all history excluded. Alerts and probes will have no targets.\n", admin.ID)
	var jobs []func(*gorm.DB) error
	register := func(rows any, prepare func() error) error {
		stmt := &gorm.Statement{DB: old}
		if e := stmt.Parse(rows); e != nil {
			return e
		}
		table := stmt.Schema.Table
		if !old.Migrator().HasTable(table) {
			return nil
		}
		var count int64
		if e := old.Table(table).Count(&count).Error; e != nil {
			return e
		}
		q := old.Model(rows)
		if table != "nz_waf" {
			q = q.Where("user_id=?", admin.ID)
		}
		res := q.Find(rows)
		if res.Error != nil {
			return res.Error
		}
		fmt.Printf("%s: selected=%d excluded=%d\n", table, res.RowsAffected, count-res.RowsAffected)
		if res.RowsAffected == 0 {
			return nil
		}
		if prepare != nil {
			if e := prepare(); e != nil {
				return e
			}
		}
		jobs = append(jobs, func(db *gorm.DB) error { return db.CreateInBatches(rows, 40).Error })
		return nil
	}
	var notifications []model.Notification
	var groups []model.NotificationGroup
	var links []model.NotificationGroupNotification
	var rules []model.AlertRule
	var services []model.Service
	var bindings []model.Oauth2Bind
	for _, rows := range []any{&notifications, &groups, &[]model.ServerGroup{}, &[]model.DDNSProfile{}, &bindings, &[]model.WAF{}} {
		if err = register(rows, nil); err != nil {
			return err
		}
	}
	if admin.RejectPassword && len(bindings) == 0 {
		return errors.New("no OAuth binding for selected administrator")
	}
	groupIDs, notifyIDs := map[uint64]bool{}, map[uint64]bool{}
	for _, g := range groups {
		groupIDs[g.ID] = true
	}
	for _, n := range notifications {
		notifyIDs[n.ID] = true
	}
	if err = register(&links, func() error {
		kept := links[:0]
		for _, l := range links {
			if groupIDs[l.NotificationGroupID] && notifyIDs[l.NotificationID] {
				kept = append(kept, l)
			}
		}
		links = kept
		return nil
	}); err != nil {
		return err
	}
	if err = register(&rules, func() error {
		for i := range rules {
			r := &rules[i]
			r.Enable = new(bool)
			if !groupIDs[r.NotificationGroupID] {
				r.NotificationGroupID = 0
			}
			for _, rule := range r.Rules {
				if rule == nil {
					return errors.New("invalid rule")
				}
				rule.Ignore = nil
				rule.Cover = model.RuleCoverIgnoreAll
			}
		}
		return nil
	}); err != nil {
		return err
	}
	if err = register(&services, func() error {
		for i := range services {
			s := &services[i]
			if !model.IsServiceMonitorType(uint64(s.Type)) {
				return fmt.Errorf("unsupported probe %d", s.ID)
			}
			s.SkipServers = map[uint64]bool{}
			s.Cover = model.ServiceCoverIgnoreAll
			s.Notify = false
			s.LatencyNotify = false
			if !groupIDs[s.NotificationGroupID] {
				s.NotificationGroupID = 0
			}
		}
		return nil
	}); err != nil {
		return err
	}
	if !apply {
		fmt.Println("preview only; no destination written")
		return nil
	}
	// Exclusive creation: never update a live or previously migrated directory.
	if err = os.Mkdir(dest, 0700); err != nil {
		return err
	}
	cfgPath := filepath.Join(dest, "config.yaml")
	if err = os.WriteFile(cfgPath, config, 0600); err != nil {
		return err
	}
	if err = singleton.InitFrontendTemplates(); err != nil {
		return err
	}
	if err = singleton.InitConfigFromPath(cfgPath); err != nil {
		return err
	}
	if err = singleton.InitDBFromPath(filepath.Join(dest, "sqlite.db")); err != nil {
		return err
	}
	return singleton.DB.Session(&gorm.Session{Logger: logger.Default.LogMode(logger.Silent)}).Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(&admin).Error; err != nil {
			return err
		}
		for _, job := range jobs {
			if err := job(tx); err != nil {
				return err
			}
		}
		return nil
	})
}
