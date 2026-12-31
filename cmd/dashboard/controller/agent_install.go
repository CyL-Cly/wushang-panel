package controller

import (
	_ "embed"
	"net"
	"net/http"
	"strings"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/pkg/geoip"
	"github.com/gin-gonic/gin"
)

//go:embed install.sh
var posixAgentInstall string

//go:embed install.ps1
var windowsAgentInstall string

func installerForCountry(body, country string) string {
	if country == "" {
		return body
	}
	region := "direct"
	if country == "cn" {
		region = "cn"
	}
	return strings.Replace(body, "defaultRegion='auto'", "defaultRegion='"+region+"'", 1)
}

func registerAgentInstall(r *gin.Engine) {
	serve := func(body, contentType, filename string) gin.HandlerFunc {
		return func(c *gin.Context) {
			country, _ := geoip.Lookup(net.ParseIP(c.GetString(model.CtxKeyRealIPStr)))
			c.Header("Cache-Control", "private, max-age=60")
			c.Header("X-Content-Type-Options", "nosniff")
			c.Header("Content-Disposition", "inline; filename=\""+filename+"\"")
			c.Data(http.StatusOK, contentType, []byte(installerForCountry(body, country)))
		}
	}
	r.GET("/install.sh", serve(posixAgentInstall, "text/x-shellscript; charset=utf-8", "install.sh"))
	r.GET("/install.ps1", serve(windowsAgentInstall, "text/plain; charset=utf-8", "install.ps1"))
}
