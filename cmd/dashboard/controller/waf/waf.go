package waf

import (
	_ "embed"
	"net/http"
	"net/netip"
	"strings"

	"github.com/gin-gonic/gin"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

//go:embed waf.html
var errorPageTemplate string

func TrustedProxy(ip netip.Addr) bool {
	if !ip.IsValid() || singleton.Conf == nil {
		return false
	}
	for _, entry := range singleton.Conf.TrustedProxies {
		network, err := netip.ParsePrefix(strings.TrimSpace(entry))
		if err == nil && network.Contains(ip.Unmap()) {
			return true
		}
	}
	return false
}

func requestIP(c *gin.Context) string {
	peer, err := netip.ParseAddr(c.RemoteIP())
	if err != nil {
		return c.RemoteIP()
	}
	fallback := peer.Unmap().String()
	if !TrustedProxy(peer) {
		return fallback
	}
	header := singleton.Conf.RealIPHeader(strings.HasPrefix(c.Request.URL.Path, "/api/v2/agent/"))
	if header == "" || header == model.ConfigUsePeerIP {
		return fallback
	}
	raw := strings.Join(c.Request.Header.Values(header), ",")
	if len(raw) > 4096 {
		return fallback
	}
	hops := strings.Split(raw, ",")
	for i := len(hops) - 1; i >= 0; i-- {
		hop, err := netip.ParseAddr(strings.TrimSpace(hops[i]))
		if err != nil || hop.Zone() != "" {
			return fallback
		}
		if !TrustedProxy(hop) {
			return hop.Unmap().String()
		}
	}
	return fallback
}

func RealIp(c *gin.Context) {
	c.Set(model.CtxKeyRealIPStr, requestIP(c))
	c.Next()
}

func Waf(c *gin.Context) {
	// Automatic bans are limited to the relevant authentication flow. Manual bans apply site-wide.
	var reason uint8
	switch c.FullPath() {
	case "/api/v1/login":
		reason = model.WAFBlockReasonTypeLoginFail
	case "/api/v2/agent/pair":
		reason = model.WAFBlockReasonTypeAgentAuthFail
	case "/api/v1/oauth2/callback":
		reason = model.WAFBlockReasonTypeBruteForceOauth2
	}
	if err := model.CheckIP(singleton.DB, c.GetString(model.CtxKeyRealIPStr), reason); err != nil {
		ShowBlockPage(c, err)
		return
	}
	c.Next()
}

func ShowBlockPage(c *gin.Context, err error) {
	var errMsg string
	if err != nil {
		errMsg = err.Error()
	} else {
		errMsg = "you were blocked by nezha WAF"
	}
	c.Writer.WriteHeader(http.StatusForbidden)
	c.Header("Content-Type", "text/html; charset=utf-8")
	c.Writer.WriteString(strings.Replace(errorPageTemplate, "{error}", errMsg, 1))
	c.Abort()
}
