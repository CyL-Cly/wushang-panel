package singleton

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log"
	"net/netip"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/CyL-Cly/wushang-panel/model"
	sqlite3 "github.com/mattn/go-sqlite3"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"gorm.io/gorm/logger"
)

func TestSSHAnalysisAndDelivery(t *testing.T) {
	defer setupTestDB(t)()
	old := Loc
	Loc = time.UTC
	defer func() { Loc = old }()
	require.NoError(t, DB.AutoMigrate(model.Server{}, model.SSHSetting{}, model.SSHLogin{}))
	require.NoError(t, DB.Create(&model.Server{Name: "test", UUID: "ssh-test"}).Error)
	now := time.Now().Unix()
	cfg := model.SSHSetting{ServerID: 1, Enabled: true, GroupID: 5, Locations: "杭州市\nSingapore", NotifySince: now - 5}
	require.NoError(t, DB.Create(&cfg).Error)
	for i, ip := range []string{"10.0.0.1", "223.5.5.5", "8.8.8.8", "2001:4860::1", "1.1.1.1", "8.8.4.4"} {
		at := now
		if i == 5 {
			at -= 60
		}
		require.NoError(t, DB.Create(&model.SSHLogin{ServerID: 1, At: at, IP: ip, User: "admin", Method: "password", Status: "pending"}).Error)
	}
	require.NoError(t, analyzeSSH(DB, func(ip netip.Addr) (string, bool) {
		require.False(t, ip.IsPrivate())
		switch ip.String() {
		case "223.5.5.5":
			return "中国 / 浙江省 / 杭州", true
		case "1.1.1.1":
			return "", true
		case "2001:4860::1":
			return "Singapore", true
		}
		return "United States / California", true
	}))
	var status []string
	require.NoError(t, DB.Model(&model.SSHLogin{}).Order("id").Pluck("status", &status).Error)
	require.Equal(t, []string{"local", "usual", "away", "usual", "unknown", "away"}, status)
	attempts := 0
	notify := func(group uint64, message, key string, server ...*model.Server) bool {
		attempts++
		require.EqualValues(t, 5, group)
		require.Contains(t, message, "8.8.8.8")
		require.Contains(t, message, "California")
		require.Contains(t, message, "admin")
		require.Contains(t, message, "test")
		return attempts > 1
	}
	require.NoError(t, deliverSSH(DB, notify))
	require.NoError(t, deliverSSH(DB, notify))
	require.Equal(t, 1, attempts)
	require.NoError(t, DB.Model(&model.SSHLogin{}).Where("delivery=?", "retry").Update("retry_at", 0).Error)
	require.NoError(t, deliverSSH(DB, notify))
	require.NoError(t, deliverSSH(DB, notify))
	require.Equal(t, 2, attempts)
	require.Equal(t, "away", sshStatus("山", "中国 / 山东省"))
	require.Equal(t, "unconfigured", sshStatus("", "中国 / 广东省"))
}

type sshLogSink struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (s *sshLogSink) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.buf.Write(p)
}

func (s *sshLogSink) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.buf.String()
}

func (s *sshLogSink) Reset() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.buf.Reset()
}

func setupSSHFileDB(t *testing.T) *gorm.DB {
	t.Helper()
	prevDB := DB
	db, err := gorm.Open(openSQLiteDialector(filepath.Join(t.TempDir(), "ssh.sqlite")), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Silent),
	})
	require.NoError(t, err)
	DB = db
	sqlDB, err := db.DB()
	require.NoError(t, err)
	t.Cleanup(func() {
		DB = prevDB
		_ = sqlDB.Close()
	})
	require.NoError(t, db.AutoMigrate(model.Server{}, model.SSHSetting{}, model.SSHLogin{}))
	require.NoError(t, ensureSSHIndexes(db))
	return db
}

type sshSQLCounter struct {
	mu      sync.Mutex
	selects int
	updates int
}

func (c *sshSQLCounter) LogMode(logger.LogLevel) logger.Interface      { return c }
func (c *sshSQLCounter) Info(context.Context, string, ...interface{})  {}
func (c *sshSQLCounter) Warn(context.Context, string, ...interface{})  {}
func (c *sshSQLCounter) Error(context.Context, string, ...interface{}) {}
func (c *sshSQLCounter) Trace(_ context.Context, _ time.Time, fc func() (string, int64), _ error) {
	sql, _ := fc()
	s := strings.ToUpper(strings.TrimSpace(sql))
	c.mu.Lock()
	defer c.mu.Unlock()
	if strings.HasPrefix(s, "SELECT") {
		c.selects++
	} else if strings.HasPrefix(s, "UPDATE") {
		c.updates++
	}
}

func TestSSHDeliveryMissingServerNoRecordNotFoundSpam(t *testing.T) {
	db := setupSSHFileDB(t)
	sink := &sshLogSink{}
	db = db.Session(&gorm.Session{
		Logger: logger.New(log.New(sink, "\r\n", log.LstdFlags), logger.Config{
			SlowThreshold: 200 * time.Millisecond,
			LogLevel:      logger.Warn,
			Colorful:      false,
		}),
	})

	// Prove the capture sink records GORM record-not-found logs when First misses.
	require.ErrorIs(t, db.Where("id = ?", 99999).First(&model.Server{}).Error, gorm.ErrRecordNotFound)
	require.Contains(t, sink.String(), "record not found")
	sink.Reset()

	oldLoc := Loc
	Loc = time.UTC
	t.Cleanup(func() { Loc = oldLoc })

	now := time.Now().Unix()
	require.NoError(t, db.Create(&model.Server{ID: 1, Name: "srv-one", UUID: "uuid-1"}).Error)
	require.NoError(t, db.Create(&model.SSHSetting{ServerID: 1, Enabled: true, GroupID: 11, Locations: "杭州", NotifySince: now - 60}).Error)
	// Server 2 exists but has no ssh_settings row; Server 3 has settings but no servers row.
	require.NoError(t, db.Create(&model.Server{ID: 2, Name: "srv-two", UUID: "uuid-2"}).Error)
	require.NoError(t, db.Create(&model.SSHSetting{ServerID: 3, Enabled: true, GroupID: 33, Locations: "杭州", NotifySince: now - 60}).Error)

	for _, sid := range []uint64{1, 2, 3} {
		require.NoError(t, db.Create(&model.SSHLogin{
			ServerID: sid, At: now, IP: "8.8.8.8", Port: 22, User: "root", Method: "password", Status: "pending",
		}).Error)
	}

	require.NoError(t, analyzeSSH(db, func(netip.Addr) (string, bool) {
		return "United States / California", true
	}))
	var rows []model.SSHLogin
	require.NoError(t, db.Order("server_id").Find(&rows).Error)
	require.Len(t, rows, 3)
	require.Equal(t, "away", rows[0].Status)
	require.Equal(t, "queued", rows[0].Delivery)
	require.Equal(t, "unconfigured", rows[1].Status)
	require.Empty(t, rows[1].Delivery)
	require.Equal(t, "away", rows[2].Status)
	require.Equal(t, "queued", rows[2].Delivery)
	sink.Reset()

	attempts := 0
	var groups []uint64
	notify := func(group uint64, message, key string, server ...*model.Server) bool {
		attempts++
		groups = append(groups, group)
		require.Len(t, server, 1)
		require.Equal(t, "srv-one", server[0].Name)
		require.Contains(t, message, "8.8.8.8")
		require.Contains(t, message, "California")
		require.Equal(t, fmt.Sprintf("ssh-login-%d", rows[0].ID), key)
		return true
	}

	require.NoError(t, deliverSSH(db, notify))
	require.Equal(t, 1, attempts, "deleted server must be skipped without aborting valid server notifications")
	require.Equal(t, []uint64{11}, groups)

	require.NoError(t, deliverSSH(db, notify))
	require.Equal(t, 1, attempts, "sent/cancelled rows must never be sent again")

	require.NoError(t, db.Order("server_id").Find(&rows).Error)
	require.Equal(t, "sent", rows[0].Delivery)
	require.Empty(t, rows[1].Delivery)
	require.Equal(t, "cancelled", rows[2].Delivery)

	out := sink.String()
	require.NotContains(t, out, "record not found")
	require.NotContains(t, out, "ErrRecordNotFound")
	require.NotContains(t, out, "SLOW SQL")
}

func TestSSHAnalysisBatchedQueriesRetryAndDedup(t *testing.T) {
	db := setupSSHFileDB(t)
	oldLoc := Loc
	Loc = time.UTC
	t.Cleanup(func() { Loc = oldLoc })
	require.NoError(t, ensureSSHIndexes(db))

	now := time.Now().Unix()
	settings := []model.SSHSetting{
		{ServerID: 1, Enabled: true, GroupID: 10, Locations: "杭州", NotifySince: now - 3600},
		{ServerID: 2, Enabled: false, GroupID: 10, Locations: "杭州", NotifySince: 0},     // disabled -> never queued
		{ServerID: 3, Enabled: true, GroupID: 0, Locations: "杭州", NotifySince: 0},       // no group -> never queued
		{ServerID: 4, Enabled: true, GroupID: 10, Locations: "", NotifySince: now - 10}, // empty locations -> unconfigured
	}
	require.NoError(t, db.Create(&settings).Error)

	type seedSpec struct {
		ip       string
		category int // 0 local, 1 cgnat, 2 california, 3 hangzhou, 4 not-ready
	}
	specs := []seedSpec{
		{"10.1.2.3", 0},
		{"100.64.1.9", 1},
		{"203.0.113.10", 2},
		{"198.51.100.20", 3},
		{"192.0.2.30", 4},
	}
	var seeded []model.SSHLogin
	for i := 0; i < 160; i++ {
		spec := specs[i%len(specs)]
		sid := uint64(i%4 + 1)
		row := model.SSHLogin{
			ServerID: sid, At: now, IP: spec.ip, Port: uint32(10000 + i), User: "root", Method: "password", Status: "pending",
		}
		require.NoError(t, db.Create(&row).Error)
		seeded = append(seeded, row)
	}

	// Dedup semantics: identical ssh_event tuple with OnConflict DoNothing inserts no duplicate.
	dup := seeded[0]
	dup.ID = 0
	dup.Status = "pending"
	res := db.Clauses(clause.OnConflict{DoNothing: true}).Create(&dup)
	require.NoError(t, res.Error)
	require.Equal(t, int64(0), res.RowsAffected)
	var totalRows int64
	require.NoError(t, db.Model(&model.SSHLogin{}).Count(&totalRows).Error)
	require.Equal(t, int64(160), totalRows)

	counter := &sshSQLCounter{}
	countedDB := db.Session(&gorm.Session{Logger: counter})
	lookup := func(ip netip.Addr) (string, bool) {
		switch ip.String() {
		case "203.0.113.10":
			return "United States / California", true
		case "198.51.100.20":
			return "中国 / 浙江省 / 杭州", true
		default:
			return "", false
		}
	}
	require.NoError(t, analyzeSSH(countedDB, lookup))

	require.Equal(t, 2, counter.selects, "analyzeSSH must do 1 login SELECT + 1 batched settings SELECT (no N+1)")
	require.Greater(t, counter.updates, 0)
	require.LessOrEqual(t, counter.updates, 12, "analyzeSSH must group identical updates instead of 1 UPDATE per row")

	var rows []model.SSHLogin
	require.NoError(t, db.Order("id").Find(&rows).Error)
	require.Len(t, rows, 160)
	for i, r := range rows {
		spec := specs[i%len(specs)]
		switch spec.category {
		case 0, 1:
			require.Equal(t, "local", r.Status)
			require.Equal(t, int64(0), r.RetryAt)
			require.Empty(t, r.Delivery)
		case 4:
			require.Equal(t, "pending", r.Status)
			require.InDelta(t, float64(now+15), float64(r.RetryAt), 2)
		default:
			region := "United States / California"
			status := "away"
			if spec.category == 3 {
				region = "中国 / 浙江省 / 杭州"
				status = "usual"
			}
			require.Equal(t, region, r.Region)
			switch r.ServerID {
			case 1:
				require.Equal(t, status, r.Status)
				if status == "away" {
					require.Equal(t, "queued", r.Delivery)
				} else {
					require.Empty(t, r.Delivery)
				}
			case 2, 3:
				require.Equal(t, status, r.Status)
				require.Empty(t, r.Delivery)
			case 4:
				require.Equal(t, "unconfigured", r.Status)
				require.Empty(t, r.Delivery)
			}
		}
	}

	// Not-ready rows retry once retry_at becomes due and lookup is ready.
	require.NoError(t, db.Model(&model.SSHLogin{}).Where("status = ?", "pending").Update("retry_at", 0).Error)
	require.NoError(t, analyzeSSH(db, func(netip.Addr) (string, bool) { return "Singapore", true }))
	var pendingCount int64
	require.NoError(t, db.Model(&model.SSHLogin{}).Where("status = ?", "pending").Count(&pendingCount).Error)
	require.Equal(t, int64(0), pendingCount)
}

func TestSSHDeliverBatchedQueriesAndRetrySemantics(t *testing.T) {
	db := setupSSHFileDB(t)
	oldLoc := Loc
	Loc = time.UTC
	t.Cleanup(func() { Loc = oldLoc })
	require.NoError(t, ensureSSHIndexes(db))

	now := time.Now().Unix()
	sshServers := []model.Server{
		{ID: 1, Name: "alpha", UUID: "u1"},
		{ID: 2, Name: "beta", UUID: "u2"},
		{ID: 3, Name: "gamma", UUID: "u3"},
	}
	for i := range sshServers {
		require.NoError(t, db.Create(&sshServers[i]).Error)
	}
	for _, cfg := range []model.SSHSetting{
		{ServerID: 1, Enabled: true, GroupID: 101, Locations: "杭州", NotifySince: now - 100000},
		{ServerID: 2, Enabled: true, GroupID: 102, Locations: "杭州", NotifySince: now - 1000},
		{ServerID: 3, Enabled: false, GroupID: 103, Locations: "杭州", NotifySince: now - 1000},
	} {
		require.NoError(t, db.Create(&cfg).Error)
	}

	portSeq := 0
	add := func(sid uint64, at int64, user, region, delivery string, retryAt int64) model.SSHLogin {
		portSeq++
		r := model.SSHLogin{
			ServerID: sid, At: at, IP: "8.8.8.8", Port: uint32(40000 + portSeq),
			User: user, Method: "password", Status: "away", Region: region, Delivery: delivery, RetryAt: retryAt,
		}
		require.NoError(t, db.Create(&r).Error)
		return r
	}

	var idsByKind = map[string][]uint64{}
	collect := func(kind string, n int, sid uint64, at int64, user, delivery string, retryAt int64) {
		for i := 0; i < n; i++ {
			r := add(sid, at+int64(i), user, "United States / California", delivery, retryAt)
			idsByKind[kind] = append(idsByKind[kind], r.ID)
		}
	}
	collect("ok", 5, 1, now-10, "user-ok", "queued", 0)
	collect("fail", 5, 1, now-10, "user-fail", "queued", 0)
	collect("expired", 3, 1, now-86500, "exp", "queued", 0)
	collect("s2", 3, 2, now-10, "beta-user", "queued", 0)
	collect("disabled", 3, 3, now-10, "dis", "queued", 0)
	collect("no_cfg", 3, 4, now-10, "nocfg", "queued", 0)
	collect("not_due", 2, 1, now-20, "later", "retry", now+300)

	sendCount := 0
	notifiedUsers := map[string]int{}
	probeDBWriteOnce := sync.Once{}

	notify := func(group uint64, message, key string, server ...*model.Server) bool {
		sendCount++
		require.Len(t, server, 1)
		require.Contains(t, []uint64{101, 102}, group)
		// Prove send() runs without holding a SQLite write transaction/lock.
		probeDBWriteOnce.Do(func() {
			require.NoError(t, db.Model(&model.Server{}).Where("id = ?", 1).UpdateColumn("name", "alpha").Error)
		})
		switch {
		case strings.Contains(message, "user-fail"):
			notifiedUsers["user-fail"]++
			return false
		case strings.Contains(message, "user-ok"):
			notifiedUsers["user-ok"]++
			return true
		case strings.Contains(message, "beta-user"):
			notifiedUsers["beta"]++
			return true
		default:
			t.Errorf("unexpected send message: %s", message)
			return true
		}
	}

	counter := &sshSQLCounter{}
	countedDB := db.Session(&gorm.Session{Logger: counter})
	require.NoError(t, deliverSSH(countedDB, notify))

	require.Equal(t, 13, sendCount, "5 ok + 5 fail on s1 + 3 on s2 should be sent; expired/disabled/no-cfg/not-due never sent")
	require.Equal(t, map[string]int{"user-ok": 5, "user-fail": 5, "beta": 3}, notifiedUsers)
	require.Equal(t, 3, counter.selects, "deliverSSH must batch ssh_settings and servers lookups into IN queries")
	require.Greater(t, counter.updates, 0)
	require.LessOrEqual(t, counter.updates, 6, "deliverSSH updates must be grouped instead of 22 single-row UPDATEs")

	requireDeliveries := func(kind string, wantDelivery string, wantRetryAtMin, wantRetryAtMax int64) {
		var rows []model.SSHLogin
		require.NoError(t, db.Where("id IN ?", idsByKind[kind]).Find(&rows).Error)
		require.Len(t, rows, len(idsByKind[kind]))
		for _, r := range rows {
			require.Equal(t, wantDelivery, r.Delivery, "kind %s id %d", kind, r.ID)
			if wantRetryAtMin != 0 || wantRetryAtMax != 0 {
				require.GreaterOrEqual(t, r.RetryAt, wantRetryAtMin)
				require.LessOrEqual(t, r.RetryAt, wantRetryAtMax)
			}
		}
	}
	requireDeliveries("ok", "sent", 0, 0)
	requireDeliveries("fail", "retry", now+298, now+305)
	requireDeliveries("expired", "expired", 0, 0)
	requireDeliveries("s2", "sent", 0, 0)
	requireDeliveries("disabled", "cancelled", 0, 0)
	requireDeliveries("no_cfg", "cancelled", 0, 0)
	requireDeliveries("not_due", "retry", now+300, now+300)

	// Immediate second tick: failed rows are backed off for ~5 minutes and everything
	// else is sent/cancelled/expired, so deliverSSH must issue only 1 SELECT and 0 UPDATEs.
	counter2 := &sshSQLCounter{}
	require.NoError(t, deliverSSH(db.Session(&gorm.Session{Logger: counter2}), notify))
	require.Equal(t, 13, sendCount, "dedup/backoff must prevent immediate re-send")
	require.Equal(t, 1, counter2.selects)
	require.Equal(t, 0, counter2.updates)
}

func TestSSHPollingQueriesUseCompositeRetryIndexes(t *testing.T) {
	db := setupSSHFileDB(t)
	require.NoError(t, ensureSSHIndexes(db))

	var plan []struct{ Detail string }
	require.NoError(t, db.Raw("EXPLAIN QUERY PLAN SELECT * FROM ssh_logins WHERE status = ? AND retry_at <= ? ORDER BY id LIMIT 200", "pending", time.Now().Unix()).Scan(&plan).Error)
	var details []string
	for _, p := range plan {
		details = append(details, p.Detail)
	}
	joined := strings.Join(details, " | ")
	require.Contains(t, joined, "idx_ssh_logins_status_retry", "pending poll must use composite (status, retry_at) index: %s", joined)
	require.Contains(t, joined, "retry_at<", "retry_at must be constrained inside the index: %s", joined)

	plan = nil
	require.NoError(t, db.Raw("EXPLAIN QUERY PLAN SELECT * FROM ssh_logins WHERE delivery IN ('queued','retry') AND retry_at <= ? ORDER BY id LIMIT 50", time.Now().Unix()).Scan(&plan).Error)
	details = details[:0]
	for _, p := range plan {
		details = append(details, p.Detail)
	}
	joined = strings.Join(details, " | ")
	require.Contains(t, joined, "idx_ssh_logins_delivery_retry", "delivery poll must use composite (delivery, retry_at) index: %s", joined)
	require.Contains(t, joined, "retry_at<", "retry_at must be constrained inside the delivery index: %s", joined)
}

func TestSQLiteWriteBusyRetryAndClassification(t *testing.T) {
	require.False(t, isSQLiteWriteBusy(nil))
	require.False(t, isSQLiteWriteBusy(gorm.ErrRecordNotFound))
	require.False(t, isSQLiteWriteBusy(errors.New("UNIQUE constraint failed")))
	require.False(t, isSQLiteWriteBusy(errors.New("heartbeat failure")))
	require.True(t, isSQLiteWriteBusy(sqlite3.Error{Code: sqlite3.ErrBusy}))
	require.True(t, isSQLiteWriteBusy(sqlite3.Error{Code: sqlite3.ErrLocked}))
	require.True(t, isSQLiteWriteBusy(fmt.Errorf("wrap: %w", sqlite3.Error{Code: sqlite3.ErrBusy})))
	require.True(t, isSQLiteWriteBusy(errors.New("database is locked")))
	require.True(t, isSQLiteWriteBusy(errors.New("database table is locked: ssh_logins")))

	// Busy twice then succeed: retried transparently.
	calls := 0
	err := withSQLiteWriteBusyRetry(func() error {
		calls++
		if calls <= 2 {
			return sqlite3.Error{Code: sqlite3.ErrBusy}
		}
		return nil
	})
	require.NoError(t, err)
	require.Equal(t, 3, calls)

	// Non-busy error: never retried.
	calls = 0
	err = withSQLiteWriteBusyRetry(func() error {
		calls++
		return errors.New("injected close failure")
	})
	require.Error(t, err)
	require.Equal(t, 1, calls)

	// Persistent busy: bounded attempts and returns last error.
	calls = 0
	err = withSQLiteWriteBusyRetry(func() error {
		calls++
		return sqlite3.Error{Code: sqlite3.ErrBusy}
	})
	require.Error(t, err)
	require.Equal(t, sqliteWriteBusyMaxAttempts, calls)
}
