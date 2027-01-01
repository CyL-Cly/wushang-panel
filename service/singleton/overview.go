package singleton

import (
	"sync"
	"sync/atomic"
	"time"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/pkg/utils"
)

type Overview struct {
	Day     *uint64  `json:"day"`
	Month   *uint64  `json:"month"`
	Latency *float64 `json:"latency"`
	Loss    *float64 `json:"loss"`
	Alerts  int      `json:"alerts"`
}
type probeSample struct {
	at time.Time
	ms float64
	ok bool
}

// Inventory, incident and transfer writes invalidate every viewer's response.
// Live samples still use the short response TTL to absorb polling bursts.
var overviewRevision atomic.Uint64

func OverviewRevision() uint64 { return overviewRevision.Load() }

var probes = struct {
	sync.RWMutex
	rows map[uint64][]probeSample
}{rows: make(map[uint64][]probeSample)}

func recordProbe(id uint64, ms float64, ok bool) {
	probes.Lock()
	defer probes.Unlock()
	a := append(probes.rows[id], probeSample{time.Now(), ms, ok})
	probes.rows[id] = a[max(0, len(a)-20):]
}
func addProbe(id uint64, now time.Time, v *Overview) {
	probes.RLock()
	defer probes.RUnlock()
	var total, success, sum float64
	for _, p := range probes.rows[id] {
		if now.Sub(p.at) > 5*time.Minute {
			continue
		}
		total++
		if p.ok {
			success++
			sum += p.ms
		}
	}
	if total > 0 {
		loss := 100 * (total - success) / total
		v.Loss = &loss
	}
	if success > 0 {
		latency := sum / success
		v.Latency = &latency
	}
}

type trafficRow struct{ ServerID, Day, Month uint64 }

var trafficCache struct {
	sync.RWMutex
	at, day time.Time
	rows    map[uint64]trafficRow
}

// InvalidateOverviewTraffic drops both layers after the transfer baseline moves.
func InvalidateOverviewTraffic() {
	trafficCache.Lock()
	trafficCache.at = time.Time{}
	trafficCache.Unlock()
	overviewRevision.Add(1)
}

// The persisted hourly buckets exclude the delta since the last snapshot.
func trafficTotals(now time.Time) map[uint64]trafficRow {
	day := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	trafficCache.RLock()
	if day.Equal(trafficCache.day) && now.Sub(trafficCache.at) < 10*time.Second {
		data := trafficCache.rows
		trafficCache.RUnlock()
		return data
	}
	trafficCache.RUnlock()
	trafficCache.Lock()
	defer trafficCache.Unlock()
	if day.Equal(trafficCache.day) && now.Sub(trafficCache.at) < 10*time.Second {
		return trafficCache.rows
	}
	month := day.AddDate(0, 0, 1-day.Day())
	rows, err := DB.Model(&model.Transfer{}).
		Select(`server_id, SUM(CASE WHEN created_at >= ? THEN ("in" + "out") ELSE 0 END), SUM("in" + "out")`, day).
		Where("created_at >= ?", month).Group("server_id").Rows()
	if err != nil {
		return nil
	}
	defer rows.Close()
	data := make(map[uint64]trafficRow, len(trafficCache.rows))
	var row trafficRow
	for rows.Next() {
		if err := rows.Scan(&row.ServerID, &row.Day, &row.Month); err != nil {
			return nil
		}
		data[row.ServerID] = row
	}
	if rows.Err() != nil {
		return nil
	}
	trafficCache.rows, trafficCache.day, trafficCache.at = data, day, now
	return data
}

// OverviewSnapshot holds immutable persisted totals and one sample cutoff for
// the whole response. No traffic lock is held while reading server runtimes.
type OverviewSnapshot struct {
	now  time.Time
	rows map[uint64]trafficRow
}

func NewOverviewSnapshot() OverviewSnapshot {
	now := time.Now()
	return OverviewSnapshot{now: now, rows: trafficTotals(now)}
}

func (snap OverviewSnapshot) ForServer(s *model.Server) Overview {
	in, out, prevIn, prevOut := s.TransferSnapshotDelta()
	return snap.overview(s.ID, in, out, prevIn, prevOut)
}

func ServerOverview(id uint64, rt model.RuntimeSnapshot) Overview {
	var in, out uint64
	if rt.State != nil {
		in, out = rt.State.NetInTransfer, rt.State.NetOutTransfer
	}
	return NewOverviewSnapshot().overview(id, in, out, rt.PrevTransferInSnapshot, rt.PrevTransferOutSnapshot)
}

func (snap OverviewSnapshot) overview(id, in, out, prevIn, prevOut uint64) Overview {
	var v Overview
	addProbe(id, snap.now, &v)
	if snap.rows != nil {
		t := snap.rows[id]
		delta := utils.SubUintChecked(in, prevIn) + utils.SubUintChecked(out, prevOut)
		t.Day += delta
		t.Month += delta
		v.Day, v.Month = &t.Day, &t.Month
	}
	return v
}
