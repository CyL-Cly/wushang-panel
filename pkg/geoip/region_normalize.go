package geoip

import (
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Access region categories exposed by the dashboard access APIs.
const (
	RegionKindCN      = "cn"
	RegionKindForeign = "foreign"
	RegionKindPrivate = "private"
	RegionKindFailed  = "failed"

	// RegionPrivateLabel is the canonical label shared with the Agent LAN marker.
	RegionPrivateLabel = "内网 / 本机"
	// RegionFailedLabel is the canonical label for failed or unknown lookups.
	RegionFailedLabel = "未知区域"
)

type accessProvince struct {
	// canonical is the province token used by offline ip2region labels after "中国 "
	// so online AA1 strings merge into the exact same label bucket.
	canonical string
	aliases   []string
}

// All 34 province-level divisions (23 provinces incl. Taiwan, 5 autonomous regions,
// 4 municipalities, 2 SARs).
var accessProvinces = []accessProvince{
	{"北京市", []string{"北京市", "北京"}},
	{"天津市", []string{"天津市", "天津"}},
	{"河北省", []string{"河北省", "河北"}},
	{"山西省", []string{"山西省", "山西"}},
	{"内蒙古", []string{"内蒙古自治区", "内蒙古"}},
	{"辽宁省", []string{"辽宁省", "辽宁"}},
	{"吉林省", []string{"吉林省", "吉林"}},
	{"黑龙江省", []string{"黑龙江省", "黑龙江"}},
	{"上海市", []string{"上海市", "上海"}},
	{"江苏省", []string{"江苏省", "江苏"}},
	{"浙江省", []string{"浙江省", "浙江"}},
	{"安徽省", []string{"安徽省", "安徽"}},
	{"福建省", []string{"福建省", "福建"}},
	{"江西省", []string{"江西省", "江西"}},
	{"山东省", []string{"山东省", "山东"}},
	{"河南省", []string{"河南省", "河南"}},
	{"湖北省", []string{"湖北省", "湖北"}},
	{"湖南省", []string{"湖南省", "湖南"}},
	{"广东省", []string{"广东省", "广东"}},
	{"广西", []string{"广西壮族自治区", "广西"}},
	{"海南省", []string{"海南省", "海南"}},
	{"重庆市", []string{"重庆市", "重庆"}},
	{"四川省", []string{"四川省", "四川"}},
	{"贵州省", []string{"贵州省", "贵州"}},
	{"云南省", []string{"云南省", "云南"}},
	{"西藏", []string{"西藏自治区", "西藏"}},
	{"陕西省", []string{"陕西省", "陕西"}},
	{"甘肃省", []string{"甘肃省", "甘肃"}},
	{"青海省", []string{"青海省", "青海"}},
	{"宁夏", []string{"宁夏回族自治区", "宁夏"}},
	{"新疆", []string{"新疆维吾尔自治区", "新疆"}},
	{"台湾省", []string{"台湾省", "台湾"}},
	{"香港特别行政区", []string{"香港特别行政区", "香港"}},
	{"澳门特别行政区", []string{"澳门特别行政区", "澳门"}},
}

type provinceAlias struct {
	alias string
	index int
}

// Longest byte length first so 内蒙古自治区 wins over 内蒙古 and 北京市 over 北京.
var accessProvinceAliases = func() []provinceAlias {
	list := make([]provinceAlias, 0, 80)
	for i, p := range accessProvinces {
		for _, a := range p.aliases {
			list = append(list, provinceAlias{alias: a, index: i})
		}
	}
	sort.Slice(list, func(i, j int) bool {
		if len(list[i].alias) != len(list[j].alias) {
			return len(list[i].alias) > len(list[j].alias)
		}
		return list[i].alias < list[j].alias
	})
	return list
}()

var accessFailedExact = map[string]struct{}{
	"": {}, "0": {}, "-": {}, "--": {}, "---": {}, "na": {}, "n/a": {},
	"null": {}, "nil": {}, "none": {}, "unknown": {}, "unknown ip": {},
	"unknown location": {}, "unknown ip address": {}, "invalid": {}, "invalid ip": {},
	"failed": {}, "failure": {}, "error": {}, "lookup failed": {}, "query failed": {},
	"reserved": {}, "保留": {}, "保留地址": {},
	"未知": {}, "未知区域": {}, "未知地区": {}, "未知地址": {}, "未知归属地": {}, "未知地点": {},
	"ip有误或查询失败": {}, "查询失败": {}, "ip查询失败": {}, "归属地查询失败": {},
	"查询失败或无数据": {}, "ip有误": {}, "无效ip": {}, "无效的ip": {}, "地址查询失败": {},
}

var accessPrivateExact = map[string]struct{}{
	"loopback": {}, "localhost": {}, "local": {}, "private": {}, "private ip": {},
	"private address": {}, "private network": {}, "lan": {}, "lan ip": {},
	"intranet": {}, "internal": {},
}

var accessPrivateLabels = map[string]struct{}{
	"内网 / 本机": {}, "内网/本机": {}, "内网 - 本机": {}, "内网-本机": {},
	"内网 本机": {}, "本机": {}, "本机地址": {}, "本机 IP": {}, "本机IP": {},
	"本地": {}, "本地地址": {}, "本地回环": {}, "回环": {}, "回环地址": {},
	"局域网": {}, "局域网地址": {}, "本地局域网": {}, "私有地址": {}, "私有IP": {},
}

var accessISPSuffixes = [...]string{"电信", "联通", "移动", "铁通", "教育网"}

// NormalizeAccessRegion returns the canonical, deterministic label for an access_ips region.
func NormalizeAccessRegion(raw string) string {
	region, _ := NormalizeAccessRegionWithKind(raw)
	return region
}

// AccessRegionKind reports the region category without needing the normalized label.
func AccessRegionKind(raw string) string {
	_, kind := NormalizeAccessRegionWithKind(raw)
	return kind
}

// NormalizeAccessRegionWithKind returns both the canonical label and its category
// (RegionKindCN, RegionKindForeign, RegionKindPrivate, RegionKindFailed).
func NormalizeAccessRegionWithKind(raw string) (string, string) {
	s := cleanAccessRegionSpace(raw)
	lower := lowerASCIIIfUpper(s)

	if _, ok := accessFailedExact[lower]; ok ||
		strings.Contains(lower, "查询失败") ||
		strings.Contains(lower, "ip有误") ||
		strings.HasPrefix(lower, "unknown") ||
		strings.HasPrefix(lower, "query failed") ||
		strings.HasPrefix(lower, "lookup failed") {
		return RegionFailedLabel, RegionKindFailed
	}

	if _, ok := accessPrivateExact[lower]; ok {
		return RegionPrivateLabel, RegionKindPrivate
	}
	if strings.HasPrefix(s, "内网") {
		return RegionPrivateLabel, RegionKindPrivate
	}
	if _, ok := accessPrivateLabels[s]; ok {
		return RegionPrivateLabel, RegionKindPrivate
	}

	if strings.HasPrefix(s, "中国") {
		return normalizeChinaPrefixRegion(s), RegionKindCN
	}
	if s == "" || s[0] < utf8.RuneSelf {
		return s, RegionKindForeign
	}
	for _, pa := range accessProvinceAliases {
		if strings.HasPrefix(s, pa.alias) {
			p := accessProvinces[pa.index]
			return formatBareChinaProvince(s[len(pa.alias):], p), RegionKindCN
		}
	}
	return s, RegionKindForeign
}

func cleanAccessRegionSpace(raw string) string {
	if raw != "" {
		clean := true
		for i := 0; i < len(raw); i++ {
			b := raw[i]
			if b < 0x20 || b == 0x7f || b == 0x80 || b == 0xa0 {
				clean = false
				break
			}
			if b == ' ' && (i == 0 || i == len(raw)-1 || raw[i-1] == ' ') {
				clean = false
				break
			}
		}
		if clean {
			return raw
		}
	}
	fields := strings.FieldsFunc(raw, func(r rune) bool {
		return unicode.IsSpace(r) || unicode.IsControl(r) || r == '\u200b' || r == '\ufeff'
	})
	return strings.Join(fields, " ")
}

func lowerASCIIIfUpper(s string) string {
	hasUpper := false
	for i := 0; i < len(s); i++ {
		if b := s[i]; b >= 'A' && b <= 'Z' {
			hasUpper = true
			break
		}
	}
	if !hasUpper {
		return s
	}
	return strings.ToLower(s)
}

func trimChinaSeparatorsLeft(s string) string {
	for s != "" {
		if b := s[0]; b == ' ' || b == '-' || b == '|' || b == '/' || b == '_' {
			s = s[1:]
			continue
		}
		if strings.HasPrefix(s, "·") {
			s = s[len("·"):]
			continue
		}
		break
	}
	return s
}

func normalizeChinaPrefixRegion(s string) string {
	rest := trimChinaSeparatorsLeft(s[len("中国"):])
	if strings.HasPrefix(rest, "大陆") {
		after := rest[len("大陆"):]
		if after == "" || after[0] == ' ' || strings.ContainsAny(after[:1], "-|/_") || strings.HasPrefix(after, "·") {
			rest = trimChinaSeparatorsLeft(after)
		}
	}
	if rest == "" {
		return "中国"
	}
	if strings.ContainsAny(rest, "|/_") {
		fields := strings.FieldsFunc(rest, func(r rune) bool {
			return r == '|' || r == '/' || r == '_'
		})
		if len(fields) == 0 {
			return "中国"
		}
		rest = strings.Join(fields, " ")
	}
	if s == "中国 "+rest {
		return s
	}
	return "中国 " + rest
}

func isProvinceAliasToken(tok string, p accessProvince) bool {
	if tok == p.canonical {
		return true
	}
	for _, a := range p.aliases {
		if tok == a {
			return true
		}
	}
	return false
}

func splitTrailingISPSuffix(tok string) (city, isp string, ok bool) {
	for _, suffix := range accessISPSuffixes {
		if len(tok) > len(suffix) && strings.HasSuffix(tok, suffix) {
			return tok[:len(tok)-len(suffix)], suffix, true
		}
	}
	return "", "", false
}

func formatBareChinaProvince(rem string, p accessProvince) string {
	out := make([]string, 1, 4)
	out[0] = p.canonical
	appendToken := func(tok string) {
		if tok == "" {
			return
		}
		for _, existing := range out {
			if existing == tok {
				return
			}
		}
		out = append(out, tok)
	}

	fields := strings.Fields(rem)
	if len(fields) > 0 {
		start := 0
		// A non-space first character means city/district is glued to the province,
		// e.g. "广东省阳江市 电信" -> province 广东省 + city 阳江市 + ISP 电信.
		if rem[0] != ' ' {
			f0 := fields[0]
			start = 1
			if !isProvinceAliasToken(f0, p) {
				if city, isp, ok := splitTrailingISPSuffix(f0); ok {
					appendToken(city)
					appendToken(isp)
				} else {
					appendToken(f0)
				}
			}
		}
		for _, tok := range fields[start:] {
			appendToken(tok)
		}
	}
	return "中国 " + strings.Join(out, " ")
}
