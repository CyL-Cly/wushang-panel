package controller

import (
	"errors"
	"strconv"
	"strings"
	"time"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

func init() {
	singleton.AlertProcesses = func(id uint64, watch bool) singleton.ProcessSnapshot {
		var p singleton.ProcessSnapshot
		s := gateway.get(id)
		if s == nil {
			return p
		}
		if !watch {
			s.subscribe("alerts", viewRequest{})
			return p
		}
		if !s.subscribe("alerts", viewRequest{Topics: []string{"processes"}, Seconds: 3}) {
			return p
		}
		s.Lock()
		defer s.Unlock()
		t := s.tables["processes"]
		if t == nil || t.Error != "" || len(t.Rows) == 0 {
			return p
		}
		p.At = time.UnixMilli(t.At)
		p.Names = map[string]bool{}
		for _, row := range t.Rows {
			if name := row.Labels["name"]; name != "" {
				p.Names[strings.ToLower(name)] = true
			}
		}
		if len(p.Names) == 0 {
			p.Names = nil
		}
		return p
	}
}
func getOverview(c *gin.Context) (map[uint64]singleton.Overview, error) {
	// Writes the JSON/304 response itself and returns errNoop so controller.go's
	// commonHandler stays unchanged while browsers revalidate via ETag.
	return nil, serveOverviewCached(c)
}

func buildOverview(uid uint64, admin bool) (map[uint64]singleton.Overview, error) {
	var counts []struct {
		ServerID uint64
		Total    int
	}
	if err := singleton.DB.Model(&model.AlertEvent{}).Where("resolved_at IS NULL").Select("server_id, count(*) AS total").Group("server_id").Scan(&counts).Error; err != nil {
		return nil, err
	}
	out := map[uint64]singleton.Overview{}
	for _, s := range singleton.ServerShared.GetSortedList() {
		if s == nil {
			continue
		}
		if s.HideForGuest && !admin && (uid == 0 || uid != s.GetUserID()) {
			continue
		}
		out[s.ID] = singleton.ServerOverview(s.ID, s.RuntimeSnapshot())
	}
	for _, r := range counts {
		if v, ok := out[r.ServerID]; ok {
			v.Alerts = r.Total
			out[r.ServerID] = v
		}
	}
	return out, nil
}
func eventQuery(c *gin.Context) *gorm.DB {
	q := singleton.DB.Model(&model.AlertEvent{})
	if !callerIsAdmin(c) {
		q = q.Where("user_id=?", getUid(c))
	}
	return q
}
func events(c *gin.Context) ([]model.AlertEvent, error) {
	list := []model.AlertEvent{}
	err := eventQuery(c).Order("resolved_at IS NULL DESC, id DESC").Limit(1000).Find(&list).Error
	return list, err
}
func editEvent(c *gin.Context) (any, error) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 64)
	if err != nil {
		return nil, err
	}
	var f struct {
		Ack     *bool `json:"ack"`
		Minutes *int  `json:"minutes"`
	}
	if err := c.ShouldBindJSON(&f); err != nil {
		return nil, err
	}
	updates := map[string]any{}
	if f.Ack != nil {
		updates["acknowledged"] = *f.Ack
	}
	if f.Minutes != nil && *f.Minutes >= 0 && *f.Minutes <= 1440 {
		updates["muted_until"] = time.Now().Add(time.Duration(*f.Minutes) * time.Minute)
	}
	if len(updates) == 0 {
		return nil, errors.New("无效操作")
	}
	r := eventQuery(c).Where("id=? AND resolved_at IS NULL", id).Updates(updates)
	if r.Error != nil {
		return nil, r.Error
	}
	if r.RowsAffected == 0 {
		return nil, gorm.ErrRecordNotFound
	}
	return id, nil
}
