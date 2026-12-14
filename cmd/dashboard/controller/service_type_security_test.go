package controller

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"

	"github.com/CyL-Cly/wushang-panel/pkg/i18n"
	"github.com/patrickmn/go-cache"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

func serviceTypeSecurityRouter() *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(func(c *gin.Context) {
		setAuthUser(c, 100, model.RoleMember)
		c.Next()
	})
	r.POST("/api/v1/service", commonHandler(createService))
	r.PATCH("/api/v1/service/:id", commonHandler(updateService))
	return r
}

func serviceTypeSecurityBody(taskType uint8) []byte {
	body, _ := json.Marshal(model.ServiceForm{
		Name:        "service-type-security",
		Target:      "example.invalid:443",
		Type:        taskType,
		Cover:       model.ServiceCoverIgnoreAll,
		SkipServers: map[uint64]bool{1: true},
		Duration:    30,
	})
	return body
}

func TestCreateServiceRejectsNonProbeTaskTypes(t *testing.T) {
	setupProbeFixture(t)
	r := serviceTypeSecurityRouter()

	for _, taskType := range []uint8{0, 4, 13, 15, 255} {
		w := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, "/api/v1/service", bytes.NewReader(serviceTypeSecurityBody(taskType)))
		req.Header.Set("Content-Type", "application/json")
		r.ServeHTTP(w, req)

		success, errMsg := decodeCommonResponseError(t, w.Body.Bytes())
		require.False(t, success, "type %d must be rejected", taskType)
		require.Contains(t, errMsg, "invalid service monitor type")
	}

	var count int64
	require.NoError(t, singleton.DB.Model(&model.Service{}).Count(&count).Error)
	require.Zero(t, count, "rejected task types must not reach persistence")
}

func TestUpdateServiceRejectsNonProbeTaskTypes(t *testing.T) {
	setupProbeFixture(t)
	r := serviceTypeSecurityRouter()
	service := &model.Service{
		Common:      model.Common{UserID: 100},
		Name:        "valid-service",
		Target:      "example.invalid:443",
		Type:        model.TaskTypeTCPPing,
		Cover:       model.ServiceCoverIgnoreAll,
		SkipServers: map[uint64]bool{1: true},
		Duration:    30,
	}
	require.NoError(t, singleton.DB.Create(service).Error)

	for _, taskType := range []uint8{4, 13, 15, 255} {
		w := httptest.NewRecorder()
		path := fmt.Sprintf("/api/v1/service/%d", service.ID)
		req := httptest.NewRequest(http.MethodPatch, path, bytes.NewReader(serviceTypeSecurityBody(taskType)))
		req.Header.Set("Content-Type", "application/json")
		r.ServeHTTP(w, req)

		success, errMsg := decodeCommonResponseError(t, w.Body.Bytes())
		require.False(t, success, "type %d must be rejected", taskType)
		require.Contains(t, errMsg, "invalid service monitor type")

		var persisted model.Service
		require.NoError(t, singleton.DB.First(&persisted, service.ID).Error)
		require.Equal(t, uint8(model.TaskTypeTCPPing), persisted.Type)
	}
}

func itoa(id uint64) string { return strconv.FormatUint(id, 10) }
func setupProbeFixture(t *testing.T) {
	t.Helper()

	originalDB := singleton.DB
	originalCache := singleton.Cache
	originalLoc := singleton.Loc
	originalLocalizer := singleton.Localizer
	originalCron := singleton.CronShared
	originalServer := singleton.ServerShared
	originalUserInfo := singleton.UserInfoMap
	originalNotification := singleton.NotificationShared
	originalSentinel := singleton.ServiceSentinelShared

	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	sqlDB, err := db.DB()
	require.NoError(t, err)
	require.NoError(t, db.AutoMigrate(&model.Server{}, &model.User{}, &model.Service{}, &model.NotificationGroup{}, &model.ServiceHistory{}))

	singleton.DB = db
	singleton.Loc = time.UTC
	singleton.Cache = cache.New(time.Minute, time.Minute)
	singleton.Localizer = i18n.NewLocalizer("en_US", "nezha", "translations", i18n.Translations)
	singleton.NotificationShared = singleton.NewEmptyNotificationClassForTest()
	sc := singleton.NewEmptyServerClassForTest()
	singleton.ServerShared = sc
	singleton.CronShared = singleton.NewCronClass()

	sentinel, err := singleton.NewServiceSentinel(make(chan *model.Service, 4))
	require.NoError(t, err)
	singleton.ServiceSentinelShared = sentinel

	for _, id := range []uint64{1, 2} {
		s := &model.Server{}
		s.ID = id
		s.UserID = 100
		sc.InsertForTest(s)
	}
	singleton.ServerShared = sc

	singleton.UserLock.Lock()
	singleton.UserInfoMap = map[uint64]model.UserInfo{100: {Role: model.RoleMember}}
	singleton.UserLock.Unlock()

	t.Cleanup(func() {
		// Background components must be joined before restoring process globals.
		sentinel.Close()
		singleton.CronShared.Close()
		_ = sqlDB.Close()
		singleton.DB = originalDB
		singleton.Cache = originalCache
		singleton.Loc = originalLoc
		singleton.Localizer = originalLocalizer
		singleton.CronShared = originalCron
		singleton.ServerShared = originalServer
		singleton.NotificationShared = originalNotification
		singleton.ServiceSentinelShared = originalSentinel
		singleton.UserLock.Lock()
		singleton.UserInfoMap = originalUserInfo
		singleton.UserLock.Unlock()
	})
}
