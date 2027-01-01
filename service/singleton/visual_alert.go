package singleton

import (
	"fmt"
	"log"
	"strings"
	"time"

	"github.com/CyL-Cly/wushang-panel/model"
	"gorm.io/gorm"
)

// Accessed only by the sentinel under AlertsLock. Only process names cross
// the task-manager boundary, and only for machines with a process rule.
type ProcessSnapshot struct {
	At    time.Time
	Names map[string]bool
}

var AlertProcesses func(uint64, bool) ProcessSnapshot

type pair struct{ rule, server uint64 }
type observation struct {
	since, last time.Time
	seen        map[string]bool
}

var observations = make(map[pair]*observation)
var subscribed = make(map[uint64]bool)

func compare(c *model.Rule, x float64) (bool, bool) {
	return c.Operator == "gt" && x > c.Threshold || c.Operator == "lt" && x < c.Threshold, true
}

func measure(c *model.Rule, s *model.Server, rt model.RuntimeSnapshot, now time.Time, processes ProcessSnapshot, o *observation) (bool, bool) {
	age := now.Sub(rt.LastActive)
	online := !rt.LastActive.IsZero() && age >= 0 && age <= model.AlertSampleMaxAge
	switch c.Type {
	case "offline":
		return !online, true
	case "online":
		return online, true
	}
	if !online || rt.State == nil {
		return false, false
	}
	st := rt.State
	switch c.Type {
	case "process_exit":
		if processes.Names == nil || now.Sub(processes.At) > model.AlertSampleMaxAge {
			return false, false
		}
		name := strings.ToLower(strings.TrimSpace(c.Process))
		if processes.Names[name] {
			o.seen[name] = true
			return false, true
		}
		return o.seen[name], o.seen[name]
	case "disk_free":
		if rt.Host == nil || rt.Host.DiskTotal == 0 {
			return false, false
		}
		return compare(c, float64(rt.Host.DiskTotal-min(rt.Host.DiskTotal, st.DiskUsed)))
	case "gpu_memory":
		var value float64
		ok := false
		for _, g := range st.GPUs {
			if g.MemoryTotal > 0 {
				ok = true
				value = max(value, 100*float64(g.MemoryUsed)/float64(g.MemoryTotal))
			}
		}
		if !ok {
			return false, false
		}
		return compare(c, value)
	case "cpu_temp", "gpu_temp":
		var value float64
		for _, t := range st.Temperatures {
			n := strings.ToLower(t.Name)
			gpu := strings.Contains(n, "gpu") || strings.Contains(n, "nvidia")
			cpu := strings.Contains(n, "cpu") || strings.Contains(n, "coretemp") || strings.Contains(n, "k10temp") || strings.Contains(n, "x86_pkg")
			if (c.Type == "gpu_temp" && gpu || c.Type == "cpu_temp" && cpu) && t.Temperature > value {
				value = t.Temperature
			}
		}
		if value == 0 {
			return false, false
		}
		return compare(c, value)
	case "day", "month", "latency", "loss":
		v := ServerOverview(s.ID, rt)
		switch c.Type {
		case "day":
			if v.Day != nil {
				return compare(c, float64(*v.Day))
			}
		case "month":
			if v.Month != nil {
				return compare(c, float64(*v.Month))
			}
		case "latency":
			if v.Latency != nil {
				return compare(c, *v.Latency)
			}
		case "loss":
			if v.Loss != nil {
				return compare(c, *v.Loss)
			}
		}
		return false, false
	case "load1", "load5", "load15":
		if rt.Host == nil || strings.EqualFold(rt.Host.Platform, "windows") {
			return false, false
		}
	}
	// Reuse the validated resource conversions without legacy min/max semantics.
	passed, known := c.EvaluateThreshold(s, rt)
	return !passed, known
}

// Unknown operands can neither trigger nor resolve unless another operand
// determines the result independently. A gap breaks the continuous window.
func (o *observation) evaluate(a *model.AlertRule, s *model.Server, rt model.RuntimeSnapshot, now time.Time, p ProcessSnapshot) (fire, clear bool) {
	if o.seen == nil {
		o.seen = map[string]bool{}
	}
	var yes, no int
	at := rt.LastActive
	for _, c := range a.Rules {
		hit, known := measure(c, s, rt, now, p, o)
		if !known {
			continue
		}
		if c.Type == "offline" || c.Type == "online" {
			at = now
		}
		if c.Type == "process_exit" && p.At.Before(at) {
			at = p.At
		}
		if hit {
			yes++
		} else {
			no++
		}
	}
	hit := yes == len(a.Rules) || a.Match == "any" && yes > 0
	clear = no == len(a.Rules) || a.Match == "all" && no > 0
	if !hit {
		o.since = time.Time{}
		return false, clear
	}
	if o.since.IsZero() || at.Before(o.last) || at.Sub(o.last) > model.AlertSampleMaxAge {
		o.since = at
	}
	o.last = at
	return at.Sub(o.since) >= time.Duration(a.HoldSeconds)*time.Second, false
}

func canMonitor(a *model.AlertRule, s *model.Server) bool {
	if s.GetUserID() == a.UserID {
		return true
	}
	UserLock.RLock()
	defer UserLock.RUnlock()
	u, ok := UserInfoMap[a.UserID]
	return ok && u.Role.IsAdmin()
}

func checkVisual(servers map[uint64]*model.Server) {
	var open []model.AlertEvent
	if err := DB.Where("resolved_at IS NULL").Find(&open).Error; err != nil {
		return
	}
	active := map[pair]model.AlertEvent{}
	for _, e := range open {
		active[pair{e.RuleID, e.ServerID}] = e
	}
	now := time.Now()
	current := map[pair]*observation{}
	watching := map[uint64]ProcessSnapshot{}
	for _, a := range Alerts {
		if a == nil {
			continue
		}
		if a.Match == "" {
			// Existing rules keep their own timing and retry strategy. Reattach open
			// incidents after restart so the next normal report can close them.
			if a.Enabled() && a.IsSafeToEvaluate() {
				for id, s := range servers {
					k := pair{a.ID, id}
					if _, exists := active[k]; exists && canMonitor(a, s) {
						delete(active, k)
						if prev := alertsPrevState[a.ID]; prev != nil {
							prev[id] = _RuleCheckFail
						}
					}
				}
			}
			continue
		}
		if !a.ValidVisual() {
			continue
		}
		var created []model.AlertEvent
		for id, s := range servers {
			key := pair{a.ID, id}
			e, exists := active[key]
			if !a.Includes(id) || !canMonitor(a, s) || (!a.Enabled() && !exists) {
				continue
			}
			delete(active, key)
			o := observations[key]
			if o == nil {
				o = &observation{}
			}
			current[key] = o
			if _, ok := watching[id]; !ok && AlertProcesses != nil {
				for _, c := range a.Rules {
					if c.Type == "process_exit" {
						watching[id] = AlertProcesses(id, true)
						break
					}
				}
			}
			if exists {
				for _, c := range a.Rules {
					if c.Type == "process_exit" {
						if o.seen == nil {
							o.seen = map[string]bool{}
						}
						o.seen[strings.ToLower(strings.TrimSpace(c.Process))] = true
					}
				}
			}
			fire, clear := o.evaluate(a, s, s.RuntimeSnapshot(), now, watching[id])
			if exists && clear {
				status := "off"
				if a.NotifyRecovery {
					status = "pending"
					if e.MutedUntil != nil && now.Before(*e.MutedUntil) {
						status = "muted"
					}
				}
				if DB.Model(&e).Updates(map[string]any{"resolved_at": now, "recovery": status}).Error == nil {
					overviewRevision.Add(1)
					if status == "pending" {
						deliverEvent(e, a.NotificationGroupID, s, true)
					}
					delete(pendingEvents, e.ID)
				}
			} else if !exists && fire && a.Enabled() {
				created = append(created, model.AlertEvent{Common: model.Common{UserID: a.UserID}, RuleID: a.ID, ServerID: id, ServerName: s.Name, Name: a.Name, Delivery: "pending"})
			}
		}
		if len(created) == 0 {
			continue
		}
		err := DB.Transaction(func(tx *gorm.DB) error {
			if a.DisableAfterTrigger {
				result := tx.Model(&model.AlertRule{}).Where("id=? AND enable=? AND updated_at=?", a.ID, true, a.UpdatedAt).UpdateColumn("enable", false)
				if result.Error != nil {
					return result.Error
				}
				if result.RowsAffected != 1 {
					return gorm.ErrRecordNotFound
				}
			}
			return tx.Create(&created).Error
		})
		if err != nil {
			log.Printf("alert %d: %v", a.ID, err)
			continue
		}
		overviewRevision.Add(1)
		if a.DisableAfterTrigger {
			off := false
			a.Enable = &off
		}
		for _, e := range created {
			deliverEvent(e, a.NotificationGroupID, servers[e.ServerID], false)
		}
	}
	for _, e := range active {
		delete(pendingEvents, e.ID)
		if DB.Model(&e).Updates(map[string]any{"resolved_at": now, "recovery": "closed"}).Error == nil {
			overviewRevision.Add(1)
		}
	}
	for id := range subscribed {
		if _, ok := watching[id]; !ok && AlertProcesses != nil {
			AlertProcesses(id, false)
			delete(subscribed, id)
		}
	}
	for id := range watching {
		subscribed[id] = true
	}
	observations = current
}

var pendingEvents = map[uint64]<-chan struct{}{}

func deliverEvent(e model.AlertEvent, group uint64, s *model.Server, recovery bool) {
	phase, column := "告警", "delivery"
	var wait <-chan struct{}
	done := make(chan struct{})
	if recovery {
		phase, column = "恢复正常", "recovery"
		wait = pendingEvents[e.ID]
		delete(pendingEvents, e.ID)
	} else {
		pendingEvents[e.ID] = done
	}
	s = s.RuntimeCopy(s.RuntimeSnapshot())
	db, notifier := DB, NotificationShared
	go func() {
		defer close(done)
		if wait != nil {
			<-wait
		}
		status := "failed"
		if notifier.SendNotification(group, fmt.Sprintf("[%s] %s · %s", phase, e.ServerName, e.Name), "", s) {
			status = "sent"
		}
		if err := db.Model(&model.AlertEvent{}).Where("id=?", e.ID).UpdateColumn(column, status).Error; err != nil {
			log.Printf("alert event %d status: %v", e.ID, err)
		}
	}()
}
