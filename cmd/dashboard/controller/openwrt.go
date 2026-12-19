package controller

import (
	"strconv"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

// OpenWrt 网络仪表盘的三个只读接口。注册在 /api/v2 组内，仅管理员可调用，
// 客户端信息不会进入游客首页与公开 WebSocket 数据。

// openWrtDashboard 返回节点概览、状态卡片、网络路径、实时曲线与客户端摘要。
// @Router /api/v2/servers/{id}/openwrt/dashboard [get]
func openWrtDashboard(c *gin.Context) {
	id := accessNode(c)
	if id == 0 {
		return
	}
	date, _, ok := openWrtDate(c)
	if !ok {
		return
	}
	c.JSON(200, singleton.OpenWrtShared.DashboardDay(id, date))
}

// openWrtClients 返回带筛选的客户端列表。
// @Router /api/v2/servers/{id}/openwrt/clients [get]
func openWrtClients(c *gin.Context) {
	id := accessNode(c)
	if id == 0 {
		return
	}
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
	c.JSON(200, singleton.OpenWrtShared.Clients(id, query))
}

// openWrtClientTimeline 返回某台设备的 24 小时在线时钟。
// @Router /api/v2/servers/{id}/openwrt/clients/{mac}/timeline [get]
func openWrtClientTimeline(c *gin.Context) {
	id := accessNode(c)
	if id == 0 || c.Param("mac") == "" {
		return
	}
	date, days, ok := openWrtDate(c)
	if !ok {
		return
	}
	result := singleton.OpenWrtShared.ClientTimeline(id, c.Param("mac"), date, days)
	if result.Client == nil {
		c.AbortWithStatus(404)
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
		c.AbortWithStatus(400)
		return time.Time{}, 0, false
	}
	return date, days, true
}
