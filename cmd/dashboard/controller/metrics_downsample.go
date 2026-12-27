package controller

import (
	"cmp"
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/goccy/go-json"

	"github.com/CyL-Cly/wushang-panel/model"
)

const (
	defaultMetricsMaxPoints = 360
	minMetricsMaxPoints     = 60
	maxMetricsMaxPoints     = 1200

	metricsCacheControl = "private, max-age=15"
)

// metricsMaxPoints resolves the visual point budget per series. Callers may pass
// ?max_points= to tune density; values outside [60, 1200] are clamped.
func metricsMaxPoints(c *gin.Context) int {
	raw := c.Query("max_points")
	if raw == "" {
		return defaultMetricsMaxPoints
	}
	n, err := strconv.Atoi(raw)
	if err != nil {
		return defaultMetricsMaxPoints
	}
	if n < minMetricsMaxPoints {
		return minMetricsMaxPoints
	}
	if n > maxMetricsMaxPoints {
		return maxMetricsMaxPoints
	}
	return n
}

// metricUsesTwoDecimals limits 2-decimal rounding to percentage and Celsius
// readings where 0.005 unit is far below chart resolution. Byte counters, speeds
// and load averages keep full precision.
func metricUsesTwoDecimals(metric string) bool {
	switch metric {
	case "cpu", "temperature", "gpu":
		return true
	default:
		return false
	}
}

func roundMetricValue2(v float64) float64 {
	r := math.Round(v*100) / 100
	if r == 0 {
		// Normalize negative zero (-0.001 rounds to -0) so JSON emits 0.
		return 0
	}
	return r
}

// downsampleMetricPoints performs min-max bucket downsampling: the exact first
// and last samples and every bucket's min and max are retained in timestamp
// order, so short CPU/temperature spikes and dips never get averaged away.
// It never mutates points and never emits more than maxPoints entries.
func downsampleMetricPoints(points []model.ServerMetricsDataPoint, maxPoints int) []model.ServerMetricsDataPoint {
	if len(points) == 0 {
		return make([]model.ServerMetricsDataPoint, 0)
	}
	if maxPoints <= 0 {
		out := make([]model.ServerMetricsDataPoint, len(points))
		copy(out, points)
		return out
	}
	if len(points) <= maxPoints {
		out := make([]model.ServerMetricsDataPoint, len(points))
		copy(out, points)
		return out
	}
	if maxPoints == 1 {
		return []model.ServerMetricsDataPoint{points[0]}
	}

	src := points
	if !slices.IsSortedFunc(src, func(a, b model.ServerMetricsDataPoint) int {
		return cmp.Compare(a.Timestamp, b.Timestamp)
	}) {
		src = slices.Clone(points)
		slices.SortFunc(src, func(a, b model.ServerMetricsDataPoint) int {
			return cmp.Compare(a.Timestamp, b.Timestamp)
		})
	}

	n := len(src)
	out := make([]model.ServerMetricsDataPoint, 0, maxPoints)
	out = append(out, src[0])

	// Reserve the first and last slot, then fill remaining budget with up to two
	// points (min and max) per interior bucket.
	numBuckets := (maxPoints - 2) / 2
	innerStart, innerEnd := 1, n-1
	innerLen := innerEnd - innerStart
	if numBuckets > 0 && innerLen > 0 {
		for b := 0; b < numBuckets; b++ {
			lo := innerStart + b*innerLen/numBuckets
			hi := innerStart + (b+1)*innerLen/numBuckets
			if lo >= hi {
				continue
			}
			minIdx, maxIdx := lo, lo
			for i := lo + 1; i < hi; i++ {
				if src[i].Value < src[minIdx].Value {
					minIdx = i
				}
				if src[i].Value > src[maxIdx].Value {
					maxIdx = i
				}
			}
			// Emit in original timestamp order; deduplicate when one sample is both.
			if minIdx > maxIdx {
				minIdx, maxIdx = maxIdx, minIdx
			}
			out = append(out, src[minIdx])
			if maxIdx != minIdx {
				out = append(out, src[maxIdx])
			}
		}
	}

	out = append(out, src[n-1])
	return out
}

// prepareMetricPoints applies visual downsampling and harmless precision cleanup
// on the fresh slice returned by downsampleMetricPoints.
func prepareMetricPoints(points []model.ServerMetricsDataPoint, metric string, maxPoints int) []model.ServerMetricsDataPoint {
	out := downsampleMetricPoints(points, maxPoints)
	if metricUsesTwoDecimals(metric) {
		for i := range out {
			out[i].Value = roundMetricValue2(out[i].Value)
		}
	}
	return out
}

func writeETagBodyWithTag(c *gin.Context, body []byte, etag, cacheControl string) {
	c.Header("ETag", etag)
	// Key any browser/intermediary cache on credentials so viewers never share
	// cached entries, while keeping existing Vary entries intact.
	h := c.Writer.Header()
	if existing := h.Get("Vary"); existing == "" {
		h.Set("Vary", "Authorization, Cookie")
	} else if !strings.Contains(existing, "Authorization") {
		h.Set("Vary", existing+", Authorization, Cookie")
	}
	// Respect stricter cache directives already set by outer middleware (e.g. no-store).
	if cacheControl != "" && !strings.Contains(h.Get("Cache-Control"), "no-store") {
		c.Header("Cache-Control", cacheControl)
	}
	if etagMatches(c.GetHeader("If-None-Match"), etag) {
		c.Status(http.StatusNotModified)
		return
	}
	c.Data(http.StatusOK, "application/json; charset=utf-8", body)
}

// serveETagJSON writes the exact CommonResponse envelope with an ETag/304
// short-circuit and returns errNoop so commonHandler does not write a second body.
func serveETagJSON[T any](c *gin.Context, data T, cacheControl string) error {
	body, err := json.Marshal(model.CommonResponse[T]{Success: true, Data: data})
	if err != nil {
		return err
	}
	writeETagBodyWithTag(c, body, weakETag(body), cacheControl)
	return errNoop
}
