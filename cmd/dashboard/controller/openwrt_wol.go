package controller

import (
	"encoding/json"
	"io"
	"net"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/CyL-Cly/wushang-panel/model"
	pb "github.com/CyL-Cly/wushang-panel/protocol"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
	"github.com/gin-gonic/gin"
)

const wolCapability = "openwrt-wol-v1"

func registerWakeRoutes(nodes *gin.RouterGroup) {
	group := nodes.Group("/openwrt/wol", func(c *gin.Context) {
		id := nodeID(c)
		s := gateway.get(id)
		if id != 0 && s != nil && s.hello.Platform == "openwrt" {
			return
		}
		if id != 0 && s == nil && singleton.ServerShared != nil {
			if server, ok := singleton.ServerShared.Get(id); ok {
				if host := server.RuntimeSnapshot().Host; host != nil && host.Platform == "openwrt" {
					return
				}
			}
		}
		c.AbortWithStatus(404)
	})
	group.GET("", wakeList)
	group.POST("", saveWakeTarget)
	group.PUT("/:target", saveWakeTarget)
	group.DELETE("/:target", removeWakeTarget)
	group.POST("/:target/wake", wakeTarget)
}

func wakeList(c *gin.Context) {
	id := nodeID(c)
	var items []model.OpenWrtWakeTarget
	if singleton.DB.Where("server_id = ?", id).Order("id").Find(&items).Error != nil {
		c.AbortWithStatus(500)
		return
	}
	s := gateway.get(id)
	c.JSON(200, gin.H{"items": items, "connected": s != nil, "supported": s != nil && slices.Contains(s.hello.Capabilities, wolCapability)})
}

var wolBare = regexp.MustCompile(`^[0-9a-f]{12}$`)

func wakeMAC(input string) string {
	input = strings.ToLower(strings.TrimSpace(input))
	if wolBare.MatchString(input) {
		input = input[:4] + "." + input[4:8] + "." + input[8:]
	}
	mac, err := net.ParseMAC(input)
	if err != nil || len(mac) != 6 || mac[0]&1 != 0 || mac.String() == "00:00:00:00:00:00" {
		return ""
	}
	return mac.String()
}

func wakeBody(c *gin.Context, value any) bool {
	d := json.NewDecoder(c.Request.Body)
	d.DisallowUnknownFields()
	return d.Decode(value) == nil && d.Decode(new(any)) == io.EOF
}

func wakeItem(c *gin.Context) (model.OpenWrtWakeTarget, bool) {
	var item model.OpenWrtWakeTarget
	id, err := strconv.ParseUint(c.Param("target"), 10, 64)
	if err != nil || id == 0 {
		c.AbortWithStatus(400)
		return item, false
	}
	result := singleton.DB.Where("id=? AND server_id=?", id, nodeID(c)).Limit(1).Find(&item)
	if result.Error != nil {
		c.AbortWithStatus(500)
		return item, false
	}
	if result.RowsAffected != 1 {
		c.AbortWithStatus(404)
		return item, false
	}
	return item, true
}

func saveWakeTarget(c *gin.Context) {
	var q struct{ Mac, Name string }
	if !wakeBody(c, &q) {
		c.AbortWithStatus(400)
		return
	}
	mac, name := wakeMAC(q.Mac), strings.TrimSpace(q.Name)
	if mac == "" || utf8.RuneCountInString(name) > 64 {
		c.AbortWithStatus(400)
		return
	}
	item := model.OpenWrtWakeTarget{ServerID: nodeID(c), Mac: mac, Name: name}
	if c.Request.Method == "POST" {
		if singleton.DB.Create(&item).Error != nil {
			c.AbortWithStatus(409)
			return
		}
	} else {
		old, ok := wakeItem(c)
		if !ok {
			return
		}
		item.ID = old.ID
		result := singleton.DB.Model(&old).Where("server_id=?", item.ServerID).Select("name", "mac").Updates(&item)
		if result.Error != nil || result.RowsAffected != 1 {
			c.AbortWithStatus(409)
			return
		}
	}
	c.JSON(200, item)
}

func removeWakeTarget(c *gin.Context) {
	item, ok := wakeItem(c)
	if !ok {
		return
	}
	if singleton.DB.Delete(&item).Error != nil {
		c.AbortWithStatus(500)
		return
	}
	c.Status(204)
}

func wakeTarget(c *gin.Context) {
	var q struct{ ID, Mac string }
	if !wakeBody(c, &q) || !requestID.MatchString(q.ID) {
		c.AbortWithStatus(400)
		return
	}
	item, ok := wakeItem(c)
	if !ok {
		return
	}
	// Bind the click to the actual MAC shown, even across concurrent edits.
	if item.Mac != q.Mac || wakeMAC(q.Mac) == "" {
		c.AbortWithStatus(409)
		return
	}
	s := gateway.get(item.ServerID)
	if s == nil {
		c.AbortWithStatus(503)
		return
	}
	s.Lock()
	defer s.Unlock()
	if gateway.get(s.id) != s {
		c.AbortWithStatus(503)
		return
	}
	if s.hello.Platform != "openwrt" || !slices.Contains(s.hello.Capabilities, wolCapability) {
		c.AbortWithStatus(422)
		return
	}
	if len(s.pending) >= 16 {
		c.AbortWithStatus(429)
		return
	}
	var recent int64
	if singleton.DB.Model(&model.Operation{}).Where("server_id=? AND action=? AND target=? AND created_at>?", s.id, pb.Action_WAKE_ON_LAN.String(), item.Mac, time.Now().Add(-10*time.Second)).Count(&recent).Error != nil {
		c.AbortWithStatus(500)
		return
	}
	if recent != 0 {
		c.AbortWithStatus(429)
		return
	}
	// The browser never provides a probe destination. Agent checks the subnet again.
	var profile model.OpenWrtClientProfile
	if singleton.DB.Select("ip").Where("server_id=? AND mac=?", s.id, item.Mac).Limit(1).Find(&profile).Error != nil {
		c.AbortWithStatus(500)
		return
	}
	a := &pb.ManagementAction{Id: q.ID, Action: pb.Action_WAKE_ON_LAN, Key: item.Mac, Session: s.session}
	if ip := net.ParseIP(profile.IP).To4(); ip != nil {
		a.WolIpv4 = ip.String()
	}
	s.dispatchLocked(c, a, item.Mac, 110*time.Second)
}
