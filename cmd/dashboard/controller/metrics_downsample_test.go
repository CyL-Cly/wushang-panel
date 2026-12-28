package controller

import (
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/pkg/i18n"
	"github.com/CyL-Cly/wushang-panel/pkg/tsdb"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

func makeCPUPoints(n int, baseTS int64) []model.ServerMetricsDataPoint {
	points := make([]model.ServerMetricsDataPoint, n)
	for i := range points {
		points[i] = model.ServerMetricsDataPoint{
			Timestamp: baseTS + int64(i)*30_000,
			Value:     20 + 8*math.Sin(float64(i)/45) + float64(i%17)*0.01234567890123,
		}
	}
	return points
}

func pointValues(points []model.ServerMetricsDataPoint) (minV, maxV float64) {
	if len(points) == 0 {
		return 0, 0
	}
	minV, maxV = points[0].Value, points[0].Value
	for _, p := range points[1:] {
		if p.Value < minV {
			minV = p.Value
		}
		if p.Value > maxV {
			maxV = p.Value
		}
	}
	return minV, maxV
}

func hasExactPoint(points []model.ServerMetricsDataPoint, target model.ServerMetricsDataPoint) bool {
	return slices.ContainsFunc(points, func(p model.ServerMetricsDataPoint) bool {
		return p == target
	})
}

func TestDownsampleMetricPointsPeakPreservation(t *testing.T) {
	points := makeCPUPoints(2880, 1_760_000_000_000)
	points[0].Value = 42.424242424242
	points[len(points)-1].Value = 38.123456789012
	points[777].Value = 0.1   // sharp dip
	points[1400].Value = 99.9 // sharp spike
	orig := slices.Clone(points)

	out := downsampleMetricPoints(points, 360)

	require.LessOrEqual(t, len(out), 360)
	require.GreaterOrEqual(t, len(out), 2)
	require.Equal(t, orig[0], out[0], "exact first point must be preserved")
	require.Equal(t, orig[len(orig)-1], out[len(out)-1], "exact last point must be preserved")
	require.True(t, hasExactPoint(out, orig[777]), "sharp dip 0.1 must survive with exact timestamp")
	require.True(t, hasExactPoint(out, orig[1400]), "sharp spike 99.9 must survive with exact timestamp")

	minV, maxV := pointValues(out)
	require.Equal(t, 0.1, minV)
	require.Equal(t, 99.9, maxV)

	for i := 1; i < len(out); i++ {
		require.Greater(t, out[i].Timestamp, out[i-1].Timestamp, "output timestamps must be strictly increasing")
	}
	require.Equal(t, orig, points, "input slice must not be mutated")
}

func TestDownsampleMetricPointsSameBucketExtremaAndOrder(t *testing.T) {
	// Many points in a tiny range: a spike and dip inside the same bucket both survive.
	points := make([]model.ServerMetricsDataPoint, 200)
	for i := range points {
		points[i] = model.ServerMetricsDataPoint{Timestamp: 1000 + int64(i), Value: 50}
	}
	points[20] = model.ServerMetricsDataPoint{Timestamp: 1020, Value: 0.1}
	points[25] = model.ServerMetricsDataPoint{Timestamp: 1025, Value: 99.9}
	// Unsorted copy should also work without panicking.
	unsorted := slices.Clone(points)
	slices.Reverse(unsorted)
	out := downsampleMetricPoints(unsorted, 60)
	require.LessOrEqual(t, len(out), 60)
	minV, maxV := pointValues(out)
	require.Equal(t, 0.1, minV)
	require.Equal(t, 99.9, maxV)
	for i := 1; i < len(out); i++ {
		require.GreaterOrEqual(t, out[i].Timestamp, out[i-1].Timestamp)
	}
}

func TestDownsampleMetricPointsNoOpBelowBudget(t *testing.T) {
	points := makeCPUPoints(120, 1_760_000_000_000)
	require.Equal(t, points, downsampleMetricPoints(points, 120))
	require.Equal(t, points, downsampleMetricPoints(points, 360))
	require.Empty(t, downsampleMetricPoints(nil, 360))
	require.NotNil(t, downsampleMetricPoints(nil, 360), "empty data_points must serialize as [] not null")

	// Tiny budgets still never exceed maxPoints.
	big := makeCPUPoints(1000, 1_760_000_000_000)
	for _, budget := range []int{1, 2, 3, 4, 5, 59, 60} {
		require.LessOrEqual(t, len(downsampleMetricPoints(big, budget)), budget, "budget=%d", budget)
	}
}

func TestMetricsMaxPointsQueryParam(t *testing.T) {
	cases := map[string]int{
		"":             defaultMetricsMaxPoints,
		"60":           60,
		"120":          120,
		"360":          360,
		"1200":         1200,
		"1":            60,
		"0":            60,
		"-10":          60,
		"99999":        1200,
		"not-a-number": defaultMetricsMaxPoints,
	}
	for raw, want := range cases {
		c, _ := gin.CreateTestContext(httptest.NewRecorder())
		path := "/metrics"
		if raw != "" {
			path += "?max_points=" + raw
		}
		c.Request = httptest.NewRequest(http.MethodGet, path, nil)
		require.Equal(t, want, metricsMaxPoints(c), "max_points=%q", raw)
	}
}

func TestPrepareMetricPointsRoundingAndPrecisionSafety(t *testing.T) {
	points := []model.ServerMetricsDataPoint{
		{Timestamp: 1, Value: 1.9752263849123},
		{Timestamp: 2, Value: -0.001},
		{Timestamp: 3, Value: 99.9},
		{Timestamp: 4, Value: 0.1},
	}
	cpuOut := prepareMetricPoints(points, "cpu", 360)
	require.Equal(t, 1.98, cpuOut[0].Value)
	require.Equal(t, 0.0, cpuOut[1].Value)
	require.False(t, math.Signbit(cpuOut[1].Value), "must not emit -0")
	require.Equal(t, 99.9, cpuOut[2].Value)
	require.Equal(t, 0.1, cpuOut[3].Value)

	tempOut := prepareMetricPoints([]model.ServerMetricsDataPoint{{Timestamp: 1, Value: 54.123456789}, {Timestamp: 2, Value: -12.345}}, "temperature", 360)
	require.Equal(t, 54.12, tempOut[0].Value)
	require.Equal(t, -12.35, tempOut[1].Value)

	// Low-magnitude load averages and byte counters must keep exact precision.
	load := prepareMetricPoints([]model.ServerMetricsDataPoint{{Timestamp: 1, Value: 0.004123456789}}, "load1", 360)
	require.Equal(t, 0.004123456789, load[0].Value)
	mem := prepareMetricPoints([]model.ServerMetricsDataPoint{{Timestamp: 1, Value: 17179869184.333333}}, "memory", 360)
	require.Equal(t, 17179869184.333333, mem[0].Value)
}

func TestMetricsDownsamplePayloadSizeReduction(t *testing.T) {
	// 1d CPU: 2,880 points (30s buckets) with realistic float64 noise.
	cpuPoints := makeCPUPoints(2880, 1_760_000_000_000)
	rawCPUBody, err := json.Marshal(model.CommonResponse[model.ServerMetricsResponse]{
		Success: true,
		Data: model.ServerMetricsResponse{
			ServerID: 7, ServerName: "node-7", Metric: "cpu", DataPoints: cpuPoints,
		},
	})
	require.NoError(t, err)

	preparedCPU := prepareMetricPoints(cpuPoints, "cpu", defaultMetricsMaxPoints)
	downCPUBody, err := json.Marshal(model.CommonResponse[model.ServerMetricsResponse]{
		Success: true,
		Data: model.ServerMetricsResponse{
			ServerID: 7, ServerName: "node-7", Metric: "cpu", DataPoints: preparedCPU,
		},
	})
	require.NoError(t, err)
	cpuShrink := 1 - float64(len(downCPUBody))/float64(len(rawCPUBody))
	t.Logf("1d CPU (%d pts -> %d pts): raw=%d bytes, downsampled=%d bytes, reduction=%.2f%%",
		len(cpuPoints), len(preparedCPU), len(rawCPUBody), len(downCPUBody), cpuShrink*100)
	require.Greater(t, cpuShrink, 0.70, "1d CPU payload must shrink by more than 70%%")

	// Single-series aggregate temperature (prompt evidence: ~62 KB).
	tempRaw := makeCPUPoints(2880, 1_760_000_000_000)
	for i := range tempRaw {
		tempRaw[i].Value = 48 + 4*math.Sin(float64(i)/90) + float64(i%7)*0.0001234
	}
	rawTempBody, err := json.Marshal(model.CommonResponse[model.ServerMetricsResponse]{
		Success: true,
		Data: model.ServerMetricsResponse{
			ServerID: 2, ServerName: "node-2", Metric: "temperature", DataPoints: tempRaw,
		},
	})
	require.NoError(t, err)
	prepTemp := prepareMetricPoints(tempRaw, "temperature", defaultMetricsMaxPoints)
	downTempBody, err := json.Marshal(model.CommonResponse[model.ServerMetricsResponse]{
		Success: true,
		Data: model.ServerMetricsResponse{
			ServerID: 2, ServerName: "node-2", Metric: "temperature", DataPoints: prepTemp,
		},
	})
	require.NoError(t, err)
	tempShrink := 1 - float64(len(downTempBody))/float64(len(rawTempBody))
	t.Logf("1d temperature single-series (%d -> %d pts): raw=%d bytes, downsampled=%d bytes, reduction=%.2f%%",
		len(tempRaw), len(prepTemp), len(rawTempBody), len(downTempBody), tempShrink*100)
	require.Greater(t, tempShrink, 0.70)

	// Multi-sensor temperature series[] from commit 7457dc5 (4 sensors x 2880 pts).
	sensorNames := []string{"coretemp_cpu", "mt7915_phy0", "nvme0", "soc_thermal"}
	series := make([]model.ServerMetricSeries, 0, len(sensorNames))
	for sIdx, name := range sensorNames {
		pts := makeCPUPoints(2880, 1_760_000_000_000)
		for i := range pts {
			pts[i].Value = 42 + float64(sIdx)*6 + 3*math.Sin(float64(i)/60+float64(sIdx)) + float64(i%13)*0.000987654321
		}
		// Per-sensor peak and dip at distinct positions.
		pts[500+sIdx*200].Value = 80.5 + float64(sIdx)
		pts[900+sIdx*150].Value = 30.25 + float64(sIdx)
		series = append(series, model.ServerMetricSeries{Name: name, DataPoints: pts})
	}
	rawSeriesBody, err := json.Marshal(model.CommonResponse[model.ServerMetricSeriesResponse]{
		Success: true,
		Data: model.ServerMetricSeriesResponse{
			ServerID: 2, ServerName: "node-2", Metric: "temperature", Series: series,
		},
	})
	require.NoError(t, err)

	prepSeries := make([]model.ServerMetricSeries, len(series))
	for i, s := range series {
		prepSeries[i] = model.ServerMetricSeries{
			Name:       s.Name,
			DataPoints: prepareMetricPoints(s.DataPoints, "temperature", defaultMetricsMaxPoints),
		}
	}
	downSeriesBody, err := json.Marshal(model.CommonResponse[model.ServerMetricSeriesResponse]{
		Success: true,
		Data: model.ServerMetricSeriesResponse{
			ServerID: 2, ServerName: "node-2", Metric: "temperature", Series: prepSeries,
		},
	})
	require.NoError(t, err)
	seriesShrink := 1 - float64(len(downSeriesBody))/float64(len(rawSeriesBody))
	t.Logf("1d multi-sensor temperature (%d series x %d pts -> %d pts each): raw=%d bytes, downsampled=%d bytes, reduction=%.2f%%",
		len(series), len(series[0].DataPoints), len(prepSeries[0].DataPoints), len(rawSeriesBody), len(downSeriesBody), seriesShrink*100)
	require.Greater(t, seriesShrink, 0.70)

	// 7457dc5 schema compatibility: decode with stdlib json into frontend-shaped struct.
	var decoded struct {
		Success bool `json:"success"`
		Data    struct {
			ServerID   uint64 `json:"server_id"`
			ServerName string `json:"server_name"`
			Metric     string `json:"metric"`
			Series     []struct {
				Name       string `json:"name"`
				DataPoints []struct {
					TS    int64   `json:"ts"`
					Value float64 `json:"value"`
				} `json:"data_points"`
			} `json:"series"`
		} `json:"data"`
	}
	require.NoError(t, json.Unmarshal(downSeriesBody, &decoded))
	require.True(t, decoded.Success)
	require.Equal(t, "temperature", decoded.Data.Metric)
	require.Len(t, decoded.Data.Series, len(sensorNames))
	for i, s := range decoded.Data.Series {
		require.Equal(t, sensorNames[i], s.Name)
		require.NotNil(t, s.DataPoints)
		require.LessOrEqual(t, len(s.DataPoints), defaultMetricsMaxPoints)
		minV, maxV := pointValues(prepSeries[i].DataPoints)
		rawMin, rawMax := pointValues(series[i].DataPoints)
		require.Equal(t, roundMetricValue2(rawMin), minV)
		require.Equal(t, roundMetricValue2(rawMax), maxV)
	}
	require.Contains(t, string(downSeriesBody), `"series":`)
	emptySeriesBody, err := json.Marshal(model.ServerMetricSeriesResponse{Metric: "temperature", Series: make([]model.ServerMetricSeries, 0)})
	require.NoError(t, err)
	require.Contains(t, string(emptySeriesBody), `"series":[]`)
}

func TestServeETagJSONOverHTTP(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r2 := gin.New()
	r2.GET("/api/v1/server/:id/metrics", commonHandler(func(c *gin.Context) (*model.ServerMetricsResponse, error) {
		pts := prepareMetricPoints(makeCPUPoints(2880, 1_760_000_000_000), "cpu", metricsMaxPoints(c))
		resp := &model.ServerMetricsResponse{ServerID: 7, Metric: "cpu", DataPoints: pts}
		return nil, serveETagJSON(c, resp, metricsCacheControl)
	}))

	get := func(target, inm string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, target, nil)
		if inm != "" {
			req.Header.Set("If-None-Match", inm)
		}
		r2.ServeHTTP(w, req)
		return w
	}

	first := get("/api/v1/server/7/metrics?metric=cpu&period=1d", "")
	require.Equal(t, http.StatusOK, first.Code)
	etag := first.Header().Get("ETag")
	require.NotEmpty(t, etag)
	require.Contains(t, first.Header().Get("Cache-Control"), "private")
	require.Contains(t, first.Header().Get("Vary"), "Authorization")

	notMod := get("/api/v1/server/7/metrics?metric=cpu&period=1d", etag)
	require.Equal(t, http.StatusNotModified, notMod.Code)
	require.Zero(t, notMod.Body.Len())
	require.Equal(t, etag, notMod.Header().Get("ETag"))

	otherParam := get("/api/v1/server/7/metrics?metric=cpu&period=1d&max_points=60", etag)
	require.Equal(t, http.StatusOK, otherParam.Code)
	require.NotEqual(t, etag, otherParam.Header().Get("ETag"))
}

func setupOverviewTestEnv(t *testing.T) *gin.Engine {
	t.Helper()
	originalDB := singleton.DB
	originalServer := singleton.ServerShared
	originalLocalizer := singleton.Localizer
	if singleton.Localizer == nil {
		singleton.Localizer = i18n.NewLocalizer("en_US", "nezha", "translations", i18n.Translations)
	}

	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	sqlDB, err := db.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1)
	require.NoError(t, db.AutoMigrate(&model.AlertEvent{}, &model.Transfer{}))

	singleton.DB = db
	sc := singleton.NewEmptyServerClassForTest()
	sc.InsertForTest(&model.Server{Common: model.Common{ID: 1}, Name: "public-a", UUID: "uuid-public-a", HideForGuest: false})
	sc.InsertForTest(&model.Server{Common: model.Common{ID: 2, UserID: 42}, Name: "private-owner42", UUID: "uuid-private-2", HideForGuest: true})
	sc.InsertForTest(&model.Server{Common: model.Common{ID: 3, UserID: 99}, Name: "private-owner99", UUID: "uuid-private-3", HideForGuest: true})
	singleton.ServerShared = sc

	require.NoError(t, db.Create(&model.AlertEvent{ServerID: 1, Name: "cpu_high"}).Error)
	require.NoError(t, db.Create(&model.AlertEvent{ServerID: 2, Name: "temp_high"}).Error)

	clearOverviewResponseCache()
	t.Cleanup(func() {
		clearOverviewResponseCache()
		_ = sqlDB.Close()
		singleton.DB = originalDB
		singleton.ServerShared = originalServer
		singleton.Localizer = originalLocalizer
	})

	gin.SetMode(gin.TestMode)
	r := gin.New()
	// Exact route wiring from controller.go: commonHandler(getOverview).
	r.GET("/api/v1/overview", func(c *gin.Context) {
		switch c.GetHeader("X-Test-Viewer") {
		case "admin":
			c.Set(model.CtxKeyAuthorizedUser, &model.User{Common: model.Common{ID: 1}, Role: model.RoleAdmin})
		case "member42":
			c.Set(model.CtxKeyAuthorizedUser, &model.User{Common: model.Common{ID: 42}, Role: model.RoleMember})
		case "member7":
			c.Set(model.CtxKeyAuthorizedUser, &model.User{Common: model.Common{ID: 7}, Role: model.RoleMember})
		}
		commonHandler(getOverview)(c)
	})
	return r
}

func expireOverviewCacheNow() {
	overviewResponseCache.Lock()
	for k, e := range overviewResponseCache.entries {
		e.expiresAt = time.Now().Add(-time.Second)
		overviewResponseCache.entries[k] = e
	}
	overviewResponseCache.Unlock()
}

func doOverviewReq(r *gin.Engine, viewer, ifNoneMatch string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/overview", nil)
	if viewer != "" {
		req.Header.Set("X-Test-Viewer", viewer)
	}
	if ifNoneMatch != "" {
		req.Header.Set("If-None-Match", ifNoneMatch)
	}
	r.ServeHTTP(w, req)
	return w
}

func decodeOverviewKeys(t *testing.T, body []byte) (map[uint64]singleton.Overview, map[string]bool) {
	t.Helper()
	var resp struct {
		Success bool                          `json:"success"`
		Data    map[uint64]singleton.Overview `json:"data"`
	}
	require.NoError(t, json.Unmarshal(body, &resp))
	require.True(t, resp.Success, "body=%s", string(body))
	keys := make(map[string]bool, len(resp.Data))
	for k := range resp.Data {
		keys[strconv.FormatUint(k, 10)] = true
	}
	return resp.Data, keys
}

func TestOverviewETag304AndGuestAdminIsolation(t *testing.T) {
	r := setupOverviewTestEnv(t)

	// Admin sees all three servers and gets weak ETag + no-cache + Vary.
	adminFirst := doOverviewReq(r, "admin", "")
	require.Equal(t, http.StatusOK, adminFirst.Code)
	adminETag := adminFirst.Header().Get("ETag")
	require.True(t, strings.HasPrefix(adminETag, `W/"`), "want weak ETag, got %q", adminETag)
	require.Contains(t, adminFirst.Header().Get("Cache-Control"), "no-cache")
	require.Contains(t, adminFirst.Header().Get("Vary"), "Authorization")
	require.Contains(t, adminFirst.Header().Get("Vary"), "Cookie")
	adminData, adminKeys := decodeOverviewKeys(t, adminFirst.Body.Bytes())
	require.Equal(t, map[string]bool{"1": true, "2": true, "3": true}, adminKeys)
	require.Equal(t, 1, adminData[2].Alerts, "unresolved alert count preserved")

	// Admin revalidation with matching ETag -> 304 and empty body.
	admin304 := doOverviewReq(r, "admin", adminETag)
	require.Equal(t, http.StatusNotModified, admin304.Code)
	require.Zero(t, admin304.Body.Len())
	require.Equal(t, adminETag, admin304.Header().Get("ETag"))
	require.Contains(t, admin304.Header().Get("Cache-Control"), "no-cache")

	// List-form If-None-Match also works.
	require.Equal(t, http.StatusNotModified, doOverviewReq(r, "admin", `"other", `+adminETag).Code)

	// Guest never sees hide_for_guest servers, even when presenting admin's ETag.
	guestFirst := doOverviewReq(r, "", "")
	require.Equal(t, http.StatusOK, guestFirst.Code)
	guestETag := guestFirst.Header().Get("ETag")
	require.NotEqual(t, adminETag, guestETag)
	_, guestKeys := decodeOverviewKeys(t, guestFirst.Body.Bytes())
	require.Equal(t, map[string]bool{"1": true}, guestKeys)

	guestWithAdminETag := doOverviewReq(r, "", adminETag)
	require.Equal(t, http.StatusOK, guestWithAdminETag.Code, "guest must not get 304 from admin's ETag")
	_, gk2 := decodeOverviewKeys(t, guestWithAdminETag.Body.Bytes())
	require.Equal(t, map[string]bool{"1": true}, gk2)
	require.Equal(t, http.StatusNotModified, doOverviewReq(r, "", guestETag).Code)

	// Member 7 does not own hidden servers -> sees only server 1, even with member42's ETag.
	member7First := doOverviewReq(r, "member7", "")
	_, m7Keys := decodeOverviewKeys(t, member7First.Body.Bytes())
	require.Equal(t, map[string]bool{"1": true}, m7Keys)

	// Owner member42 sees own hidden server 2, but NOT user 99's hidden server 3.
	member42First := doOverviewReq(r, "member42", "")
	require.Equal(t, http.StatusOK, member42First.Code)
	member42ETag := member42First.Header().Get("ETag")
	_, m42Keys := decodeOverviewKeys(t, member42First.Body.Bytes())
	require.Equal(t, map[string]bool{"1": true, "2": true}, m42Keys)

	m7WithM42ETag := doOverviewReq(r, "member7", member42ETag)
	require.Equal(t, http.StatusOK, m7WithM42ETag.Code)
	_, m7Keys2 := decodeOverviewKeys(t, m7WithM42ETag.Body.Bytes())
	require.Equal(t, map[string]bool{"1": true}, m7Keys2)

	// Within TTL, cache serves identical body; after data change + TTL expiry, new ETag and fresh counts.
	require.Equal(t, adminFirst.Body.String(), doOverviewReq(r, "admin", "").Body.String())
	require.NoError(t, singleton.DB.Create(&model.AlertEvent{ServerID: 1, Name: "mem_high"}).Error)
	// Also add a new hidden server to ensure membership changes take effect post-TTL without guest leaks.
	singleton.ServerShared.InsertForTest(&model.Server{Common: model.Common{ID: 4, UserID: 99}, Name: "late-private", UUID: "uuid-late-private", HideForGuest: true})

	cachedStill := doOverviewReq(r, "", guestETag)
	require.Equal(t, http.StatusNotModified, cachedStill.Code, "short-TTL cache still valid before expiry")

	expireOverviewCacheNow()
	guestAfter := doOverviewReq(r, "", guestETag)
	require.Equal(t, http.StatusOK, guestAfter.Code)
	require.NotEqual(t, guestETag, guestAfter.Header().Get("ETag"))
	guestAfterData, guestAfterKeys := decodeOverviewKeys(t, guestAfter.Body.Bytes())
	require.Equal(t, map[string]bool{"1": true}, guestAfterKeys, "guest never sees hide_for_guest servers after cache refresh")
	require.Equal(t, 2, guestAfterData[1].Alerts, "fresh alert counts after TTL refresh")

	adminAfter := doOverviewReq(r, "admin", adminETag)
	require.Equal(t, http.StatusOK, adminAfter.Code)
	_, adminAfterKeys := decodeOverviewKeys(t, adminAfter.Body.Bytes())
	require.Equal(t, map[string]bool{"1": true, "2": true, "3": true, "4": true}, adminAfterKeys)
}

func TestOverviewConcurrentSingleFlightViewerIsolation(t *testing.T) {
	r := setupOverviewTestEnv(t)
	expireOverviewCacheNow()

	type viewerCase struct {
		viewer string
		keys   map[string]bool
	}
	cases := []viewerCase{
		{"admin", map[string]bool{"1": true, "2": true, "3": true}},
		{"", map[string]bool{"1": true}},
		{"member42", map[string]bool{"1": true, "2": true}},
		{"member7", map[string]bool{"1": true}},
	}

	var wg sync.WaitGroup
	errCh := make(chan error, 64)
	for i := 0; i < 64; i++ {
		vc := cases[i%len(cases)]
		wg.Add(1)
		go func() {
			defer wg.Done()
			w := doOverviewReq(r, vc.viewer, "")
			if w.Code != http.StatusOK {
				errCh <- fmt.Errorf("viewer %q status %d", vc.viewer, w.Code)
				return
			}
			var resp struct {
				Data map[uint64]singleton.Overview `json:"data"`
			}
			if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
				errCh <- err
				return
			}
			got := make(map[string]bool, len(resp.Data))
			for k := range resp.Data {
				got[strconv.FormatUint(k, 10)] = true
			}
			if len(got) != len(vc.keys) {
				errCh <- fmt.Errorf("viewer %q keys %v want %v", vc.viewer, got, vc.keys)
				return
			}
			for k := range vc.keys {
				if !got[k] {
					errCh <- fmt.Errorf("viewer %q missing key %s", vc.viewer, k)
					return
				}
			}
		}()
	}
	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatal(err)
	}
}

func TestServerMetricsAndTemperaturesRealTSDBDownsampleETag(t *testing.T) {
	gin.SetMode(gin.TestMode)
	originalTSDB := singleton.TSDBShared
	originalServer := singleton.ServerShared
	originalLocalizer := singleton.Localizer
	if singleton.Localizer == nil {
		singleton.Localizer = i18n.NewLocalizer("en_US", "nezha", "translations", i18n.Translations)
	}

	dir := t.TempDir()
	db, err := tsdb.Open(&tsdb.Config{
		DataPath:           filepath.Join(dir, "tsdb"),
		RetentionDays:      1,
		MinFreeDiskSpaceGB: 1,
		MaxMemoryMB:        64,
		DedupInterval:      time.Second,
		WriteBufferSize:    200_000,
	})
	require.NoError(t, err)
	t.Cleanup(func() {
		_ = db.Close()
		singleton.TSDBShared = originalTSDB
		singleton.ServerShared = originalServer
		singleton.Localizer = originalLocalizer
	})

	singleton.TSDBShared = db
	sc := singleton.NewEmptyServerClassForTest()
	sc.InsertForTest(&model.Server{Common: model.Common{ID: 7}, Name: "node-7", UUID: "uuid-node-7"})
	singleton.ServerShared = sc

	const total = 2880
	end := time.Now().Add(-2 * time.Second).Truncate(30 * time.Second)
	sensors := []string{"coretemp", "nvme", "phy0"}
	for i := 0; i < total; i++ {
		cpu := 20 + 10*math.Sin(float64(i)/40) + float64(i%11)*0.013579246801
		if i == 777 {
			cpu = 0.1
		}
		if i == 1400 {
			cpu = 99.9
		}
		sList := make([]model.SensorTemperature, 0, len(sensors))
		for sIdx, name := range sensors {
			temp := 40 + float64(sIdx)*8 + 3*math.Sin(float64(i)/55) + float64(i%9)*0.001234567
			if name == "nvme" && i == 1999 {
				temp = 88.88
			}
			sList = append(sList, model.SensorTemperature{Name: name, Temperature: temp})
		}
		require.NoError(t, db.WriteServerMetrics(&tsdb.ServerMetrics{
			ServerID: 7, Timestamp: end.Add(time.Duration(i-total+1) * 30 * time.Second),
			CPU: cpu, Temperature: 50, Sensors: sList,
		}))
	}
	db.Flush()

	// Confirm TSDB produced the raw 1d point density we expect to downsample.
	rawCPU, err := db.QueryServerMetrics(7, tsdb.MetricServerCPU, tsdb.Period1Day)
	require.NoError(t, err)
	require.Greater(t, len(rawCPU), 2000)

	r := gin.New()
	r.GET("/api/v1/server/:id/metrics", commonHandler(getServerMetrics))
	r.GET("/api/v1/server/:id/temperatures", commonHandler(getServerTemperatures))

	// 1. Single-series CPU default downsample + rounding + ETag/304.
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/v1/server/7/metrics?metric=cpu&period=1d", nil))
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	etag := w.Header().Get("ETag")
	require.NotEmpty(t, etag)

	var cpuResp struct {
		Success bool                        `json:"success"`
		Data    model.ServerMetricsResponse `json:"data"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &cpuResp))
	require.True(t, cpuResp.Success)
	require.Equal(t, "cpu", cpuResp.Data.Metric)
	require.LessOrEqual(t, len(cpuResp.Data.DataPoints), defaultMetricsMaxPoints)
	require.Greater(t, len(cpuResp.Data.DataPoints), 100)

	// Measure raw equivalent JSON size vs HTTP body size on the same TSDB output.
	rawEquiv, err := json.Marshal(model.CommonResponse[model.ServerMetricsResponse]{
		Success: true,
		Data: model.ServerMetricsResponse{
			ServerID: 7, ServerName: "node-7", Metric: "cpu", DataPoints: rawCPU,
		},
	})
	require.NoError(t, err)
	shrink := 1 - float64(w.Body.Len())/float64(len(rawEquiv))
	t.Logf("HTTP real-TSDB 1d CPU: raw=%d pts (%d B) -> HTTP body=%d B (%d pts), reduction=%.2f%%",
		len(rawCPU), len(rawEquiv), w.Body.Len(), len(cpuResp.Data.DataPoints), shrink*100)
	require.Greater(t, shrink, 0.70)

	_, maxV := pointValues(cpuResp.Data.DataPoints)
	require.Equal(t, 99.9, maxV, "CPU 99.9 spike survives TSDB query + HTTP downsample")
	minV, _ := pointValues(cpuResp.Data.DataPoints)
	require.Equal(t, 0.1, minV, "CPU 0.1 dip survives TSDB query + HTTP downsample")

	notMod := httptest.NewRecorder()
	req304 := httptest.NewRequest(http.MethodGet, "/api/v1/server/7/metrics?metric=cpu&period=1d", nil)
	req304.Header.Set("If-None-Match", etag)
	r.ServeHTTP(notMod, req304)
	require.Equal(t, http.StatusNotModified, notMod.Code)
	require.Zero(t, notMod.Body.Len())

	// max_points clamping on real handler.
	w60 := httptest.NewRecorder()
	r.ServeHTTP(w60, httptest.NewRequest(http.MethodGet, "/api/v1/server/7/metrics?metric=cpu&period=1d&max_points=60", nil))
	require.Equal(t, http.StatusOK, w60.Code)
	var cpu60 model.CommonResponse[model.ServerMetricsResponse]
	require.NoError(t, json.Unmarshal(w60.Body.Bytes(), &cpu60))
	require.LessOrEqual(t, len(cpu60.Data.DataPoints), 60)

	// 2. Multi-sensor temperatures endpoint (7457dc5 series[]).
	wt := httptest.NewRecorder()
	r.ServeHTTP(wt, httptest.NewRequest(http.MethodGet, "/api/v1/server/7/temperatures?period=1d", nil))
	require.Equal(t, http.StatusOK, wt.Code, wt.Body.String())
	tempETag := wt.Header().Get("ETag")
	require.NotEmpty(t, tempETag)

	var tempResp model.CommonResponse[model.ServerMetricSeriesResponse]
	require.NoError(t, json.Unmarshal(wt.Body.Bytes(), &tempResp))
	require.True(t, tempResp.Success)
	require.Equal(t, "temperature", tempResp.Data.Metric)
	require.Len(t, tempResp.Data.Series, 3)
	gotNames := make([]string, 0, 3)
	foundNVMePeak := false
	for _, s := range tempResp.Data.Series {
		gotNames = append(gotNames, s.Name)
		require.NotNil(t, s.DataPoints)
		require.LessOrEqual(t, len(s.DataPoints), defaultMetricsMaxPoints)
		for _, p := range s.DataPoints {
			if p.Value == 88.88 {
				foundNVMePeak = true
			}
		}
	}
	require.Equal(t, sensors, gotNames, "series names and sorted order preserved")
	require.True(t, foundNVMePeak, "nvme 88.88 spike preserved in series[]")

	wt304 := httptest.NewRecorder()
	reqT304 := httptest.NewRequest(http.MethodGet, "/api/v1/server/7/temperatures?period=1d", nil)
	reqT304.Header.Set("If-None-Match", tempETag)
	r.ServeHTTP(wt304, reqT304)
	require.Equal(t, http.StatusNotModified, wt304.Code)
	require.Zero(t, wt304.Body.Len())

	// An hour sliced out of the 360-point day would only have ~15 samples.
	// Query the hour first so even a guest gets every available 30s bucket.
	checkHour := func(points []model.ServerMetricsDataPoint) {
		t.Helper()
		require.InDelta(t, 120, len(points), 1)
		require.Equal(t, end.UnixMilli(), points[len(points)-1].Timestamp)
		for i := 1; i < len(points); i++ {
			require.Equal(t, int64(30_000), points[i].Timestamp-points[i-1].Timestamp)
		}
	}
	hour := httptest.NewRecorder()
	r.ServeHTTP(hour, httptest.NewRequest(http.MethodGet, "/api/v1/server/7/metrics?metric=cpu&period=1h", nil))
	var cpuHour model.CommonResponse[model.ServerMetricsResponse]
	require.NoError(t, json.Unmarshal(hour.Body.Bytes(), &cpuHour))
	require.True(t, cpuHour.Success, cpuHour.Error)
	checkHour(cpuHour.Data.DataPoints)

	hourTemps := httptest.NewRecorder()
	r.ServeHTTP(hourTemps, httptest.NewRequest(http.MethodGet, "/api/v1/server/7/temperatures?period=1h", nil))
	var tempsHour model.CommonResponse[model.ServerMetricSeriesResponse]
	require.NoError(t, json.Unmarshal(hourTemps.Body.Bytes(), &tempsHour))
	require.True(t, tempsHour.Success, tempsHour.Error)
	require.Len(t, tempsHour.Data.Series, len(sensors))
	for _, series := range tempsHour.Data.Series {
		checkHour(series.DataPoints)
	}

	// Guest period restriction is unchanged (7d rejected for guests).
	wg7 := httptest.NewRecorder()
	r.ServeHTTP(wg7, httptest.NewRequest(http.MethodGet, "/api/v1/server/7/metrics?metric=cpu&period=7d", nil))
	require.Equal(t, http.StatusOK, wg7.Code)
	var errResp model.CommonResponse[any]
	require.NoError(t, json.Unmarshal(wg7.Body.Bytes(), &errResp))
	require.False(t, errResp.Success)
	require.NotEmpty(t, errResp.Error)
}
