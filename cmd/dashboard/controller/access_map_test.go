package controller

import (
	"net/http/httptest"
	"strconv"
	"testing"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

func TestAccessMap(t *testing.T) {
	defer setupJWTSessionTest(t)()
	db := singleton.DB
	require.NoError(t, db.AutoMigrate(&model.AccessIP{}))
	for i, region := range []string{"中国 广东省 深圳市 电信", "广东省广州市", "内网 / 本机", "", "中国香港", "未知区域", "美国 加州", "United States"} {
		require.NoError(t, db.Create(&model.AccessIP{ServerID: uint64(1 + i/7), IP: "10.1.1." + strconv.Itoa(i+1), Visits: int64(i + 1), Region: region}).Error)
	}
	admin := false
	r := gin.New()
	registerV2(r, func(c *gin.Context) {
		if admin {
			c.Set(model.CtxKeyAuthorizedUser, &model.User{Role: model.RoleAdmin})
		}
	})
	get := func(scheme string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("GET", scheme+"://localhost/api/v2/access-map", nil))
		return w
	}
	require.Equal(t, 403, get("https").Code)
	admin = true
	require.Equal(t, 403, get("http").Code)
	w := get("https")
	require.Equal(t, 200, w.Code)
	require.JSONEq(t, `{"data":[{"server_id":1,"country":"CN","province":"广东","visits":3},{"server_id":1,"country":"CN","province":"香港","visits":5},{"server_id":1,"country":"US","visits":7},{"server_id":2,"country":"US","visits":8}]}`, w.Body.String())
	for _, test := range [][3]string{{"中国内蒙古自治区", "CN", "内蒙古"}, {"中国 / 广东省 / 深圳市", "CN", "广东"}, {"中国", "CN", ""}, {"中国 台湾省", "CN", "台湾"}, {"日本 东京都", "JP", ""}, {"尼日利亚", "NG", ""}, {"英国", "GB", ""}, {"新加坡", "SG", ""}, {"中国大陆 辽宁", "CN", "辽宁"}} {
		country, province := accessLocation(test[0])
		require.Equal(t, test[1], country, test[0])
		require.Equal(t, test[2], province, test[0])
	}
}
