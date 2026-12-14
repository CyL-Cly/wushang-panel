package singleton

import (
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	"github.com/CyL-Cly/wushang-panel/model"
)

func TestInitDBFromPathRemovesEmptyOAuth2Bindings(t *testing.T) {
	path := filepath.Join(t.TempDir(), "dashboard.sqlite")
	seed, err := gorm.Open(openSQLiteDialector(path), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, seed.AutoMigrate(&model.Oauth2Bind{}))
	require.NoError(t, seed.Create(&[]model.Oauth2Bind{
		{UserID: 1, Provider: "github", OpenID: ""},
		{UserID: 1, Provider: "gitlab", OpenID: "   "},
		{UserID: 1, Provider: "example", OpenID: "valid-id"},
	}).Error)
	seedSQL, err := seed.DB()
	require.NoError(t, err)
	require.NoError(t, seedSQL.Close())

	previousDB := DB
	previousConf := Conf
	Conf = &ConfigClass{Config: &model.Config{}}
	t.Cleanup(func() {
		if DB != nil && DB != previousDB {
			sqlDB, dbErr := DB.DB()
			if dbErr == nil {
				require.NoError(t, sqlDB.Close())
			}
		}
		DB = previousDB
		Conf = previousConf
	})

	require.NoError(t, InitDBFromPath(path))
	var bindings []model.Oauth2Bind
	require.NoError(t, DB.Find(&bindings).Error)
	require.Len(t, bindings, 1)
	require.Equal(t, "example", bindings[0].Provider)
	require.Equal(t, "valid-id", bindings[0].OpenID)
}
