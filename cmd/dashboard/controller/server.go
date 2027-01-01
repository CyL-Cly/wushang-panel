package controller

import (
	"slices"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/goccy/go-json"
	"gorm.io/gorm"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/pkg/tsdb"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

// List server
// @Summary List server
// @Security BearerAuth
// @Schemes
// @Tags auth required
// @Param id query uint false "Resource ID"
// @Produce json
// @Success 200 {object} model.CommonResponse[[]model.Server]
// @Router /server [get]
func listServer(c *gin.Context) ([]*model.Server, error) {
	// Every dashboard tab polls this endpoint; without singleflight a burst of
	// viewers arriving together each deep-copies the full runtime snapshot of
	// every server. Collapse concurrent callers that would see the same
	// inventory. No TTL: the result is shared only for the duration of the
	// in-flight call, so there is nothing that could go stale.
	res, err, _ := requestGroup.Do(serverListRequestKey(c), func() (any, error) {
		slist := singleton.ServerShared.GetSortedList()
		ssl := make([]*model.Server, 0, len(slist))
		for _, server := range slist {
			if server == nil {
				continue
			}
			runtime := server.RuntimeSnapshot()
			ssl = append(ssl, server.RuntimeCopy(runtime))
		}
		return ssl, nil
	})
	if err != nil {
		return nil, err
	}
	// Clone before returning: listHandlerWithETag's filter uses
	// slices.DeleteFunc in place. Concurrent same-key callers would otherwise
	// share the singleflight slice's backing array and race / panic on a nilled
	// tail entry inside HasPermission.
	shared := res.([]*model.Server)
	out := make([]*model.Server, len(shared))
	copy(out, shared)
	return out, nil
}

func serverListRequestKey(c *gin.Context) string {
	auth, ok := c.Get(model.CtxKeyAuthorizedUser)
	if !ok {
		return "list-server::guest"
	}
	user, ok := auth.(*model.User)
	if !ok || user == nil {
		return "list-server::guest"
	}
	base := "list-server::" + strconv.FormatBool(user.Role.IsAdmin()) + "::" + strconv.FormatUint(user.ID, 10)
	return base
}

// Edit server
// @Summary Edit server
// @Security BearerAuth
// @Schemes
// @Description Edit server
// @Tags auth required
// @Accept json
// @Param id path uint true "Server ID"
// @Param body body model.ServerForm true "ServerForm"
// @Produce json
// @Success 200 {object} model.CommonResponse[any]
// @Router /server/{id} [patch]
func updateServer(c *gin.Context) (any, error) {
	idStr := c.Param("id")
	id, err := strconv.ParseUint(idStr, 10, 64)
	if err != nil {
		return nil, err
	}
	var sf model.ServerForm
	if err := c.ShouldBindJSON(&sf); err != nil {
		return nil, err
	}

	if !singleton.DDNSShared.CheckPermission(c, slices.Values(sf.DDNSProfiles)) {
		return nil, singleton.Localizer.ErrorT("permission denied")
	}

	var s model.Server
	if err := singleton.DB.First(&s, id).Error; err != nil {
		return nil, singleton.Localizer.ErrorT("server id %d does not exist", id)
	}

	if !s.HasPermission(c) {
		return nil, singleton.Localizer.ErrorT("permission denied")
	}

	s.Name = sf.Name
	s.DisplayIndex = sf.DisplayIndex
	s.Note = sf.Note
	s.PublicNote = sf.PublicNote
	s.HideForGuest = sf.HideForGuest
	s.EnableDDNS = sf.EnableDDNS
	s.DDNSProfiles = sf.DDNSProfiles
	s.OverrideDDNSDomains = sf.OverrideDDNSDomains

	ddnsProfilesRaw, err := json.Marshal(s.DDNSProfiles)
	if err != nil {
		return nil, err
	}
	s.DDNSProfilesRaw = string(ddnsProfilesRaw)

	overrideDomainsRaw, err := json.Marshal(sf.OverrideDDNSDomains)
	if err != nil {
		return nil, err
	}
	s.OverrideDDNSDomainsRaw = string(overrideDomainsRaw)

	if err := singleton.DB.Save(&s).Error; err != nil {
		return nil, newGormError("%v", err)
	}

	rs, _ := singleton.ServerShared.Get(s.ID)
	s.CopyFromRunningServer(rs)
	singleton.ServerShared.Update(&s, "")

	return nil, nil
}

// Batch delete server
// @Summary Batch delete server
// @Security BearerAuth
// @Schemes
// @Description Batch delete server
// @Tags auth required
// @Accept json
// @param request body []uint64 true "id list"
// @Produce json
// @Success 200 {object} model.CommonResponse[any]
// @Router /batch-delete/server [post]
func batchDeleteServer(c *gin.Context) (any, error) {
	var servers []uint64
	if err := c.ShouldBindJSON(&servers); err != nil {
		return nil, err
	}

	if !singleton.ServerShared.CheckPermission(c, slices.Values(servers)) {
		return nil, singleton.Localizer.ErrorT("permission denied")
	}

	err := singleton.DB.Transaction(func(tx *gorm.DB) error {
		for _, table := range []any{&model.AccessIP{}, &model.AccessSetting{}, &model.SSHLogin{}, &model.SSHSetting{}} {
			if err := tx.Where("server_id IN ?", servers).Delete(table).Error; err != nil {
				return err
			}
		}
		if err := tx.Where("server_id IN ?", servers).Delete(&model.Device{}).Error; err != nil {
			return err
		}
		if err := singleton.OpenWrtShared.DeleteServers(tx, servers); err != nil {
			return err
		}
		if err := tx.Unscoped().Delete(&model.Server{}, "id in (?)", servers).Error; err != nil {
			return err
		}
		if err := tx.Unscoped().Delete(&model.ServerGroupServer{}, "server_id in (?)", servers).Error; err != nil {
			return err
		}
		return nil
	})

	if err != nil {
		return nil, newGormError("%v", err)
	}
	clearAccessMapResponseCache()

	singleton.AlertsLock.Lock()
	for _, sid := range servers {
		for _, alert := range singleton.Alerts {
			if singleton.AlertsCycleTransferStatsStore[alert.ID] != nil {
				delete(singleton.AlertsCycleTransferStatsStore[alert.ID].ServerName, sid)
				delete(singleton.AlertsCycleTransferStatsStore[alert.ID].Transfer, sid)
				delete(singleton.AlertsCycleTransferStatsStore[alert.ID].NextUpdate, sid)
			}
		}
	}
	singleton.DB.Unscoped().Delete(&model.Transfer{}, "server_id in (?)", servers)
	singleton.AlertsLock.Unlock()

	for _, id := range servers {
		gateway.revoke(id)
	}
	singleton.ServerShared.Delete(servers)
	return nil, nil
}

var serverMetricMap = map[string]tsdb.MetricType{
	"read": tsdb.MetricServerDiskRead, "write": tsdb.MetricServerDiskWrite,
	"cpu":              tsdb.MetricServerCPU,
	"memory":           tsdb.MetricServerMemory,
	"swap":             tsdb.MetricServerSwap,
	"disk":             tsdb.MetricServerDisk,
	"net_in_speed":     tsdb.MetricServerNetInSpeed,
	"net_out_speed":    tsdb.MetricServerNetOutSpeed,
	"net_in_transfer":  tsdb.MetricServerNetInTransfer,
	"net_out_transfer": tsdb.MetricServerNetOutTransfer,
	"load1":            tsdb.MetricServerLoad1,
	"load5":            tsdb.MetricServerLoad5,
	"load15":           tsdb.MetricServerLoad15,
	"tcp_conn":         tsdb.MetricServerTCPConn,
	"udp_conn":         tsdb.MetricServerUDPConn,
	"process_count":    tsdb.MetricServerProcessCount,
	"temperature":      tsdb.MetricServerTemperature,
	"uptime":           tsdb.MetricServerUptime,
	"gpu":              tsdb.MetricServerGPU,
}

// Keep the guest limit consistent across metrics, temperatures and probes.
func historyQueryPeriod(c *gin.Context) (tsdb.QueryPeriod, error) {
	period, err := tsdb.ParseQueryPeriod(c.Query("period"))
	if err != nil {
		return "", err
	}
	_, isMember := c.Get(model.CtxKeyAuthorizedUser)
	if !isMember && period != tsdb.Period1Hour && period != tsdb.Period1Day {
		return "", singleton.Localizer.ErrorT("unauthorized: only 1d data available for guests")
	}
	return period, nil
}

// Get server metrics history
// @Summary Get server metrics history
// @Security BearerAuth
// @Schemes
// @Description Get server metrics history for a specific server
// @Tags common
// @param id path uint true "Server ID"
// @param metric query string true "Metric name: cpu, memory, swap, disk, net_in_speed, net_out_speed, net_in_transfer, net_out_transfer, load1, load5, load15, tcp_conn, udp_conn, process_count, temperature, uptime, gpu"
// @param period query string false "Time period: 1h, 1d, 7d, 30d (default: 1d)"
// @Produce json
// @Success 200 {object} model.CommonResponse[model.ServerMetricsResponse]
// @Router /server/{id}/metrics [get]
func getServerMetrics(c *gin.Context) (*model.ServerMetricsResponse, error) {
	idStr := c.Param("id")
	serverID, err := strconv.ParseUint(idStr, 10, 64)
	if err != nil {
		return nil, err
	}

	server, ok := singleton.ServerShared.Get(serverID)
	if !ok {
		return nil, singleton.Localizer.ErrorT("server not found")
	}

	if !userCanViewServer(c, server) {
		return nil, singleton.Localizer.ErrorT("unauthorized")
	}

	metricName := c.Query("metric")
	metricType, ok := serverMetricMap[metricName]
	if !ok {
		return nil, singleton.Localizer.ErrorT("invalid metric name")
	}

	period, err := historyQueryPeriod(c)
	if err != nil {
		return nil, err
	}

	response := &model.ServerMetricsResponse{
		ServerID:   serverID,
		ServerName: server.Name,
		Metric:     metricName,
		DataPoints: make([]model.ServerMetricsDataPoint, 0),
	}

	if !singleton.TSDBEnabled() {
		return response, nil
	}

	points, err := singleton.TSDBShared.QueryServerMetrics(serverID, metricType, period)
	if err != nil {
		return nil, err
	}

	response.DataPoints = prepareMetricPoints(points, metricName, metricsMaxPoints(c))

	return nil, serveETagJSON(c, response, metricsCacheControl)
}

// Get server temperature history per sensor
// @Summary Get per-sensor temperature history
// @Security BearerAuth
// @Schemes
// @Description Get temperature history split by sensor so the dashboard can overlay the series
// @Tags common
// @param id path uint true "Server ID"
// @param period query string false "Time period: 1h, 1d, 7d, 30d (default: 1d)"
// @Produce json
// @Success 200 {object} model.CommonResponse[model.ServerMetricSeriesResponse]
// @Router /server/{id}/temperatures [get]
func getServerTemperatures(c *gin.Context) (*model.ServerMetricSeriesResponse, error) {
	idStr := c.Param("id")
	serverID, err := strconv.ParseUint(idStr, 10, 64)
	if err != nil {
		return nil, err
	}

	server, ok := singleton.ServerShared.Get(serverID)
	if !ok {
		return nil, singleton.Localizer.ErrorT("server not found")
	}

	if !userCanViewServer(c, server) {
		return nil, singleton.Localizer.ErrorT("unauthorized")
	}

	period, err := historyQueryPeriod(c)
	if err != nil {
		return nil, err
	}

	response := &model.ServerMetricSeriesResponse{
		ServerID:   serverID,
		ServerName: server.Name,
		Metric:     "temperature",
		Series:     make([]model.ServerMetricSeries, 0),
	}

	if !singleton.TSDBEnabled() {
		return response, nil
	}

	series, err := singleton.TSDBShared.QueryServerSensorTemperatures(serverID, period)
	if err != nil {
		return nil, err
	}

	maxPoints := metricsMaxPoints(c)
	for i := range series {
		series[i].DataPoints = prepareMetricPoints(series[i].DataPoints, "temperature", maxPoints)
	}
	response.Series = series

	return nil, serveETagJSON(c, response, metricsCacheControl)
}
