package controller

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

func TestOpenWrtClockRoutes(t *testing.T) {
	defer setupJWTSessionTest(t)()
	db := singleton.DB
	require.NoError(t, db.AutoMigrate(&model.Server{}, &model.OpenWrtClientProfile{}, &model.OpenWrtState{}, &model.OpenWrtGap{}, &model.OpenWrtSession{}))
	require.NoError(t, db.Exec("INSERT INTO servers(id,name,uuid) VALUES(978,'router','clock-test')").Error)
	const mac = "02:aa:bb:cc:dd:01"
	require.NoError(t, db.Create(&model.OpenWrtClientProfile{ServerID: 978, Mac: mac, Name: "archived"}).Error)
	singleton.Conf.OnlineStatsDays = 7
	role := model.RoleMember
	logged := false
	r := gin.New()
	registerV2(r, func(c *gin.Context) {
		if logged {
			c.Set(model.CtxKeyAuthorizedUser, &model.User{Role: role})
		}
		c.Next()
	})
	csrf := issueCSRFToken()
	get := func(path string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		req := httptest.NewRequest("GET", "https://localhost/api/v2/servers/978/openwrt/"+path, nil)
		req.Header.Set(csrfHeaderName, csrf)
		req.AddCookie(&http.Cookie{Name: csrfCookieName, Value: csrf})
		r.ServeHTTP(w, req)
		return w
	}
	for _, path := range []string{"dashboard", "clients", "clients/" + mac, "clients/" + mac + "/timeline"} {
		logged = false
		require.Equal(t, 403, get(path).Code)
		logged = true
		role = model.RoleMember
		require.Equal(t, 403, get(path).Code)
		role = model.RoleAdmin
		response := get(path)
		require.Equal(t, 200, response.Code)
		require.Contains(t, response.Body.String(), "archived")
		require.Contains(t, response.Body.String(), "segments")
		require.Contains(t, response.Header().Get("Cache-Control"), "no-store")
		for _, date := range []string{"bad-date", time.Now().AddDate(0, 0, 3).Format(time.DateOnly), time.Now().AddDate(0, 0, -9).Format(time.DateOnly)} {
			require.Equal(t, 400, get(path+"?date="+date).Code)
		}
	}
}
