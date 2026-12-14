package controller

import (
	_ "embed"
	"net/http"

	"github.com/gin-gonic/gin"
)

//go:embed install.sh
var posixAgentInstall string

//go:embed install.ps1
var windowsAgentInstall string

func registerAgentInstall(r *gin.Engine) {
	serve := func(body, contentType, filename string) gin.HandlerFunc {
		return func(c *gin.Context) {
			c.Header("Cache-Control", "public, max-age=60")
			c.Header("X-Content-Type-Options", "nosniff")
			c.Header("Content-Disposition", "inline; filename=\""+filename+"\"")
			c.Data(http.StatusOK, contentType, []byte(body))
		}
	}
	r.GET("/install.sh", serve(posixAgentInstall, "text/x-shellscript; charset=utf-8", "install.sh"))
	r.GET("/install.ps1", serve(windowsAgentInstall, "text/plain; charset=utf-8", "install.ps1"))
}
