package controller

import (
	"net/http"
	"sort"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

// OpenWrtIngestHealth mirrors singleton.GetOpenWrtIngestStats with the public
// health-endpoint JSON field names.
type OpenWrtIngestHealth struct {
	ReportsOK        uint64 `json:"reports_ok"`
	ReportsFailed    uint64 `json:"reports_failed"`
	BusyRetries      uint64 `json:"busy_retries"`
	NoOpProfileSkips uint64 `json:"noop_profile_skips"`
}

// SystemHealthResponse is the read-only admin system health payload.
// It contains aggregate metrics only: no filesystem paths, DSNs, or secrets.
type SystemHealthResponse struct {
	Version            string                  `json:"version"`
	UptimeSec          int64                   `json:"uptime_sec"`
	Runtime            singleton.RuntimeHealth `json:"runtime"`
	SQLite             singleton.SQLiteHealth  `json:"sqlite"`
	TSDB               singleton.TSDBHealth    `json:"tsdb"`
	Fleet              singleton.FleetHealth   `json:"fleet"`
	OpenWrtIngest      OpenWrtIngestHealth     `json:"openwrt_ingest"`
	UpgradeDiagnostics []AgentUpgradeDiag      `json:"upgrade_diagnostics"`
}

func collectSystemHealth() SystemHealthResponse {
	ingest := singleton.GetOpenWrtIngestStats()
	diagMap := GetUpgradeDiagnostics()
	diags := make([]AgentUpgradeDiag, 0, len(diagMap))
	for _, d := range diagMap {
		diags = append(diags, d)
	}
	sort.Slice(diags, func(i, j int) bool { return diags[i].ServerID < diags[j].ServerID })

	uptime := time.Now().Unix() - int64(singleton.DashboardBootTime)
	if uptime < 0 {
		uptime = 0
	}

	return SystemHealthResponse{
		Version:   singleton.Version,
		UptimeSec: uptime,
		Runtime:   singleton.CollectRuntimeHealth(),
		SQLite:    singleton.CollectSQLiteHealth(singleton.DB),
		TSDB:      singleton.CollectTSDBHealth(),
		Fleet:     singleton.CollectFleetHealth(singleton.DB),
		OpenWrtIngest: OpenWrtIngestHealth{
			ReportsOK:        ingest.ReportsOK,
			ReportsFailed:    ingest.ReportsFailed,
			BusyRetries:      ingest.BusyRetries,
			NoOpProfileSkips: ingest.NoOpProfileSkips,
		},
		UpgradeDiagnostics: diags,
	}
}

// getSystemHealth 返回只读系统健康摘要，仅管理员可访问。
// 鉴权链路由 controller.go 的 /api/v2 会话 JWT + CSRF + 管理员守卫提供。
// @Router /api/v2/system/health [get]
func getSystemHealth(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, collectSystemHealth())
}
