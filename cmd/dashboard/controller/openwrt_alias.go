package controller

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

// OpenWrt 客户端自定义别名/分类/备注的管理员接口。
// 通过 RegisterOpenWrtAliasRoutes 挂载在带 JWT 与 CSRF 中间件的 /api/v2 路由组上，
// 组内再强制校验管理员角色，确保非管理员与未登录请求均被拒绝。

// RegisterOpenWrtAliasRoutes 在给定的 /api/v2 管理员路由组上注册客户端标注接口：
//   - GET    /servers/:id/openwrt/aliases
//   - PUT    /servers/:id/openwrt/clients/:mac/alias
//   - DELETE /servers/:id/openwrt/clients/:mac/alias
func RegisterOpenWrtAliasRoutes(rg *gin.RouterGroup) {
	if rg == nil {
		return
	}
	group := rg.Group("", func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		if !callerIsAdmin(c) {
			c.AbortWithStatus(http.StatusForbidden)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 4096)
		c.Next()
	})
	group.GET("/servers/:id/openwrt/aliases", openWrtListClientAliases)
	group.PUT("/servers/:id/openwrt/clients/:mac/alias", openWrtUpsertClientAlias)
	group.DELETE("/servers/:id/openwrt/clients/:mac/alias", openWrtDeleteClientAlias)
}

type openWrtAliasRequest struct {
	Alias    string `json:"alias"`
	Category string `json:"category"`
	Note     string `json:"note"`
}

func openWrtAliasServerID(c *gin.Context) (uint64, bool) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 64)
	if err != nil || id == 0 {
		c.AbortWithStatus(http.StatusBadRequest)
		return 0, false
	}
	if singleton.DB == nil {
		c.AbortWithStatus(http.StatusInternalServerError)
		return 0, false
	}
	var count int64
	if err := singleton.DB.Model(&model.Server{}).Where("id = ?", id).Count(&count).Error; err != nil {
		c.AbortWithStatus(http.StatusInternalServerError)
		return 0, false
	}
	if count == 0 {
		c.AbortWithStatus(http.StatusNotFound)
		return 0, false
	}
	return id, true
}

func openWrtAliasBody(c *gin.Context, value *openWrtAliasRequest) bool {
	d := json.NewDecoder(c.Request.Body)
	d.DisallowUnknownFields()
	return d.Decode(value) == nil && d.Decode(new(any)) == io.EOF
}

func openWrtAliasWriteError(c *gin.Context, err error) {
	if errors.Is(err, singleton.ErrOpenWrtAliasInvalid) {
		c.AbortWithStatus(http.StatusBadRequest)
		return
	}
	c.AbortWithStatus(http.StatusInternalServerError)
}

// openWrtListClientAliases 列出指定节点下全部自定义客户端标注。
// @Router /api/v2/servers/{id}/openwrt/aliases [get]
func openWrtListClientAliases(c *gin.Context) {
	id, ok := openWrtAliasServerID(c)
	if !ok {
		return
	}
	items, err := singleton.ListOpenWrtClientAliases(singleton.DB, id)
	if err != nil {
		c.AbortWithStatus(http.StatusInternalServerError)
		return
	}
	c.JSON(http.StatusOK, gin.H{"server_id": id, "aliases": items})
}

// openWrtUpsertClientAlias 创建或更新某 MAC 的别名、分类覆盖与备注。
// @Router /api/v2/servers/{id}/openwrt/clients/{mac}/alias [put]
func openWrtUpsertClientAlias(c *gin.Context) {
	id, ok := openWrtAliasServerID(c)
	if !ok {
		return
	}
	var req openWrtAliasRequest
	if !openWrtAliasBody(c, &req) {
		c.AbortWithStatus(http.StatusBadRequest)
		return
	}
	item, err := singleton.UpsertOpenWrtClientAlias(singleton.DB, id, c.Param("mac"), req.Alias, req.Category, req.Note)
	if err != nil {
		openWrtAliasWriteError(c, err)
		return
	}
	c.JSON(http.StatusOK, item)
}

// openWrtDeleteClientAlias 清除某 MAC 的自定义标注，恢复使用 DHCP 主机名与自动分类。
// @Router /api/v2/servers/{id}/openwrt/clients/{mac}/alias [delete]
func openWrtDeleteClientAlias(c *gin.Context) {
	id, ok := openWrtAliasServerID(c)
	if !ok {
		return
	}
	if err := singleton.DeleteOpenWrtClientAlias(singleton.DB, id, c.Param("mac")); err != nil {
		openWrtAliasWriteError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}
