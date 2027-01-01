package controller

import (
	"encoding/json"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/pkg/geoip"
	pb "github.com/CyL-Cly/wushang-panel/protocol"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func getAccessMap(r *gin.Engine, etag string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	req := httptest.NewRequest("GET", "https://localhost/api/v2/access-map", nil)
	req.Header.Set("If-None-Match", etag)
	r.ServeHTTP(w, req)
	return w
}

func TestAccessMapIndexMigration(t *testing.T) {
	defer setupJWTSessionTest(t)()
	db := singleton.DB
	ip := &model.AccessIP{ServerID: 1, IP: "192.0.2.1", Visits: 1, Region: "日本"}
	require.NoError(t, db.AutoMigrate(ip))
	// Recreate the old populated schema, then simulate two dashboard starts.
	require.NoError(t, db.Migrator().DropIndex(ip, "idx_access_map"))
	require.NoError(t, db.Create(ip).Error)
	for range 2 {
		require.NoError(t, db.AutoMigrate(ip))
		require.True(t, db.Migrator().HasIndex(ip, "idx_access_visits"))
		require.True(t, db.Migrator().HasIndex(ip, "idx_access_map"))
	}
	var columns []string
	require.NoError(t, db.Raw("SELECT name FROM pragma_index_info('idx_access_map') ORDER BY seqno").Scan(&columns).Error)
	require.Equal(t, []string{"server_id", "region", "ip", "visits"}, columns)
	var saved model.AccessIP
	require.NoError(t, db.First(&saved).Error)
	require.Equal(t, *ip, saved)
}

func TestAccessMap25K(t *testing.T) {
	defer setupJWTSessionTest(t)()
	db := singleton.DB
	require.NoError(t, db.AutoMigrate(&model.AccessIP{}))
	regions := []string{"广东省深圳市", "中国 山东省", "United States Oregon", "日本 东京都", "尼日利亚"}
	rows := make([]model.AccessIP, 0, 25000)
	for server := uint64(1); server <= 5; server++ {
		for i := 0; i < 5000; i++ {
			rows = append(rows, model.AccessIP{
				ServerID: server, IP: "10.0." + strconv.Itoa(i/256) + "." + strconv.Itoa(i%256),
				Region: regions[i%len(regions)] + " ISP" + strconv.Itoa(i%97), Visits: 82,
			})
		}
	}
	require.NoError(t, db.CreateInBatches(rows, 100).Error)

	// Explain the actual aggregate issued by the handler.
	var queries []string
	require.NoError(t, db.Callback().Row().After("gorm:row").Register("test:access-map", func(tx *gorm.DB) {
		queries = append(queries, tx.Statement.SQL.String())
	}))
	r := gin.New()
	registerV2(r, func(c *gin.Context) {
		c.Set(model.CtxKeyAuthorizedUser, &model.User{Role: model.RoleAdmin})
	})
	start := time.Now()
	cold := getAccessMap(r, "")
	elapsed := time.Since(start)
	require.Equal(t, 200, cold.Code)
	var result struct{ Data []accessFlow }
	require.NoError(t, json.Unmarshal(cold.Body.Bytes(), &result))
	require.Len(t, result.Data, 25)
	for _, flow := range result.Data {
		require.EqualValues(t, 82000, flow.Visits)
		require.EqualValues(t, 1000, flow.UniqueIPs)
	}
	const repeats = 1000
	start = time.Now()
	var warm *httptest.ResponseRecorder
	for range repeats {
		warm = getAccessMap(r, "")
	}
	t.Logf("25k rows: cold %s, warm mean %s (%d requests)", elapsed, time.Since(start)/repeats, repeats)
	require.Equal(t, 200, warm.Code)
	require.Equal(t, cold.Body.Bytes(), warm.Body.Bytes())
	require.Len(t, queries, 1)
	var plan []struct{ Detail string }
	require.NoError(t, db.Raw("EXPLAIN QUERY PLAN "+queries[0]).Scan(&plan).Error)
	t.Logf("EXPLAIN QUERY PLAN: %v", plan)
	require.Len(t, plan, 1)
	require.Contains(t, plan[0].Detail, "COVERING INDEX idx_access_map")
}

func TestAccessMap(t *testing.T) {
	defer setupJWTSessionTest(t)()
	db := singleton.DB
	require.NoError(t, db.AutoMigrate(&model.AccessIP{}))
	for i, region := range []string{"中国 广东省 深圳市 电信", "广东省广州市", "内网 / 本机", "", "中国香港", "未知区域", "美国 加州", "United States"} {
		require.NoError(t, db.Create(&model.AccessIP{ServerID: uint64(1 + i/7), IP: "10.1.1." + strconv.Itoa(i+1), Visits: int64(i + 1), Region: region}).Error)
	}
	var viewer *model.User
	r := gin.New()
	registerV2(r, func(c *gin.Context) {
		if viewer != nil {
			c.Set(model.CtxKeyAuthorizedUser, viewer)
		}
	})
	get := func(scheme string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("GET", scheme+"://localhost/api/v2/access-map", nil))
		return w
	}
	require.Equal(t, 403, get("https").Code)
	viewer = &model.User{Role: model.RoleAdmin}
	require.Equal(t, 403, get("http").Code)
	w := get("https")
	require.Equal(t, 200, w.Code)
	require.JSONEq(t, `{"data":[{"server_id":1,"country":"CN","province":"广东","visits":3,"unique_ips":2},{"server_id":1,"country":"CN","province":"香港","visits":5,"unique_ips":1},{"server_id":1,"country":"US","visits":7,"unique_ips":1},{"server_id":2,"country":"US","visits":8,"unique_ips":1}]}`, w.Body.String())
	etag := w.Header().Get("ETag")
	require.Equal(t, weakETag(w.Body.Bytes()), etag)
	require.Equal(t, "private, no-store", w.Header().Get("Cache-Control"))
	require.Contains(t, w.Header().Get("Vary"), "Cookie")
	hit := getAccessMap(r, etag)
	require.Equal(t, 304, hit.Code)
	require.Empty(t, hit.Body.Bytes())
	require.Equal(t, etag, hit.Header().Get("ETag"))
	require.Equal(t, 403, get("http").Code)
	viewer = &model.User{Role: model.RoleMember}
	denied := getAccessMap(r, etag)
	require.Equal(t, 403, denied.Code)
	require.Empty(t, denied.Header().Get("ETag"))
	require.Empty(t, denied.Body.Bytes())
}

func TestAccessMapLocation(t *testing.T) {
	for _, test := range [][3]string{
		{"中国内蒙古自治区", "CN", "内蒙古"}, {"中国 / 广东省 / 深圳市", "CN", "广东"},
		{"中国", "CN", ""}, {"中国 台湾省", "CN", "台湾"}, {"中国大陆 辽宁", "CN", "辽宁"},
		{"广东省广州市", "CN", "广东"}, {"中华人民共和国·河北省", "CN", "河北"},
		{"香港特别行政区", "CN", "香港"}, {"中国澳门", "CN", "澳门"}, {"台湾", "CN", "台湾"},
		{"Hong Kong SAR China", "CN", "香港"}, {"Macau SAR China", "CN", "澳门"}, {"Taiwan", "CN", "台湾"},
		{"HK", "", ""}, {"MO", "", ""}, {"TW", "", ""},
		{"日本 东京都", "JP", ""}, {"英国", "GB", ""}, {"新加坡", "SG", ""},
		{"尼日尔", "NE", ""}, {"尼日利亚", "NG", ""}, {"Niger", "NE", ""}, {"NiGeRiA Lagos", "NG", ""},
		{"内网 / 本机", "", ""}, {"private", "", ""}, {"ip有误或查询失败", "", ""}, {"unknown", "", ""}, {"", "", ""},
	} {
		country, province := accessLocation(test[0])
		require.Equal(t, test[1], country, test[0])
		require.Equal(t, test[2], province, test[0])
	}
	for _, name := range provinces {
		country, province := accessLocation("中国/" + name)
		require.Equal(t, "CN", country, name)
		require.Equal(t, name, province)
	}
}

func TestAccessMapSingleFlightAndExpiry(t *testing.T) {
	defer setupJWTSessionTest(t)()
	db := singleton.DB
	require.NoError(t, db.AutoMigrate(&model.AccessIP{}))
	var entries [16]*accessMapEntry
	var errs [16]error
	var wg sync.WaitGroup
	for i := range entries {
		wg.Go(func() {
			entries[i], errs[i] = loadAccessMap(t.Context(), db)
		})
	}
	wg.Wait()
	for i := range entries {
		require.NoError(t, errs[i])
		require.Same(t, entries[0], entries[i])
	}

	// Expire the snapshot without sleeping or relying on scheduler timing.
	accessMapResponseCache.Lock()
	accessMapResponseCache.entry.expiresAt = time.Time{}
	accessMapResponseCache.Unlock()
	next, err := loadAccessMap(t.Context(), db)
	require.NoError(t, err)
	require.NotSame(t, entries[0], next)
	require.Equal(t, entries[0].etag, next.etag)
}

func TestAccessMapWriteAndDelete(t *testing.T) {
	defer setupJWTSessionTest(t)()
	db := singleton.DB
	require.NoError(t, db.AutoMigrate(
		&model.AccessIP{}, &model.AccessSetting{}, &model.Server{}, &model.Device{},
		&model.SSHLogin{}, &model.SSHSetting{}, &model.ServerGroupServer{}, &model.Transfer{},
		&model.OpenWrtSession{}, &model.OpenWrtGap{}, &model.OpenWrtClientProfile{},
		&model.OpenWrtState{}, &model.OpenWrtWakeTarget{},
	))
	previous := singleton.ServerShared
	singleton.ServerShared = singleton.NewEmptyServerClassForTest()
	defer func() { singleton.ServerShared = previous }()
	node := &model.Server{UUID: "access-map", Name: "test"}
	require.NoError(t, db.Create(node).Error)
	singleton.ServerShared.InsertForTest(node)
	require.NoError(t, db.Create(&model.AccessSetting{ServerID: node.ID, Enabled: true, Revision: "r1"}).Error)

	r := gin.New()
	admin := &model.User{Role: model.RoleAdmin}
	registerV2(r, func(c *gin.Context) { c.Set(model.CtxKeyAuthorizedUser, admin) })
	empty := getAccessMap(r, "")
	require.JSONEq(t, `{"data":[]}`, empty.Body.String())
	etag := empty.Header().Get("ETag")
	row := &pb.AccessRow{Ip: "192.0.2.1", Region: "日本", Visits: 2, FirstSeen: 1, LastSeen: 2}
	report := &pb.AccessReport{Revision: "r1", Cursor: 1, Rows: []*pb.AccessRow{row}}
	for _, visits := range []int64{2, 7} {
		row.Visits = visits
		require.NoError(t, persistAccess(db, node.ID, report))
		w := getAccessMap(r, etag)
		require.Equal(t, 200, w.Code)
		require.NotEqual(t, etag, w.Header().Get("ETag"))
		etag = w.Header().Get("ETag")
		var result struct{ Data []accessFlow }
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &result))
		require.Len(t, result.Data, 1)
		require.Equal(t, visits, result.Data[0].Visits)
		require.EqualValues(t, 1, result.Data[0].UniqueIPs)
	}

	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Set(model.CtxKeyAuthorizedUser, admin)
	c.Request = httptest.NewRequest("POST", "/batch-delete/server", strings.NewReader("["+strconv.FormatUint(node.ID, 10)+"]"))
	_, err := batchDeleteServer(c)
	require.NoError(t, err)
	deleted := getAccessMap(r, etag)
	require.Equal(t, 200, deleted.Code)
	require.Equal(t, empty.Header().Get("ETag"), deleted.Header().Get("ETag"))
	require.JSONEq(t, `{"data":[]}`, deleted.Body.String())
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
