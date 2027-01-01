package controller

import (
	"net/http"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

func openWrtError(c *gin.Context, status int, code, message string) {
	c.Header("Cache-Control", "no-store")
	c.AbortWithStatusJSON(status, gin.H{"error": code, "message": message})
}

func openWrtStorageError(c *gin.Context) {
	openWrtError(c, http.StatusInternalServerError, "storage_error", "Unable to access OpenWrt data.")
}

// A router can have saved data before its first report after a restart.
// Check the persisted server independently of the current agent session.
func requireOpenWrtServer(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	id, err := strconv.ParseUint(c.Param("id"), 10, 63)
	if err != nil || id == 0 {
		openWrtError(c, http.StatusBadRequest, "invalid_server_id", "A positive server ID is required.")
		return
	}
	if singleton.DB == nil {
		openWrtError(c, http.StatusServiceUnavailable, "not_ready", "Server storage is not ready.")
		return
	}
	var count int64
	if err := singleton.DB.Model(&model.Server{}).Where("id = ?", id).Count(&count).Error; err != nil {
		openWrtStorageError(c)
		return
	}
	if count == 0 {
		openWrtError(c, http.StatusNotFound, "server_not_found", "Server not found.")
	}
}

// openWrtDashboard 返回节点概览、状态卡片、网络路径、实时曲线与客户端摘要。
// @Router /api/v2/servers/{id}/openwrt/dashboard [get]
func openWrtDashboard(c *gin.Context) {
	date, _, ok := openWrtDate(c)
	if !ok {
		return
	}
	c.JSON(200, singleton.OpenWrtShared.DashboardDay(nodeID(c), date))
}

// openWrtClients 返回带筛选的客户端列表。
// @Router /api/v2/servers/{id}/openwrt/clients [get]
func openWrtClients(c *gin.Context) {
	date, _, ok := openWrtDate(c)
	if !ok {
		return
	}
	query := singleton.OpenWrtClientQuery{Date: date,
		Online: c.Query("online"),
		Kind:   c.Query("kind"),
		Band:   c.Query("band"),
		Search: c.Query("search"),
		Sort:   c.Query("sort"),
	}
	if limit, err := strconv.Atoi(c.DefaultQuery("limit", "0")); err == nil && limit > 0 && limit <= 500 {
		query.Limit = limit
	}
	if offset, err := strconv.Atoi(c.DefaultQuery("offset", "0")); err == nil && offset > 0 {
		query.Offset = offset
	}
	c.JSON(200, singleton.OpenWrtShared.Clients(nodeID(c), query))
}

// openWrtClientTimeline 返回某台设备的 24 小时在线时钟。
// @Router /api/v2/servers/{id}/openwrt/clients/{mac}/timeline [get]
func openWrtClientTimeline(c *gin.Context) {
	date, days, ok := openWrtDate(c)
	if !ok {
		return
	}
	result := singleton.OpenWrtShared.ClientTimeline(nodeID(c), c.Param("mac"), date, days)
	if result.Client == nil {
		openWrtError(c, http.StatusNotFound, "client_not_found", "OpenWrt client not found.")
		return
	}
	c.JSON(200, result)
}

func openWrtDate(c *gin.Context) (time.Time, int, bool) {
	loc := singleton.Loc
	if loc == nil {
		loc = time.UTC
	}
	now := time.Now().In(loc)
	date, err := time.ParseInLocation(time.DateOnly, c.DefaultQuery("date", now.Format(time.DateOnly)), loc)
	days, parseErr := strconv.Atoi(c.DefaultQuery("days", "1"))
	keep := singleton.Conf.OnlineHistoryRetentionDays()
	if keep < 1 {
		keep = model.DefaultOnlineStatsDays
	}
	if err != nil || parseErr != nil || days < 1 || days > 366 || date.After(now) || date.AddDate(0, 0, 1-days).Format(time.DateOnly) < now.AddDate(0, 0, 1-keep).Format(time.DateOnly) {
		openWrtError(c, http.StatusBadRequest, "invalid_date_range", "Select a valid date range within the retained history.")
		return time.Time{}, 0, false
	}
	return date, days, true
}
