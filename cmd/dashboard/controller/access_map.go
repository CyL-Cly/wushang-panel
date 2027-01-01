package controller

import (
	"cmp"
	"context"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/pkg/geoip"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
	"github.com/gin-gonic/gin"
	"github.com/goccy/go-json"
	"golang.org/x/text/language"
	"golang.org/x/text/language/display"
	"gorm.io/gorm"
)

// Only expose normalized geographic labels, never free-form Agent data, IPs or ISPs.
type accessOrigin struct {
	ServerID uint64 `json:"server_id"`
	Country  string `json:"country"`
	Province string `json:"province,omitempty"`
}
type accessFlow struct {
	accessOrigin
	Visits    int64 `json:"visits"`
	UniqueIPs int64 `json:"unique_ips"`
}

var provinces = strings.Fields("北京 天津 河北 山西 内蒙古 辽宁 吉林 黑龙江 上海 江苏 浙江 安徽 福建 江西 山东 河南 湖北 湖南 广东 广西 海南 重庆 四川 贵州 云南 西藏 陕西 甘肃 青海 宁夏 新疆 台湾 香港 澳门")
var countries = func() map[string]string {
	names := map[string]string{}
	for _, code := range language.Supported.Regions() {
		if !code.IsCountry() {
			continue
		}
		for _, lang := range []language.Tag{language.SimplifiedChinese, language.English} {
			if name := display.Regions(lang).Name(code); name != "" {
				names[strings.ToLower(name)] = code.String()
			}
		}
	}
	for alias, code := range map[string]string{"中国大陆": "CN", "中华人民共和国": "CN", "香港": "HK", "澳门": "MO", "台湾": "TW", "韩国": "KR", "俄罗斯联邦": "RU", "美利坚合众国": "US", "英国": "GB", "阿联酋": "AE", "越南": "VN"} {
		names[alias] = code
	}
	return names
}()

// Only names with the same first rune can match. Keep all aliases, including
// shorter prefixes such as Niger that also match the start of Nigeria.
var countryPrefixes = func() map[rune][]string {
	prefixes := make(map[rune][]string)
	for name := range countries {
		first, _ := utf8.DecodeRuneInString(name)
		prefixes[first] = append(prefixes[first], name)
	}
	return prefixes
}()

func accessLocation(region string) (string, string) {
	text := strings.ToLower(geoip.NormalizeAccessRegion(region))
	first, _ := utf8.DecodeRuneInString(text)
	var name string
	for _, candidate := range countryPrefixes[first] {
		if len(candidate) > len(name) && strings.HasPrefix(text, candidate) {
			name = candidate
		}
	}
	code := countries[name]
	switch code {
	case "HK":
		return "CN", "香港"
	case "MO":
		return "CN", "澳门"
	case "TW":
		return "CN", "台湾"
	case "CN", "":
		rest := strings.TrimLeft(strings.TrimPrefix(text, name), " -|·/")
		for _, p := range provinces {
			if strings.HasPrefix(rest, p) {
				return "CN", p
			}
		}
	}
	return code, ""
}

const accessMapCacheTTL = 2 * time.Second

type accessMapEntry struct {
	db        *gorm.DB
	body      []byte
	etag      string
	expiresAt time.Time
}

// registerV2 checks HTTPS and admin access before this handler. All admins
// see the same all-server aggregate within a database.
var accessMapResponseCache struct {
	sync.Mutex
	entry *accessMapEntry
}

func clearAccessMapResponseCache() {
	accessMapResponseCache.Lock()
	accessMapResponseCache.entry = nil
	accessMapResponseCache.Unlock()
}

func accessMap(c *gin.Context) {
	entry, err := loadAccessMap(c.Request.Context(), singleton.DB)
	if err != nil {
		c.Status(http.StatusInternalServerError)
		return
	}
	writeETagBodyWithTag(c, entry.body, entry.etag, "private, no-cache")
}

func loadAccessMap(ctx context.Context, db *gorm.DB) (*accessMapEntry, error) {
	// Serialize misses and invalidation so an in-flight read cannot republish
	// a stale snapshot after a committed write clears it.
	accessMapResponseCache.Lock()
	defer accessMapResponseCache.Unlock()
	if entry := accessMapResponseCache.entry; entry != nil && entry.db == db && time.Now().Before(entry.expiresAt) {
		return entry, nil
	}
	body, err := buildAccessMap(db.WithContext(ctx))
	if err != nil {
		return nil, err
	}
	entry := &accessMapEntry{db: db, body: body, etag: weakETag(body), expiresAt: time.Now().Add(accessMapCacheTTL)}
	accessMapResponseCache.entry = entry
	return entry, nil
}

func buildAccessMap(db *gorm.DB) ([]byte, error) {
	// The (server_id, ip) primary key already makes each IP unique per group.
	rows, err := db.Model(&model.AccessIP{}).
		Select("server_id, region, sum(visits), count(ip)").Where("region <> ''").
		Group("server_id, region").Rows()
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	totals := map[accessOrigin]accessFlow{}
	for rows.Next() {
		var origin accessOrigin
		var region string
		var visits, uniqueIPs int64
		if err = rows.Scan(&origin.ServerID, &region, &visits, &uniqueIPs); err != nil {
			return nil, err
		}
		normalized, kind := geoip.NormalizeAccessRegionWithKind(region)
		if kind == geoip.RegionKindPrivate || kind == geoip.RegionKindFailed {
			continue
		}
		origin.Country, origin.Province = accessLocation(normalized)
		if origin.Country != "" {
			flow := totals[origin]
			flow.accessOrigin = origin
			flow.Visits += visits
			flow.UniqueIPs += uniqueIPs
			totals[origin] = flow
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	data := make([]accessFlow, 0, len(totals))
	for _, flow := range totals {
		data = append(data, flow)
	}
	slices.SortFunc(data, func(a, b accessFlow) int {
		if order := cmp.Compare(a.ServerID, b.ServerID); order != 0 {
			return order
		}
		return strings.Compare(a.Country+a.Province, b.Country+b.Province)
	})
	return json.Marshal(gin.H{"data": data})
}
