package controller

import (
	"cmp"
	"net/http"
	"slices"
	"strings"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/pkg/geoip"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
	"github.com/gin-gonic/gin"
	"golang.org/x/text/language"
	"golang.org/x/text/language/display"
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

func accessLocation(region string) (string, string) {
	text := strings.ToLower(geoip.NormalizeAccessRegion(region))
	// Longest prefix first (e.g. 尼日尔 and 尼日利亚). AA1 sometimes joins
	// country and province, whereas offline records use spaces.
	var name, code string
	for candidate, iso := range countries {
		if len(candidate) > len(name) && strings.HasPrefix(text, candidate) {
			name, code = candidate, iso
		}
	}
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

func accessMap(c *gin.Context) {
	rows, err := singleton.DB.WithContext(c.Request.Context()).Model(&model.AccessIP{}).
		Select("server_id, region, sum(visits), count(distinct ip)").Where("region <> ''").
		Group("server_id, region").Rows()
	if err != nil {
		c.Status(http.StatusInternalServerError)
		return
	}
	defer rows.Close()
	totals := map[accessOrigin]accessFlow{}
	for rows.Next() {
		var origin accessOrigin
		var region string
		var visits, uniqueIPs int64
		if err = rows.Scan(&origin.ServerID, &region, &visits, &uniqueIPs); err != nil {
			c.Status(http.StatusInternalServerError)
			return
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
	if rows.Err() != nil {
		c.Status(http.StatusInternalServerError)
		return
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
	c.JSON(200, gin.H{"data": data})
}
