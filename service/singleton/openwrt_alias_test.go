package singleton

import (
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"github.com/CyL-Cly/wushang-panel/model"
	pb "github.com/CyL-Cly/wushang-panel/protocol"
)

func requireOpenWrtAliasInvalid(t *testing.T, err error) {
	t.Helper()
	require.Error(t, err)
	require.ErrorIs(t, err, ErrOpenWrtAliasInvalid)
	var vErr *OpenWrtAliasValidationError
	require.True(t, errors.As(err, &vErr), "expected typed *OpenWrtAliasValidationError, got %T", err)
}

func TestOpenWrtAliasEnsureTableIdempotentAcrossDBInstances(t *testing.T) {
	setupOpenWrtTest(t)

	require.False(t, DB.Migrator().HasTable(&model.OpenWrtClientAlias{}))
	require.NoError(t, EnsureOpenWrtAliasTable(DB))
	require.True(t, DB.Migrator().HasTable(&model.OpenWrtClientAlias{}))
	require.NoError(t, EnsureOpenWrtAliasTable(DB))
	require.NoError(t, EnsureOpenWrtAliasTable(DB.Session(&gorm.Session{})))
	require.ErrorIs(t, EnsureOpenWrtAliasTable(nil), ErrOpenWrtAliasDBUnavailable)

	fileDB, err := gorm.Open(openSQLiteDialector(filepath.Join(t.TempDir(), "second.sqlite")), &gorm.Config{})
	require.NoError(t, err)
	fileSQL, err := fileDB.DB()
	require.NoError(t, err)
	defer fileSQL.Close()
	memDB, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	memSQL, err := memDB.DB()
	require.NoError(t, err)
	memSQL.SetMaxOpenConns(1)
	defer memSQL.Close()

	for _, db := range []*gorm.DB{fileDB, memDB} {
		require.False(t, db.Migrator().HasTable(&model.OpenWrtClientAlias{}))
		require.NoError(t, EnsureOpenWrtAliasTable(db))
		require.True(t, db.Migrator().HasTable(&model.OpenWrtClientAlias{}))
		require.NoError(t, EnsureOpenWrtAliasTable(db))
	}

	// 不同库实例的同名 (server_id, mac) 记录互相隔离。
	a, err := UpsertOpenWrtClientAlias(DB, 1, "6e:5a:d4:00:00:01", "库A", "", "")
	require.NoError(t, err)
	b, err := UpsertOpenWrtClientAlias(fileDB, 1, "6e:5a:d4:00:00:01", "库B", "", "")
	require.NoError(t, err)
	c, err := UpsertOpenWrtClientAlias(memDB, 1, "6e:5a:d4:00:00:01", "内存库", "", "")
	require.NoError(t, err)
	require.Equal(t, "库A", a.Alias)
	require.Equal(t, "库B", b.Alias)
	require.Equal(t, "内存库", c.Alias)

	listA, err := ListOpenWrtClientAliases(DB, 1)
	require.NoError(t, err)
	require.Len(t, listA, 1)
	require.Equal(t, "库A", listA[0].Alias)
	listFile, err := ListOpenWrtClientAliases(fileDB, 1)
	require.NoError(t, err)
	require.Equal(t, "库B", listFile[0].Alias)

	// (server_id, mac) 数据库唯一索引兜底。
	require.Error(t, DB.Create(&model.OpenWrtClientAlias{ServerID: 1, Mac: "6e:5a:d4:00:00:01", Alias: "dup"}).Error)
}

func TestOpenWrtAliasCRUDAndValidation(t *testing.T) {
	setupOpenWrtTest(t)

	item, err := UpsertOpenWrtClientAlias(DB, 1, " 6E:5A:D4:00:00:01 ", "  玄关落地灯  ", " smart_home ", "  进门右侧  ")
	require.NoError(t, err)
	require.Equal(t, "6e:5a:d4:00:00:01", item.Mac)
	require.Equal(t, "玄关落地灯", item.Alias)
	require.Equal(t, "smart_home", item.Category)
	require.Equal(t, "进门右侧", item.Note)
	require.NotZero(t, item.ID)
	require.False(t, item.UpdatedAt.IsZero())

	iot, err := UpsertOpenWrtClientAlias(DB, 1, "6e-5a-d4-00-00-02", "床头氛围灯", "speaker", "yeelink-light-bslamp2_mibt8B6D")
	require.NoError(t, err)
	require.Equal(t, "6e:5a:d4:00:00:02", iot.Mac)

	updated, err := UpsertOpenWrtClientAlias(DB, 1, "6e:5a:d4:00:00:01", "客厅主灯", "smart_home", "改到沙发旁")
	require.NoError(t, err)
	require.Equal(t, item.ID, updated.ID)
	require.Equal(t, "客厅主灯", updated.Alias)

	items, err := ListOpenWrtClientAliases(DB, 1)
	require.NoError(t, err)
	require.Len(t, items, 2)
	require.Equal(t, "6e:5a:d4:00:00:01", items[0].Mac)
	require.Equal(t, "6e:5a:d4:00:00:02", items[1].Mac)

	m, err := GetOpenWrtClientAliasesMap(DB, 1)
	require.NoError(t, err)
	require.Len(t, m, 2)
	require.Equal(t, "客厅主灯", m["6e:5a:d4:00:00:01"].Alias)
	m["6e:5a:d4:00:00:01"] = model.OpenWrtClientAlias{Alias: "mutated copy"}
	m2, err := GetOpenWrtClientAliasesMap(DB, 1)
	require.NoError(t, err)
	require.Equal(t, "客厅主灯", m2["6e:5a:d4:00:00:01"].Alias, "returned map must be an isolated copy")

	// 单独设置分类（含显式 unknown）或备注也合法。
	_, err = UpsertOpenWrtClientAlias(DB, 1, "6e:5a:d4:00:00:03", "", "unknown", "")
	require.NoError(t, err)
	_, err = UpsertOpenWrtClientAlias(DB, 1, "6e:5a:d4:00:00:04", "", "", "仅备注")
	require.NoError(t, err)

	// 长度边界按 rune 计算：64/256 恰好通过，65/257 拒绝。
	alias64 := strings.Repeat("灯", OpenWrtAliasMaxRunes)
	note256 := strings.Repeat("备", OpenWrtNoteMaxRunes)
	_, err = UpsertOpenWrtClientAlias(DB, 1, "6e:5a:d4:00:00:05", alias64, "", note256)
	require.NoError(t, err)

	invalidCases := []struct {
		name                 string
		serverID             uint64
		mac, alias, cat, not string
	}{
		{"zero server", 0, "6e:5a:d4:00:00:09", "灯", "", ""},
		{"empty mac", 1, "", "灯", "", ""},
		{"garbage mac", 1, "not-a-mac", "灯", "", ""},
		{"short hex mac", 1, "6e:5a:d4", "灯", "", ""},
		{"bad hex chars", 1, "gg:5a:d4:00:00:01", "灯", "", ""},
		{"all zero mac", 1, "00:00:00:00:00:00", "灯", "", ""},
		{"broadcast mac", 1, "ff:ff:ff:ff:ff:ff", "灯", "", ""},
		{"multicast mac", 1, "01:11:11:11:11:11", "灯", "", ""},
		{"eui64 mac", 1, "01:23:45:67:89:ab:cd:ef", "灯", "", ""},
		{"all empty", 1, "6e:5a:d4:00:00:09", "", "", ""},
		{"all whitespace", 1, "6e:5a:d4:00:00:09", "  ", " ", "\t"},
		{"alias 65 runes", 1, "6e:5a:d4:00:00:09", strings.Repeat("灯", 65), "", ""},
		{"note 257 runes", 1, "6e:5a:d4:00:00:09", "灯", "", strings.Repeat("备", 257)},
		{"newline in alias", 1, "6e:5a:d4:00:00:09", "客厅\n灯", "", ""},
		{"nul in alias", 1, "6e:5a:d4:00:00:09", "a\x00b", "", ""},
		{"tab in alias", 1, "6e:5a:d4:00:00:09", "a\tb", "", ""},
		{"del in alias", 1, "6e:5a:d4:00:00:09", "a\x7fb", "", ""},
		{"control in note", 1, "6e:5a:d4:00:00:09", "灯", "", "x\r\ny"},
		{"unknown category", 1, "6e:5a:d4:00:00:09", "灯", "printer", ""},
		{"iot alias category", 1, "6e:5a:d4:00:00:09", "灯", "iot", ""},
		{"hyphen category", 1, "6e:5a:d4:00:00:09", "灯", "smart-home", ""},
		{"invalid utf8", 1, "6e:5a:d4:00:00:09", string([]byte{0xff, 0xfe}), "", ""},
	}
	for _, tc := range invalidCases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := UpsertOpenWrtClientAlias(DB, tc.serverID, tc.mac, tc.alias, tc.cat, tc.not)
			requireOpenWrtAliasInvalid(t, err)
		})
	}

	_, err = UpsertOpenWrtClientAlias(DB, 1, "6e:5a:d4:00:00:01", "新的\n非法名", "", "")
	requireOpenWrtAliasInvalid(t, err)
	m3, err := GetOpenWrtClientAliasesMap(DB, 1)
	require.NoError(t, err)
	require.Equal(t, "客厅主灯", m3["6e:5a:d4:00:00:01"].Alias, "failed upsert must not clobber existing row")

	for _, cat := range []string{"", OpenWrtCategorySmartHome, OpenWrtCategorySpeaker, OpenWrtCategoryPhone, OpenWrtCategoryTablet, OpenWrtCategoryLaptop, OpenWrtCategoryNetwork, OpenWrtCategoryUnknown} {
		require.True(t, IsValidOpenWrtAliasCategory(cat))
		if cat != "" {
			_, err := UpsertOpenWrtClientAlias(DB, 1, "6e:5a:d4:10:00:01", "", cat, "枚举校验")
			require.NoError(t, err, cat)
		}
	}
	require.False(t, IsValidOpenWrtAliasCategory("router"))

	require.ErrorIs(t, DeleteOpenWrtClientAlias(DB, 0, "6e:5a:d4:00:00:01"), ErrOpenWrtAliasInvalid)
	require.ErrorIs(t, DeleteOpenWrtClientAlias(DB, 1, "bad-mac"), ErrOpenWrtAliasInvalid)
	require.NoError(t, DeleteOpenWrtClientAlias(DB, 1, "6E:5A:D4:00:00:01"))
	require.NoError(t, DeleteOpenWrtClientAlias(DB, 1, "6e:5a:d4:00:00:01"))
	m4, err := GetOpenWrtClientAliasesMap(DB, 1)
	require.NoError(t, err)
	_, exists := m4["6e:5a:d4:00:00:01"]
	require.False(t, exists)

	// 无 DB 实例调用时的行为。
	prevDB := DB
	DB = nil
	_, err = UpsertOpenWrtClientAlias(nil, 1, "6e:5a:d4:00:00:01", "灯", "", "")
	require.ErrorIs(t, err, ErrOpenWrtAliasDBUnavailable)
	DB = prevDB
}

func TestOpenWrtAliasSurvivesRouterReportsAndRestart(t *testing.T) {
	// 使用固定文件路径独立建库，测试真实关闭连接并重新打开后的持久性。
	dbPath := filepath.Join(t.TempDir(), "restart.sqlite")
	openAtPath := func() *gorm.DB {
		gdb, err := gorm.Open(openSQLiteDialector(dbPath), &gorm.Config{})
		require.NoError(t, err)
		return gdb
	}

	db1 := openAtPath()
	require.NoError(t, applySQLitePostOpenPragmas(db1, dbPath))
	require.NoError(t, db1.AutoMigrate(&model.Server{}, &model.OpenWrtClientProfile{}, &model.OpenWrtSession{}, &model.OpenWrtGap{}, &model.OpenWrtState{}, &model.OpenWrtWakeTarget{}))
	require.NoError(t, db1.Exec("INSERT INTO servers (id, name, uuid) VALUES (1, 'router', 'restart-test-1')").Error)

	prevDB := DB
	prevStore := OpenWrtShared
	prevLoc := Loc
	DB = db1
	OpenWrtShared = &OpenWrtStore{runtimes: make(map[uint64]*openWrtRuntime)}
	Loc = time.UTC
	defer func() {
		DB = prevDB
		OpenWrtShared = prevStore
		Loc = prevLoc
	}()

	const (
		unnamedMAC = "6e:5a:d4:11:00:01"
		iotMAC     = "6e:5a:d4:11:00:02"
		preMAC     = "6e:5a:d4:11:00:03"
	)

	// 先给尚未上报过的设备预设标注。
	_, err := UpsertOpenWrtClientAlias(DB, 1, preMAC, "弱电箱AP", "network", "预标注")
	require.NoError(t, err)

	firstEvents := []*pb.OpenWrtEvent{
		{Seq: 1, At: 1000, Mac: unnamedMAC, Online: true, Kind: "wifi", Band: "5g", Ssid: "Home"},
		{Seq: 2, At: 1000, Mac: iotMAC, Online: true, Kind: "wifi", Band: "2.4g", Ssid: "Home", Name: "yeelink-light-bslamp2_mibt8B6D"},
		{Seq: 3, At: 1001, Mac: preMAC, Online: true, Kind: "wired", Name: "dhcp-ap-host"},
	}
	firstNet := &pb.OpenWrtNetwork{
		Internet: true, Gateway: "192.168.1.1", OnlineClients: 3,
		Clients: []*pb.OpenWrtClient{
			{Mac: unnamedMAC, Ip: "192.168.1.31", Kind: "wifi", Band: "5g", Ssid: "Home", Online: true, OnlineSince: 1000, LastSeen: 1000, FirstSeen: 1000},
			{Mac: iotMAC, Name: "yeelink-light-bslamp2_mibt8B6D", Ip: "192.168.1.32", Kind: "wifi", Band: "2.4g", Ssid: "Home", Online: true, OnlineSince: 1000, LastSeen: 1000, FirstSeen: 1000},
			{Mac: preMAC, Name: "dhcp-ap-host", Ip: "192.168.1.33", Kind: "wired", Online: true, OnlineSince: 1001, LastSeen: 1001, FirstSeen: 1001},
		},
	}
	require.NotNil(t, OpenWrtShared.ApplyReport(1, openWrtReport("boot-a", 1001, 1000, 0, true, firstEvents, firstNet)))

	_, err = UpsertOpenWrtClientAlias(DB, 1, unnamedMAC, "客厅窗帘电机", "smart_home", "客厅飘窗左侧")
	require.NoError(t, err)
	_, err = UpsertOpenWrtClientAlias(DB, 1, iotMAC, "次卧氛围灯", "laptop", "显式覆盖分类")
	require.NoError(t, err)

	findView := func(t *testing.T, list *OpenWrtClientList, mac string) OpenWrtClientView {
		t.Helper()
		for _, v := range list.Clients {
			if v.Mac == mac {
				return v
			}
		}
		t.Fatalf("client %s not found", mac)
		return OpenWrtClientView{}
	}

	views := findView(t, OpenWrtShared.Clients(1, OpenWrtClientQuery{}), unnamedMAC)
	require.Equal(t, "客厅窗帘电机", views.Alias)
	require.Equal(t, "smart_home", views.DeviceCategory)
	require.Equal(t, "客厅飘窗左侧", views.Note)
	require.Empty(t, views.Name, "raw reported name must remain empty")

	iotView := findView(t, OpenWrtShared.Clients(1, OpenWrtClientQuery{}), iotMAC)
	require.Equal(t, "次卧氛围灯", iotView.Alias)
	require.Equal(t, "laptop", iotView.DeviceCategory)
	require.Equal(t, "yeelink-light-bslamp2_mibt8B6D", iotView.Name)

	preView := findView(t, OpenWrtShared.Clients(1, OpenWrtClientQuery{}), preMAC)
	require.Equal(t, "弱电箱AP", preView.Alias)
	require.Equal(t, "network", preView.DeviceCategory)
	require.Equal(t, "dhcp-ap-host", preView.Name)

	// 直接应用事件改变 DHCP 主机名 / IP / 上下线状态。
	require.NoError(t, DB.Transaction(func(tx *gorm.DB) error {
		batch := openWrtReportTx{tx: tx, serverID: 1}
		if err := batch.applyEvent("boot-a", &pb.OpenWrtEvent{
			Seq: 4, At: 1100, Mac: strings.ToUpper(unnamedMAC), Online: true, Name: "new-dhcp-name", Ip: "192.168.1.99", Kind: "wifi",
		}); err != nil {
			return err
		}
		return batch.applyEvent("boot-a", &pb.OpenWrtEvent{
			Seq: 5, At: 1110, Mac: iotMAC, Online: false, Name: "yunmi-waterpurifier-v2_miio1155117", Kind: "wifi",
		})
	}))

	afterEvents := findView(t, OpenWrtShared.Clients(1, OpenWrtClientQuery{}), unnamedMAC)
	require.Equal(t, "new-dhcp-name", afterEvents.Name)
	require.Equal(t, "客厅窗帘电机", afterEvents.Alias)
	require.Equal(t, "smart_home", afterEvents.DeviceCategory)
	require.Equal(t, "客厅飘窗左侧", afterEvents.Note)

	iotAfterOffline := findView(t, OpenWrtShared.Clients(1, OpenWrtClientQuery{}), iotMAC)
	require.Equal(t, "yunmi-waterpurifier-v2_miio1155117", iotAfterOffline.Name)
	require.Equal(t, "次卧氛围灯", iotAfterOffline.Alias)
	require.Equal(t, "laptop", iotAfterOffline.DeviceCategory)
	require.Equal(t, "显式覆盖分类", iotAfterOffline.Note)

	// 模拟进程重启：关闭底层 SQLite 连接，重新打开同一路径数据库文件，重置内存 store。
	sqlDB1, err := db1.DB()
	require.NoError(t, err)
	require.NoError(t, sqlDB1.Close())

	db2 := openAtPath()
	require.NoError(t, applySQLitePostOpenPragmas(db2, dbPath))
	DB = db2
	OpenWrtShared = &OpenWrtStore{runtimes: make(map[uint64]*openWrtRuntime)}

	require.NotNil(t, OpenWrtShared.ApplyReport(1, openWrtReport("boot-b", 2000, 1950, 1950, true, nil, openWrtNetwork(unnamedMAC, iotMAC, preMAC))))
	dash := OpenWrtShared.Dashboard(1)
	require.Len(t, dash.Clients, 3)
	dashByMac := map[string]OpenWrtClientView{}
	for _, v := range dash.Clients {
		dashByMac[v.Mac] = v
	}
	require.Equal(t, "客厅窗帘电机", dashByMac[unnamedMAC].Alias)
	require.Equal(t, "次卧氛围灯", dashByMac[iotMAC].Alias)
	require.Equal(t, "弱电箱AP", dashByMac[preMAC].Alias)

	timeline := OpenWrtShared.ClientTimeline(1, iotMAC, time.Now(), 1)
	require.NotNil(t, timeline.Client)
	require.Equal(t, "次卧氛围灯", timeline.Client.Alias)
	require.Equal(t, "laptop", timeline.Client.DeviceCategory)

	persisted, err := ListOpenWrtClientAliases(DB, 1)
	require.NoError(t, err)
	require.Len(t, persisted, 3)

	sqlDB2, err := db2.DB()
	require.NoError(t, err)
	require.NoError(t, sqlDB2.Close())
}

func TestOpenWrtAliasDirectDBWriteAndCategoryClear(t *testing.T) {
	setupOpenWrtTest(t)
	require.NoError(t, DB.Exec("INSERT INTO servers (id, name, uuid) VALUES (2, 'router2', 'openwrt-test-2')").Error)

	// 表尚未创建时 DeleteServers 也不能失败。
	require.NoError(t, OpenWrtShared.DeleteServers(DB, []uint64{999}))

	// 先通过读视图触发缓存加载，再绕过 Upsert 直接写库（模拟测试夹具/外部 SQL 修改）。
	require.Empty(t, OpenWrtShared.Clients(1, OpenWrtClientQuery{}).Clients)
	require.NoError(t, DB.Create(&model.OpenWrtClientAlias{ServerID: 1, Mac: "6e:5a:d4:22:00:01", Alias: "直接写入", Category: "speaker", Note: "n1"}).Error)
	require.NoError(t, DB.Create(&model.OpenWrtClientProfile{ServerID: 1, Mac: "6e:5a:d4:22:00:01", Name: "xiao-bao"}).Error)
	views := OpenWrtShared.Clients(1, OpenWrtClientQuery{}).Clients
	require.Len(t, views, 1)
	require.Equal(t, "直接写入", views[0].Alias, "cache must invalidate on direct model writes")
	require.Equal(t, "speaker", views[0].DeviceCategory)
	require.Equal(t, "xiao-bao", views[0].Name)

	_, err := UpsertOpenWrtClientAlias(DB, 2, "6e:5a:d4:22:00:01", "路由器2的同名MAC设备", "network", "")
	require.NoError(t, err)

	// 清空分类覆盖但保留别名：device_category 回落到自动分类。
	_, err = UpsertOpenWrtClientAlias(DB, 1, "6e:5a:d4:22:00:01", "midea 空调", "", "主卧")
	require.NoError(t, err)
	view := profileToView(model.OpenWrtClientProfile{ServerID: 1, Mac: "6e:5a:d4:22:00:01", Name: "yeelink-light-bslamp2_mibt8B6D"})
	require.Equal(t, "midea 空调", view.Alias)
	require.Equal(t, OpenWrtCategorySmartHome, view.DeviceCategory)
	require.Equal(t, "主卧", view.Note)

	view = profileToView(model.OpenWrtClientProfile{ServerID: 1, Mac: "6e:5a:d4:22:00:01", Name: "spiderman"})
	require.Equal(t, "midea 空调", view.Alias)
	require.Equal(t, OpenWrtCategoryUnknown, view.DeviceCategory)

	other, err := GetOpenWrtClientAliasesMap(DB, 2)
	require.NoError(t, err)
	require.Equal(t, "路由器2的同名MAC设备", other["6e:5a:d4:22:00:01"].Alias)

	// JSON 序列化验证：alias/note 在未设置时省略，name 保持原值。
	b, err := json.Marshal(view)
	require.NoError(t, err)
	require.Contains(t, string(b), `"alias":"midea 空调"`)
	require.Contains(t, string(b), `"name":"spiderman"`)
	plain := profileToView(model.OpenWrtClientProfile{ServerID: 1, Mac: "6e:5a:d4:22:00:99", Name: "midea_ac_0432"})
	bPlain, err := json.Marshal(plain)
	require.NoError(t, err)
	require.NotContains(t, string(bPlain), `"alias"`)
	require.NotContains(t, string(bPlain), `"note"`)

	require.NoError(t, OpenWrtShared.DeleteServers(DB, []uint64{1}))
	list1, err := ListOpenWrtClientAliases(DB, 1)
	require.NoError(t, err)
	require.Empty(t, list1)
	list2, err := ListOpenWrtClientAliases(DB, 2)
	require.NoError(t, err)
	require.Len(t, list2, 1)

	_, err = UpsertOpenWrtClientAlias(DB, 999, "6e:5a:d4:22:00:99", "孤儿", "", "")
	require.NoError(t, err)
	PruneOpenWrt()
	orphans, err := ListOpenWrtClientAliases(DB, 999)
	require.NoError(t, err)
	require.Empty(t, orphans)
}

func TestOpenWrtAliasUpsertReturnsOwnWrite(t *testing.T) {
	const mac = "6e:5a:d4:33:00:01"
	for _, action := range []string{"delete", "overwrite"} {
		t.Run(action, func(t *testing.T) {
			setupOpenWrtTest(t)
			original, err := UpsertOpenWrtClientAlias(DB, 1, mac, "初始名称", "", "")
			require.NoError(t, err)

			// 固定并发操作的顺序：本次写入刚提交，另一请求就在函数返回前删除或改名。
			require.NoError(t, DB.Callback().Create().After("gorm:commit_or_rollback_transaction").
				Register("test:change_alias_after_commit", func(tx *gorm.DB) {
					if tx.Error != nil || tx.Statement.Table != original.TableName() {
						return
					}
					if action == "delete" {
						tx.AddError(DeleteOpenWrtClientAlias(DB, 1, mac))
					} else {
						tx.AddError(DB.Model(&model.OpenWrtClientAlias{}).Where("id = ?", original.ID).Update("alias", "后续改名").Error)
					}
				}))

			saved, err := UpsertOpenWrtClientAlias(DB, 1, mac, "本次改名", "phone", "备注")
			require.NoError(t, err)
			require.Equal(t, original.ID, saved.ID)
			require.True(t, original.CreatedAt.Equal(saved.CreatedAt))
			require.Equal(t, "本次改名", saved.Alias)
			require.Equal(t, "phone", saved.Category)
			require.Equal(t, "备注", saved.Note)

			current, err := GetOpenWrtClientAliasesMap(DB, 1)
			require.NoError(t, err)
			if action == "delete" {
				require.NotContains(t, current, mac)
			} else {
				require.Equal(t, "后续改名", current[mac].Alias)
			}
		})
	}
}

func TestOpenWrtAliasConcurrentReadWrite(t *testing.T) {
	setupOpenWrtTest(t)
	require.NoError(t, EnsureOpenWrtAliasTable(DB))
	for i := 0; i < 6; i++ {
		require.NoError(t, DB.Create(&model.OpenWrtClientProfile{ServerID: 1, Mac: fmt.Sprintf("6e:5a:d4:33:00:%02x", i+1), Name: "phone"}).Error)
	}

	var wg sync.WaitGroup
	for g := 0; g < 9; g++ {
		wg.Add(1)
		go func(g int) {
			defer wg.Done()
			for iter := 0; iter < 20; iter++ {
				mac := fmt.Sprintf("6e:5a:d4:33:00:%02x", (g+iter)%6+1)
				switch g % 3 {
				case 0:
					if _, err := UpsertOpenWrtClientAlias(DB, 1, mac, "设备", "smart_home", "并发"); err != nil {
						t.Errorf("upsert: %v", err)
						return
					}
				case 1:
					if err := DeleteOpenWrtClientAlias(DB, 1, mac); err != nil {
						t.Errorf("delete: %v", err)
						return
					}
				default:
					_ = OpenWrtShared.Clients(1, OpenWrtClientQuery{})
					_ = OpenWrtShared.Dashboard(1)
					_ = profileToView(model.OpenWrtClientProfile{ServerID: 1, Mac: mac, Name: "yeelink-x"})
				}
			}
		}(g)
	}
	wg.Wait()
}
