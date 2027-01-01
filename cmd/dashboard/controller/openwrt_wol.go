package controller

import (
	"encoding/json"
	"io"
	"net"
	"net/http"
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

func registerWakeRoutes(openWrt *gin.RouterGroup) {
	group := openWrt.Group("/wol")
	group.GET("", wakeList)
	group.POST("", requireWakePlatform, saveWakeTarget)
	group.PUT("/:target", requireWakePlatform, saveWakeTarget)
	group.DELETE("/:target", requireWakePlatform, removeWakeTarget)
	group.POST("/:target/wake", wakeTarget)
}

// Editing requires a known OpenWrt router, but not a WOL-capable agent.
func requireWakePlatform(c *gin.Context) {
	id := nodeID(c)
	var platform string
	if s := gateway.get(id); s != nil {
		platform = s.hello.GetPlatform()
	} else if singleton.ServerShared != nil {
		if server, ok := singleton.ServerShared.Get(id); ok {
			if host := server.RuntimeSnapshot().Host; host != nil {
				platform = host.Platform
			}
		}
	}
	switch platform {
	case "openwrt":
		return
	case "":
		openWrtError(c, http.StatusServiceUnavailable, "not_ready", "Wait for the agent to report its platform before editing wake targets.")
	default:
		openWrtError(c, http.StatusNotFound, "wol_unsupported", "Wake targets require an OpenWrt router.")
	}
}

// The inventory remains readable even when a wake request would fail.
func wakeReadiness(s *deviceSession) (status int, reason, message string) {
	switch {
	case s == nil:
		return http.StatusServiceUnavailable, "openwrt_offline", "The OpenWrt agent is offline."
	case s.hello.GetPlatform() == "":
		return http.StatusServiceUnavailable, "not_ready", "The agent has not reported its platform yet."
	case s.hello.GetPlatform() != "openwrt" || !slices.Contains(s.hello.GetCapabilities(), wolCapability):
		return http.StatusUnprocessableEntity, "wol_unsupported", "The connected agent does not support OpenWrt Wake-on-LAN."
	default:
		return http.StatusOK, "", ""
	}
}

func wakeList(c *gin.Context) {
	id := nodeID(c)
	var items []model.OpenWrtWakeTarget
	if singleton.DB.Where("server_id = ?", id).Order("id").Find(&items).Error != nil {
		openWrtStorageError(c)
		return
	}
	s := gateway.get(id)
	_, reason, message := wakeReadiness(s)
	result := gin.H{
		"items": items, "connected": s != nil,
		"supported": reason == "", "available": reason == "",
	}
	if reason != "" {
		result["reason"], result["message"] = reason, message
	}
	c.JSON(http.StatusOK, result)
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
	id, err := strconv.ParseUint(c.Param("target"), 10, 63)
	if err != nil || id == 0 {
		openWrtError(c, http.StatusBadRequest, "invalid_target_id", "A positive wake target ID is required.")
		return item, false
	}
	result := singleton.DB.Where("id=? AND server_id=?", id, nodeID(c)).Limit(1).Find(&item)
	if result.Error != nil {
		openWrtStorageError(c)
		return item, false
	}
	if result.RowsAffected != 1 {
		openWrtError(c, http.StatusNotFound, "target_not_found", "Wake target not found on this server.")
		return item, false
	}
	return item, true
}

func saveWakeTarget(c *gin.Context) {
	var q struct{ Mac, Name string }
	if !wakeBody(c, &q) {
		openWrtError(c, http.StatusBadRequest, "invalid_target", "Expected a JSON object with a MAC address and optional name.")
		return
	}
	mac, name := wakeMAC(q.Mac), strings.TrimSpace(q.Name)
	if mac == "" || utf8.RuneCountInString(name) > 64 {
		openWrtError(c, http.StatusBadRequest, "invalid_target", "Provide a unicast MAC address and a name of at most 64 characters.")
		return
	}
	item := model.OpenWrtWakeTarget{ServerID: nodeID(c), Mac: mac, Name: name}
	if c.Request.Method == "POST" {
		if singleton.DB.Create(&item).Error != nil {
			openWrtError(c, http.StatusConflict, "target_conflict", "Unable to create the wake target. Check for a duplicate MAC address.")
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
			openWrtError(c, http.StatusConflict, "target_conflict", "Unable to update the wake target. Refresh the list and retry.")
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
		openWrtStorageError(c)
		return
	}
	c.Status(204)
}

func wakeTarget(c *gin.Context) {
	var q struct{ ID, Mac string }
	if !wakeBody(c, &q) || !requestID.MatchString(q.ID) {
		openWrtError(c, http.StatusBadRequest, "invalid_wake_request", "A valid request ID and target MAC address are required.")
		return
	}
	item, ok := wakeItem(c)
	if !ok {
		return
	}
	// Bind the click to the actual MAC shown, even across concurrent edits.
	if item.Mac != q.Mac || wakeMAC(q.Mac) == "" {
		openWrtError(c, http.StatusConflict, "target_changed", "The wake target has changed. Refresh the list and retry.")
		return
	}
	s := gateway.get(item.ServerID)
	if status, reason, message := wakeReadiness(s); reason != "" {
		openWrtError(c, status, reason, message)
		return
	}
	s.Lock()
	defer s.Unlock()
	if gateway.get(s.id) != s {
		openWrtError(c, http.StatusServiceUnavailable, "not_ready", "The agent session changed. Retry the wake request.")
		return
	}
	if len(s.pending) >= 16 {
		openWrtError(c, http.StatusTooManyRequests, "agent_busy", "Too many pending operations. Try again later.")
		return
	}
	var recent int64
	if singleton.DB.Model(&model.Operation{}).Where("server_id=? AND action=? AND target=? AND created_at>?", s.id, pb.Action_WAKE_ON_LAN.String(), item.Mac, time.Now().Add(-10*time.Second)).Count(&recent).Error != nil {
		openWrtStorageError(c)
		return
	}
	if recent != 0 {
		openWrtError(c, http.StatusTooManyRequests, "wake_rate_limited", "Wait 10 seconds between wake requests for this target.")
		return
	}
	// The browser never provides a probe destination. Agent checks the subnet again.
	var profile model.OpenWrtClientProfile
	if singleton.DB.Select("ip").Where("server_id=? AND mac=?", s.id, item.Mac).Limit(1).Find(&profile).Error != nil {
		openWrtStorageError(c)
		return
	}
	a := &pb.ManagementAction{Id: q.ID, Action: pb.Action_WAKE_ON_LAN, Key: item.Mac, Session: s.session}
	if ip := net.ParseIP(profile.IP).To4(); ip != nil {
		a.WolIpv4 = ip.String()
	}
	s.dispatchLocked(c, a, item.Mac, 110*time.Second)
}
