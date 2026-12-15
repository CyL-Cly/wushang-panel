package singleton

import (
	"sync"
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

var probes = struct {
	sync.Mutex
	rows map[uint64][]probeSample
}{rows: make(map[uint64][]probeSample)}

func recordProbe(id uint64, ms float64, ok bool) {
	probes.Lock()
	defer probes.Unlock()
	a := append(probes.rows[id], probeSample{time.Now(), ms, ok})
	probes.rows[id] = a[max(0, len(a)-20):]
}
func addProbe(id uint64, v *Overview) {
	probes.Lock()
	defer probes.Unlock()
	var total, success, sum float64
	for _, p := range probes.rows[id] {
		if time.Since(p.at) > 5*time.Minute {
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
	sync.Mutex
	at, day time.Time
	rows    map[uint64]trafficRow
}

// The persisted hourly buckets exclude the delta since the last snapshot.
func trafficTotals(now time.Time) map[uint64]trafficRow {
	trafficCache.Lock()
	defer trafficCache.Unlock()
	day := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	if day.Equal(trafficCache.day) && now.Sub(trafficCache.at) < 10*time.Second {
		return trafficCache.rows
	}
	month := day.AddDate(0, 0, 1-day.Day())
	var rows []trafficRow
	if DB.Model(&model.Transfer{}).Select("server_id, SUM(CASE WHEN created_at >= ? THEN (\"in\" + \"out\") ELSE 0 END) AS day, SUM(\"in\" + \"out\") AS month", day).Where("created_at >= ?", month).Group("server_id").Scan(&rows).Error != nil {
		return nil
	}
	data := make(map[uint64]trafficRow)
	for _, row := range rows {
		data[row.ServerID] = row
	}
	trafficCache.rows, trafficCache.day, trafficCache.at = data, day, now
	return data
}

func ServerOverview(id uint64, rt model.RuntimeSnapshot) Overview {
	var v Overview
	addProbe(id, &v)
	if rows := trafficTotals(time.Now()); rows != nil {
		t := rows[id]
		if rt.State != nil {
			delta := utils.SubUintChecked(rt.State.NetInTransfer, rt.PrevTransferInSnapshot) + utils.SubUintChecked(rt.State.NetOutTransfer, rt.PrevTransferOutSnapshot)
			t.Day += delta
			t.Month += delta
		}
		v.Day, v.Month = &t.Day, &t.Month
	}
	return v
}
