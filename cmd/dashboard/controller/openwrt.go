package controller

import (
	"strconv"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

// OpenWrt 网络仪表盘的三个只读接口。注册在 /api/v2 组内，仅管理员可调用，
// 客户端信息不会进入游客首页与公开 WebSocket 数据。

// openWrtDashboard 返回节点概览、状态卡片、网络路径、实时曲线与客户端摘要。
// @Router /api/v2/servers/{id}/openwrt/dashboard [get]
func openWrtDashboard(c *gin.Context) {
	id := nodeID(c)
	if id == 0 {
		c.AbortWithStatus(404)
		return
	}
	c.JSON(200, singleton.OpenWrtShared.Dashboard(id))
}

// openWrtClients 返回带筛选的客户端列表。
// @Router /api/v2/servers/{id}/openwrt/clients [get]
func openWrtClients(c *gin.Context) {
	id := nodeID(c)
	if id == 0 {
		c.AbortWithStatus(404)
		return
	}
	query := singleton.OpenWrtClientQuery{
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
	id := nodeID(c)
	if id == 0 || c.Param("mac") == "" {
		c.AbortWithStatus(404)
		return
	}
	loc := singleton.Loc
	if loc == nil {
		loc = time.UTC
	}
	date := time.Now().In(loc)
	if raw := c.Query("date"); raw != "" {
		parsed, err := time.ParseInLocation("2006-01-02", raw, loc)
		if err != nil {
			c.AbortWithStatus(400)
			return
		}
		date = parsed
	}
	days := 1
	if raw := c.Query("days"); raw != "" {
		if value, err := strconv.Atoi(raw); err == nil && value > 0 && value <= 366 {
			days = value
		}
	}
	c.JSON(200, singleton.OpenWrtShared.ClientTimeline(id, c.Param("mac"), date, days))
}
