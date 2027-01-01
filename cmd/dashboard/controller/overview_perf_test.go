package controller

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func setupOverviewPerf(tb testing.TB) {
	tb.Helper()
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(tb, err)
	sqlDB, err := db.DB()
	require.NoError(tb, err)
	sqlDB.SetMaxOpenConns(1)
	prevDB, prevServers := singleton.DB, singleton.ServerShared
	singleton.DB, singleton.ServerShared = db, singleton.NewEmptyServerClassForTest()
	clearOverviewResponseCache()
	tb.Cleanup(func() {
		clearOverviewResponseCache()
		singleton.DB, singleton.ServerShared = prevDB, prevServers
		require.NoError(tb, sqlDB.Close())
	})
	require.NoError(tb, db.AutoMigrate(&model.AlertEvent{}, &model.Transfer{}, &model.Service{}))
	for id := uint64(1); id <= 10; id++ {
		singleton.ServerShared.InsertForTest(&model.Server{
			Common:                 model.Common{ID: id, UserID: id},
			State:                  &model.HostState{NetInTransfer: 17, NetOutTransfer: 5},
			Host:                   &model.Host{CPU: []string{"cpu"}},
			PrevTransferInSnapshot: 10,
			HideForGuest:           id > 5,
		})
	}
	services := make([]model.Service, 50)
	for i := range services {
		services[i].Type = model.TaskTypeICMPPing
	}
	require.NoError(tb, db.Create(&services).Error)
	events := make([]model.AlertEvent, 200)
	transfers := make([]model.Transfer, 200)
	now := time.Now()
	for i := range events {
		id := uint64(i%10 + 1)
		events[i].ServerID = id
		if i < 150 {
			events[i].ResolvedAt = &now
		}
		transfers[i] = model.Transfer{ServerID: id, In: id, Out: 2}
	}
	require.NoError(tb, db.CreateInBatches(events, 50).Error)
	require.NoError(tb, db.CreateInBatches(transfers, 50).Error)
	singleton.InvalidateOverviewTraffic()
	tb.Cleanup(singleton.InvalidateOverviewTraffic)
}

func TestOverviewPerfLatency(t *testing.T) {
	setupOverviewPerf(t)
	const builds = 100
	var data map[uint64]singleton.Overview
	start := time.Now()
	for range builds {
		singleton.InvalidateOverviewTraffic()
		var err error
		data, err = buildOverview(1, true)
		if err != nil {
			t.Fatal(err)
		}
	}
	cold := time.Since(start) / builds
	require.Len(t, data, 10)
	for id, v := range data {
		require.Equal(t, 5, v.Alerts)
		require.NotNil(t, v.Month)
		require.Equal(t, 20*(id+2)+12, *v.Month)
	}
	first, err := loadOverviewCacheEntry(1, true)
	require.NoError(t, err)
	const n = 100000
	hits := overviewCacheStats.hits.Load()
	start = time.Now()
	for range n {
		entry, err := loadOverviewCacheEntry(1, true)
		if err != nil || entry.etag != first.etag {
			t.Fatalf("unexpected cache result: %v", err)
		}
	}
	warm := time.Since(start) / n
	require.Equal(t, uint64(n), overviewCacheStats.hits.Load()-hits)
	t.Logf("cold build %s, mean warm hit %s", cold, warm)
	require.Less(t, warm, 20*time.Microsecond)
}

func TestOverviewPerfScopesAndInvalidation(t *testing.T) {
	setupOverviewPerf(t)
	load := func(uid uint64, admin bool) overviewCacheEntry {
		t.Helper()
		entry, err := loadOverviewCacheEntry(uid, admin)
		require.NoError(t, err)
		return entry
	}
	misses, builds := overviewCacheStats.misses.Load(), overviewCacheStats.builds.Load()
	admin, owner := load(6, true), load(6, false)
	guest, member := load(0, false), load(1, false)
	require.Equal(t, uint64(4), overviewCacheStats.misses.Load()-misses)
	require.Equal(t, uint64(4), overviewCacheStats.builds.Load()-builds)
	all, _ := decodeOverviewKeys(t, admin.body)
	owned, _ := decodeOverviewKeys(t, owner.body)
	public, _ := decodeOverviewKeys(t, guest.body)
	require.Len(t, all, 10)
	require.Len(t, owned, 6)
	require.Contains(t, owned, uint64(6))
	require.Len(t, public, 5)
	require.NotEqual(t, admin.body, owner.body)
	require.NotEqual(t, admin.etag, owner.etag)
	// Equal representations still have independent bytes and validators.
	require.Equal(t, guest.body, member.body)
	require.NotSame(t, &guest.body[0], &member.body[0])
	require.NotEqual(t, guest.etag, member.etag)
	require.Same(t, &admin.body[0], &load(6, true).body[0])

	singleton.ServerShared.Update(&model.Server{Common: model.Common{ID: 1, UserID: 1}, HideForGuest: true}, "")
	after, _ := decodeOverviewKeys(t, load(0, false).body)
	require.NotContains(t, after, uint64(1))
	stillOwned, _ := decodeOverviewKeys(t, load(1, false).body)
	require.Contains(t, stillOwned, uint64(1))
	require.NoError(t, singleton.PersistTransfer(model.Transfer{ServerID: 2, In: 100}))
	fresh, _ := decodeOverviewKeys(t, load(0, false).body)
	require.Equal(t, *after[2].Month+100, *fresh[2].Month)

	// The role bit must still separate validators when the same user can
	// already see every server without administrator privileges.
	singleton.ServerShared.Delete([]uint64{1, 6, 7, 8, 9, 10})
	admin, owner = load(6, true), load(6, false)
	require.Equal(t, admin.body, owner.body)
	require.NotSame(t, &admin.body[0], &owner.body[0])
	require.NotEqual(t, admin.etag, owner.etag)
}

func TestOverviewPerfQueryPlanAndCount(t *testing.T) {
	setupOverviewPerf(t)
	// An upgraded SQLite file can still have the original single-column index.
	require.NoError(t, singleton.DB.Exec("CREATE INDEX idx_alert_events_open ON alert_events(resolved_at) WHERE resolved_at IS NULL").Error)
	var plan []struct{ Detail string }
	require.NoError(t, singleton.DB.Raw("EXPLAIN QUERY PLAN "+overviewAlertCounts).Scan(&plan).Error)
	require.Len(t, plan, 1, "no temporary grouping table")
	require.Contains(t, plan[0].Detail, "COVERING INDEX idx_alert_events_open_server")
	var queries atomic.Int32
	require.NoError(t, singleton.DB.Callback().Row().Before("gorm:row").Register("overview:count", func(*gorm.DB) {
		queries.Add(1)
	}))
	check := func(want int32) {
		t.Helper()
		_, err := loadOverviewCacheEntry(1, true)
		require.NoError(t, err)
		require.Equal(t, want, queries.Load())
	}
	check(2)
	check(2)
	expireOverviewCacheNow()
	check(3)
}

func TestOverviewPerfRetryAfterError(t *testing.T) {
	setupOverviewPerf(t)
	singleton.DB = singleton.DB.Session(&gorm.Session{Logger: logger.Discard})
	failure := errors.New("aggregation unavailable")
	var attempts atomic.Int32
	require.NoError(t, singleton.DB.Callback().Row().Before("gorm:row").Register("overview:retry", func(tx *gorm.DB) {
		if tx.Statement.SQL.String() == overviewAlertCounts && attempts.Add(1) == 1 {
			tx.AddError(failure)
		}
	}))
	_, err := loadOverviewCacheEntry(1, true)
	require.ErrorIs(t, err, failure)
	entry, err := loadOverviewCacheEntry(1, true)
	require.NoError(t, err)
	require.NotEmpty(t, entry.body)
	require.Equal(t, int32(2), attempts.Load())
}

func TestOverviewPerfConcurrentMiss(t *testing.T) {
	setupOverviewPerf(t)
	started, release := make(chan struct{}), make(chan struct{})
	var blocked atomic.Bool
	require.NoError(t, singleton.DB.Callback().Row().Before("gorm:row").Register("overview:block", func(tx *gorm.DB) {
		if tx.Statement.SQL.String() == overviewAlertCounts && blocked.CompareAndSwap(false, true) {
			close(started)
			<-release
		}
	}))
	var wg sync.WaitGroup
	unblock := sync.OnceFunc(func() { close(release) })
	defer func() { unblock(); wg.Wait() }()
	load := func(uid uint64) <-chan error {
		done := make(chan error, 1)
		wg.Go(func() {
			_, err := loadOverviewCacheEntry(uid, false)
			done <- err
		})
		return done
	}
	await := func(done <-chan error) {
		t.Helper()
		select {
		case err := <-done:
			require.NoError(t, err)
		case <-time.After(3 * time.Second):
			t.Fatal("unrelated scope waited for the blocked query")
		}
	}
	misses, builds := overviewCacheStats.misses.Load(), overviewCacheStats.builds.Load()
	first := load(6)
	select {
	case <-started:
	case <-time.After(3 * time.Second):
		t.Fatal("missing alert aggregation")
	}
	waiter := load(6)
	await(load(7))
	await(load(7))
	require.Equal(t, uint64(2), overviewCacheStats.builds.Load()-builds)
	require.Eventually(t, func() bool {
		return overviewCacheStats.misses.Load()-misses == 3
	}, time.Second, time.Millisecond)
	// A clear while a build is in flight must detach that generation.
	clearOverviewResponseCache()
	await(load(6))
	current, err := loadOverviewCacheEntry(6, false)
	require.NoError(t, err)
	unblock()
	await(first)
	await(waiter)
	after, err := loadOverviewCacheEntry(6, false)
	require.NoError(t, err)
	require.Same(t, &current.body[0], &after.body[0])
	require.Equal(t, uint64(3), overviewCacheStats.builds.Load()-builds)
}

func TestOverviewPerfMyWebTransport(t *testing.T) {
	client := newMyWebHTTPClient()
	require.Equal(t, 6*time.Second, client.Timeout)
	require.ErrorIs(t, client.CheckRedirect(nil, nil), http.ErrUseLastResponse)
	transport, ok := client.Transport.(*http.Transport)
	require.True(t, ok)
	require.False(t, transport.DisableKeepAlives)
	require.NotNil(t, transport.DialContext)
	require.Greater(t, transport.MaxIdleConnsPerHost, 1)
	require.GreaterOrEqual(t, transport.MaxIdleConns, transport.MaxIdleConnsPerHost)
	require.Equal(t, 3*time.Second, transport.TLSHandshakeTimeout)
	require.Equal(t, 90*time.Second, transport.IdleConnTimeout)

	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodGet, "/api/sso/callback", nil)
	(&myWeb{}).callback(c)
	require.Equal(t, http.StatusBadRequest, w.Code)
	require.True(t, c.IsAborted())
	require.Contains(t, w.Body.String(), "返回登录页重试")
}

func BenchmarkOverviewPerf(b *testing.B) {
	setupOverviewPerf(b)
	b.Run("Cold", func(b *testing.B) {
		b.ReportAllocs()
		for b.Loop() {
			singleton.InvalidateOverviewTraffic()
			if _, err := buildOverview(1, true); err != nil {
				b.Fatal(err)
			}
		}
	})
	b.Run("Build", func(b *testing.B) {
		b.ReportAllocs()
		for b.Loop() {
			if _, err := buildOverview(1, true); err != nil {
				b.Fatal(err)
			}
		}
	})
	b.Run("Warm", func(b *testing.B) {
		_, err := loadOverviewCacheEntry(1, true)
		require.NoError(b, err)
		b.ReportAllocs()
		for b.Loop() {
			if _, err := loadOverviewCacheEntry(1, true); err != nil {
				b.Fatal(err)
			}
		}
	})
}
