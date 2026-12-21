package singleton

import (
	"log"
	"maps"
	"strconv"
	"strings"
	"sync"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/pkg/utils"
)

var Conf *ConfigClass

type ConfigClass struct {
	*model.Config

	onlineHistoryRetentionMu sync.RWMutex

	IgnoredIPNotificationServerIDs map[uint64]bool `json:"ignored_ip_notification_server_ids,omitempty"`
	Oauth2Providers                []string        `json:"oauth2_providers,omitempty"`
}

// InitConfigFromPath 从给出的文件路径中加载配置
func InitConfigFromPath(path string) error {
	Conf = &ConfigClass{
		Config: &model.Config{},
	}
	err := Conf.Read(path, FrontendTemplates)
	if err != nil {
		return err
	}
	rotated, err := Conf.RotateJWTSecretKeyIfNeeded(Version)
	if err != nil {
		return err
	}
	if rotated {
		log.Printf("NEZHA>> Rotated jwt_secret_key for dashboard version %s", Version)
	}

	Conf.updateIgnoredIPNotificationID()
	Conf.Oauth2Providers = utils.MapKeysToSlice(Conf.Oauth2)
	return nil
}

func (c *ConfigClass) RealIPHeader(agent bool) string {
	c.onlineHistoryRetentionMu.RLock()
	defer c.onlineHistoryRetentionMu.RUnlock()
	if agent && c.AgentRealIPHeader != "" {
		return c.AgentRealIPHeader
	}
	return c.WebRealIPHeader
}

func (c *ConfigClass) Save() error {
	c.updateIgnoredIPNotificationID()
	return c.Config.Save()
}

// updateIgnoredIPNotificationID 更新用于判断服务器ID是否属于特定服务器的map
func (c *ConfigClass) updateIgnoredIPNotificationID() {
	c.IgnoredIPNotificationServerIDs = make(map[uint64]bool)
	if c.IgnoredIPNotification == "" {
		return
	}

	for splitedID := range strings.SplitSeq(c.IgnoredIPNotification, ",") {
		id, _ := strconv.ParseUint(splitedID, 10, 64)
		if id > 0 {
			c.IgnoredIPNotificationServerIDs[id] = true
		}
	}
}

// IPChangeNotificationServerIncluded applies the configured coverage mode to
// the current derived server set.
func (c *ConfigClass) IPChangeNotificationServerIncluded(serverID uint64) bool {
	if c.Cover == model.ConfigCoverAll {
		return !c.IgnoredIPNotificationServerIDs[serverID]
	}
	return c.Cover == model.ConfigCoverIgnoreAll && c.IgnoredIPNotificationServerIDs[serverID]
}

// OnlineHistoryRetentionDays returns the retention policy visible to queries and pruning.
func (c *ConfigClass) OnlineHistoryRetentionDays() int {
	c.onlineHistoryRetentionMu.RLock()
	defer c.onlineHistoryRetentionMu.RUnlock()
	return c.OnlineStatsDays
}

// CommitSettings applies a settings mutation and rolls every runtime mirror
// back when persistence fails. ConfigForGuests and ConfigDashboard deliberately
// contain no atomic fields, so they can be snapshotted without copying noCopy
// state; the JWT atomic mirror is saved separately.
func (c *ConfigClass) CommitSettings(update func(), persist func() error) error {
	c.onlineHistoryRetentionMu.Lock()
	defer c.onlineHistoryRetentionMu.Unlock()
	guests := c.ConfigForGuests
	dashboard := c.ConfigDashboard
	jwtIPChangeAllowed := c.JWTIPChangeAllowed()
	ignoredServerIDs := maps.Clone(c.IgnoredIPNotificationServerIDs)

	update()
	if err := persist(); err != nil {
		c.ConfigForGuests = guests
		c.ConfigDashboard = dashboard
		c.SetJWTIPChangeAllowed(jwtIPChangeAllowed)
		c.IgnoredIPNotificationServerIDs = ignoredServerIDs
		return err
	}
	return nil
}

// CommitOnlineHistoryRetention applies a retention change with the settings save.
func (c *ConfigClass) CommitOnlineHistoryRetention(days *int, persist func() error) error {
	// Readers must not capture a shorter cutoff while Save can still fail.
	return c.CommitSettings(func() {
		if days != nil {
			c.OnlineStatsDays = *days
		}
	}, persist)
}

// SettingsSnapshot copies response fields without copying the retention mutex.
func (c *ConfigClass) SettingsSnapshot() model.Setting {
	c.onlineHistoryRetentionMu.RLock()
	defer c.onlineHistoryRetentionMu.RUnlock()
	return model.Setting{
		ConfigForGuests:                c.ConfigForGuests,
		ConfigDashboard:                c.ConfigDashboard,
		IgnoredIPNotificationServerIDs: c.IgnoredIPNotificationServerIDs,
		Oauth2Providers:                c.Oauth2Providers,
	}
}
