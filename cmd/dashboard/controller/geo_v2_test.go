package controller

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/CyL-Cly/wushang-panel/model"
	geoipx "github.com/CyL-Cly/wushang-panel/pkg/geoip"
	"github.com/CyL-Cly/wushang-panel/pkg/i18n"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

func TestGeoIPAdminEndpointsAndRefreshServerGeoIP(t *testing.T) {
	defer setupJWTSessionTest(t)()
	prevLocalizer := singleton.Localizer
	if singleton.Localizer == nil {
		singleton.Localizer = i18n.NewLocalizer("en_US", "nezha", "translations", i18n.Translations)
	}
	prevServers := singleton.ServerShared
	t.Cleanup(func() {
		singleton.Localizer = prevLocalizer
		singleton.ServerShared = prevServers
	})

	require.NoError(t, singleton.DB.AutoMigrate(&model.Server{}))
	srv := model.Server{Name: "node-1", UUID: "geoip-test-uuid-1"}
	require.NoError(t, singleton.DB.Create(&srv).Error)
	singleton.ServerShared = singleton.NewServerClass()
	singleton.ServerShared.SetAddress(srv.ID, model.GeoIP{
		IP:          model.IP{IPv4Addr: "223.5.5.5"},
		CountryCode: "",
	})

	// When GeoIP is not initialized, RefreshServerGeoIP returns 0 without panicking.
	require.Equal(t, 0, RefreshServerGeoIP())

	var role model.Role
	authenticated := false
	r := gin.New()
	auth := r.Group("/api/v1", func(c *gin.Context) {
		if authenticated {
			c.Set(model.CtxKeyAuthorizedUser, &model.User{Role: role})
		}
		c.Next()
	})
	auth.GET("/geoip/status", adminHandler(getGeoIPStatus))
	auth.POST("/geoip/refresh", adminHandler(refreshGeoIP))

	do := func(method, path string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest(method, path, nil))
		return w
	}

	// Unauthenticated requests are rejected with unauthorized error.
	var resp model.CommonResponse[any]
	require.NoError(t, json.Unmarshal(do(http.MethodGet, "/api/v1/geoip/status").Body.Bytes(), &resp))
	require.False(t, resp.Success)
	require.NoError(t, json.Unmarshal(do(http.MethodPost, "/api/v1/geoip/refresh").Body.Bytes(), &resp))
	require.False(t, resp.Success)

	// Non-admin user is rejected with permission denied.
	authenticated = true
	role = model.RoleMember
	require.NoError(t, json.Unmarshal(do(http.MethodGet, "/api/v1/geoip/status").Body.Bytes(), &resp))
	require.False(t, resp.Success)
	require.NoError(t, json.Unmarshal(do(http.MethodPost, "/api/v1/geoip/refresh").Body.Bytes(), &resp))
	require.False(t, resp.Success)

	// Admin can read GeoIP status.
	role = model.RoleAdmin
	var statusResp model.CommonResponse[geoipx.Status]
	w := do(http.MethodGet, "/api/v1/geoip/status")
	require.Equal(t, http.StatusOK, w.Code)
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &statusResp))
	require.True(t, statusResp.Success)
	require.NotEmpty(t, statusResp.Data.State)

	// Admin refresh without Init returns ErrNotConfigured in CommonResponse.Error.
	var refreshResp model.CommonResponse[geoIPRefreshResponse]
	w = do(http.MethodPost, "/api/v1/geoip/refresh")
	require.Equal(t, http.StatusOK, w.Code)
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &refreshResp))
	require.False(t, refreshResp.Success)
	require.Contains(t, refreshResp.Error, geoipx.ErrNotConfigured.Error())

	// Special administrative region province lookup & RefreshServerGeoIP backfill.
	require.Equal(t, "香港", lookupProvince("hk", "152.32.130.124"))
	require.Equal(t, "澳门", lookupProvince("mo", "1.1.1.1"))
	require.Equal(t, "台湾", lookupProvince("tw", "1.1.1.1"))
	require.Equal(t, "", lookupProvince("us", "8.8.8.8"))

	singleton.ServerShared.SetAddress(srv.ID, model.GeoIP{
		IP:          model.IP{IPv4Addr: "152.32.130.124"},
		CountryCode: "hk",
		Province:    "",
	})
	require.Equal(t, 1, RefreshServerGeoIP())
	updated, ok := singleton.ServerShared.Get(srv.ID)
	require.True(t, ok)
	require.Equal(t, "hk", updated.GeoIP.CountryCode)
	require.Equal(t, "香港", updated.GeoIP.Province)
}
