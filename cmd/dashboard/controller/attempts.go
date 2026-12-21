package controller

import (
	"sync"
	"time"
)

// Reserve attempts before expensive work, including concurrent requests.
// A bounded rolling window also limits memory used by arbitrary user names.
type attemptWindow struct {
	mu     sync.Mutex
	limit  int
	window time.Duration
	events map[string][]time.Time
	sweep  time.Time
}

func (w *attemptWindow) take(key string, now time.Time) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.events == nil {
		w.events = make(map[string][]time.Time)
	}
	cutoff := now.Add(-w.window)
	if !now.Before(w.sweep) {
		for k, v := range w.events {
			if !v[len(v)-1].After(cutoff) {
				delete(w.events, k)
			}
		}
		w.sweep = now.Add(time.Minute)
	}
	times := w.events[key]
	if len(times) == 0 && len(w.events) >= 10000 {
		return false
	}
	for len(times) > 0 && !times[0].After(cutoff) {
		times = times[1:]
	}
	if len(times) >= w.limit {
		return false
	}
	w.events[key] = append(times, now)
	return true
}

func (w *attemptWindow) reset(key string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	delete(w.events, key)
}

var (
	loginBudget     = attemptWindow{limit: 120, window: time.Minute}
	accountAttempts = attemptWindow{limit: 8, window: 5 * time.Minute}
	pairAttempts    = attemptWindow{limit: 15, window: time.Minute}
)
