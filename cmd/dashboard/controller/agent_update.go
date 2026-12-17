package controller

import (
	"net/http"
	"regexp"
	"slices"
	"time"

	pb "github.com/CyL-Cly/wushang-panel/protocol"
	"github.com/gin-gonic/gin"
)

type pendingUpdate struct {
	id    string
	reply chan *pb.UpdateCheckResult
}

var agentReleaseVersion = regexp.MustCompile(`^[0-9]{1,10}\.[0-9]{1,10}\.[0-9]{1,10}$`)

func (s *deviceSession) handleUpdateResult(result *pb.UpdateCheckResult) {
	s.Lock()
	defer s.Unlock()
	if s.update == nil || s.update.id != result.GetId() {
		return
	}
	select {
	case s.update.reply <- result:
	default:
	}
}

func checkAgentUpdate(c *gin.Context) {
	s := gateway.get(nodeID(c))
	if s == nil {
		c.AbortWithStatus(http.StatusServiceUnavailable)
		return
	}
	if !slices.Contains(s.hello.GetCapabilities(), "update-check-v1") {
		c.JSON(http.StatusOK, gin.H{"status": "unsupported"})
		return
	}
	req := &pendingUpdate{id: token()[:32], reply: make(chan *pb.UpdateCheckResult, 1)}
	s.Lock()
	if s.update != nil {
		s.Unlock()
		c.JSON(http.StatusOK, gin.H{"status": "busy"})
		return
	}
	s.update = req
	s.Unlock()
	defer func() {
		s.Lock()
		s.update = nil
		s.Unlock()
	}()
	// Never forward browser input. The Agent chooses and verifies the release.
	frame := &pb.Frame{Body: &pb.Frame_UpdateCheck{UpdateCheck: &pb.UpdateCheck{Id: req.id}}}
	if gateway.get(s.id) != s || s.send(frame) != nil {
		c.AbortWithStatus(http.StatusServiceUnavailable)
		return
	}
	select {
	case res := <-req.reply:
		if res == nil {
			c.JSON(http.StatusOK, gin.H{"status": "unknown"})
			return
		}
		switch res.Status {
		case "current", "manual", "requested":
			if agentReleaseVersion.MatchString(res.Latest) {
				c.JSON(http.StatusOK, gin.H{"status": res.Status, "latest": res.Latest})
				return
			}
		case "disabled", "busy", "failed":
			c.JSON(http.StatusOK, gin.H{"status": res.Status})
			return
		}
		c.AbortWithStatus(http.StatusBadGateway)
	case <-time.After(20 * time.Second):
		c.JSON(http.StatusOK, gin.H{"status": "unknown"})
	case <-c.Request.Context().Done():
	}
}
