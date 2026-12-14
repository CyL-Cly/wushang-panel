package main

import (
	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"os"
	"path/filepath"
	"testing"
)

func TestOfflineCutover(t *testing.T) {
	before, conf := singleton.DB, singleton.Conf
	defer func() { singleton.DB = before; singleton.Conf = conf }()
	dir := t.TempDir()
	dest := filepath.Join(dir, "new")
	old, err := gorm.Open(sqlite.Open(filepath.Join(dir, "sqlite.db")))
	require.NoError(t, err)
	require.NoError(t, old.AutoMigrate(&model.User{}, &model.Server{}, &model.Notification{}, &model.Service{}, &model.AlertRule{}))
	require.NoError(t, old.Create(&[]model.User{{Username: "first"}, {Username: "second"}}).Error)
	require.NoError(t, old.Create(&model.Server{Name: "excluded", UUID: "legacy"}).Error)
	require.NoError(t, old.Create(&model.Notification{Common: model.Common{UserID: 2}, Name: "excluded"}).Error)
	require.NoError(t, old.Create(&model.Service{Common: model.Common{UserID: 1}, Type: 1, Name: "http", SkipServers: map[uint64]bool{1: true}}).Error)
	on := true
	require.NoError(t, old.Create(&model.AlertRule{Common: model.Common{UserID: 1}, Enable: &on, Rules: []*model.Rule{{Type: "cpu", Ignore: map[uint64]bool{1: true}}}}).Error)
	require.NoError(t, os.WriteFile(filepath.Join(dir, "config.yaml"), []byte("site_name: Test\nagent_secret: excluded\n"), 0600))
	sql, _ := old.DB()
	defer sql.Close()
	require.Error(t, migrate(dir, dest, 0, true))
	require.NoError(t, migrate(dir, dest, 1, false))
	require.NoDirExists(t, dest)
	require.NoError(t, migrate(dir, dest, 1, true))
	db := singleton.DB
	handle, _ := db.DB()
	defer handle.Close()
	require.Error(t, migrate(dir, dest, 1, true))
	var n int64
	for _, m := range []any{&model.Server{}, &model.Notification{}, &model.Device{}, &model.JWTSession{}} {
		require.NoError(t, db.Model(m).Count(&n).Error)
		require.Zero(t, n)
	}
	var s model.Service
	require.NoError(t, db.First(&s).Error)
	require.EqualValues(t, model.ServiceCoverIgnoreAll, s.Cover)
	require.Empty(t, s.SkipServers)
	var r model.AlertRule
	require.NoError(t, db.First(&r).Error)
	require.False(t, r.Enabled())
	require.Empty(t, r.Rules[0].Ignore)
	require.NoError(t, old.Model(&model.Server{}).Count(&n).Error)
	require.EqualValues(t, 1, n)
	out, err := os.ReadFile(filepath.Join(dest, "config.yaml"))
	require.NoError(t, err)
	require.NotContains(t, string(out), "excluded")
}
