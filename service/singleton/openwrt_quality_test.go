package singleton

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	"github.com/CyL-Cly/wushang-panel/model"
	pb "github.com/CyL-Cly/wushang-panel/protocol"
)

func openWrtTestI32(v int32) *int32   { return &v }
func openWrtTestU32(v uint32) *uint32 { return &v }
func openWrtTestU64(v uint64) *uint64 { return &v }
func openWrtTestInt(v int) *int       { return &v }

func anomalyKeys(items []OpenWrtAnomaly) []string {
	keys := make([]string, 0, len(items))
	for _, item := range items {
		keys = append(keys, item.Key)
	}
	return keys
}

func TestOpenWrtRealSzSnapshotsQualityAnomaliesAndClassification(t *testing.T) {
	type snapshotCase struct {
		name         string
		profile      model.OpenWrtClientProfile
		wantScore    *int
		wantSource   string
		wantAnomaly  []string
		wantCategory string
		wantBridged  bool
	}
	cases := []snapshotCase{
		{
			name: "Asgard 6Mbps + 491k retries",
			profile: model.OpenWrtClientProfile{
				Name: "Asgard", Kind: "wifi", Radio: "wlan1", Band: "5g",
				Signal: openWrtTestI32(-54), Noise: openWrtTestI32(-90),
				LinkRate: openWrtTestU64(6_000_000), Retries: openWrtTestU32(491_306),
				RxTotal: openWrtTestU64(9_100_000_000),
			},
			wantScore: openWrtTestInt(39), wantSource: "estimated",
			wantAnomaly:  []string{"low_link_rate", "high_retries"},
			wantCategory: "unknown", wantBridged: false,
		},
		{
			name: "DESKTOP-HQCU0BR 123k retries",
			profile: model.OpenWrtClientProfile{
				Name: "DESKTOP-HQCU0BR", Kind: "wifi", Radio: "wlan1", Band: "5g",
				Signal: openWrtTestI32(-62), Noise: openWrtTestI32(-90),
				LinkRate: openWrtTestU64(866_700_000), Retries: openWrtTestU32(123_381),
			},
			wantScore: openWrtTestInt(74), wantSource: "estimated",
			wantAnomaly:  []string{"high_retries"},
			wantCategory: "unknown", wantBridged: false,
		},
		{
			name: "iPhone 64k retries",
			profile: model.OpenWrtClientProfile{
				Name: "iPhone", Kind: "wifi", Radio: "wlan0", Band: "2g",
				Signal: openWrtTestI32(-66), Noise: openWrtTestI32(-92),
				LinkRate: openWrtTestU64(433_000_000), Retries: openWrtTestU32(64_525),
			},
			wantScore: openWrtTestInt(73), wantSource: "estimated",
			wantAnomaly:  []string{"high_retries"},
			wantCategory: "phone", wantBridged: false,
		},
		{
			name: "DESKTOP-8BQUQ82",
			profile: model.OpenWrtClientProfile{
				Name: "DESKTOP-8BQUQ82", Kind: "wifi", Radio: "wlan1", Band: "5g",
				Signal: openWrtTestI32(-58), Noise: openWrtTestI32(-93),
				LinkRate: openWrtTestU64(150_000_000), Retries: openWrtTestU32(2_000),
			},
			wantScore: openWrtTestInt(80), wantSource: "estimated",
			wantAnomaly:  []string{},
			wantCategory: "unknown", wantBridged: false,
		},
		{
			name: "OPPO-Find-X5-Pro-Dimensity",
			profile: model.OpenWrtClientProfile{
				Name: "OPPO-Find-X5-Pro-Dimensity", Kind: "wifi", Radio: "wlan1", Band: "5g",
				Signal: openWrtTestI32(-61), Noise: openWrtTestI32(-95),
				LinkRate: openWrtTestU64(1_200_000_000), Retries: openWrtTestU32(12),
			},
			wantScore: openWrtTestInt(93), wantSource: "estimated",
			wantAnomaly:  []string{},
			wantCategory: "phone", wantBridged: false,
		},
		{
			name: "server10 bridged yeelink",
			profile: model.OpenWrtClientProfile{
				Name: "yeelink-light-bslamp2_mibt8B6D", Kind: "wired", Port: "br-lan",
			},
			wantScore: nil, wantSource: "none",
			wantAnomaly:  []string{},
			wantCategory: "smart_home", wantBridged: true,
		},
		{
			name: "server10 bridged midea_ac_0432 empty port",
			profile: model.OpenWrtClientProfile{
				Name: "midea_ac_0432", Kind: "wired", Port: "",
			},
			wantScore: nil, wantSource: "none",
			wantAnomaly:  []string{},
			wantCategory: "smart_home", wantBridged: true,
		},
		{
			name: "server10 bridged MiAiSoundbox-L06A",
			profile: model.OpenWrtClientProfile{
				Name: "MiAiSoundbox-L06A", Kind: "wired", Port: "br-lan",
			},
			wantScore: nil, wantSource: "none",
			wantAnomaly:  []string{},
			wantCategory: "speaker", wantBridged: true,
		},
		{
			name: "server10 bridged Redmi-K50-Ultra",
			profile: model.OpenWrtClientProfile{
				Name: "Redmi-K50-Ultra", Kind: "wired", Port: "br-lan",
			},
			wantScore: nil, wantSource: "none",
			wantAnomaly:  []string{},
			wantCategory: "phone", wantBridged: true,
		},
		{
			name: "server10 bridged OPPO-Pad-3-Pro",
			profile: model.OpenWrtClientProfile{
				Name: "OPPO-Pad-3-Pro", Kind: "wired", Port: "br-lan",
			},
			wantScore: nil, wantSource: "none",
			wantAnomaly:  []string{},
			wantCategory: "tablet", wantBridged: true,
		},
		{
			name: "unnamed wifi weak signal",
			profile: model.OpenWrtClientProfile{
				Name: "", Kind: "wifi", Band: "2g",
				Signal: openWrtTestI32(-76), Noise: openWrtTestI32(-94),
				LinkRate: openWrtTestU64(72_000_000), Retries: openWrtTestU32(320),
			},
			wantScore: openWrtTestInt(58), wantSource: "estimated",
			wantAnomaly:  []string{"weak_signal"},
			wantCategory: "unknown", wantBridged: false,
		},
		{
			name: "unnamed wired direct lan1",
			profile: model.OpenWrtClientProfile{
				Name: "", Kind: "wired", Port: "lan1",
			},
			wantScore: nil, wantSource: "none",
			wantAnomaly:  []string{},
			wantCategory: "unknown", wantBridged: false,
		},
		{
			name: "unnamed wired bridged",
			profile: model.OpenWrtClientProfile{
				Name: "   ", Kind: "wired", Port: "br-lan",
			},
			wantScore: nil, wantSource: "none",
			wantAnomaly:  []string{},
			wantCategory: "unknown", wantBridged: true,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			view := profileToView(tc.profile)
			if tc.wantScore == nil {
				require.Nil(t, view.Quality)
			} else {
				require.NotNil(t, view.Quality)
				require.Equal(t, uint32(*tc.wantScore), *view.Quality)
			}
			require.Equal(t, tc.wantSource, view.QualitySource)
			require.Equal(t, tc.wantAnomaly, anomalyKeys(view.Anomalies))
			require.Equal(t, tc.wantCategory, view.DeviceCategory)
			require.Equal(t, tc.wantBridged, view.Bridged)

			// 报告值留空的档案经 ComputeWiFiQuality 也得到同一估算分。
			score, src := ResolveOpenWrtQuality(tc.profile)
			if tc.wantScore == nil {
				require.Nil(t, score)
			} else {
				require.NotNil(t, score)
				require.Equal(t, *tc.wantScore, *score)
			}
			require.Equal(t, tc.wantSource, src)

			cat, bridged := ClassifyOpenWrtDevice(
				tc.profile.Name, tc.profile.Kind, tc.profile.Port,
				tc.profile.Radio, tc.profile.Band, tc.profile.Signal,
			)
			require.Equal(t, tc.wantCategory, cat)
			require.Equal(t, tc.wantBridged, bridged)
			require.Equal(t, tc.wantAnomaly, anomalyKeys(DetectOpenWrtAnomalies(tc.profile)))
		})
	}
}

func TestOpenWrtComputeWiFiQualityReportedAndWiredRules(t *testing.T) {
	// ComputeWiFiQuality 直接接收四项 Wi-Fi 指标：无指标（纯有线）返回 nil。
	score, src := ComputeWiFiQuality(nil, nil, nil, nil)
	require.Nil(t, score)
	require.Equal(t, "none", src)

	score, src = ComputeWiFiQuality(nil, openWrtTestI32(-95), openWrtTestU64(0), nil)
	require.Nil(t, score, "link_rate=0 视为缺失，仅有底噪不评分")
	require.Equal(t, "none", src)

	// 上报 quality 非空时保持原值，越界收敛到 [0,100]。
	for _, tc := range []struct {
		reported uint32
		want     int
	}{
		{0, 0},
		{73, 73},
		{100, 100},
		{101, 100},
		{255, 100},
		{4294967295, 100},
	} {
		p := model.OpenWrtClientProfile{
			Kind: "wifi", Quality: openWrtTestU32(tc.reported),
			Signal: openWrtTestI32(-54), Noise: openWrtTestI32(-90),
			LinkRate: openWrtTestU64(6_000_000), Retries: openWrtTestU32(491_306),
		}
		got, source := ResolveOpenWrtQuality(p)
		require.NotNil(t, got)
		require.Equal(t, tc.want, *got, "reported=%d", tc.reported)
		require.Equal(t, "reported", source)
	}

	// 有线直连无 Wi-Fi 特征时，即使存在接口计数也不强行评分（与前端 wifiLike 门槛一致）。
	wiredWithCounters := model.OpenWrtClientProfile{
		Kind: "wired", Port: "lan1",
		LinkRate: openWrtTestU64(1_000_000_000), Retries: openWrtTestU32(500_000),
	}
	score, src = ResolveOpenWrtQuality(wiredWithCounters)
	require.Nil(t, score)
	require.Equal(t, "none", src)
}

func TestOpenWrtAnomalyThresholdBoundaries(t *testing.T) {
	base := model.OpenWrtClientProfile{
		Kind: "wifi", Band: "5g",
		Signal: openWrtTestI32(-69), LinkRate: openWrtTestU64(54_000_000), Retries: openWrtTestU32(9_999),
	}
	require.Empty(t, DetectOpenWrtAnomalies(base))

	exact := base
	exact.LinkRate = openWrtTestU64(53_999_999)
	exact.Retries = openWrtTestU32(10_000)
	exact.Signal = openWrtTestI32(-70)
	require.Equal(t, []string{"low_link_rate", "high_retries", "weak_signal"}, anomalyKeys(DetectOpenWrtAnomalies(exact)))

	// link_rate=0 不触发 low_link_rate（与前端 link_rate > 0 判断一致）。
	zeroLink := base
	zeroLink.LinkRate = openWrtTestU64(0)
	require.Empty(t, DetectOpenWrtAnomalies(zeroLink))

	// 重传 250k 严重度升级，低链路 20M 严重度升级。
	severe := base
	severe.LinkRate = openWrtTestU64(19_999_999)
	severe.Retries = openWrtTestU32(250_000)
	anoms := DetectOpenWrtAnomalies(severe)
	require.Equal(t, []string{"low_link_rate", "high_retries"}, anomalyKeys(anoms))
	require.Equal(t, "critical", anoms[0].Level)
	require.Equal(t, "critical", anoms[1].Level)
}

func TestOpenWrtClassifyBridgedAndNetworkCategories(t *testing.T) {
	sig := openWrtTestI32(-60)
	cases := []struct {
		kind, port, radio, band string
		signal                  *int32
		want                    bool
	}{
		{"wired", "br-lan", "", "", nil, true},
		{"wired", "", "", "", nil, true},
		{"wired", "  br-wan ", "", "", nil, true},
		{"wired", "lan1", "", "", nil, false},
		{"wired", "eth0", "", "", nil, false},
		{"wired", "br-lan", "wlan0", "", nil, false},
		{"wired", "br-lan", "", "5g", nil, false},
		{"wired", "br-lan", "", "", sig, false},
		{"wifi", "", "", "", nil, false},
	}
	for _, tc := range cases {
		_, bridged := ClassifyOpenWrtDevice("test", tc.kind, tc.port, tc.radio, tc.band, tc.signal)
		require.Equal(t, tc.want, bridged, "case %+v", tc)
	}

	for name, wantCat := range map[string]string{
		"OpenWrt-Router":  "network",
		"home-switch-01":  "network",
		"MacBook-Air":     "laptop",
		"ThinkPad-X1":     "laptop",
		"vivo-X100":       "phone",
		"Xiaomi-14":       "phone",
		"iPad-Pro":        "tablet",
		"xiaoai-speaker":  "speaker",
		"yunmi-purifier":  "smart_home",
		"":                "unknown",
		"DESKTOP-HQCU0BR": "unknown",
	} {
		cat, _ := ClassifyOpenWrtDevice(name, "wifi", "", "", "5g", nil)
		require.Equal(t, wantCat, cat, "name=%q", name)
	}
}

// TestOpenWrtFrontendParityVectors 中的期望值全部由 Node 直接执行
// user-frontend/src/panel/openwrt-format.ts 的 wifiQualityScore 生成（种子 20260707）。
func TestOpenWrtFrontendParityVectors(t *testing.T) {
	vectors := []struct {
		name       string
		signal     *int32
		noise      *int32
		linkRate   *uint64
		retries    *uint32
		wantScore  *int
		wantSource string
	}{
		{name: "v0", signal: openWrtTestI32(-65), noise: openWrtTestI32(-85), linkRate: openWrtTestU64(19999999), retries: openWrtTestU32(0), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v1", signal: openWrtTestI32(-55), noise: openWrtTestI32(-110), linkRate: openWrtTestU64(2400000000), retries: openWrtTestU32(1), wantScore: openWrtTestInt(100), wantSource: "estimated"},
		{name: "v2", signal: openWrtTestI32(-54), noise: openWrtTestI32(-95), linkRate: openWrtTestU64(1200000000), retries: openWrtTestU32(50), wantScore: openWrtTestInt(100), wantSource: "estimated"},
		{name: "v3", signal: openWrtTestI32(-80), noise: openWrtTestI32(-95), linkRate: openWrtTestU64(2400000000), retries: openWrtTestU32(100), wantScore: openWrtTestInt(72), wantSource: "estimated"},
		{name: "v4", signal: openWrtTestI32(-66), noise: nil, linkRate: openWrtTestU64(150000000), retries: openWrtTestU32(101), wantScore: openWrtTestInt(77), wantSource: "estimated"},
		{name: "v5", signal: openWrtTestI32(-90), noise: openWrtTestI32(-90), linkRate: openWrtTestU64(19999999), retries: openWrtTestU32(500), wantScore: openWrtTestInt(25), wantSource: "estimated"},
		{name: "v6", signal: openWrtTestI32(-54), noise: openWrtTestI32(-92), linkRate: openWrtTestU64(10000000), retries: openWrtTestU32(1000), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v7", signal: openWrtTestI32(-65), noise: openWrtTestI32(-90), linkRate: openWrtTestU64(2400000000), retries: openWrtTestU32(1001), wantScore: openWrtTestInt(80), wantSource: "estimated"},
		{name: "v8", signal: openWrtTestI32(-30), noise: openWrtTestI32(-92), linkRate: openWrtTestU64(72000000), retries: openWrtTestU32(5000), wantScore: openWrtTestInt(78), wantSource: "estimated"},
		{name: "v9", signal: openWrtTestI32(-70), noise: nil, linkRate: openWrtTestU64(54000000), retries: openWrtTestU32(9999), wantScore: openWrtTestInt(56), wantSource: "estimated"},
		{name: "v10", signal: openWrtTestI32(-90), noise: openWrtTestI32(-110), linkRate: openWrtTestU64(300000000), retries: openWrtTestU32(10000), wantScore: openWrtTestInt(68), wantSource: "estimated"},
		{name: "v11", signal: openWrtTestI32(-90), noise: openWrtTestI32(-100), linkRate: openWrtTestU64(1200000000), retries: openWrtTestU32(10001), wantScore: openWrtTestInt(56), wantSource: "estimated"},
		{name: "v12", signal: openWrtTestI32(-60), noise: nil, linkRate: openWrtTestU64(150000000), retries: openWrtTestU32(50000), wantScore: openWrtTestInt(73), wantSource: "estimated"},
		{name: "v13", signal: nil, noise: openWrtTestI32(-95), linkRate: openWrtTestU64(150000000), retries: openWrtTestU32(249999), wantScore: openWrtTestInt(54), wantSource: "estimated"},
		{name: "v14", signal: openWrtTestI32(-55), noise: openWrtTestI32(-110), linkRate: openWrtTestU64(19999999), retries: openWrtTestU32(250000), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v15", signal: openWrtTestI32(-80), noise: openWrtTestI32(-95), linkRate: openWrtTestU64(10000000), retries: openWrtTestU32(490000), wantScore: openWrtTestInt(20), wantSource: "estimated"},
		{name: "v16", signal: openWrtTestI32(-80), noise: openWrtTestI32(-100), linkRate: openWrtTestU64(10000000), retries: openWrtTestU32(500000), wantScore: openWrtTestInt(26), wantSource: "estimated"},
		{name: "v17", signal: openWrtTestI32(-45), noise: nil, linkRate: openWrtTestU64(72000000), retries: openWrtTestU32(1000000), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v18", signal: openWrtTestI32(-55), noise: openWrtTestI32(-92), linkRate: nil, retries: nil, wantScore: openWrtTestInt(93), wantSource: "estimated"},
		{name: "v19", signal: openWrtTestI32(-95), noise: nil, linkRate: openWrtTestU64(0), retries: openWrtTestU32(10001), wantScore: openWrtTestInt(15), wantSource: "estimated"},
		{name: "v20", signal: openWrtTestI32(-80), noise: openWrtTestI32(-90), linkRate: openWrtTestU64(1), retries: openWrtTestU32(1000), wantScore: openWrtTestInt(28), wantSource: "estimated"},
		{name: "v21", signal: openWrtTestI32(-80), noise: openWrtTestI32(-100), linkRate: openWrtTestU64(1000000), retries: openWrtTestU32(10001), wantScore: openWrtTestInt(33), wantSource: "estimated"},
		{name: "v22", signal: openWrtTestI32(-66), noise: openWrtTestI32(-92), linkRate: openWrtTestU64(6000000), retries: openWrtTestU32(101), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v23", signal: openWrtTestI32(-60), noise: openWrtTestI32(-110), linkRate: openWrtTestU64(10000000), retries: openWrtTestU32(250000), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v24", signal: openWrtTestI32(-95), noise: openWrtTestI32(-100), linkRate: openWrtTestU64(19999999), retries: openWrtTestU32(50000), wantScore: openWrtTestInt(21), wantSource: "estimated"},
		{name: "v25", signal: openWrtTestI32(-65), noise: nil, linkRate: openWrtTestU64(20000000), retries: openWrtTestU32(1), wantScore: openWrtTestInt(59), wantSource: "estimated"},
		{name: "v26", signal: nil, noise: openWrtTestI32(-92), linkRate: openWrtTestU64(53999999), retries: openWrtTestU32(10001), wantScore: openWrtTestInt(50), wantSource: "estimated"},
		{name: "v27", signal: nil, noise: openWrtTestI32(-92), linkRate: openWrtTestU64(54000000), retries: openWrtTestU32(250000), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v28", signal: openWrtTestI32(-65), noise: openWrtTestI32(-110), linkRate: openWrtTestU64(54000001), retries: openWrtTestU32(5000), wantScore: openWrtTestInt(76), wantSource: "estimated"},
		{name: "v29", signal: nil, noise: openWrtTestI32(-92), linkRate: openWrtTestU64(72000000), retries: openWrtTestU32(101), wantScore: openWrtTestInt(71), wantSource: "estimated"},
		{name: "v30", signal: openWrtTestI32(-95), noise: openWrtTestI32(-90), linkRate: openWrtTestU64(150000000), retries: openWrtTestU32(10001), wantScore: openWrtTestInt(34), wantSource: "estimated"},
		{name: "v31", signal: openWrtTestI32(-80), noise: openWrtTestI32(-92), linkRate: openWrtTestU64(300000000), retries: openWrtTestU32(1000000), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v32", signal: openWrtTestI32(-80), noise: openWrtTestI32(-110), linkRate: openWrtTestU64(866700000), retries: openWrtTestU32(50000), wantScore: openWrtTestInt(78), wantSource: "estimated"},
		{name: "v33", signal: openWrtTestI32(-65), noise: openWrtTestI32(-100), linkRate: openWrtTestU64(1200000000), retries: openWrtTestU32(50), wantScore: openWrtTestInt(94), wantSource: "estimated"},
		{name: "v34", signal: openWrtTestI32(-50), noise: nil, linkRate: openWrtTestU64(2400000000), retries: openWrtTestU32(0), wantScore: openWrtTestInt(100), wantSource: "estimated"},
		{name: "v35", signal: openWrtTestI32(-70), noise: openWrtTestI32(-90), linkRate: nil, retries: openWrtTestU32(100), wantScore: openWrtTestInt(65), wantSource: "estimated"},
		{name: "v36", signal: openWrtTestI32(-66), noise: openWrtTestI32(-100), linkRate: openWrtTestU64(54000000), retries: openWrtTestU32(10001), wantScore: openWrtTestInt(66), wantSource: "estimated"},
		{name: "v37", signal: openWrtTestI32(-55), noise: openWrtTestI32(-85), linkRate: openWrtTestU64(54000000), retries: openWrtTestU32(101), wantScore: openWrtTestInt(71), wantSource: "estimated"},
		{name: "v38", signal: openWrtTestI32(-80), noise: nil, linkRate: openWrtTestU64(53999999), retries: openWrtTestU32(50000), wantScore: openWrtTestInt(44), wantSource: "estimated"},
		{name: "v39", signal: openWrtTestI32(-35), noise: openWrtTestI32(-92), linkRate: openWrtTestU64(0), retries: nil, wantScore: openWrtTestInt(100), wantSource: "estimated"},
		{name: "v40", signal: openWrtTestI32(-55), noise: openWrtTestI32(-90), linkRate: nil, retries: nil, wantScore: openWrtTestInt(88), wantSource: "estimated"},
		{name: "v41", signal: openWrtTestI32(-30), noise: openWrtTestI32(-92), linkRate: openWrtTestU64(6000000), retries: openWrtTestU32(249999), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v42", signal: openWrtTestI32(-65), noise: openWrtTestI32(-100), linkRate: openWrtTestU64(19999999), retries: openWrtTestU32(50), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v43", signal: openWrtTestI32(-70), noise: openWrtTestI32(-95), linkRate: openWrtTestU64(2400000000), retries: openWrtTestU32(1000), wantScore: openWrtTestInt(80), wantSource: "estimated"},
		{name: "v44", signal: openWrtTestI32(-65), noise: openWrtTestI32(-85), linkRate: openWrtTestU64(72000000), retries: openWrtTestU32(1000), wantScore: openWrtTestInt(58), wantSource: "estimated"},
		{name: "v45", signal: openWrtTestI32(-60), noise: openWrtTestI32(-110), linkRate: openWrtTestU64(1200000000), retries: openWrtTestU32(10001), wantScore: openWrtTestInt(90), wantSource: "estimated"},
		{name: "v46", signal: openWrtTestI32(-30), noise: openWrtTestI32(-90), linkRate: openWrtTestU64(1200000000), retries: openWrtTestU32(1000), wantScore: openWrtTestInt(97), wantSource: "estimated"},
		{name: "v47", signal: openWrtTestI32(-75), noise: openWrtTestI32(-95), linkRate: openWrtTestU64(1), retries: openWrtTestU32(1000), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v48", signal: openWrtTestI32(-95), noise: openWrtTestI32(-90), linkRate: openWrtTestU64(54000000), retries: openWrtTestU32(490000), wantScore: openWrtTestInt(18), wantSource: "estimated"},
		{name: "v49", signal: openWrtTestI32(-50), noise: openWrtTestI32(-85), linkRate: openWrtTestU64(10000000), retries: openWrtTestU32(250000), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v50", signal: openWrtTestI32(-75), noise: openWrtTestI32(-100), linkRate: openWrtTestU64(19999999), retries: openWrtTestU32(101), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v51", signal: openWrtTestI32(-50), noise: openWrtTestI32(-90), linkRate: openWrtTestU64(54000000), retries: openWrtTestU32(0), wantScore: openWrtTestInt(83), wantSource: "estimated"},
		{name: "v52", signal: nil, noise: nil, linkRate: openWrtTestU64(1200000000), retries: openWrtTestU32(1001), wantScore: openWrtTestInt(95), wantSource: "estimated"},
		{name: "v53", signal: openWrtTestI32(-90), noise: openWrtTestI32(-110), linkRate: openWrtTestU64(10000000), retries: openWrtTestU32(500000), wantScore: openWrtTestInt(26), wantSource: "estimated"},
		{name: "v54", signal: openWrtTestI32(-70), noise: openWrtTestI32(-85), linkRate: openWrtTestU64(54000001), retries: openWrtTestU32(500000), wantScore: openWrtTestInt(34), wantSource: "estimated"},
		{name: "v55", signal: openWrtTestI32(-100), noise: nil, linkRate: openWrtTestU64(300000000), retries: openWrtTestU32(10000), wantScore: openWrtTestInt(45), wantSource: "estimated"},
		{name: "v56", signal: openWrtTestI32(-54), noise: openWrtTestI32(-85), linkRate: openWrtTestU64(1), retries: openWrtTestU32(490000), wantScore: openWrtTestInt(35), wantSource: "estimated"},
		{name: "v57", signal: openWrtTestI32(-50), noise: openWrtTestI32(-90), linkRate: openWrtTestU64(866700000), retries: openWrtTestU32(1001), wantScore: openWrtTestInt(97), wantSource: "estimated"},
		{name: "v58", signal: openWrtTestI32(-66), noise: openWrtTestI32(-90), linkRate: openWrtTestU64(54000000), retries: openWrtTestU32(1), wantScore: openWrtTestInt(65), wantSource: "estimated"},
		{name: "v59", signal: openWrtTestI32(-66), noise: openWrtTestI32(-90), linkRate: openWrtTestU64(54000000), retries: openWrtTestU32(250000), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v60", signal: openWrtTestI32(-35), noise: openWrtTestI32(-92), linkRate: openWrtTestU64(72000000), retries: nil, wantScore: openWrtTestInt(80), wantSource: "estimated"},
		{name: "v61", signal: openWrtTestI32(-50), noise: nil, linkRate: openWrtTestU64(72000000), retries: openWrtTestU32(1000000), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v62", signal: openWrtTestI32(-65), noise: openWrtTestI32(-85), linkRate: openWrtTestU64(0), retries: openWrtTestU32(0), wantScore: openWrtTestInt(65), wantSource: "estimated"},
		{name: "v63", signal: openWrtTestI32(-95), noise: openWrtTestI32(-100), linkRate: openWrtTestU64(6000000), retries: openWrtTestU32(1), wantScore: openWrtTestInt(28), wantSource: "estimated"},
		{name: "v64", signal: openWrtTestI32(-75), noise: openWrtTestI32(-100), linkRate: openWrtTestU64(866700000), retries: openWrtTestU32(5000), wantScore: openWrtTestInt(77), wantSource: "estimated"},
		{name: "v65", signal: openWrtTestI32(-54), noise: openWrtTestI32(-85), linkRate: openWrtTestU64(0), retries: openWrtTestU32(1000000), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v66", signal: openWrtTestI32(-30), noise: openWrtTestI32(-95), linkRate: openWrtTestU64(19999999), retries: openWrtTestU32(10001), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v67", signal: openWrtTestI32(-65), noise: openWrtTestI32(-95), linkRate: openWrtTestU64(10000000), retries: openWrtTestU32(0), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v68", signal: openWrtTestI32(-90), noise: openWrtTestI32(-90), linkRate: openWrtTestU64(2400000000), retries: openWrtTestU32(1000000), wantScore: openWrtTestInt(35), wantSource: "estimated"},
		{name: "v69", signal: openWrtTestI32(-30), noise: openWrtTestI32(-95), linkRate: nil, retries: openWrtTestU32(5000), wantScore: openWrtTestInt(91), wantSource: "estimated"},
		{name: "v70", signal: openWrtTestI32(-60), noise: nil, linkRate: openWrtTestU64(300000000), retries: nil, wantScore: openWrtTestInt(93), wantSource: "estimated"},
		{name: "v71", signal: openWrtTestI32(-54), noise: openWrtTestI32(-110), linkRate: openWrtTestU64(1), retries: openWrtTestU32(500000), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v72", signal: openWrtTestI32(-60), noise: openWrtTestI32(-85), linkRate: nil, retries: openWrtTestU32(50), wantScore: openWrtTestInt(74), wantSource: "estimated"},
		{name: "v73", signal: openWrtTestI32(-95), noise: openWrtTestI32(-85), linkRate: openWrtTestU64(1), retries: openWrtTestU32(1), wantScore: openWrtTestInt(20), wantSource: "estimated"},
		{name: "v74", signal: openWrtTestI32(-100), noise: openWrtTestI32(-110), linkRate: openWrtTestU64(1200000000), retries: openWrtTestU32(0), wantScore: openWrtTestInt(66), wantSource: "estimated"},
		{name: "v75", signal: openWrtTestI32(-70), noise: openWrtTestI32(-110), linkRate: openWrtTestU64(300000000), retries: openWrtTestU32(500000), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v76", signal: openWrtTestI32(-55), noise: openWrtTestI32(-110), linkRate: nil, retries: openWrtTestU32(249999), wantScore: openWrtTestInt(77), wantSource: "estimated"},
		{name: "v77", signal: openWrtTestI32(-90), noise: nil, linkRate: openWrtTestU64(10000000), retries: openWrtTestU32(10001), wantScore: openWrtTestInt(19), wantSource: "estimated"},
		{name: "v78", signal: openWrtTestI32(-65), noise: openWrtTestI32(-100), linkRate: openWrtTestU64(54000000), retries: openWrtTestU32(50000), wantScore: openWrtTestInt(66), wantSource: "estimated"},
		{name: "v79", signal: openWrtTestI32(-75), noise: openWrtTestI32(-110), linkRate: nil, retries: openWrtTestU32(490000), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v80", signal: openWrtTestI32(-60), noise: openWrtTestI32(-95), linkRate: openWrtTestU64(10000000), retries: openWrtTestU32(5000), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v81", signal: openWrtTestI32(-45), noise: openWrtTestI32(-90), linkRate: openWrtTestU64(10000000), retries: openWrtTestU32(5000), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v82", signal: openWrtTestI32(-35), noise: openWrtTestI32(-110), linkRate: openWrtTestU64(19999999), retries: openWrtTestU32(10001), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v83", signal: openWrtTestI32(-100), noise: nil, linkRate: openWrtTestU64(19999999), retries: openWrtTestU32(100), wantScore: openWrtTestInt(26), wantSource: "estimated"},
		{name: "v84", signal: openWrtTestI32(-54), noise: openWrtTestI32(-90), linkRate: openWrtTestU64(866700000), retries: openWrtTestU32(500), wantScore: openWrtTestInt(94), wantSource: "estimated"},
		{name: "v85", signal: openWrtTestI32(-54), noise: nil, linkRate: openWrtTestU64(19999999), retries: openWrtTestU32(10000), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v86", signal: openWrtTestI32(-65), noise: nil, linkRate: openWrtTestU64(54000000), retries: openWrtTestU32(50000), wantScore: openWrtTestInt(60), wantSource: "estimated"},
		{name: "v87", signal: openWrtTestI32(-30), noise: openWrtTestI32(-90), linkRate: nil, retries: openWrtTestU32(1001), wantScore: openWrtTestInt(95), wantSource: "estimated"},
		{name: "v88", signal: openWrtTestI32(-30), noise: openWrtTestI32(-92), linkRate: openWrtTestU64(2400000000), retries: openWrtTestU32(50), wantScore: openWrtTestInt(100), wantSource: "estimated"},
		{name: "v89", signal: openWrtTestI32(-35), noise: openWrtTestI32(-95), linkRate: openWrtTestU64(866700000), retries: nil, wantScore: openWrtTestInt(100), wantSource: "estimated"},
		{name: "v90", signal: openWrtTestI32(-55), noise: openWrtTestI32(-100), linkRate: openWrtTestU64(150000000), retries: openWrtTestU32(1), wantScore: openWrtTestInt(89), wantSource: "estimated"},
		{name: "v91", signal: openWrtTestI32(-54), noise: openWrtTestI32(-85), linkRate: openWrtTestU64(150000000), retries: openWrtTestU32(5000), wantScore: openWrtTestInt(73), wantSource: "estimated"},
		{name: "v92", signal: openWrtTestI32(-66), noise: openWrtTestI32(-85), linkRate: openWrtTestU64(1000000), retries: openWrtTestU32(1000000), wantScore: openWrtTestInt(22), wantSource: "estimated"},
		{name: "v93", signal: openWrtTestI32(-45), noise: openWrtTestI32(-85), linkRate: openWrtTestU64(300000000), retries: openWrtTestU32(1), wantScore: openWrtTestInt(100), wantSource: "estimated"},
		{name: "v94", signal: openWrtTestI32(-75), noise: openWrtTestI32(-85), linkRate: openWrtTestU64(54000000), retries: openWrtTestU32(1000), wantScore: openWrtTestInt(46), wantSource: "estimated"},
		{name: "v95", signal: openWrtTestI32(-95), noise: nil, linkRate: openWrtTestU64(866700000), retries: openWrtTestU32(249999), wantScore: openWrtTestInt(40), wantSource: "estimated"},
		{name: "v96", signal: openWrtTestI32(-80), noise: openWrtTestI32(-85), linkRate: nil, retries: openWrtTestU32(10001), wantScore: openWrtTestInt(24), wantSource: "estimated"},
		{name: "v97", signal: openWrtTestI32(-100), noise: openWrtTestI32(-85), linkRate: openWrtTestU64(1200000000), retries: openWrtTestU32(249999), wantScore: openWrtTestInt(40), wantSource: "estimated"},
		{name: "v98", signal: openWrtTestI32(-66), noise: openWrtTestI32(-110), linkRate: openWrtTestU64(2400000000), retries: nil, wantScore: openWrtTestInt(100), wantSource: "estimated"},
		{name: "v99", signal: openWrtTestI32(-45), noise: openWrtTestI32(-95), linkRate: openWrtTestU64(53999999), retries: openWrtTestU32(1), wantScore: openWrtTestInt(59), wantSource: "estimated"},
		{name: "v100", signal: openWrtTestI32(-75), noise: openWrtTestI32(-100), linkRate: openWrtTestU64(866700000), retries: openWrtTestU32(9999), wantScore: openWrtTestInt(73), wantSource: "estimated"},
		{name: "v101", signal: nil, noise: openWrtTestI32(-90), linkRate: openWrtTestU64(19999999), retries: openWrtTestU32(100), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v102", signal: openWrtTestI32(-60), noise: openWrtTestI32(-95), linkRate: openWrtTestU64(150000000), retries: openWrtTestU32(50), wantScore: openWrtTestInt(84), wantSource: "estimated"},
		{name: "v103", signal: openWrtTestI32(-55), noise: openWrtTestI32(-90), linkRate: openWrtTestU64(54000000), retries: openWrtTestU32(50000), wantScore: openWrtTestInt(66), wantSource: "estimated"},
		{name: "v104", signal: openWrtTestI32(-54), noise: openWrtTestI32(-85), linkRate: openWrtTestU64(300000000), retries: openWrtTestU32(50000), wantScore: openWrtTestInt(79), wantSource: "estimated"},
		{name: "v105", signal: openWrtTestI32(-65), noise: nil, linkRate: openWrtTestU64(53999999), retries: openWrtTestU32(1001), wantScore: openWrtTestInt(59), wantSource: "estimated"},
		{name: "v106", signal: openWrtTestI32(-65), noise: nil, linkRate: openWrtTestU64(1), retries: openWrtTestU32(1000000), wantScore: openWrtTestInt(34), wantSource: "estimated"},
		{name: "v107", signal: nil, noise: openWrtTestI32(-100), linkRate: openWrtTestU64(72000000), retries: openWrtTestU32(10001), wantScore: openWrtTestInt(52), wantSource: "estimated"},
		{name: "v108", signal: openWrtTestI32(-54), noise: openWrtTestI32(-95), linkRate: openWrtTestU64(1200000000), retries: openWrtTestU32(1), wantScore: openWrtTestInt(100), wantSource: "estimated"},
		{name: "v109", signal: openWrtTestI32(-60), noise: openWrtTestI32(-92), linkRate: openWrtTestU64(1), retries: openWrtTestU32(50), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v110", signal: openWrtTestI32(-45), noise: openWrtTestI32(-90), linkRate: openWrtTestU64(10000000), retries: openWrtTestU32(1), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v111", signal: openWrtTestI32(-35), noise: openWrtTestI32(-100), linkRate: openWrtTestU64(0), retries: openWrtTestU32(1), wantScore: openWrtTestInt(100), wantSource: "estimated"},
		{name: "v112", signal: openWrtTestI32(-54), noise: openWrtTestI32(-85), linkRate: openWrtTestU64(20000000), retries: openWrtTestU32(1000000), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v113", signal: nil, noise: openWrtTestI32(-90), linkRate: openWrtTestU64(53999999), retries: openWrtTestU32(50000), wantScore: openWrtTestInt(49), wantSource: "estimated"},
		{name: "v114", signal: openWrtTestI32(-50), noise: openWrtTestI32(-90), linkRate: openWrtTestU64(54000001), retries: openWrtTestU32(1001), wantScore: openWrtTestInt(79), wantSource: "estimated"},
		{name: "v115", signal: openWrtTestI32(-30), noise: openWrtTestI32(-100), linkRate: openWrtTestU64(2400000000), retries: openWrtTestU32(9999), wantScore: openWrtTestInt(90), wantSource: "estimated"},
		{name: "v116", signal: openWrtTestI32(-95), noise: openWrtTestI32(-92), linkRate: openWrtTestU64(19999999), retries: openWrtTestU32(50000), wantScore: openWrtTestInt(16), wantSource: "estimated"},
		{name: "v117", signal: nil, noise: openWrtTestI32(-90), linkRate: openWrtTestU64(1200000000), retries: openWrtTestU32(10000), wantScore: openWrtTestInt(82), wantSource: "estimated"},
		{name: "v118", signal: nil, noise: openWrtTestI32(-85), linkRate: openWrtTestU64(300000000), retries: openWrtTestU32(101), wantScore: openWrtTestInt(100), wantSource: "estimated"},
		{name: "v119", signal: nil, noise: nil, linkRate: openWrtTestU64(54000001), retries: openWrtTestU32(100), wantScore: openWrtTestInt(68), wantSource: "estimated"},
		{name: "v120", signal: openWrtTestI32(-90), noise: nil, linkRate: openWrtTestU64(2400000000), retries: openWrtTestU32(1000), wantScore: openWrtTestInt(58), wantSource: "estimated"},
		{name: "v121", signal: openWrtTestI32(-80), noise: nil, linkRate: openWrtTestU64(6000000), retries: openWrtTestU32(50000), wantScore: openWrtTestInt(28), wantSource: "estimated"},
		{name: "v122", signal: openWrtTestI32(-55), noise: openWrtTestI32(-92), linkRate: openWrtTestU64(54000000), retries: openWrtTestU32(10001), wantScore: openWrtTestInt(69), wantSource: "estimated"},
		{name: "v123", signal: openWrtTestI32(-60), noise: openWrtTestI32(-95), linkRate: openWrtTestU64(1200000000), retries: nil, wantScore: openWrtTestInt(93), wantSource: "estimated"},
		{name: "v124", signal: openWrtTestI32(-45), noise: openWrtTestI32(-92), linkRate: openWrtTestU64(19999999), retries: openWrtTestU32(500), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v125", signal: openWrtTestI32(-80), noise: openWrtTestI32(-85), linkRate: openWrtTestU64(150000000), retries: openWrtTestU32(10001), wantScore: openWrtTestInt(40), wantSource: "estimated"},
		{name: "v126", signal: openWrtTestI32(-30), noise: openWrtTestI32(-100), linkRate: openWrtTestU64(1200000000), retries: nil, wantScore: openWrtTestInt(100), wantSource: "estimated"},
		{name: "v127", signal: openWrtTestI32(-50), noise: openWrtTestI32(-85), linkRate: openWrtTestU64(1200000000), retries: openWrtTestU32(1000000), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v128", signal: openWrtTestI32(-66), noise: openWrtTestI32(-92), linkRate: openWrtTestU64(72000000), retries: openWrtTestU32(50000), wantScore: openWrtTestInt(57), wantSource: "estimated"},
		{name: "v129", signal: openWrtTestI32(-90), noise: openWrtTestI32(-95), linkRate: openWrtTestU64(150000000), retries: openWrtTestU32(101), wantScore: openWrtTestInt(50), wantSource: "estimated"},
		{name: "v130", signal: openWrtTestI32(-30), noise: openWrtTestI32(-85), linkRate: openWrtTestU64(6000000), retries: openWrtTestU32(100), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v131", signal: openWrtTestI32(-65), noise: openWrtTestI32(-95), linkRate: openWrtTestU64(19999999), retries: openWrtTestU32(250000), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v132", signal: openWrtTestI32(-55), noise: openWrtTestI32(-85), linkRate: openWrtTestU64(300000000), retries: openWrtTestU32(50), wantScore: openWrtTestInt(89), wantSource: "estimated"},
		{name: "v133", signal: openWrtTestI32(-70), noise: nil, linkRate: openWrtTestU64(10000000), retries: openWrtTestU32(1000000), wantScore: openWrtTestInt(31), wantSource: "estimated"},
		{name: "v134", signal: openWrtTestI32(-54), noise: openWrtTestI32(-85), linkRate: openWrtTestU64(53999999), retries: openWrtTestU32(10001), wantScore: openWrtTestInt(59), wantSource: "estimated"},
		{name: "v135", signal: openWrtTestI32(-75), noise: openWrtTestI32(-92), linkRate: openWrtTestU64(19999999), retries: openWrtTestU32(1), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v136", signal: openWrtTestI32(-66), noise: openWrtTestI32(-92), linkRate: openWrtTestU64(2400000000), retries: openWrtTestU32(500), wantScore: openWrtTestInt(83), wantSource: "estimated"},
		{name: "v137", signal: openWrtTestI32(-66), noise: openWrtTestI32(-95), linkRate: openWrtTestU64(2400000000), retries: openWrtTestU32(1), wantScore: openWrtTestInt(88), wantSource: "estimated"},
		{name: "v138", signal: openWrtTestI32(-66), noise: openWrtTestI32(-110), linkRate: openWrtTestU64(20000000), retries: openWrtTestU32(1001), wantScore: openWrtTestInt(59), wantSource: "estimated"},
		{name: "v139", signal: openWrtTestI32(-65), noise: openWrtTestI32(-110), linkRate: openWrtTestU64(1000000), retries: openWrtTestU32(249999), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v140", signal: openWrtTestI32(-80), noise: openWrtTestI32(-100), linkRate: openWrtTestU64(20000000), retries: openWrtTestU32(249999), wantScore: openWrtTestInt(34), wantSource: "estimated"},
		{name: "v141", signal: openWrtTestI32(-60), noise: openWrtTestI32(-90), linkRate: openWrtTestU64(0), retries: openWrtTestU32(490000), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v142", signal: openWrtTestI32(-54), noise: openWrtTestI32(-110), linkRate: openWrtTestU64(866700000), retries: openWrtTestU32(500000), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v143", signal: openWrtTestI32(-45), noise: openWrtTestI32(-110), linkRate: openWrtTestU64(6000000), retries: nil, wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v144", signal: openWrtTestI32(-55), noise: openWrtTestI32(-95), linkRate: openWrtTestU64(20000000), retries: openWrtTestU32(0), wantScore: openWrtTestInt(59), wantSource: "estimated"},
		{name: "v145", signal: openWrtTestI32(-50), noise: openWrtTestI32(-85), linkRate: openWrtTestU64(10000000), retries: openWrtTestU32(10000), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v146", signal: openWrtTestI32(-80), noise: openWrtTestI32(-110), linkRate: openWrtTestU64(1000000), retries: openWrtTestU32(500000), wantScore: openWrtTestInt(34), wantSource: "estimated"},
		{name: "v147", signal: openWrtTestI32(-100), noise: openWrtTestI32(-100), linkRate: openWrtTestU64(1200000000), retries: openWrtTestU32(50), wantScore: openWrtTestInt(55), wantSource: "estimated"},
		{name: "v148", signal: openWrtTestI32(-54), noise: nil, linkRate: openWrtTestU64(20000000), retries: openWrtTestU32(9999), wantScore: openWrtTestInt(59), wantSource: "estimated"},
		{name: "v149", signal: openWrtTestI32(-30), noise: openWrtTestI32(-100), linkRate: openWrtTestU64(53999999), retries: openWrtTestU32(10000), wantScore: openWrtTestInt(59), wantSource: "estimated"},
		{name: "v150", signal: nil, noise: openWrtTestI32(-95), linkRate: openWrtTestU64(1000000), retries: openWrtTestU32(249999), wantScore: openWrtTestInt(10), wantSource: "estimated"},
		{name: "v151", signal: openWrtTestI32(-30), noise: openWrtTestI32(-100), linkRate: openWrtTestU64(53999999), retries: openWrtTestU32(101), wantScore: openWrtTestInt(59), wantSource: "estimated"},
		{name: "v152", signal: openWrtTestI32(-70), noise: nil, linkRate: nil, retries: openWrtTestU32(101), wantScore: openWrtTestInt(74), wantSource: "estimated"},
		{name: "v153", signal: openWrtTestI32(-80), noise: openWrtTestI32(-95), linkRate: openWrtTestU64(19999999), retries: openWrtTestU32(0), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v154", signal: openWrtTestI32(-65), noise: openWrtTestI32(-85), linkRate: nil, retries: openWrtTestU32(0), wantScore: openWrtTestInt(65), wantSource: "estimated"},
		{name: "v155", signal: openWrtTestI32(-90), noise: openWrtTestI32(-95), linkRate: openWrtTestU64(6000000), retries: openWrtTestU32(100), wantScore: openWrtTestInt(28), wantSource: "estimated"},
		{name: "v156", signal: nil, noise: openWrtTestI32(-110), linkRate: openWrtTestU64(1), retries: openWrtTestU32(1001), wantScore: openWrtTestInt(31), wantSource: "estimated"},
		{name: "v157", signal: openWrtTestI32(-55), noise: openWrtTestI32(-90), linkRate: openWrtTestU64(0), retries: openWrtTestU32(101), wantScore: openWrtTestInt(91), wantSource: "estimated"},
		{name: "v158", signal: openWrtTestI32(-80), noise: openWrtTestI32(-110), linkRate: openWrtTestU64(300000000), retries: openWrtTestU32(500000), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v159", signal: openWrtTestI32(-95), noise: nil, linkRate: openWrtTestU64(19999999), retries: openWrtTestU32(9999), wantScore: openWrtTestInt(16), wantSource: "estimated"},
		{name: "v160", signal: openWrtTestI32(-95), noise: openWrtTestI32(-85), linkRate: openWrtTestU64(866700000), retries: openWrtTestU32(1000000), wantScore: openWrtTestInt(35), wantSource: "estimated"},
		{name: "v161", signal: openWrtTestI32(-35), noise: openWrtTestI32(-92), linkRate: openWrtTestU64(866700000), retries: openWrtTestU32(0), wantScore: openWrtTestInt(100), wantSource: "estimated"},
		{name: "v162", signal: openWrtTestI32(-65), noise: nil, linkRate: openWrtTestU64(300000000), retries: openWrtTestU32(9999), wantScore: openWrtTestInt(79), wantSource: "estimated"},
		{name: "v163", signal: openWrtTestI32(-65), noise: openWrtTestI32(-100), linkRate: openWrtTestU64(150000000), retries: openWrtTestU32(1001), wantScore: openWrtTestInt(81), wantSource: "estimated"},
		{name: "v164", signal: openWrtTestI32(-66), noise: openWrtTestI32(-100), linkRate: openWrtTestU64(54000000), retries: openWrtTestU32(1000), wantScore: openWrtTestInt(73), wantSource: "estimated"},
		{name: "v165", signal: openWrtTestI32(-95), noise: openWrtTestI32(-85), linkRate: openWrtTestU64(300000000), retries: openWrtTestU32(249999), wantScore: openWrtTestInt(40), wantSource: "estimated"},
		{name: "v166", signal: openWrtTestI32(-75), noise: openWrtTestI32(-90), linkRate: openWrtTestU64(54000001), retries: openWrtTestU32(50), wantScore: openWrtTestInt(54), wantSource: "estimated"},
		{name: "v167", signal: openWrtTestI32(-80), noise: openWrtTestI32(-85), linkRate: openWrtTestU64(72000000), retries: openWrtTestU32(500), wantScore: openWrtTestInt(43), wantSource: "estimated"},
		{name: "v168", signal: openWrtTestI32(-90), noise: nil, linkRate: openWrtTestU64(150000000), retries: openWrtTestU32(10001), wantScore: openWrtTestInt(40), wantSource: "estimated"},
		{name: "v169", signal: openWrtTestI32(-100), noise: openWrtTestI32(-85), linkRate: openWrtTestU64(0), retries: openWrtTestU32(250000), wantScore: openWrtTestInt(8), wantSource: "estimated"},
		{name: "v170", signal: nil, noise: openWrtTestI32(-90), linkRate: openWrtTestU64(20000000), retries: openWrtTestU32(490000), wantScore: openWrtTestInt(12), wantSource: "estimated"},
		{name: "v171", signal: openWrtTestI32(-66), noise: openWrtTestI32(-100), linkRate: openWrtTestU64(53999999), retries: openWrtTestU32(5000), wantScore: openWrtTestInt(59), wantSource: "estimated"},
		{name: "v172", signal: openWrtTestI32(-54), noise: openWrtTestI32(-85), linkRate: openWrtTestU64(10000000), retries: openWrtTestU32(249999), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v173", signal: openWrtTestI32(-66), noise: openWrtTestI32(-90), linkRate: openWrtTestU64(6000000), retries: nil, wantScore: openWrtTestInt(36), wantSource: "estimated"},
		{name: "v174", signal: openWrtTestI32(-35), noise: openWrtTestI32(-90), linkRate: nil, retries: openWrtTestU32(490000), wantScore: openWrtTestInt(39), wantSource: "estimated"},
		{name: "v175", signal: openWrtTestI32(-50), noise: openWrtTestI32(-110), linkRate: nil, retries: openWrtTestU32(9999), wantScore: openWrtTestInt(85), wantSource: "estimated"},
		{name: "v176", signal: nil, noise: openWrtTestI32(-95), linkRate: nil, retries: nil, wantScore: nil, wantSource: "none"},
		{name: "v177", signal: openWrtTestI32(-60), noise: openWrtTestI32(-95), linkRate: nil, retries: nil, wantScore: openWrtTestInt(88), wantSource: "estimated"},
		{name: "v178", signal: nil, noise: openWrtTestI32(-95), linkRate: openWrtTestU64(100000000), retries: nil, wantScore: openWrtTestInt(59), wantSource: "estimated"},
		{name: "v179", signal: nil, noise: openWrtTestI32(-95), linkRate: openWrtTestU64(0), retries: nil, wantScore: nil, wantSource: "none"},
		{name: "v180", signal: nil, noise: nil, linkRate: nil, retries: openWrtTestU32(5000), wantScore: openWrtTestInt(69), wantSource: "estimated"},
		{name: "v181", signal: openWrtTestI32(-60), noise: openWrtTestI32(-90), linkRate: nil, retries: openWrtTestU32(5000), wantScore: openWrtTestInt(73), wantSource: "estimated"},
		{name: "v182", signal: openWrtTestI32(-60), noise: nil, linkRate: openWrtTestU64(30000000), retries: nil, wantScore: openWrtTestInt(59), wantSource: "estimated"},
	}

	require.GreaterOrEqual(t, len(vectors), 180)
	for _, tc := range vectors {
		t.Run(tc.name, func(t *testing.T) {
			gotScore, gotSource := ComputeWiFiQuality(tc.signal, tc.noise, tc.linkRate, tc.retries)
			require.Equal(t, tc.wantSource, gotSource)
			if tc.wantScore == nil {
				require.Nil(t, gotScore)
			} else {
				require.NotNil(t, gotScore)
				require.Equal(t, *tc.wantScore, *gotScore)
			}

			// 同一组指标放进档案（quality 留空）时，profileToView 输出与前端 wifiQualityScore 完全一致。
			view := profileToView(model.OpenWrtClientProfile{
				Kind: "wifi", Signal: tc.signal, Noise: tc.noise, LinkRate: tc.linkRate, Retries: tc.retries,
			})
			require.Equal(t, tc.wantSource, view.QualitySource)
			if tc.wantScore == nil {
				require.Nil(t, view.Quality)
			} else {
				require.NotNil(t, view.Quality)
				require.Equal(t, uint32(*tc.wantScore), *view.Quality)
			}
		})
	}
}

func TestOpenWrtComputedQualityPersistedAndSkipsNoOpWrites(t *testing.T) {
	setupOpenWrtTest(t)

	now := time.Now().UTC()
	at := now.Unix() - 10
	since := at - 3600

	wifiClient := func(mac, name string, signal, noise int32, link uint64, retries uint32, quality *uint32) *pb.OpenWrtClient {
		return &pb.OpenWrtClient{
			Mac: mac, Name: name, Kind: "wifi", Radio: "wlan1", Band: "5g", Ssid: "Home",
			Online: true, OnlineSince: since, LastSeen: at, FirstSeen: since, Connection: "Home · 5g",
			Signal: openWrtTestI32(signal), Noise: openWrtTestI32(noise),
			LinkRate: openWrtTestU64(link), Retries: openWrtTestU32(retries), Quality: quality,
		}
	}

	net := &pb.OpenWrtNetwork{
		Internet: true, Gateway: "192.168.1.1",
		Clients: []*pb.OpenWrtClient{
			wifiClient("aa:bb:cc:00:00:10", "Asgard", -54, -90, 6_000_000, 491_306, nil),
			wifiClient("aa:bb:cc:00:00:11", "DESKTOP-HQCU0BR", -62, -90, 866_700_000, 123_381, nil),
			wifiClient("aa:bb:cc:00:00:12", "iPhone", -66, -92, 433_000_000, 64_525, nil),
			wifiClient("aa:bb:cc:00:00:13", "ReportedClient", -60, -90, 400_000_000, 10, openWrtTestU32(88)),
			{
				Mac: "aa:bb:cc:00:00:14", Name: "Redmi-K50-Ultra", Kind: "wired", Port: "br-lan",
				Online: true, OnlineSince: since, LastSeen: at, FirstSeen: since, Connection: "有线 · br-lan",
			},
		},
	}

	require.NoError(t, DB.Transaction(func(tx *gorm.DB) error {
		batch := openWrtReportTx{tx: tx, serverID: 1}
		return batch.reconcileSnapshot(net, at)
	}))

	loadByName := func(name string) model.OpenWrtClientProfile {
		var p model.OpenWrtClientProfile
		require.NoError(t, DB.Where("server_id = ? AND name = ?", 1, name).First(&p).Error)
		return p
	}

	// 1. Agent 未上报 quality 且具备 Wi-Fi 指标的档案已持久化估算分；纯有线桥接保持 NULL。
	require.Equal(t, uint32(39), *loadByName("Asgard").Quality)
	require.Equal(t, uint32(74), *loadByName("DESKTOP-HQCU0BR").Quality)
	require.Equal(t, uint32(73), *loadByName("iPhone").Quality)
	require.Equal(t, uint32(88), *loadByName("ReportedClient").Quality, "agent 上报值不被估算覆盖")
	require.Nil(t, loadByName("Redmi-K50-Ultra").Quality, "有线桥接无 Wi-Fi 指标不评分")

	asgardBefore := loadByName("Asgard")

	// 2. 相同 at 与完全相同指标再次 reconcile：计算出的 quality 未变化，触发 no-op 跳过重写。
	time.Sleep(10 * time.Millisecond)
	beforeSkips := GetOpenWrtIngestStats().NoOpProfileSkips
	require.NoError(t, DB.Transaction(func(tx *gorm.DB) error {
		batch := openWrtReportTx{tx: tx, serverID: 1}
		return batch.reconcileSnapshot(net, at)
	}))
	afterSkips := GetOpenWrtIngestStats().NoOpProfileSkips
	require.Equal(t, uint64(5), afterSkips-beforeSkips, "5 条档案全部无变化，应全部跳过 UPDATE")

	asgardAfter := loadByName("Asgard")
	require.True(t, asgardBefore.UpdatedAt.Equal(asgardAfter.UpdatedAt), "估算分未变化不得刷新 updated_at")

	// 3. 直接验证 openWrtProfileChanged 对不同指针但相同值的 Quality 返回 false。
	orig := asgardBefore
	cur := asgardBefore
	cur.Quality = openWrtTestU32(*asgardBefore.Quality)
	require.False(t, openWrtProfileChanged(&orig, &cur))
	cur.Quality = openWrtTestU32(*asgardBefore.Quality + 1)
	require.True(t, openWrtProfileChanged(&orig, &cur))

	// 4. 指标变化导致估算分变化时正常更新（前一次落库的 39 不会被误当成 agent 上报值保留）。
	time.Sleep(10 * time.Millisecond)
	net.Clients[0].Signal = openWrtTestI32(-80)
	net.Clients[0].LinkRate = openWrtTestU64(30_000_000)
	require.NoError(t, DB.Transaction(func(tx *gorm.DB) error {
		batch := openWrtReportTx{tx: tx, serverID: 1}
		return batch.reconcileSnapshot(net, at+1)
	}))
	updated := loadByName("Asgard")
	require.NotNil(t, updated.Quality)
	require.Equal(t, uint32(21), *updated.Quality)
	require.NotEqual(t, *asgardBefore.Quality, *updated.Quality)
	require.True(t, updated.UpdatedAt.After(asgardBefore.UpdatedAt))
	require.Equal(t, int32(-80), *updated.Signal)

	// 5. Dashboard 响应同时携带估算分（存量 NULL 档案也可即时算出）、来源、异常、桥接与类别。
	dashboard := OpenWrtShared.DashboardDay(1, now)
	require.NotNil(t, dashboard.Gaps)
	byName := make(map[string]OpenWrtClientView, len(dashboard.Clients))
	for _, c := range dashboard.Clients {
		byName[c.Name] = c
	}
	require.Equal(t, "estimated", byName["Asgard"].QualitySource)
	require.Equal(t, uint32(21), *byName["Asgard"].Quality)
	require.Equal(t, []string{"low_link_rate", "high_retries", "weak_signal"}, anomalyKeys(byName["Asgard"].Anomalies))
	require.Equal(t, "reported", byName["ReportedClient"].QualitySource)
	require.Equal(t, uint32(88), *byName["ReportedClient"].Quality)
	require.True(t, byName["Redmi-K50-Ultra"].Bridged)
	require.Equal(t, "phone", byName["Redmi-K50-Ultra"].DeviceCategory)
	require.Nil(t, byName["Redmi-K50-Ultra"].Quality)

	// 存量 DB 中 quality 仍为 NULL 的历史档案（例如离线路径未重写），读取时也能给出估算分。
	legacy := model.OpenWrtClientProfile{
		Mac: "aa:bb:cc:00:00:99", Name: "iPhone", Kind: "wifi", Band: "5g",
		Signal: openWrtTestI32(-66), Noise: openWrtTestI32(-92),
		LinkRate: openWrtTestU64(433_000_000), Retries: openWrtTestU32(64_525),
		Quality: nil,
	}
	legacyView := profileToView(legacy)
	require.NotNil(t, legacyView.Quality)
	require.Equal(t, uint32(73), *legacyView.Quality)
	require.Equal(t, "estimated", legacyView.QualitySource)

	// 越界上报值在视图层安全收敛，reported 语义保留。
	clampedView := profileToView(model.OpenWrtClientProfile{
		Kind: "wifi", Quality: openWrtTestU32(150),
		Signal: openWrtTestI32(-60), Noise: openWrtTestI32(-90),
	})
	require.Equal(t, uint32(100), *clampedView.Quality)
	require.Equal(t, "reported", clampedView.QualitySource)

	// 6. JSON 序列化字段与 Round 15 openwrt-types.ts 兼容（纯增量字段，原有字段不变）。
	raw, err := json.Marshal(dashboard)
	require.NoError(t, err)
	var decoded map[string]any
	require.NoError(t, json.Unmarshal(raw, &decoded))
	gapsJSON, ok := decoded["gaps"].([]any)
	require.True(t, ok, "gaps 必须是 JSON 数组")
	require.NotNil(t, gapsJSON)
	clientsJSON, ok := decoded["clients"].([]any)
	require.True(t, ok)
	require.NotEmpty(t, clientsJSON)
	firstClient := clientsJSON[0].(map[string]any)
	for _, key := range []string{"mac", "name", "ip", "ipv6", "kind", "radio", "band", "ssid", "port", "connection", "online", "online_since", "last_seen", "first_seen", "today_online_seconds", "today_unknown_seconds", "anomalies", "device_category", "bridged", "quality_source"} {
		_, exists := firstClient[key]
		require.True(t, exists, "missing JSON key %s", key)
	}
	_, isBool := firstClient["bridged"].(bool)
	require.True(t, isBool)
	_, isStr := firstClient["device_category"].(string)
	require.True(t, isStr)
	_, isArr := firstClient["anomalies"].([]any)
	require.True(t, isArr)
}

func TestOpenWrtDashboardGapsSummaryFromRecordedGaps(t *testing.T) {
	setupOpenWrtTest(t)

	now := time.Now().UTC().Truncate(time.Second)
	dayStart, dayEnd := model.OpenWrtDayBounds(now, time.UTC)
	from := dayStart.Unix()
	coverageFrom := from + 600
	coveredUntil := now.Unix() - 300
	require.NoError(t, DB.Create(&model.OpenWrtState{
		ServerID: 1, Boot: "b", Seq: 10, CoverageFrom: coverageFrom, CoveredUntil: coveredUntil,
	}).Error)

	// 两条互相重叠的真实采集缺口：合并后应是一个连续区间；且裁剪在覆盖范围内。
	g1 := model.OpenWrtGap{ServerID: 1, StartedAt: from + 1200, EndedAt: from + 1320}
	g2 := model.OpenWrtGap{ServerID: 1, StartedAt: from + 1300, EndedAt: from + 1500}
	g3 := model.OpenWrtGap{ServerID: 1, StartedAt: from + 3000, EndedAt: from + 3060}
	require.NoError(t, DB.Create(&[]model.OpenWrtGap{g1, g2, g3}).Error)

	dashboard := OpenWrtShared.DashboardDay(1, now)
	require.GreaterOrEqual(t, len(dashboard.Gaps), 3, "至少包含合并缺口、g3 与尾部覆盖未知区间")

	// 按最新在前排序，duration == ended_at - started_at，start/end 均落在当日有效窗口内。
	maxTo := min(dayEnd.Unix(), time.Now().Unix())
	for i, g := range dashboard.Gaps {
		require.Greater(t, g.EndedAt, g.StartedAt)
		require.Equal(t, g.EndedAt-g.StartedAt, g.Duration)
		require.GreaterOrEqual(t, g.StartedAt, from)
		require.LessOrEqual(t, g.EndedAt, maxTo)
		if i > 0 {
			require.GreaterOrEqual(t, dashboard.Gaps[i-1].StartedAt, g.StartedAt)
		}
	}

	var foundMerged, foundTail bool
	for _, g := range dashboard.Gaps {
		if g.StartedAt == from+1200 && g.EndedAt == from+1500 {
			foundMerged = true
		}
		if g.StartedAt == coveredUntil {
			foundTail = true
		}
	}
	require.True(t, foundMerged, "重叠缺口 [from+1200,from+1500) 应合并出现")
	require.True(t, foundTail, "最近一次完整上报之后应有采集未知缺口")
}
