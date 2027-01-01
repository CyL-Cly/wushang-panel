package model

import (
	"sort"
	"time"
)

// OpenWrt 节点的网络仪表盘数据（openwrt-dashboard-v1）。
// 设备以规范化后的 MAC 为唯一身份：同一设备在不同频段、端口与 IP 之间漫游
// 时只有一条档案和一条连续历史。时间统一使用 Unix 秒。

// OpenWrtClientProfile 设备档案，长期保留。即使设备当天没有上线，也能查询
// 保留期内的历史在线时钟。
type OpenWrtClientProfile struct {
	ID        uint64    `gorm:"primaryKey" json:"id,omitempty"`
	CreatedAt time.Time `gorm:"<-:create" json:"created_at,omitempty"`
	UpdatedAt time.Time `gorm:"autoUpdateTime" json:"updated_at,omitempty"`
	ServerID  uint64    `gorm:"index:idx_openwrt_profile,unique,priority:1" json:"server_id"`
	Mac       string    `gorm:"index:idx_openwrt_profile,unique,priority:2;size:32" json:"mac"`
	Name      string    `json:"name"`
	IP        string    `json:"ip"`
	IPv6      string    `json:"ipv6"`
	Kind      string    `json:"kind"`
	Radio     string    `json:"radio"`
	Band      string    `json:"band"`
	SSID      string    `json:"ssid"`
	Port      string    `json:"port"`
	// Connection 是展示用连接方式，例如 "Home · 5g" 或 "有线 · lan1"。
	Connection string `json:"connection"`
	Signal     *int32  `json:"signal,omitempty"`
	Noise      *int32  `json:"noise,omitempty"`
	LinkRate   *uint64 `json:"link_rate,omitempty"`
	RxRate     *uint64 `json:"rx_rate,omitempty"`
	TxRate     *uint64 `json:"tx_rate,omitempty"`
	RxTotal    *uint64 `json:"rx_total,omitempty"`
	TxTotal    *uint64 `json:"tx_total,omitempty"`
	Retries    *uint32 `json:"retries,omitempty"`
	Quality    *uint32 `json:"quality,omitempty"`
	Online     bool    `json:"online"`
	// OnlineSince 为 0 表示当前不在线。
	OnlineSince int64 `json:"online_since"`
	LastSeen    int64 `json:"last_seen"`
	FirstSeen   int64 `json:"first_seen"`
}

// OpenWrtSession 一段连续在线时间。EndedAt 为 0 且 Ongoing 为 true 表示仍在进行。
type OpenWrtSession struct {
	ID        uint64    `gorm:"primaryKey" json:"id,omitempty"`
	CreatedAt time.Time `gorm:"<-:create" json:"created_at,omitempty"`
	ServerID  uint64    `gorm:"index:idx_openwrt_session_open,priority:1;index:idx_openwrt_session_span,priority:1;index:idx_openwrt_ongoing,priority:1,where:ongoing = 1" json:"server_id"`
	Mac       string    `gorm:"index:idx_openwrt_session_open,priority:2;index:idx_openwrt_session_span,priority:2;index:idx_openwrt_ongoing,priority:2;size:32" json:"mac"`
	StartedAt int64     `gorm:"index:idx_openwrt_session_span,priority:3" json:"started_at"`
	EndedAt   int64     `json:"ended_at"`
	Ongoing   bool      `gorm:"index:idx_openwrt_session_open,priority:3" json:"ongoing"`
	// Boot 与 Seq 记录产生该会话的事件来源，用于重复补传去重。
	Boot string `gorm:"size:64" json:"boot,omitempty"`
	Seq  uint64 `json:"seq,omitempty"`
}

// OpenWrtGap 采集缺失记录：这段时间 agent 没有采集，或补传队列已无法覆盖，
// 面板只能如实显示"未知"，不得推断为离线。
type OpenWrtGap struct {
	ID        uint64    `gorm:"primaryKey" json:"id,omitempty"`
	CreatedAt time.Time `gorm:"<-:create" json:"created_at,omitempty"`
	ServerID  uint64    `gorm:"index:idx_openwrt_gap_span,priority:1" json:"server_id"`
	StartedAt int64     `gorm:"index:idx_openwrt_gap_span,priority:2" json:"started_at"`
	EndedAt   int64     `json:"ended_at"`
}

// OpenWrtState 单台节点的采集游标与覆盖范围。Seq 是已处理到的最大事件序号，
// 重复补传的事件据此去重；CoverageFrom/CoveredUntil 描述已知覆盖区间。
type OpenWrtState struct {
	ID           uint64    `gorm:"primaryKey" json:"id,omitempty"`
	UpdatedAt    time.Time `gorm:"autoUpdateTime" json:"updated_at,omitempty"`
	ServerID     uint64    `gorm:"uniqueIndex" json:"server_id"`
	Boot         string    `gorm:"size:64" json:"boot"`
	Seq          uint64    `json:"seq"`
	CoverageFrom int64     `json:"coverage_from"`
	CoveredUntil int64     `json:"covered_until"`
}

// OpenWrtSegment 是时间轴上的一段：online、offline 或 unknown。
type OpenWrtSegment struct {
	Start int64  `json:"start"`
	End   int64  `json:"end"`
	Kind  string `json:"kind"`
}

// OpenWrtDaySummary 单个自然日的在线与未知时长。
type OpenWrtDaySummary struct {
	Date           string `json:"date"`
	DayStart       int64  `json:"day_start"`
	DayEnd         int64  `json:"day_end"`
	OnlineSeconds  uint64 `json:"online_seconds"`
	UnknownSeconds uint64 `json:"unknown_seconds"`
	OfflineSeconds uint64 `json:"offline_seconds"`
	OnlineRate     float64 `json:"online_rate"`
}

const (
	OpenWrtSegmentOnline  = "online"
	OpenWrtSegmentOffline = "offline"
	OpenWrtSegmentUnknown = "unknown"
)

type openWrtInterval struct {
	start, end int64
	kind       string
}

func clipOpenWrtInterval(start, end, from, to int64, kind string) (openWrtInterval, bool) {
	if start < from {
		start = from
	}
	if end <= 0 || end > to {
		end = to
	}
	if start >= end {
		return openWrtInterval{}, false
	}
	return openWrtInterval{start: start, end: end, kind: kind}, true
}

func mergeOpenWrtIntervals(in []openWrtInterval) []openWrtInterval {
	if len(in) == 0 {
		return nil
	}
	sort.Slice(in, func(i, j int) bool { return in[i].start < in[j].start })
	out := []openWrtInterval{in[0]}
	for _, item := range in[1:] {
		last := &out[len(out)-1]
		if item.start <= last.end {
			if item.end > last.end {
				last.end = item.end
			}
			continue
		}
		out = append(out, item)
	}
	return out
}

// subtractOpenWrtIntervals 从 from 中去掉 cut 的覆盖部分。
func subtractOpenWrtIntervals(from, cut []openWrtInterval) []openWrtInterval {
	out := make([]openWrtInterval, 0, len(from))
	for _, item := range from {
		segments := []openWrtInterval{item}
		for _, c := range cut {
			next := make([]openWrtInterval, 0, len(segments)+1)
			for _, s := range segments {
				if c.end <= s.start || c.start >= s.end {
					next = append(next, s)
					continue
				}
				if c.start > s.start {
					next = append(next, openWrtInterval{start: s.start, end: c.start, kind: s.kind})
				}
				if c.end < s.end {
					next = append(next, openWrtInterval{start: c.end, end: s.end, kind: s.kind})
				}
			}
			segments = next
		}
		out = append(out, segments...)
	}
	return out
}

// BuildOpenWrtTimeline 把会话与缺失记录裁剪到 [from, to) 并铺满整个窗口。
// 跨午夜的会话在日界处自然拆分，因此每个自然日都能得到完整的一圈刻度；
// 缺失记录优先于会话，重叠部分按未知处理。
func BuildOpenWrtTimeline(sessions []OpenWrtSession, gaps []OpenWrtGap, from, to int64) []OpenWrtSegment {
	if to <= from {
		return nil
	}
	var online, unknown []openWrtInterval
	for _, s := range sessions {
		if interval, ok := clipOpenWrtInterval(s.StartedAt, s.EndedAt, from, to, OpenWrtSegmentOnline); ok {
			online = append(online, interval)
		}
	}
	for _, g := range gaps {
		if interval, ok := clipOpenWrtInterval(g.StartedAt, g.EndedAt, from, to, OpenWrtSegmentUnknown); ok {
			unknown = append(unknown, interval)
		}
	}
	unknown = mergeOpenWrtIntervals(unknown)
	online = subtractOpenWrtIntervals(mergeOpenWrtIntervals(online), unknown)
	known := append(online, unknown...)
	sort.Slice(known, func(i, j int) bool { return known[i].start < known[j].start })

	segments := make([]OpenWrtSegment, 0, len(known)*2+1)
	cursor := from
	for _, item := range known {
		if item.start > cursor {
			segments = append(segments, OpenWrtSegment{Start: cursor, End: item.start, Kind: OpenWrtSegmentOffline})
		}
		if item.end > cursor {
			segments = append(segments, OpenWrtSegment{Start: item.start, End: item.end, Kind: item.kind})
			cursor = item.end
		}
	}
	if cursor < to {
		segments = append(segments, OpenWrtSegment{Start: cursor, End: to, Kind: OpenWrtSegmentOffline})
	}
	return segments
}

// SummarizeOpenWrtDay 统计一个自然日的在线、未知与离线秒数。
func SummarizeOpenWrtDay(date string, dayStart, dayEnd int64, segments []OpenWrtSegment) OpenWrtDaySummary {
	summary := OpenWrtDaySummary{Date: date, DayStart: dayStart, DayEnd: dayEnd}
	for _, segment := range segments {
		if segment.End <= segment.Start {
			continue
		}
		seconds := uint64(segment.End - segment.Start)
		switch segment.Kind {
		case OpenWrtSegmentOnline:
			summary.OnlineSeconds += seconds
		case OpenWrtSegmentUnknown:
			summary.UnknownSeconds += seconds
		default:
			summary.OfflineSeconds += seconds
		}
	}
	if dayEnd > dayStart {
		summary.OnlineRate = float64(summary.OnlineSeconds) / float64(dayEnd-dayStart)
	}
	return summary
}

// OpenWrtDayBounds 返回面板时区下某个日期的自然日边界。
func OpenWrtDayBounds(date time.Time, loc *time.Location) (time.Time, time.Time) {
	if loc == nil {
		loc = time.UTC
	}
	local := date.In(loc)
	start := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, loc)
	return start, start.AddDate(0, 0, 1)
}
