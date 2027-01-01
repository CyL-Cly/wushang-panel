package model

import (
	"maps"
	"math"
	"strings"
	"time"
)

type AlertEvent struct {
	Common
	RuleID       uint64     `gorm:"index" json:"rule_id"`
	ServerID     uint64     `gorm:"index;index:idx_alert_events_open_server,priority:2" json:"server_id"`
	Name         string     `json:"name"`
	ServerName   string     `json:"server_name"`
	ResolvedAt   *time.Time `gorm:"index:idx_alert_events_open_server,priority:1,where:resolved_at IS NULL" json:"resolved_at"`
	Acknowledged bool       `json:"acknowledged"`
	MutedUntil   *time.Time `json:"muted_until"`
	Delivery     string     `json:"delivery"`
	Recovery     string     `json:"recovery"`
}

func (r *AlertRule) ValidVisual() bool {
	if (r.Match != "any" && r.Match != "all") || r.HoldSeconds > 604800 || len(r.Rules) == 0 || len(r.Rules) > 32 || strings.TrimSpace(r.Name) == "" || len(r.Name) > 320 {
		return false
	}
	for _, c := range r.Rules {
		if c == nil || c.Cover > 1 || c.Cover != r.Rules[0].Cover || !maps.Equal(c.Ignore, r.Rules[0].Ignore) ||
			(c.Cover == RuleCoverIgnoreAll && len(c.Ignore) == 0) {
			return false
		}
		for id, b := range c.Ignore {
			if id == 0 || !b {
				return false
			}
		}
		switch c.Type {
		case "online", "offline":
			continue
		case "process_exit":
			if strings.TrimSpace(c.Process) == "" || len(c.Process) > 256 {
				return false
			}
			continue
		case "cpu_temp", "gpu_temp", "disk_free", "gpu_memory", "day", "month", "latency", "loss":
		default:
			if !c.IsSupportedType() || c.IsTransferDurationRule() {
				return false
			}
		}
		if c.Operator != "gt" && c.Operator != "lt" || c.Threshold < 0 || math.IsNaN(c.Threshold) || math.IsInf(c.Threshold, 0) {
			return false
		}
	}
	return true
}
func (r *AlertRule) Includes(id uint64) bool {
	c := r.Rules[0]
	return (c.Cover == RuleCoverIgnoreAll) == c.Ignore[id]
}
