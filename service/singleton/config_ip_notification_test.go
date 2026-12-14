package singleton

import (
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/CyL-Cly/wushang-panel/model"
)

func TestIgnoredIPNotificationClearsDerivedIDsAndCoverage(t *testing.T) {
	for _, cover := range []uint8{model.ConfigCoverAll, model.ConfigCoverIgnoreAll} {
		t.Run(map[uint8]string{model.ConfigCoverAll: "exclude_list", model.ConfigCoverIgnoreAll: "include_only"}[cover], func(t *testing.T) {
			conf := &ConfigClass{Config: &model.Config{}}
			conf.Cover = cover
			conf.IgnoredIPNotification = "1,2"
			conf.updateIgnoredIPNotificationID()
			require.Equal(t, map[uint64]bool{1: true, 2: true}, conf.IgnoredIPNotificationServerIDs)
			require.Equal(t, cover == model.ConfigCoverIgnoreAll, conf.IPChangeNotificationServerIncluded(1))
			require.Equal(t, cover == model.ConfigCoverAll, conf.IPChangeNotificationServerIncluded(3))

			conf.IgnoredIPNotification = ""
			conf.updateIgnoredIPNotificationID()
			require.Empty(t, conf.IgnoredIPNotificationServerIDs)
			require.Equal(t, cover == model.ConfigCoverAll, conf.IPChangeNotificationServerIncluded(1))
			require.Equal(t, cover == model.ConfigCoverAll, conf.IPChangeNotificationServerIncluded(3))

			conf.IgnoredIPNotification = "3"
			conf.updateIgnoredIPNotificationID()
			require.Equal(t, map[uint64]bool{3: true}, conf.IgnoredIPNotificationServerIDs)
			require.Equal(t, cover == model.ConfigCoverIgnoreAll, conf.IPChangeNotificationServerIncluded(3))
			require.Equal(t, cover == model.ConfigCoverAll, conf.IPChangeNotificationServerIncluded(1))
		})
	}
}
