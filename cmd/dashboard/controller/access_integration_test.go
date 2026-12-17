package controller

import (
	"encoding/pem"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

// Opt-in on isolated build hosts without real web logs.
func TestAccessAgentTLS(t *testing.T) {
	binary := os.Getenv("WUSHANG_TEST_AGENT")
	if binary == "" {
		t.Skip("set WUSHANG_TEST_AGENT on an isolated host")
	}
	defer setupJWTSessionTest(t)()
	singleton.Conf.JWTSecretKey = jwtSessionTestMasterKey
	old := singleton.ServerShared
	singleton.ServerShared = singleton.NewEmptyServerClassForTest()
	defer func() { singleton.ServerShared = old }()
	db := singleton.DB
	sqlDB, err := db.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1)
	require.NoError(t, db.AutoMigrate(&model.Server{}, &model.Device{}, &model.AccessIP{}, &model.AccessSetting{}, &model.SSHSetting{}, &model.SSHLogin{}, &model.Transfer{}))
	r := gin.New()
	registerV2(r, func(c *gin.Context) { c.Set(model.CtxKeyAuthorizedUser, &model.User{Role: model.RoleAdmin}) })
	panel := httptest.NewTLSServer(r)
	defer panel.Close()
	second := httptest.NewTLSServer(r)
	defer second.Close()
	dir := t.TempDir()
	put := func(name, content string) {
		require.NoError(t, os.WriteFile(filepath.Join(dir, name), []byte(content), 0600))
	}
	put("test.pem", string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: panel.Certificate().Raw})))
	cfg := fmt.Sprintf("[access]\ndata_dir='data'\npaths=['%s']\n", filepath.ToSlash(filepath.Join(dir, "site.log")))
	for i, name := range []string{"device.token", "device-abcdef1234567890.token"} {
		node := &model.Server{Name: name, UUID: token()[:32]}
		require.NoError(t, db.Create(node).Error)
		model.InitServer(node)
		singleton.ServerShared.Update(node, node.UUID)
		key := token()
		require.NoError(t, db.Create(&model.Device{ServerID: node.ID, Digest: digest(key)}).Error)
		put(name, key)
		target := []string{panel.URL, second.URL}[i]
		cfg += fmt.Sprintf("[[servers]]\nhost='127.0.0.1'\nport=%s\nca='test.pem'\ntoken='%s'\n", strings.Split(target, ":")[2], name)
	}
	put("config.toml", cfg)
	put("site.log", "10.0.0.1 test\n10.0.0.1 test\n")
	cmd := exec.Command(binary, "run")
	cmd.Dir = dir
	cmd.Stderr = os.Stderr
	require.NoError(t, cmd.Start())
	defer func() {
		cmd.Process.Kill()
		cmd.Wait()
		require.Eventually(t, func() bool { return gateway.get(1) == nil && gateway.get(2) == nil }, 5*time.Second, 50*time.Millisecond)
	}()
	require.Eventually(t, func() bool { return gateway.get(1).supportsAccess() && gateway.get(2).supportsAccess() }, 15*time.Second, 50*time.Millisecond)
	require.NoFileExists(t, filepath.Join(dir, "data", "access.sqlite"))
	if os.Getenv("WUSHANG_TEST_SSH") != "" {
		require.True(t, gateway.get(1).supportsSSH())
		ssh := func(enable bool) {
			req := httptest.NewRequest("PUT", "https://localhost/api/v2/servers/1/ssh-logins", strings.NewReader(fmt.Sprintf(`{"enabled":%t}`, enable)))
			csrf := issueCSRFToken()
			req.Header.Set(csrfHeaderName, csrf)
			req.AddCookie(&http.Cookie{Name: csrfCookieName, Value: csrf})
			w := httptest.NewRecorder()
			r.ServeHTTP(w, req)
			require.Equal(t, 204, w.Code)
		}
		ssh(true)
		require.Eventually(t, func() bool {
			var cfg model.SSHSetting
			return db.First(&cfg, 1).Error == nil && (cfg.Scanned > 0 || cfg.Warning != "")
		}, 10*time.Second, 100*time.Millisecond)
		ssh(false)
		var n int64
		require.NoError(t, db.Model(&model.SSHSetting{}).Where("server_id=?", 2).Count(&n).Error)
		require.Zero(t, n)
		if os.Getenv("WUSHANG_TEST_SSH") == "only" {
			return
		}
	}
	enable := func(id int, on bool) {
		w := httptest.NewRecorder()
		req := httptest.NewRequest("PUT", fmt.Sprintf("https://localhost/api/v2/servers/%d/access-ips/settings", id), strings.NewReader(fmt.Sprintf(`{"enabled":%t,"offline":true}`, on)))
		csrf := issueCSRFToken()
		req.Header.Set(csrfHeaderName, csrf)
		req.AddCookie(&http.Cookie{Name: csrfCookieName, Value: csrf})
		r.ServeHTTP(w, req)
		require.Equal(t, 200, w.Code)
	}
	visits := func(id int) int64 {
		var n int64
		db.Model(&model.AccessIP{}).Select("coalesce(sum(visits),0)").Where("server_id=? AND ip=?", id, "10.0.0.1").Scan(&n)
		return n
	}
	enable(1, true)
	require.Eventually(t, func() bool { return visits(1) == 2 }, 10*time.Second, 100*time.Millisecond)
	require.Zero(t, visits(2))
	enable(2, true)
	require.Eventually(t, func() bool { return visits(2) == 2 }, 10*time.Second, 100*time.Millisecond)
	enable(1, false)
	enable(2, false)
	put("site.log", "10.0.0.1 test\n10.0.0.1 test\n10.0.0.1 test\n")
	before := gateway.get(2)
	before.conn.Close()
	require.Eventually(t, func() bool { return gateway.get(2) != before && gateway.get(2).supportsAccess() }, 10*time.Second, 100*time.Millisecond)
	enable(2, true)
	require.Eventually(t, func() bool { return visits(2) == 3 }, 10*time.Second, 100*time.Millisecond)
	require.EqualValues(t, 2, visits(1))
	// A local fixture makes the threshold test deterministic and keeps all
	// generated addresses off the network.
	if fixture := os.Getenv("WUSHANG_TEST_XDB"); fixture != "" {
		contents, err := os.ReadFile(fixture)
		require.NoError(t, err)
		require.NoError(t, os.WriteFile(filepath.Join(dir, "data", "ip2region_v4.xdb"), contents, 0600))
		enable(2, false)
		var lines strings.Builder
		lines.WriteString("10.0.0.1 test\n10.0.0.1 test\n10.0.0.1 test\n")
		for i := 0; i < 1001; i++ {
			fmt.Fprintf(&lines, "8.8.%d.%d request\n", i/256, i%256)
		}
		put("site.log", lines.String())
		online := func(reset bool) {
			w := httptest.NewRecorder()
			q := httptest.NewRequest("PUT", "https://localhost/api/v2/servers/2/access-ips/settings", strings.NewReader(fmt.Sprintf(`{"enabled":true,"offline":false,"reset":%t}`, reset)))
			csrf := issueCSRFToken()
			q.Header.Set(csrfHeaderName, csrf)
			q.AddCookie(&http.Cookie{Name: csrfCookieName, Value: csrf})
			r.ServeHTTP(w, q)
			require.Equal(t, 200, w.Code)
		}
		online(false)
		require.Eventually(t, func() bool {
			var n int64
			db.Model(&model.AccessIP{}).Where("server_id=2 AND region<>''").Count(&n)
			return n == 1002
		}, 12*time.Second, 100*time.Millisecond)
		var setting model.AccessSetting
		require.NoError(t, db.First(&setting, 2).Error)
		require.True(t, setting.Forced && setting.EffectiveOffline)
		online(true)
		require.Eventually(t, func() bool {
			var v model.AccessSetting
			return db.First(&v, 2).Error == nil && !v.Forced && !v.EffectiveOffline
		}, 5*time.Second, 100*time.Millisecond)
	}
}
