package singleton

import (
	"fmt"
	"math"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/CyL-Cly/wushang-panel/model"
)

// Wi-Fi 质量分、异常与设备分类规则与 user-frontend/src/panel/openwrt-format.ts 保持一致。
// 估算只发生在 agent 未上报 quality 且客户端具有 Wi-Fi 特征指标时，不覆盖上报值。

const (
	OpenWrtQualitySourceReported  = "reported"
	OpenWrtQualitySourceEstimated = "estimated"
	OpenWrtQualitySourceNone      = "none"
)

const (
	OpenWrtAnomalyLowLinkRate = "low_link_rate"
	OpenWrtAnomalyHighRetries = "high_retries"
	OpenWrtAnomalyWeakSignal  = "weak_signal"
)

const (
	OpenWrtCategorySmartHome = "smart_home"
	OpenWrtCategorySpeaker   = "speaker"
	OpenWrtCategoryPhone     = "phone"
	OpenWrtCategoryTablet    = "tablet"
	OpenWrtCategoryLaptop    = "laptop"
	OpenWrtCategoryNetwork   = "network"
	OpenWrtCategoryUnknown   = "unknown"
)

// OpenWrtAnomaly 单条客户端无线异常；Key 供程序筛选，Label/Hint 与面板文案一致。
type OpenWrtAnomaly struct {
	Key   string  `json:"key"`
	Label string  `json:"label"`
	Level string  `json:"level"`
	Value float64 `json:"value"`
	Hint  string  `json:"hint"`
}

// OpenWrtGapView 仪表盘采集缺口，字段与前端 OpenWrtGap（started_at/ended_at/duration）兼容。
type OpenWrtGapView struct {
	StartedAt int64 `json:"started_at"`
	EndedAt   int64 `json:"ended_at"`
	Duration  int64 `json:"duration"`
}

func clampOpenWrtFloat(value, low, high float64) float64 {
	if value < low {
		return low
	}
	if value > high {
		return high
	}
	return value
}

func clampOpenWrtQuality(value uint32) uint32 {
	if value > 100 {
		return 100
	}
	return value
}

// 累计重传分段曲线：<=100 满分，1k -> 85，10k -> 50，50 万 -> 0。
func openWrtRetryHealthScore(retries uint64) float64 {
	r := float64(retries)
	if r <= 100 {
		return 100
	}
	if r <= 1_000 {
		return 100 - ((r-100)/900)*15
	}
	if r <= 10_000 {
		return 85 - ((r-1_000)/9_000)*35
	}
	return clampOpenWrtFloat(50*(1-(r-10_000)/490_000), 0, 50)
}

// 链路速率曲线：<54 Mbit/s 线性映射到 0..50，54..300 Mbit/s 映射到 50..100。
func openWrtLinkRateScore(linkRate uint64) float64 {
	mbps := float64(linkRate) / 1_000_000
	if mbps < 54 {
		return (mbps / 54) * 50
	}
	return 50 + clampOpenWrtFloat((mbps-54)/(300-54), 0, 1)*50
}

// ComputeWiFiQuality 按 SNR（45%）+ 链路速率（35%）+ 重传健康（20%）估算 Wi-Fi 质量分。
// 缺底噪按 -95 dBm 计算 SNR，link_rate<=0 视为缺失，可用维度按权重归一化；
// 瓶颈封顶：<20 Mbit/s 或 >=25 万重传封顶 39 分，<54 Mbit/s 封顶 59 分。
// 没有任何 Wi-Fi 指标（如纯有线客户端）返回 (nil, "none")。
func ComputeWiFiQuality(signal, noise *int32, linkRate *uint64, retries *uint32) (score *int, source string) {
	hasSignal := signal != nil
	hasNoise := noise != nil
	hasLink := linkRate != nil && *linkRate > 0
	hasRetries := retries != nil
	if !hasSignal && !hasLink && !hasRetries {
		return nil, OpenWrtQualitySourceNone
	}

	type part struct {
		weight float64
		value  float64
	}
	parts := make([]part, 0, 3)
	if hasSignal {
		noiseDBm := float64(-95)
		if hasNoise {
			noiseDBm = float64(*noise)
		}
		snr := float64(*signal) - noiseDBm
		parts = append(parts, part{weight: 0.45, value: (clampOpenWrtFloat(snr, 0, 40) / 40) * 100})
	}
	if hasLink {
		parts = append(parts, part{weight: 0.35, value: openWrtLinkRateScore(*linkRate)})
	}
	if hasRetries {
		parts = append(parts, part{weight: 0.2, value: openWrtRetryHealthScore(uint64(*retries))})
	}

	weighted := float64(0)
	weightSum := float64(0)
	for _, p := range parts {
		// 显式 float64 转换强制中间结果按双精度舍入，避免 FMA 融合造成与前端末位差异。
		weighted = float64(weighted + float64(p.weight*p.value))
		weightSum = float64(weightSum + p.weight)
	}
	if weightSum == 0 {
		weightSum = 1
	}
	value := int(math.Round(weighted / weightSum))
	value = int(clampOpenWrtFloat(float64(value), 0, 100))

	if hasLink && *linkRate < 20_000_000 {
		value = min(value, 39)
	} else if hasRetries && uint64(*retries) >= 250_000 {
		value = min(value, 39)
	} else if hasLink && *linkRate < 54_000_000 {
		value = min(value, 59)
	}
	return &value, OpenWrtQualitySourceEstimated
}

func isOpenWrtWiFiLike(kind, band, radio string, signal *int32) bool {
	return kind == "wifi" || signal != nil || strings.TrimSpace(band) != "" || strings.TrimSpace(radio) != ""
}

// openWrtEstimatedQuality 与前端 wifiQualityScore 的 wifiLike 门槛对齐：有线直连不强行评分。
func openWrtEstimatedQuality(profile model.OpenWrtClientProfile) (*int, string) {
	if !isOpenWrtWiFiLike(profile.Kind, profile.Band, profile.Radio, profile.Signal) {
		return nil, OpenWrtQualitySourceNone
	}
	return ComputeWiFiQuality(profile.Signal, profile.Noise, profile.LinkRate, profile.Retries)
}

// ResolveOpenWrtQuality 返回单个档案对外使用的质量分及来源：
// 上报 quality 非空时保留原值（越界收敛到 [0,100]，source="reported"），否则按 Wi-Fi 指标估算。
func ResolveOpenWrtQuality(profile model.OpenWrtClientProfile) (score *int, source string) {
	if profile.Quality != nil {
		clamped := int(clampOpenWrtQuality(*profile.Quality))
		return &clamped, OpenWrtQualitySourceReported
	}
	return openWrtEstimatedQuality(profile)
}

// openWrtPersistedOrEstimatedQuality 处理落库后的档案：DB 中的 Quality 可能是上一次估算落库的值，
// 因此与当前指标估算值一致时标记为 estimated；不等或为 nil 时按上报值/实时估算处理。
func openWrtPersistedOrEstimatedQuality(profile model.OpenWrtClientProfile) (*uint32, string) {
	est, estSource := openWrtEstimatedQuality(profile)
	if profile.Quality != nil {
		if est != nil && *profile.Quality == uint32(*est) {
			q := uint32(*est)
			return &q, OpenWrtQualitySourceEstimated
		}
		q := clampOpenWrtQuality(*profile.Quality)
		return &q, OpenWrtQualitySourceReported
	}
	if est != nil {
		q := uint32(*est)
		return &q, estSource
	}
	return nil, OpenWrtQualitySourceNone
}

// openWrtApplyComputedQuality 在 agent 未提供 quality 时把估算分写回档案字段，
// 交由 openWrtProfileChanged 判断整行是否真的变化，避免制造额外 UPDATE。
func openWrtApplyComputedQuality(profile *model.OpenWrtClientProfile) {
	if profile == nil || profile.Quality != nil {
		return
	}
	if score, _ := openWrtEstimatedQuality(*profile); score != nil {
		q := uint32(*score)
		profile.Quality = &q
	}
}

// DetectOpenWrtAnomalies 识别无线异常：链路速率 <54 Mbit/s、累计重传 >=1 万、信号 <= -70 dBm。
// 阈值与 openwrt-format.ts 的 clientAnomalies 一致。
func DetectOpenWrtAnomalies(profile model.OpenWrtClientProfile) []OpenWrtAnomaly {
	out := make([]OpenWrtAnomaly, 0, 3)
	if isOpenWrtWiFiLike(profile.Kind, profile.Band, profile.Radio, profile.Signal) &&
		profile.LinkRate != nil && *profile.LinkRate > 0 && *profile.LinkRate < 54_000_000 {
		level := "warning"
		if *profile.LinkRate < 20_000_000 {
			level = "critical"
		}
		out = append(out, OpenWrtAnomaly{
			Key:   OpenWrtAnomalyLowLinkRate,
			Label: "链路速率低",
			Level: level,
			Value: float64(*profile.LinkRate),
			Hint:  fmt.Sprintf("协商链路速率仅 %.1f Mbit/s（低于 54 Mbit/s），可能受干扰或远距离降速影响", float64(*profile.LinkRate)/1_000_000),
		})
	}
	if profile.Retries != nil && *profile.Retries >= 10_000 {
		level := "warning"
		if *profile.Retries >= 250_000 {
			level = "critical"
		}
		out = append(out, OpenWrtAnomaly{
			Key:   OpenWrtAnomalyHighRetries,
			Label: "重传高",
			Level: level,
			Value: float64(*profile.Retries),
			Hint:  fmt.Sprintf("累计重传 %d 次，无线重传偏高，建议检查干扰、距离或加密兼容性", *profile.Retries),
		})
	}
	if profile.Signal != nil && *profile.Signal <= -70 {
		out = append(out, OpenWrtAnomaly{
			Key:   OpenWrtAnomalyWeakSignal,
			Label: "信号弱",
			Level: "warning",
			Value: float64(*profile.Signal),
			Hint:  fmt.Sprintf("信号强度 %d dBm（≤ -70 dBm），信号偏弱", *profile.Signal),
		})
	}
	return out
}

var (
	openWrtTabletRe    = regexp.MustCompile(`(?:^|[^a-z])pad(?:[^a-z]|$)|ipad|tablet`)
	openWrtSpeakerRe   = regexp.MustCompile(`soundbox|speaker|xiaoai|miai`)
	openWrtSmartHomeRe = regexp.MustCompile(`yeelink|midea|yunmi|miio|lamp|bulb|purifier|_ac_|smart.?plug|curtain|aqara|thermostat|humidifier|dehumidifier|tuya|sonoff|shelly|roborock|dreame|vacuum`)
	openWrtLaptopRe    = regexp.MustCompile(`laptop|notebook|macbook|thinkpad|matebook|chromebook`)
	openWrtPhoneRe     = regexp.MustCompile(`iphone|redmi|oppo|vivo|xiaomi|huawei|honor|samsung|galaxy|pixel|oneplus|realme|meizu`)
	openWrtNetworkRe   = regexp.MustCompile(`router|openwrt|switch|ubnt|unifi|mikrotik|tplink|tp-link|access.?point`)
)

func classifyOpenWrtCategory(name string) string {
	n := strings.ToLower(strings.TrimSpace(name))
	if n == "" {
		return OpenWrtCategoryUnknown
	}
	// 平板优先于手机品牌（如 OPPO-Pad），音箱优先于智能家居/手机关键字。
	switch {
	case openWrtTabletRe.MatchString(n):
		return OpenWrtCategoryTablet
	case openWrtSpeakerRe.MatchString(n):
		return OpenWrtCategorySpeaker
	case openWrtSmartHomeRe.MatchString(n):
		return OpenWrtCategorySmartHome
	case openWrtLaptopRe.MatchString(n):
		return OpenWrtCategoryLaptop
	case openWrtPhoneRe.MatchString(n):
		return OpenWrtCategoryPhone
	case openWrtNetworkRe.MatchString(n):
		return OpenWrtCategoryNetwork
	default:
		return OpenWrtCategoryUnknown
	}
}

func isOpenWrtBridgedClient(kind, port, radio, band string, signal *int32) bool {
	if kind != "wired" {
		return false
	}
	if strings.TrimSpace(radio) != "" || strings.TrimSpace(band) != "" || signal != nil {
		return false
	}
	trimmedPort := strings.TrimSpace(port)
	return trimmedPort == "" || strings.HasPrefix(trimmedPort, "br-")
}

// ClassifyOpenWrtDevice 返回设备类别与是否为桥接/AP 下不可区分的有线记录。
// 桥接判定与前端 isBridgeAmbiguousWired 一致：kind=="wired"、无 radio/band/signal，
// 且 port 为空或以 br- 开头。类别仅依据主机名，返回上述 OpenWrtCategory* 常量之一。
func ClassifyOpenWrtDevice(name, kind, port, radio, band string, signal *int32) (category string, bridged bool) {
	return classifyOpenWrtCategory(name), isOpenWrtBridgedClient(kind, port, radio, band, signal)
}

// loadOpenWrtDashboardGaps 汇总所选自然日窗口内的采集缺口（含首尾覆盖外区间），
// 裁剪到当日已知时间范围、合并重叠区间后按最新在前返回，供前端 collectionGaps 直接使用。
func loadOpenWrtDashboardGaps(serverID uint64, date time.Time) []OpenWrtGapView {
	out := make([]OpenWrtGapView, 0)
	if DB == nil {
		return out
	}
	start, end := model.OpenWrtDayBounds(date, Loc)
	from, to := start.Unix(), min(end.Unix(), time.Now().Unix())
	if to <= from {
		return out
	}
	var raw []model.OpenWrtGap
	if err := DB.Where("server_id = ? AND started_at < ? AND ended_at > ?", serverID, to, from).Find(&raw).Error; err != nil {
		return out
	}
	coverageFrom, coveredUntil := openWrtKnownUntil(serverID)
	windowed := openWrtWindowGaps(raw, coverageFrom, coveredUntil, from, to)

	type span struct{ start, end int64 }
	spans := make([]span, 0, len(windowed))
	for _, g := range windowed {
		s, e := max(g.StartedAt, from), min(g.EndedAt, to)
		if e > s {
			spans = append(spans, span{start: s, end: e})
		}
	}
	sort.Slice(spans, func(i, j int) bool { return spans[i].start < spans[j].start })
	merged := make([]span, 0, len(spans))
	for _, sp := range spans {
		if len(merged) > 0 && sp.start <= merged[len(merged)-1].end {
			if sp.end > merged[len(merged)-1].end {
				merged[len(merged)-1].end = sp.end
			}
			continue
		}
		merged = append(merged, sp)
	}
	for i := len(merged) - 1; i >= 0; i-- {
		out = append(out, OpenWrtGapView{
			StartedAt: merged[i].start,
			EndedAt:   merged[i].end,
			Duration:  merged[i].end - merged[i].start,
		})
	}
	return out
}
