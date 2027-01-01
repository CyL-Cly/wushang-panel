package controller

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"

	"github.com/CyL-Cly/wushang-panel/model"
	pb "github.com/CyL-Cly/wushang-panel/protocol"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

func requireOpenWrtError(t *testing.T, w *httptest.ResponseRecorder, status int, code string) {
	t.Helper()
	require.Equal(t, status, w.Code)
	require.Contains(t, w.Header().Get("Content-Type"), "application/json")
	require.Contains(t, w.Header().Get("Cache-Control"), "no-store")
	var body struct {
		Error   string `json:"error"`
		Message string `json:"message"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
	require.Equal(t, code, body.Error)
	require.NotEmpty(t, body.Message)
}

func TestOpenWrtUnauthenticatedRoutes(t *testing.T) {
	defer setupJWTSessionTest(t)()
	r := gin.New()
	// Exercise both production authentication chains before any server lookup.
	routers(r, nil)
	var first string
	for _, path := range []string{"aliases", "wol", "dashboard", "clients"} {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "https://localhost/api/v2/servers/999/openwrt/"+path, nil))
		requireOpenWrtError(t, w, http.StatusUnauthorized, "unauthorized")
		if first == "" {
			first = w.Body.String()
		}
		require.JSONEq(t, first, w.Body.String())
	}
}

func TestOpenWrtAliasAdminHTTPRoutes(t *testing.T) {
	defer setupJWTSessionTest(t)()
	db := singleton.DB
	sqlDB, err := db.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1)
	require.NoError(t, db.AutoMigrate(&model.Server{}, &model.OpenWrtClientProfile{}, &model.OpenWrtState{}, &model.OpenWrtGap{}, &model.OpenWrtSession{}))
	require.NoError(t, db.Exec("INSERT INTO servers(id,name,uuid) VALUES(9781,'router-a','alias-router-a'),(9791,'router-b','alias-router-b')").Error)
	singleton.Conf.JWTSecretKey = jwtSessionTestMasterKey
	singleton.Conf.OnlineStatsDays = 7
	require.NoError(t, singleton.EnsureOpenWrtAliasTable(db))

	const (
		unnamedMAC = "6e:5a:d4:aa:00:01"
		iotMAC     = "6e:5a:d4:aa:00:02"
	)
	require.NoError(t, db.Create(&model.OpenWrtClientProfile{ServerID: 9781, Mac: unnamedMAC, Name: "", IP: "192.168.1.41", Online: true}).Error)
	require.NoError(t, db.Create(&model.OpenWrtClientProfile{ServerID: 9781, Mac: iotMAC, Name: "yeelink-light-bslamp2_mibt8B6D", IP: "192.168.1.42", Kind: "wifi"}).Error)

	logged := true
	role := model.RoleAdmin
	r := gin.New()
	// 同时挂载现有 OpenWrt 只读路由与 WOL 路由，确认新路由与现有 :mac 通配符无 Gin 路由冲突。
	registerV2(r, func(c *gin.Context) {
		if logged {
			c.Set(model.CtxKeyAuthorizedUser, &model.User{Role: role})
		}
		c.Next()
	})
	// 模拟在 controller.go / registerV2 中传入带 JWT/CSRF 中间件的 /api/v2 组的挂载方式。
	RegisterOpenWrtAliasRoutes(r.Group("/api/v2", func(c *gin.Context) {
		if logged {
			c.Set(model.CtxKeyAuthorizedUser, &model.User{Role: role})
		}
		c.Next()
	}, csrfMiddleware()))

	csrf := issueCSRFToken()
	call := func(method, path, body string, withCSRF bool) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "https://localhost/api/v2"+path, strings.NewReader(body))
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		if withCSRF {
			req.Header.Set(csrfHeaderName, csrf)
			req.AddCookie(&http.Cookie{Name: csrfCookieName, Value: csrf})
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}
	jsonBody := func(v any) string {
		b, err := json.Marshal(v)
		require.NoError(t, err)
		return string(b)
	}

	listPath := "/servers/9781/openwrt/aliases"
	aliasPath := func(mac string) string {
		return "/servers/9781/openwrt/clients/" + mac + "/alias"
	}

	// 鉴权与 CSRF 合约：未登录/非管理员一律 403，写操作缺 CSRF 一律 403。
	logged = false
	require.Equal(t, 403, call("GET", listPath, "", true).Code)
	require.Equal(t, 403, call("PUT", aliasPath(unnamedMAC), `{"alias":"灯"}`, true).Code)
	require.Equal(t, 403, call("DELETE", aliasPath(unnamedMAC), "", true).Code)
	logged = true
	role = model.RoleMember
	require.Equal(t, 403, call("GET", listPath, "", true).Code)
	require.Equal(t, 403, call("PUT", aliasPath(unnamedMAC), `{"alias":"灯"}`, true).Code)
	require.Equal(t, 403, call("DELETE", aliasPath(unnamedMAC), "", true).Code)
	role = model.RoleAdmin
	require.Equal(t, 403, call("PUT", aliasPath(unnamedMAC), `{"alias":"灯"}`, false).Code)
	require.Equal(t, 403, call("DELETE", aliasPath(unnamedMAC), "", false).Code)

	// 服务器 ID 校验：0/非数字/负数 -> 400，不存在的正整数 ID -> 404。
	for _, badID := range []string{"0", "abc", "-1", "999999999999999999999999"} {
		requireOpenWrtError(t, call("GET", "/servers/"+badID+"/openwrt/aliases", "", true), 400, "invalid_server_id")
		requireOpenWrtError(t, call("GET", "/servers/"+badID+"/openwrt/wol", "", true), 400, "invalid_server_id")
		require.Equal(t, 400, call("PUT", "/servers/"+badID+"/openwrt/clients/"+unnamedMAC+"/alias", `{"alias":"灯"}`, true).Code)
		require.Equal(t, 400, call("DELETE", "/servers/"+badID+"/openwrt/clients/"+unnamedMAC+"/alias", "", true).Code)
	}
	for _, path := range []string{"aliases", "wol", "dashboard", "clients", "clients/" + unnamedMAC + "/timeline"} {
		requireOpenWrtError(t, call("GET", "/servers/12345/openwrt/"+path, "", true), 404, "server_not_found")
	}
	requireOpenWrtError(t, call("PUT", "/servers/12345/openwrt/clients/"+unnamedMAC+"/alias", `{"alias":"灯"}`, true), 404, "server_not_found")
	requireOpenWrtError(t, call("DELETE", "/servers/12345/openwrt/clients/"+unnamedMAC+"/alias", "", true), 404, "server_not_found")
	requireOpenWrtError(t, call("GET", "/servers/9781/openwrt/clients?days=0", "", true), 400, "invalid_date_range")
	requireOpenWrtError(t, call("GET", "/servers/9781/openwrt/clients/6e:5a:d4:aa:00:ff", "", true), 404, "client_not_found")

	// MAC 与字段校验 -> 400。
	for _, badMAC := range []string{"bad", "00:00:00:00:00:00", "ff:ff:ff:ff:ff:ff", "01:11:11:11:11:11", "zz:5a:d4:00:00:01"} {
		require.Equal(t, 400, call("PUT", aliasPath(badMAC), `{"alias":"灯"}`, true).Code, badMAC)
		require.Equal(t, 400, call("DELETE", aliasPath(badMAC), "", true).Code, badMAC)
	}
	for _, badBody := range []string{
		`{}`,
		`{"alias":"   ","category":"","note":" "}`,
		`{"alias":"` + strings.Repeat("灯", 65) + `"}`,
		`{"alias":"客厅\n灯"}`,
		`{"alias":"灯","category":"printer"}`,
		`{"alias":"灯","category":"iot"}`,
		`{"note":"` + strings.Repeat("备", 257) + `"}`,
		`{"alias":"灯","unknown_field":1}`,
		`{"alias":"灯"} {"extra":1}`,
		`{bad json`,
		`{"note":"` + strings.Repeat("x", 5000) + `"}`,
	} {
		require.Equal(t, 400, call("PUT", aliasPath(unnamedMAC), badBody, true).Code, badBody[:min(len(badBody), 40)])
	}
	emptyList := call("GET", listPath, "", true)
	require.Equal(t, 200, emptyList.Code)
	require.Contains(t, emptyList.Body.String(), `"aliases":[]`)

	// 为未命名设备创建别名/分类/备注（大小写混合 MAC 输入规范化为小写）。
	createResp := call("PUT", aliasPath(strings.ToUpper(unnamedMAC)), jsonBody(map[string]string{
		"alias": " 客厅落地灯 ", "category": "smart_home", "note": " 飘窗左侧 ",
	}), true)
	require.Equal(t, 200, createResp.Code)
	require.Contains(t, createResp.Header().Get("Cache-Control"), "no-store")
	var created model.OpenWrtClientAlias
	require.NoError(t, json.Unmarshal(createResp.Body.Bytes(), &created))
	require.Equal(t, uint64(9781), created.ServerID)
	require.Equal(t, unnamedMAC, created.Mac)
	require.Equal(t, "客厅落地灯", created.Alias)
	require.Equal(t, "smart_home", created.Category)
	require.Equal(t, "飘窗左侧", created.Note)
	require.False(t, created.UpdatedAt.IsZero())

	iotResp := call("PUT", aliasPath(iotMAC), `{"alias":"空气净化器","category":"laptop","note":"书房角落"}`, true)
	require.Equal(t, 200, iotResp.Code)

	getList := call("GET", listPath, "", true)
	require.Equal(t, 200, getList.Code)
	var listPayload struct {
		ServerID uint64                     `json:"server_id"`
		Aliases  []model.OpenWrtClientAlias `json:"aliases"`
	}
	require.NoError(t, json.Unmarshal(getList.Body.Bytes(), &listPayload))
	require.Equal(t, uint64(9781), listPayload.ServerID)
	require.Len(t, listPayload.Aliases, 2)

	viewsByMac := map[string]singleton.OpenWrtClientView{}
	for _, v := range singleton.OpenWrtShared.Clients(9781, singleton.OpenWrtClientQuery{}).Clients {
		viewsByMac[v.Mac] = v
	}
	require.Equal(t, "客厅落地灯", viewsByMac[unnamedMAC].Alias)
	require.Equal(t, "smart_home", viewsByMac[unnamedMAC].DeviceCategory)
	require.Equal(t, "飘窗左侧", viewsByMac[unnamedMAC].Note)
	require.Empty(t, viewsByMac[unnamedMAC].Name)
	require.Equal(t, "空气净化器", viewsByMac[iotMAC].Alias)
	require.Equal(t, "laptop", viewsByMac[iotMAC].DeviceCategory)
	require.Equal(t, "yeelink-light-bslamp2_mibt8B6D", viewsByMac[iotMAC].Name)

	// 服务器隔离：9791 下同一 MAC 不共享 9781 的别名。
	require.Equal(t, 200, call("PUT", "/servers/9791/openwrt/clients/"+unnamedMAC+"/alias", `{"alias":"B路由器的灯","category":"phone"}`, true).Code)
	otherAliases := call("GET", "/servers/9791/openwrt/aliases", "", true).Body.String()
	require.Contains(t, otherAliases, "B路由器的灯")
	require.NotContains(t, call("GET", listPath, "", true).Body.String(), "B路由器的灯")

	// 后续路由器 DHCP 主机名刷新与上报不覆盖自定义标注。
	nowAt := int64(1700000000)
	report := &pb.OpenWrtReport{
		Boot: "boot-alias", Seq: 5, At: nowAt, CoverageFrom: nowAt - 60, Complete: true,
		Events: []*pb.OpenWrtEvent{
			{Seq: 1, At: nowAt - 3, Mac: unnamedMAC, Online: true, Name: "midea_ac_0432", Ip: "192.168.1.141", Kind: "wifi"},
			{Seq: 2, At: nowAt - 2, Mac: iotMAC, Online: true, Name: "yeelink-light-bslamp2_mibt8B6D", Ip: "192.168.1.142", Kind: "wifi"},
		},
		Network: &pb.OpenWrtNetwork{
			Internet: true, OnlineClients: 2,
			Clients: []*pb.OpenWrtClient{
				{Mac: unnamedMAC, Name: "midea_ac_0432", Ip: "192.168.1.141", Kind: "wifi", Online: true, LastSeen: nowAt - 3, FirstSeen: nowAt - 60},
				{Mac: iotMAC, Name: "yeelink-light-bslamp2_mibt8B6D", Ip: "192.168.1.142", Kind: "wifi", Online: true, LastSeen: nowAt - 2, FirstSeen: nowAt - 60},
			},
		},
	}
	require.NotNil(t, singleton.OpenWrtShared.ApplyReport(9781, report))
	viewsByMac = map[string]singleton.OpenWrtClientView{}
	for _, v := range singleton.OpenWrtShared.Clients(9781, singleton.OpenWrtClientQuery{}).Clients {
		viewsByMac[v.Mac] = v
	}
	require.Equal(t, "客厅落地灯", viewsByMac[unnamedMAC].Alias)
	require.Equal(t, "smart_home", viewsByMac[unnamedMAC].DeviceCategory)
	require.Equal(t, "飘窗左侧", viewsByMac[unnamedMAC].Note)
	require.Equal(t, "midea_ac_0432", viewsByMac[unnamedMAC].Name)

	putUpdate := call("PUT", aliasPath(unnamedMAC), `{"alias":"餐厅吊灯","category":"speaker","note":""}`, true)
	require.Equal(t, 200, putUpdate.Code)
	var updated model.OpenWrtClientAlias
	require.NoError(t, json.Unmarshal(putUpdate.Body.Bytes(), &updated))
	require.Equal(t, created.ID, updated.ID)
	require.Equal(t, "餐厅吊灯", updated.Alias)
	require.Equal(t, "speaker", updated.Category)

	require.Equal(t, 204, call("DELETE", aliasPath(unnamedMAC), "", true).Code)
	require.Equal(t, 204, call("DELETE", aliasPath(unnamedMAC), "", true).Code)
	finalGet := call("GET", listPath, "", true)
	require.Equal(t, 200, finalGet.Code)
	require.NotContains(t, finalGet.Body.String(), "餐厅吊灯")
	require.Contains(t, finalGet.Body.String(), "空气净化器")

	require.Equal(t, 200, call("GET", "/servers/9781/openwrt/clients", "", true).Code)
	require.Equal(t, 200, call("GET", "/servers/9781/openwrt/clients/"+iotMAC+"/timeline", "", true).Code)
}

func TestOpenWrtAliasRoutesStandaloneAdminGuard(t *testing.T) {
	defer setupJWTSessionTest(t)()
	db := singleton.DB
	sqlDB, err := db.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1)
	require.NoError(t, db.AutoMigrate(&model.Server{}))
	require.NoError(t, db.Exec("INSERT INTO servers(id,name,uuid) VALUES(9782,'router','standalone')").Error)

	// 即便调用方只给了带用户注入的裸组（未加管理员检查），内部守卫也必须拦住非管理员与匿名请求。
	r := gin.New()
	role := ""
	g := r.Group("/api/v2", func(c *gin.Context) {
		switch role {
		case "admin":
			c.Set(model.CtxKeyAuthorizedUser, &model.User{Role: model.RoleAdmin})
		case "member":
			c.Set(model.CtxKeyAuthorizedUser, &model.User{Role: model.RoleMember})
		}
		c.Next()
	})
	RegisterOpenWrtAliasRoutes(g)
	RegisterOpenWrtAliasRoutes(nil) // nil 安全，不 panic

	const base = "/api/v2/servers/9782"
	for _, tc := range []struct {
		role, method, path, body string
		want                     int
	}{
		{"", "GET", base + "/openwrt/aliases", "", 403},
		{"", "PUT", base + "/openwrt/clients/6e:5a:d4:01:02:03/alias", `{"alias":"灯"}`, 403},
		{"", "DELETE", base + "/openwrt/clients/6e:5a:d4:01:02:03/alias", "", 403},
		{"member", "GET", base + "/openwrt/aliases", "", 403},
		{"member", "PUT", base + "/openwrt/clients/6e:5a:d4:01:02:03/alias", `{"alias":"灯"}`, 403},
		{"member", "DELETE", base + "/openwrt/clients/6e:5a:d4:01:02:03/alias", "", 403},
		{"admin", "GET", base + "/openwrt/aliases", "", 200},
		{"admin", "PUT", base + "/openwrt/clients/6e:5a:d4:01:02:03/alias", `{"alias":"小米音箱","category":"speaker"}`, 200},
		{"admin", "DELETE", base + "/openwrt/clients/6e:5a:d4:01:02:03/alias", "", 204},
	} {
		role = tc.role
		req := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
		if tc.body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		require.Equal(t, tc.want, w.Code, fmt.Sprintf("%s %s role=%s", tc.method, tc.path, tc.role))
	}
}
