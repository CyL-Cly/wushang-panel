package controller

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/CyL-Cly/wushang-panel/model"
	pb "github.com/CyL-Cly/wushang-panel/protocol"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

func TestSSHSettingsAndReports(t *testing.T) {
	defer setupJWTSessionTest(t)()
	singleton.Conf.JWTSecretKey = jwtSessionTestMasterKey
	db := singleton.DB
	require.NoError(t, db.AutoMigrate(model.Server{}, model.NotificationGroup{}, model.NotificationGroupNotification{}, model.SSHSetting{}, model.SSHLogin{}))
	require.NoError(t, db.Create(&model.Server{Name: "test", UUID: "ssh-test"}).Error)
	require.NoError(t, db.Create(&model.NotificationGroup{Name: "alerts"}).Error)
	require.NoError(t, db.Create(&model.NotificationGroupNotification{NotificationGroupID: 1, NotificationID: 2}).Error)
	r := gin.New()
	admin := false
	registerV2(r, func(c *gin.Context) {
		if admin {
			c.Set(model.CtxKeyAuthorizedUser, &model.User{Role: model.RoleAdmin})
		}
	})
	call := func(body string, sign bool) *httptest.ResponseRecorder {
		method := "GET"
		if body != "" {
			method = "PUT"
		}
		req := httptest.NewRequest(method, "https://localhost/api/v2/servers/1/ssh-logins", strings.NewReader(body))
		if sign {
			csrf := issueCSRFToken()
			req.Header.Set(csrfHeaderName, csrf)
			req.AddCookie(&http.Cookie{Name: csrfCookieName, Value: csrf})
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}
	require.Equal(t, 403, call("", false).Code)
	admin = true
	require.Contains(t, call("", false).Body.String(), `"enabled":false`)
	body := `{"enabled":true,"group_id":1,"locations":"杭州，深圳,杭州"}`
	require.Equal(t, 403, call(body, false).Code)
	require.Equal(t, 400, call(`{"enabled":true,"group_id":1}`, true).Code)
	require.Equal(t, 400, call(`{"enabled":true,"group_id":2,"locations":"深圳"}`, true).Code)
	require.Equal(t, 204, call(body, true).Code)
	var cfg model.SSHSetting
	require.NoError(t, db.First(&cfg).Error)
	require.Equal(t, "杭州\n深圳", cfg.Locations)
	now := time.Now().Unix()
	row := &pb.SSHLogin{At: now, User: "root", Ip: "::ffff:8.8.8.8", Port: 25901, Method: "publickey"}
	report := &pb.SSHReport{Revision: cfg.Revision, Scanned: now, Rows: []*pb.SSHLogin{row}}
	require.NoError(t, persistSSH(db, 1, report))
	require.NoError(t, persistSSH(db, 1, report))
	require.Contains(t, call("", false).Body.String(), `"ip":"8.8.8.8"`)
	row.At = cfg.Since - 1
	require.Error(t, persistSSH(db, 1, report))
	row.At = now
	row.Ip = "invalid"
	require.Error(t, persistSSH(db, 1, report))
	row.Ip = "1.1.1.1"
	require.Equal(t, 204, call(`{"enabled":false}`, true).Code)
	require.NoError(t, persistSSH(db, 1, report))
	var n int64
	require.NoError(t, db.Model(&model.SSHLogin{}).Count(&n).Error)
	require.EqualValues(t, 1, n)
}
