package controller

import (
	"github.com/CyL-Cly/wushang-panel/model"
	pb "github.com/CyL-Cly/wushang-panel/protocol"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAccessControlAndReporting(t *testing.T) {
	defer setupJWTSessionTest(t)()
	singleton.Conf.JWTSecretKey = jwtSessionTestMasterKey
	db := singleton.DB
	require.NoError(t, db.AutoMigrate(&model.AccessSetting{}, &model.AccessIP{}, &model.Server{}))
	server := model.Server{Name: "test", UUID: "access-stat"}
	require.NoError(t, db.Create(&server).Error)
	require.EqualValues(t, 1, server.ID)
	admin := false
	r := gin.New()
	registerV2(r, func(c *gin.Context) {
		if admin {
			c.Set(model.CtxKeyAuthorizedUser, &model.User{Role: model.RoleAdmin})
		}
	})
	req := func(path, body string, sign bool) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		method := "GET"
		if body != "" {
			method = "PUT"
		}
		q := httptest.NewRequest(method, "https://localhost/api/v2/servers/1/access-ips"+path, strings.NewReader(body))
		if sign {
			v := issueCSRFToken()
			q.Header.Set(csrfHeaderName, v)
			q.AddCookie(&http.Cookie{Name: csrfCookieName, Value: v})
		}
		r.ServeHTTP(w, q)
		return w
	}
	require.Equal(t, 403, req("", "", false).Code)
	admin = true
	require.Contains(t, req("/settings", "", false).Body.String(), `"enabled":false`)
	body := `{"enabled":true,"offline":true}`
	require.Equal(t, 403, req("/settings", body, false).Code)
	require.Equal(t, 200, req("/settings", body, true).Code)
	var cfg model.AccessSetting
	require.NoError(t, db.First(&cfg).Error)
	require.True(t, cfg.Enabled && cfg.Offline)
	report := &pb.AccessReport{Revision: cfg.Revision, Cursor: 1, Offline: true, Rows: []*pb.AccessRow{
		{Ip: "8.8.8.8", Visits: 11, FirstSeen: 1, LastSeen: 2, Region: "美国"},
		{Ip: "2001:4860::8", Visits: 5, FirstSeen: 1, LastSeen: 3},
	}}
	require.Error(t, persistAccess(db, 2, report))
	require.NoError(t, persistAccess(db, 1, report))
	require.NoError(t, persistAccess(db, 1, report))
	report.Rows[0].Visits = 3
	require.NoError(t, persistAccess(db, 1, report))
	data := req("?region=美&ip=8.8", "", false)
	require.Equal(t, 200, data.Code)
	require.JSONEq(t, `{"data":{"unique":2,"visits":16,"total":1,"pending":1,"rows":[{"ip":"8.8.8.8","visits":11,"first_seen":1,"last_seen":2,"region":"美国","region_kind":"foreign"}]}}`, data.Body.String())
	require.Equal(t, 200, req("/settings", `{"enabled":false,"offline":false}`, true).Code)
	require.Error(t, persistAccess(db, 1, report))
	require.Contains(t, req("", "", false).Body.String(), `"unique":2`)
	require.False(t, (&deviceSession{hello: &pb.Hello{Version: 2}}).supportsAccess())
}
