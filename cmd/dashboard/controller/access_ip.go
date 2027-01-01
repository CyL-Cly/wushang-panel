package controller

import (
	"errors"
	"net"
	"net/netip"
	"slices"
	"strconv"
	"strings"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/pkg/geoip"
	pb "github.com/CyL-Cly/wushang-panel/protocol"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func (s *deviceSession) supportsAccess() bool {
	return s != nil && slices.Contains(s.hello.GetCapabilities(), "access-ips-v1")
}
func (s *deviceSession) initAccess(ip string) {
	if !s.supportsAccess() {
		return
	}
	country, _ := geoip.Lookup(net.ParseIP(ip))
	s.accessMu.Lock()
	defer s.accessMu.Unlock()
	s.accessReady = true
	s.accessChina = country == "cn"
	s.sendAccessLocked()
}

func refreshAccessChina() {
	if singleton.ServerShared == nil {
		return
	}
	gateway.Lock()
	sessions := make([]*deviceSession, 0, len(gateway.nodes))
	for _, s := range gateway.nodes {
		sessions = append(sessions, s)
	}
	gateway.Unlock()

	for _, s := range sessions {
		if !s.supportsAccess() {
			continue
		}
		server, ok := singleton.ServerShared.Get(s.id)
		if !ok || server == nil || server.GeoIP == nil || server.GeoIP.CountryCode == "" {
			continue
		}
		china := server.GeoIP.CountryCode == "cn"
		s.accessMu.Lock()
		if s.accessReady && s.accessChina != china {
			s.accessChina = china
			s.sendAccessLocked()
		}
		s.accessMu.Unlock()
	}
}

func (s *deviceSession) sendAccessLocked() {
	if !s.accessReady {
		return
	}
	var v model.AccessSetting
	err := singleton.DB.Where("server_id = ?", s.id).Limit(1).Find(&v).Error
	if err != nil {
		s.conn.Close()
		return
	}
	msg := &pb.AccessSettings{Enabled: v.Enabled, Offline: v.Offline, China: s.accessChina, Revision: v.Revision, ResetId: v.ResetID}
	s.send(&pb.Frame{Body: &pb.Frame_AccessSettings{AccessSettings: msg}})
}

func (s *deviceSession) receiveAccess(r *pb.AccessReport) {
	if !s.supportsAccess() || r == nil {
		return
	}
	if persistAccess(singleton.DB, s.id, r) == nil && r.Cursor > 0 {
		s.send(&pb.Frame{Body: &pb.Frame_AccessAck{AccessAck: &pb.AccessAck{Revision: r.Revision, Cursor: r.Cursor}}})
	}
}

func persistAccess(db *gorm.DB, id uint64, r *pb.AccessReport) error {
	invalid := errors.New("invalid access report")
	if r.Revision == "" || len(r.Rows) > 500 || len(r.Warning) > 512 || len(r.Database) > 128 || r.Cursor < 0 || (r.Cursor == 0) != (len(r.Rows) == 0) {
		return invalid
	}
	rows := make([]model.AccessIP, 0, len(r.Rows))
	for _, item := range r.Rows {
		addr, err := netip.ParseAddr(item.GetIp())
		if err != nil || addr.Zone() != "" || item.Visits < 1 || len(item.Region) > 512 || item.FirstSeen <= 0 || item.LastSeen < item.FirstSeen {
			return invalid
		}
		rows = append(rows, model.AccessIP{ServerID: id, IP: addr.Unmap().String(), Visits: item.Visits, Region: item.Region, FirstSeen: item.FirstSeen, LastSeen: item.LastSeen})
	}
	err := db.Transaction(func(tx *gorm.DB) error {
		result := tx.Model(&model.AccessSetting{}).Where("server_id=? AND enabled=? AND revision=?", id, true, r.Revision).Updates(map[string]any{"effective_offline": r.Offline, "forced": r.Forced, "database": r.Database, "processed": r.Processed, "warning": r.Warning})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return invalid
		}
		if len(rows) == 0 {
			return nil
		}
		return tx.Clauses(clause.OnConflict{
			Columns: []clause.Column{{Name: "server_id"}, {Name: "ip"}},
			DoUpdates: clause.Assignments(map[string]any{
				"visits":     gorm.Expr("max(visits, excluded.visits)"),
				"first_seen": gorm.Expr("min(first_seen, excluded.first_seen)"),
				"last_seen":  gorm.Expr("max(last_seen, excluded.last_seen)"),
				"region":     gorm.Expr("coalesce(nullif(excluded.region,''),region)"),
			}),
		}).CreateInBatches(&rows, 100).Error
	})
	if err == nil && len(rows) != 0 {
		clearAccessMapResponseCache()
	}
	return err
}
func accessNode(c *gin.Context) uint64 {
	c.Header("Cache-Control", "no-store")
	id := nodeID(c)
	var count int64
	if err := singleton.DB.Model(&model.Server{}).Where("id=?", id).Count(&count).Error; err != nil {
		c.AbortWithStatus(500)
		return 0
	}
	if id == 0 || count == 0 {
		c.AbortWithStatus(404)
		return 0
	}
	return id
}
func accessSettings(c *gin.Context) {
	id := accessNode(c)
	if id == 0 {
		return
	}
	var v model.AccessSetting
	err := singleton.DB.Where("server_id=?", id).Limit(1).Find(&v).Error
	if err != nil {
		c.Status(500)
		return
	}
	if c.Request.Method == "PUT" {
		var input struct {
			Enabled *bool `json:"enabled"`
			Offline *bool `json:"offline"`
			Reset   bool  `json:"reset"`
		}
		if c.ShouldBindJSON(&input) != nil || input.Enabled == nil || input.Offline == nil || input.Reset && (!*input.Enabled || *input.Offline) {
			c.Status(400)
			return
		}
		v.ServerID = id
		v.Enabled = *input.Enabled
		v.Offline = *input.Offline
		v.Revision = token()
		if input.Reset {
			v.ResetID = token()
		}
		if err = singleton.DB.Transaction(func(tx *gorm.DB) error {
			var n int64
			if e := tx.Model(&model.Server{}).Where("id=?", id).Count(&n).Error; e != nil {
				return e
			}
			if n == 0 {
				return gorm.ErrRecordNotFound
			}
			return tx.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "server_id"}}, DoUpdates: clause.AssignmentColumns([]string{"enabled", "offline", "revision", "reset_id"})}).Create(&v).Error
		}); err != nil {
			c.Status(500)
			return
		}
		if s := gateway.get(id); s.supportsAccess() {
			s.accessMu.Lock()
			s.sendAccessLocked()
			s.accessMu.Unlock()
		}
	}
	s := gateway.get(id)
	c.JSON(200, gin.H{"data": gin.H{"setting": v, "online": s != nil, "supported": s.supportsAccess()}})
}

type accessIPRow struct {
	IP         string `json:"ip"`
	Visits     int64  `json:"visits"`
	Region     string `json:"region"`
	RegionKind string `json:"region_kind,omitempty"`
	FirstSeen  int64  `json:"first_seen"`
	LastSeen   int64  `json:"last_seen"`
}

func normalizeAccessIPRow(row model.AccessIP) accessIPRow {
	out := accessIPRow{
		IP: row.IP, Visits: row.Visits, Region: row.Region,
		FirstSeen: row.FirstSeen, LastSeen: row.LastSeen,
	}
	// Empty region means lookup still pending; keep "" so clients render 待查询.
	if row.Region != "" {
		out.Region, out.RegionKind = geoip.NormalizeAccessRegionWithKind(row.Region)
	}
	return out
}

func compactAccessRegion(s string) string {
	return strings.Map(func(r rune) rune {
		switch r {
		case ' ', '\t', '\n', '\r', '　':
			return -1
		}
		return r
	}, s)
}

func accessRegionMatches(rawRegion, normalizedRegion, query string) bool {
	if strings.Contains(rawRegion, query) || strings.Contains(normalizedRegion, query) {
		return true
	}
	compactQ := compactAccessRegion(query)
	return compactQ != "" && strings.Contains(compactAccessRegion(normalizedRegion), compactQ)
}

func accessList(c *gin.Context) {
	id := accessNode(c)
	if id == 0 {
		return
	}
	page, _ := strconv.Atoi(c.Query("page"))
	if page < 1 || page > 100000000 {
		page = 1
	}
	ip, region := strings.TrimSpace(c.Query("ip")), strings.TrimSpace(c.Query("region"))
	if len(ip) > 64 || len(region) > 512 {
		c.Status(400)
		return
	}
	root := singleton.DB.Model(&model.AccessIP{}).Where("server_id=?", id)
	var summary struct {
		Unique  int64
		Visits  int64
		Pending int64
	}
	if err := root.Session(&gorm.Session{}).Select("count(*) as [unique],coalesce(sum(visits),0) as visits,coalesce(sum(region=''),0) as pending").Scan(&summary).Error; err != nil {
		c.Status(500)
		return
	}
	if ip != "" {
		root = root.Where("instr(ip,?)>0", strings.ToLower(ip))
	}
	order := "visits DESC, ip ASC"
	if c.Query("order") == "asc" {
		order = "visits ASC, ip ASC"
	}
	outRows := make([]accessIPRow, 0, 50)
	var total int64
	if region == "" {
		if err := root.Session(&gorm.Session{}).Count(&total).Error; err != nil {
			c.Status(500)
			return
		}
		var rows []model.AccessIP
		if err := root.Order(order).Offset((page - 1) * 50).Limit(50).Find(&rows).Error; err != nil {
			c.Status(500)
			return
		}
		for _, row := range rows {
			outRows = append(outRows, normalizeAccessIPRow(row))
		}
	} else {
		// Match on the normalized label users actually see (plus raw text so legacy
		// substrings like "失败" still work), then paginate in memory.
		var allRows []model.AccessIP
		if err := root.Order(order).Find(&allRows).Error; err != nil {
			c.Status(500)
			return
		}
		matched := make([]accessIPRow, 0, len(allRows))
		for _, row := range allRows {
			out := normalizeAccessIPRow(row)
			if accessRegionMatches(row.Region, out.Region, region) {
				matched = append(matched, out)
			}
		}
		total = int64(len(matched))
		start := (page - 1) * 50
		if start > len(matched) {
			start = len(matched)
		}
		end := start + 50
		if end > len(matched) {
			end = len(matched)
		}
		outRows = matched[start:end]
	}
	c.JSON(200, gin.H{"data": gin.H{"rows": outRows, "total": total, "unique": summary.Unique, "visits": summary.Visits, "pending": summary.Pending}})
}
