package controller

import (
	"encoding/json"
	"net/http/httptest"
	"net/url"
	"strconv"
	"testing"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/pkg/geoip"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

func TestAccessMap(t *testing.T) {
	defer setupJWTSessionTest(t)()
	db := singleton.DB
	require.NoError(t, db.AutoMigrate(&model.AccessIP{}))
	for i, region := range []string{"中国 广东省 深圳市 电信", "广东省广州市", "内网 / 本机", "", "中国香港", "未知区域", "美国 加州", "United States"} {
		require.NoError(t, db.Create(&model.AccessIP{ServerID: uint64(1 + i/7), IP: "10.1.1." + strconv.Itoa(i+1), Visits: int64(i + 1), Region: region}).Error)
	}
	admin := false
	r := gin.New()
	registerV2(r, func(c *gin.Context) {
		if admin {
			c.Set(model.CtxKeyAuthorizedUser, &model.User{Role: model.RoleAdmin})
		}
	})
	get := func(scheme string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("GET", scheme+"://localhost/api/v2/access-map", nil))
		return w
	}
	require.Equal(t, 403, get("https").Code)
	admin = true
	require.Equal(t, 403, get("http").Code)
	w := get("https")
	require.Equal(t, 200, w.Code)
	require.JSONEq(t, `{"data":[{"server_id":1,"country":"CN","province":"广东","visits":3,"unique_ips":2},{"server_id":1,"country":"CN","province":"香港","visits":5,"unique_ips":1},{"server_id":1,"country":"US","visits":7,"unique_ips":1},{"server_id":2,"country":"US","visits":8,"unique_ips":1}]}`, w.Body.String())
	for _, test := range [][3]string{{"中国内蒙古自治区", "CN", "内蒙古"}, {"中国 / 广东省 / 深圳市", "CN", "广东"}, {"中国", "CN", ""}, {"中国 台湾省", "CN", "台湾"}, {"日本 东京都", "JP", ""}, {"尼日利亚", "NG", ""}, {"英国", "GB", ""}, {"新加坡", "SG", ""}, {"中国大陆 辽宁", "CN", "辽宁"}} {
		country, province := accessLocation(test[0])
		require.Equal(t, test[1], country, test[0])
		require.Equal(t, test[2], province, test[0])
	}
}

func TestAccessMapMergesNormalizedRegions(t *testing.T) {
	defer setupJWTSessionTest(t)()
	db := singleton.DB
	require.NoError(t, db.AutoMigrate(&model.AccessIP{}, &model.Server{}))
	require.NoError(t, db.Create(&model.Server{Name: "node-one", UUID: "access-map-node-1"}).Error)
	require.NoError(t, db.Create(&model.Server{Name: "node-two", UUID: "access-map-node-2"}).Error)

	rows := []model.AccessIP{
		{ServerID: 1, IP: "203.0.113.1", Visits: 575000, Region: "中国 广东省 阳江市 电信", FirstSeen: 1, LastSeen: 2},
		{ServerID: 1, IP: "203.0.113.2", Visits: 283, Region: "中国 广东省 阳江市 电信", FirstSeen: 1, LastSeen: 2},
		{ServerID: 1, IP: "203.0.113.3", Visits: 163000, Region: "广东省阳江市 电信", FirstSeen: 1, LastSeen: 2},
		{ServerID: 1, IP: "203.0.113.4", Visits: 137, Region: "广东省阳江市 电信", FirstSeen: 1, LastSeen: 2},
		{ServerID: 1, IP: "203.0.113.5", Visits: 173214, Region: "山东省济宁市 电信", FirstSeen: 1, LastSeen: 2},
		{ServerID: 1, IP: "10.0.0.1", Visits: 9594, Region: "内网 / 本机", FirstSeen: 1, LastSeen: 2},
		{ServerID: 1, IP: "198.51.100.9", Visits: 13707, Region: "ip有误或查询失败", FirstSeen: 1, LastSeen: 2},
		{ServerID: 1, IP: "192.0.2.1", Visits: 500, Region: "", FirstSeen: 1, LastSeen: 2},
		{ServerID: 1, IP: "8.8.8.8", Visits: 128965, Region: "United States Oregon The Dalles Google", FirstSeen: 1, LastSeen: 2},
		{ServerID: 2, IP: "203.0.113.20", Visits: 1050, Region: "广东省 移动", FirstSeen: 1, LastSeen: 2},
		{ServerID: 2, IP: "203.0.113.21", Visits: 5507, Region: "广东省阳江市 联通", FirstSeen: 1, LastSeen: 2},
	}
	for i := range rows {
		require.NoError(t, db.Create(&rows[i]).Error)
	}

	admin := true
	r := gin.New()
	registerV2(r, func(c *gin.Context) {
		if admin {
			c.Set(model.CtxKeyAuthorizedUser, &model.User{Role: model.RoleAdmin})
		}
	})
	get := func(path string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("GET", "https://localhost"+path, nil))
		return w
	}

	w := get("/api/v2/access-map")
	require.Equal(t, 200, w.Code, w.Body.String())
	var flowResp struct {
		Data []accessFlow `json:"data"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &flowResp))
	require.Equal(t, []accessFlow{
		{accessOrigin: accessOrigin{ServerID: 1, Country: "CN", Province: "山东"}, Visits: 173214, UniqueIPs: 1},
		{accessOrigin: accessOrigin{ServerID: 1, Country: "CN", Province: "广东"}, Visits: 575283 + 163137, UniqueIPs: 4},
		{accessOrigin: accessOrigin{ServerID: 1, Country: "US"}, Visits: 128965, UniqueIPs: 1},
		{accessOrigin: accessOrigin{ServerID: 2, Country: "CN", Province: "广东"}, Visits: 1050 + 5507, UniqueIPs: 2},
	}, flowResp.Data)
	require.EqualValues(t, 738420, 575283+163137)

	// access-ips list: rows merge to the same display label and expose region_kind.
	w = get("/api/v2/servers/1/access-ips?page=1")
	require.Equal(t, 200, w.Code, w.Body.String())
	var listResp struct {
		Data struct {
			Unique  int64         `json:"unique"`
			Visits  int64         `json:"visits"`
			Pending int64         `json:"pending"`
			Total   int64         `json:"total"`
			Rows    []accessIPRow `json:"rows"`
		} `json:"data"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &listResp))
	require.EqualValues(t, 9, listResp.Data.Total)
	require.EqualValues(t, 9, listResp.Data.Unique)
	require.EqualValues(t, 1, listResp.Data.Pending)
	byIP := map[string]accessIPRow{}
	for _, row := range listResp.Data.Rows {
		byIP[row.IP] = row
	}
	require.Equal(t, "中国 广东省 阳江市 电信", byIP["203.0.113.1"].Region)
	require.Equal(t, "中国 广东省 阳江市 电信", byIP["203.0.113.3"].Region)
	require.Equal(t, geoip.RegionKindCN, byIP["203.0.113.1"].RegionKind)
	require.Equal(t, "未知区域", byIP["198.51.100.9"].Region)
	require.Equal(t, geoip.RegionKindFailed, byIP["198.51.100.9"].RegionKind)
	require.Equal(t, "内网 / 本机", byIP["10.0.0.1"].Region)
	require.Equal(t, geoip.RegionKindPrivate, byIP["10.0.0.1"].RegionKind)
	require.Equal(t, "United States Oregon The Dalles Google", byIP["8.8.8.8"].Region)
	require.Equal(t, geoip.RegionKindForeign, byIP["8.8.8.8"].RegionKind)
	// Pending rows keep region="" so existing frontend renders "待查询".
	require.Equal(t, "", byIP["192.0.2.1"].Region)
	require.Equal(t, "", byIP["192.0.2.1"].RegionKind)

	// Region filter matches normalized form (with or without spaces) and legacy raw text.
	w = get("/api/v2/servers/1/access-ips?region=" + url.QueryEscape("广东省阳江市"))
	require.Equal(t, 200, w.Code)
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &listResp))
	require.EqualValues(t, 4, listResp.Data.Total)
	require.Len(t, listResp.Data.Rows, 4)
	for _, row := range listResp.Data.Rows {
		require.Equal(t, "中国 广东省 阳江市 电信", row.Region)
	}

	w = get("/api/v2/servers/1/access-ips?region=" + url.QueryEscape("失败"))
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &listResp))
	require.EqualValues(t, 1, listResp.Data.Total)

	// Out-of-range page must serialize rows as [] rather than null.
	w = get("/api/v2/servers/1/access-ips?region=" + url.QueryEscape("广东") + "&page=99999")
	require.Equal(t, 200, w.Code)
	var rawResp struct {
		Data struct {
			Rows json.RawMessage `json:"rows"`
		} `json:"data"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &rawResp))
	require.JSONEq(t, `[]`, string(rawResp.Data.Rows))
}

func TestAccessRegionNormalizedBucketMerge(t *testing.T) {
	// Pure region-bucket aggregation (region rankings / region buckets) must merge
	// the two real sz variants of Yangjiang Telecom into one bucket of 738,420 visits.
	type entry struct {
		region string
		visits int64
		ip     string
	}
	entries := []entry{
		{"中国 广东省 阳江市 电信", 575283, "10.0.0.1"},
		{"中国 广东省 阳江市 电信", 0, "10.0.0.1"}, // same IP seen in another raw shard
		{"广东省阳江市 电信", 163137, "10.0.0.2"},
	}
	buckets := map[string]int64{}
	seenIPs := map[string]map[string]struct{}{}
	for _, e := range entries {
		key := geoip.NormalizeAccessRegion(e.region)
		buckets[key] += e.visits
		if seenIPs[key] == nil {
			seenIPs[key] = map[string]struct{}{}
		}
		seenIPs[key][e.ip] = struct{}{}
	}
	require.Len(t, buckets, 1)
	require.EqualValues(t, 738420, buckets["中国 广东省 阳江市 电信"])
	require.Len(t, seenIPs["中国 广东省 阳江市 电信"], 2)
}
