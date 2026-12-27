package geoip

import (
	"sync"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestNormalizeAccessRegionRealSZSamples(t *testing.T) {
	cases := []struct {
		raw  string
		want string
		kind string
	}{
		// Top canonical offline strings preserved unchanged.
		{"中国 广东省 阳江市 电信", "中国 广东省 阳江市 电信", RegionKindCN},
		{"中国 香港特别行政区", "中国 香港特别行政区", RegionKindCN},
		{"中国 移动", "中国 移动", RegionKindCN},
		{"中国 阿里", "中国 阿里", RegionKindCN},
		{"中国 腾讯云", "中国 腾讯云", RegionKindCN},
		{"中国 联通", "中国 联通", RegionKindCN},
		{"中国 宁夏 石嘴山市 电信", "中国 宁夏 石嘴山市 电信", RegionKindCN},
		{"中国 广西 南宁市 移动", "中国 广西 南宁市 移动", RegionKindCN},
		{"中国 内蒙古 呼和浩特市 电信", "中国 内蒙古 呼和浩特市 电信", RegionKindCN},
		{"中国 新疆 乌鲁木齐市 电信", "中国 新疆 乌鲁木齐市 电信", RegionKindCN},
		{"中国 台湾省 台北市", "中国 台湾省 台北市", RegionKindCN},
		{"中国 澳门特别行政区", "中国 澳门特别行政区", RegionKindCN},

		// Missing "中国 " prefix and missing province-city space (real sz counts).
		{"广东省阳江市 电信", "中国 广东省 阳江市 电信", RegionKindCN}, // 46 rows, 163,137 visits
		{"山东省济宁市 电信", "中国 山东省 济宁市 电信", RegionKindCN}, // 2 rows, 173,214 visits
		{"广东省阳江市 联通", "中国 广东省 阳江市 联通", RegionKindCN}, // 2 rows, 5,507 visits
		{"广东省阳江市 移动", "中国 广东省 阳江市 移动", RegionKindCN}, // 45 rows, 179 visits
		{"广东省广州市 电信", "中国 广东省 广州市 电信", RegionKindCN}, // 27 rows, 152 visits
		{"浙江省杭州市 华数", "中国 浙江省 杭州市 华数", RegionKindCN}, // 36 rows, 117 visits
		{"河南省开封市 移动", "中国 河南省 开封市 移动", RegionKindCN}, // 6 rows, 100 visits
		{"广东省肇庆市 移动", "中国 广东省 肇庆市 移动", RegionKindCN}, // 7 rows, 96 visits
		{"广东省深圳市 电信", "中国 广东省 深圳市 电信", RegionKindCN}, // 7 rows, 63 visits
		{"广东省 移动", "中国 广东省 移动", RegionKindCN},        // 19 rows, 1,050 visits
		{"广东省 电信", "中国 广东省 电信", RegionKindCN},        // 8 rows, 59 visits
		{"安徽省 移动", "中国 安徽省 移动", RegionKindCN},        // 2 rows, 4 visits
		{"广东省广州市", "中国 广东省 广州市", RegionKindCN},       // controller test fixture
		{"北京市海淀区", "中国 北京市 海淀区", RegionKindCN},       // 1 row, 1 visit
		{"香港特别行政区", "中国 香港特别行政区", RegionKindCN},      // 3 rows, 6 visits
		{"澳门特别行政区", "中国 澳门特别行政区", RegionKindCN},      // 1 row, 2 visits

		// Autonomous regions & duplicated municipality city collapse into offline labels.
		{"内蒙古自治区呼和浩特市 移动", "中国 内蒙古 呼和浩特市 移动", RegionKindCN},
		{"内蒙古自治区包头市 电信", "中国 内蒙古 包头市 电信", RegionKindCN},
		{"广西壮族自治区南宁市 联通", "中国 广西 南宁市 联通", RegionKindCN},
		{"广西壮族自治区崇左市 移动", "中国 广西 崇左市 移动", RegionKindCN},
		{"上海市上海市 联通", "中国 上海市 联通", RegionKindCN},
		{"上海市上海市 电信", "中国 上海市 电信", RegionKindCN},
		{"北京市北京市 联通", "中国 北京市 联通", RegionKindCN},
		{"重庆市重庆市 电信", "中国 重庆市 电信", RegionKindCN},
		{"北京市石景山区 电信", "中国 北京市 石景山区 电信", RegionKindCN},
		{"云南省楚雄彝族自治州 电信", "中国 云南省 楚雄彝族自治州 电信", RegionKindCN},
		{"广东省阳江市电信", "中国 广东省 阳江市 电信", RegionKindCN},

		// Short forms followed by city/ISP.
		{"广东 深圳 电信", "中国 广东省 深圳 电信", RegionKindCN},
		{"广东深圳 电信", "中国 广东省 深圳 电信", RegionKindCN},
		{"北京 朝阳 移动", "中国 北京市 朝阳 移动", RegionKindCN},
		{"黑龙江 哈尔滨 联通", "中国 黑龙江省 哈尔滨 联通", RegionKindCN},
		{"内蒙古 赤峰 电信", "中国 内蒙古 赤峰 电信", RegionKindCN},
		{"香港 九龙", "中国 香港特别行政区 九龙", RegionKindCN},
		{"台湾 台北", "中国 台湾省 台北", RegionKindCN},
		{"中国香港", "中国 香港", RegionKindCN},
		{"中国移动", "中国 移动", RegionKindCN},
		{"中国大陆 辽宁", "中国 辽宁", RegionKindCN},

		// Private / loopback / LAN variants.
		{"内网 / 本机", "内网 / 本机", RegionKindPrivate}, // 7 rows, 9,594 visits
		{"内网/本机", "内网 / 本机", RegionKindPrivate},
		{"内网本机", "内网 / 本机", RegionKindPrivate},
		{"内网", "内网 / 本机", RegionKindPrivate},
		{"内网IP", "内网 / 本机", RegionKindPrivate},
		{"本机", "内网 / 本机", RegionKindPrivate},
		{"本地地址", "内网 / 本机", RegionKindPrivate},
		{"局域网", "内网 / 本机", RegionKindPrivate},
		{"loopback", "内网 / 本机", RegionKindPrivate},
		{"localhost", "内网 / 本机", RegionKindPrivate},
		{"LOCALHOST", "内网 / 本机", RegionKindPrivate},
		{"private", "内网 / 本机", RegionKindPrivate},
		{"Private", "内网 / 本机", RegionKindPrivate},

		// Lookup failure / unknown variants (real label is 'ip有误或查询失败').
		{"ip有误或查询失败", "未知区域", RegionKindFailed}, // 107 rows, 13,707 visits
		{"", "未知区域", RegionKindFailed},
		{"   ", "未知区域", RegionKindFailed},
		{"0", "未知区域", RegionKindFailed},
		{"unknown", "未知区域", RegionKindFailed},
		{"Unknown", "未知区域", RegionKindFailed},
		{"UNKNOWN", "未知区域", RegionKindFailed},
		{"未知区域", "未知区域", RegionKindFailed},
		{"未知", "未知区域", RegionKindFailed},
		{"查询失败", "未知区域", RegionKindFailed},

		// Foreign strings (English and Chinese) must never be mangled or prefixed with 中国.
		{"United States Oregon The Dalles Google", "United States Oregon The Dalles Google", RegionKindForeign},
		{"Iran Tehran", "Iran Tehran", RegionKindForeign},
		{"Australia New South Wales Sydney Linode", "Australia New South Wales Sydney Linode", RegionKindForeign},
		{"Belgium Brussels-Capital Region Brussels Google", "Belgium Brussels-Capital Region Brussels Google", RegionKindForeign},
		{"United States", "United States", RegionKindForeign},
		{"美国", "美国", RegionKindForeign},
		{"日本", "日本", RegionKindForeign},
		{"新加坡", "新加坡", RegionKindForeign},
		{"德国马格德堡", "德国马格德堡", RegionKindForeign},
		{"美国弗吉尼亚阿什本", "美国弗吉尼亚阿什本", RegionKindForeign},
		{"法国上法兰西鲁贝", "法国上法兰西鲁贝", RegionKindForeign},
		{"加拿大蒙特利尔", "加拿大蒙特利尔", RegionKindForeign},
		{"日本东京", "日本东京", RegionKindForeign},
		{"美国纽约布法罗", "美国纽约布法罗", RegionKindForeign},
		{"英国西米德兰兹", "英国西米德兰兹", RegionKindForeign},
		{"South Africa Gauteng Johannesburg Google", "South Africa Gauteng Johannesburg Google", RegionKindForeign},
		{"Türkiye Istanbul", "Türkiye Istanbul", RegionKindForeign},
		{"Romania București Bucharest", "Romania București Bucharest", RegionKindForeign},

		// Whitespace / control character cleanup.
		{"\t 中国  广东省   阳江市  电信 \n", "中国 广东省 阳江市 电信", RegionKindCN},
		{"广东省阳江市\u3000电信", "中国 广东省 阳江市 电信", RegionKindCN},
		{"\u200b广东省 移动\r\n", "中国 广东省 移动", RegionKindCN},
		{"United  States\x00Oregon ", "United States Oregon", RegionKindForeign},
		{" 内网 / 本机 ", "内网 / 本机", RegionKindPrivate},
	}

	for _, tc := range cases {
		got, kind := NormalizeAccessRegionWithKind(tc.raw)
		require.Equal(t, tc.want, got, "NormalizeAccessRegion(%q)", tc.raw)
		require.Equal(t, tc.kind, kind, "kind for %q", tc.raw)
		require.Equal(t, tc.want, NormalizeAccessRegion(tc.raw))
		require.Equal(t, tc.kind, AccessRegionKind(tc.raw))
		// Pure, deterministic, and idempotent.
		require.Equal(t, got, NormalizeAccessRegion(got), "idempotency for %q -> %q", tc.raw, got)
		if kind != RegionKindCN {
			require.NotEqual(t, RegionKindCN, kind)
		}
	}
}

func TestNormalizeAccessRegionAll34Provinces(t *testing.T) {
	require.Len(t, accessProvinces, 34)
	seenCanonical := map[string]bool{}
	for _, p := range accessProvinces {
		require.False(t, seenCanonical[p.canonical], "duplicate canonical %s", p.canonical)
		seenCanonical[p.canonical] = true
		for _, alias := range p.aliases {
			// Bare province name.
			got, kind := NormalizeAccessRegionWithKind(alias)
			require.Equal(t, RegionKindCN, kind, alias)
			require.Equal(t, "中国 "+p.canonical, got, alias)

			// Short/full form followed by city/ISP separated by space.
			got, kind = NormalizeAccessRegionWithKind(alias + " 某某市 电信")
			require.Equal(t, RegionKindCN, kind, alias)
			require.Equal(t, "中国 "+p.canonical+" 某某市 电信", got, alias)

			// Form already carrying "中国 " is treated as canonical offline format and preserved.
			got, kind = NormalizeAccessRegionWithKind("中国 " + alias + " 某某市 电信")
			require.Equal(t, RegionKindCN, kind, alias)
			require.Equal(t, "中国 "+alias+" 某某市 电信", got, alias)
		}
	}
}

func TestNormalizeAccessRegionMergeOracle(t *testing.T) {
	rawBuckets := map[string]int64{
		"中国 广东省 阳江市 电信": 575283,
		"广东省阳江市 电信":     163137,
	}
	merged := map[string]int64{}
	for region, visits := range rawBuckets {
		merged[NormalizeAccessRegion(region)] += visits
	}
	require.Equal(t, map[string]int64{"中国 广东省 阳江市 电信": 738420}, merged)
}

func TestNormalizeAccessRegionConcurrent(t *testing.T) {
	samples := []string{
		"中国 广东省 阳江市 电信", "广东省阳江市 电信", "山东省济宁市 电信", "广东省 移动",
		"ip有误或查询失败", "内网 / 本机", "United States Oregon The Dalles Google",
	}
	want := make([]string, len(samples))
	for i, s := range samples {
		want[i] = NormalizeAccessRegion(s)
	}
	var wg sync.WaitGroup
	for g := 0; g < 16; g++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for iter := 0; iter < 500; iter++ {
				for i, s := range samples {
					if got := NormalizeAccessRegion(s); got != want[i] {
						t.Errorf("concurrent mismatch for %q: got %q want %q", s, got, want[i])
						return
					}
				}
			}
		}()
	}
	wg.Wait()
}

func BenchmarkNormalizeAccessRegion(b *testing.B) {
	corpus := []string{
		"中国 广东省 阳江市 电信",
		"广东省阳江市 电信",
		"中国 香港特别行政区",
		"中国 移动",
		"山东省济宁市 电信",
		"United States Oregon The Dalles Google",
		"ip有误或查询失败",
		"内网 / 本机",
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		_ = NormalizeAccessRegion(corpus[i%len(corpus)])
	}
}
