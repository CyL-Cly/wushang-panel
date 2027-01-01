package controller

import (
	"bytes"
	"encoding/json"
	"log"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

// Capture even successful SQL traces. Never include the captured text in a
// failure message, since a regression could put request data in it.
func agentAuthTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{Logger: logger.Discard})
	require.NoError(t, err)
	sqlDB, err := db.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1)
	previous := singleton.DB
	var traces bytes.Buffer
	t.Cleanup(func() {
		singleton.DB = previous
		require.NoError(t, sqlDB.Close())
		require.Zero(t, traces.Len(), "unexpected SQL trace from agent lookup")
	})
	require.NoError(t, db.AutoMigrate(&model.Device{}, &model.Operation{}))
	trace := logger.New(log.New(&traces, "", 0), logger.Config{LogLevel: logger.Info})
	singleton.DB = db.Session(&gorm.Session{Logger: trace})
	return db
}

func captureAgentRejects(t *testing.T) *upgradeTestLogBuffer {
	t.Helper()
	agentRejects.flush()
	out := new(upgradeTestLogBuffer)
	previous := log.Writer()
	log.SetOutput(out)
	t.Cleanup(func() {
		agentRejects.flush()
		log.SetOutput(previous)
	})
	return out
}

func assertAgentSummary(t *testing.T, logs, expected string) {
	t.Helper()
	require.Equal(t, 1, strings.Count(logs, "Agent auth rejected "))
	require.True(t, strings.HasSuffix(logs, "Agent auth rejected "+expected+"\n"))
}

func TestAgentAuthUnknownDevice(t *testing.T) {
	db := agentAuthTestDB(t)
	out := captureAgentRejects(t)
	r := gin.New()
	r.GET("/api/v2/agent/connect", connect)
	key := strings.Repeat("a", 64)
	req := httptest.NewRequest(http.MethodGet, "https://localhost/api/v2/agent/connect", nil)
	req.Header.Set("Authorization", "Device "+key)
	req.RemoteAddr = "192.0.2.41:1234"
	t.Cleanup(func() { agentAuthAttempts.reset("192.0.2.41") })
	for range 20 {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		require.Equal(t, http.StatusUnauthorized, w.Code)
	}
	require.NoError(t, db.Migrator().DropTable(&model.Device{}))
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	require.Equal(t, http.StatusInternalServerError, w.Code)
	agentRejects.flush()
	logs := out.String()
	for _, forbidden := range []string{"record not found", key, digest(key), req.RemoteAddr} {
		require.False(t, strings.Contains(logs, forbidden))
	}
	assertAgentSummary(t, logs, "reason=unknown_device count=20")
}

func TestAgentAuthRejectWindow(t *testing.T) {
	out := captureAgentRejects(t)
	synctest.Test(t, func(t *testing.T) {
		var rejects agentRejectLog
		for range 20 {
			go rejects.add(rejectUnknownDevice)
		}
		rejects.add(rejectBadAuthHeader)
		synctest.Wait()
		time.Sleep(time.Minute - time.Second)
		require.Zero(t, len(out.String()))
		time.Sleep(time.Second)
		synctest.Wait()
		first := out.String()
		require.Equal(t, 2, strings.Count(first, "Agent auth rejected "))
		require.True(t, strings.Contains(first, "reason=unknown_device count=20\n"))
		require.True(t, strings.Contains(first, "reason=bad_auth_header count=1\n"))
		rejects.add(rejectUnknownDevice)
		time.Sleep(2 * time.Minute)
		synctest.Wait()
		assertAgentSummary(t, strings.TrimPrefix(out.String(), first), "reason=unknown_device count=1")
	})
}

func TestFindDeviceByDigest(t *testing.T) {
	db := agentAuthTestDB(t)
	d := digest(strings.Repeat("b", 64))
	_, found, err := findDeviceByDigest(singleton.DB, d)
	require.NoError(t, err)
	require.False(t, found)
	require.NoError(t, db.Create(&model.Device{ServerID: 42, Digest: d, SecurityUpdateRequired: true}).Error)
	dev, found, err := findDeviceByDigest(singleton.DB, d)
	require.NoError(t, err)
	require.True(t, found && dev.ServerID == 42 && dev.SecurityUpdateRequired)
	require.NoError(t, db.Migrator().DropTable(&model.Device{}))
	_, found, err = findDeviceByDigest(singleton.DB, d)
	require.Error(t, err)
	require.False(t, found)
}

func TestAgentAuthRecheckBinding(t *testing.T) {
	db := agentAuthTestDB(t)
	out := captureAgentRejects(t)
	previous := singleton.ServerShared
	singleton.ServerShared = singleton.NewEmptyServerClassForTest()
	t.Cleanup(func() { singleton.ServerShared = previous })
	node := new(model.Server)
	node.ID = 41
	singleton.ServerShared.InsertForTest(node)
	d := digest(strings.Repeat("b", 64))
	require.NoError(t, db.Create(&model.Device{ServerID: 42, Digest: d}).Error)
	run := func() int {
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Request = httptest.NewRequest(http.MethodGet, "https://localhost/api/v2/agent/connect", nil)
		connectAgentUpgrade(c, model.Device{ServerID: node.ID}, d)
		return w.Code
	}
	require.Equal(t, http.StatusUnauthorized, run())
	require.NoError(t, db.Migrator().DropTable(&model.Device{}))
	require.Equal(t, http.StatusInternalServerError, run())
	agentRejects.flush()
	assertAgentSummary(t, out.String(), "reason=revoked_during_handshake count=1")
}

func TestAgentAuthOperationNotFound(t *testing.T) {
	db := agentAuthTestDB(t)
	r := gin.New()
	registerV2(r, func(c *gin.Context) {
		c.Set(model.CtxKeyAuthorizedUser, &model.User{Role: model.RoleAdmin})
	})
	run := func() int {
		w := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "https://localhost/api/v2/servers/42/operations/00000000-0000-4000-8000-000000000001", nil)
		r.ServeHTTP(w, req)
		return w.Code
	}
	require.Equal(t, http.StatusNotFound, run())
	require.NoError(t, db.Migrator().DropTable(&model.Operation{}))
	require.Equal(t, http.StatusInternalServerError, run())
}

func TestAgentAuthPairUpgradeRequired(t *testing.T) {
	out := captureAgentRejects(t)
	r := gin.New()
	r.POST("/api/v2/agent/pair", pair)
	code := strings.Repeat("b", 64)
	req := httptest.NewRequest(http.MethodPost, "https://localhost/api/v2/agent/pair", nil)
	req.Header.Set("X-Pairing-Code", code)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	require.Equal(t, http.StatusUpgradeRequired, w.Code)
	require.Equal(t, "no-store", w.Header().Get("Cache-Control"))
	require.Empty(t, w.Header().Get("Upgrade"))
	require.Equal(t, strconv.Itoa(agentSecurityProtocol), w.Header().Get("X-Wushang-Security-Protocol"))
	var body struct {
		Error    string            `json:"error"`
		Minimum  map[string]string `json:"minimum_agent_versions"`
		Protocol int               `json:"security_protocol"`
		Message  string            `json:"message"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
	require.Equal(t, "agent_security_update_required", body.Error)
	require.Equal(t, minimumAgentRelease, body.Minimum)
	require.Equal(t, agentSecurityProtocol, body.Protocol)
	require.True(t, strings.Contains(body.Message, "Upgrade") && strings.Contains(body.Message, "retry"))
	agentRejects.flush()
	assertAgentSummary(t, out.String(), "reason=upgrade_required count=1")
	for _, forbidden := range []string{code, digest(code)} {
		require.False(t, strings.Contains(w.Body.String()+out.String(), forbidden))
	}
}
