package singleton

import (
	"net/netip"
	"testing"
	"time"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/stretchr/testify/require"
)

func TestSSHAnalysisAndDelivery(t *testing.T) {
	defer setupTestDB(t)()
	old := Loc
	Loc = time.UTC
	defer func() { Loc = old }()
	require.NoError(t, DB.AutoMigrate(model.Server{}, model.SSHSetting{}, model.SSHLogin{}))
	require.NoError(t, DB.Create(&model.Server{Name: "test", UUID: "ssh-test"}).Error)
	now := time.Now().Unix()
	cfg := model.SSHSetting{ServerID: 1, Enabled: true, GroupID: 5, Locations: "杭州市\nSingapore", NotifySince: now - 5}
	require.NoError(t, DB.Create(&cfg).Error)
	for i, ip := range []string{"10.0.0.1", "223.5.5.5", "8.8.8.8", "2001:4860::1", "1.1.1.1", "8.8.4.4"} {
		at := now
		if i == 5 {
			at -= 60
		}
		require.NoError(t, DB.Create(&model.SSHLogin{ServerID: 1, At: at, IP: ip, User: "admin", Method: "password", Status: "pending"}).Error)
	}
	require.NoError(t, analyzeSSH(DB, func(ip netip.Addr) (string, bool) {
		require.False(t, ip.IsPrivate())
		switch ip.String() {
		case "223.5.5.5":
			return "中国 / 浙江省 / 杭州", true
		case "1.1.1.1":
			return "", true
		case "2001:4860::1":
			return "Singapore", true
		}
		return "United States / California", true
	}))
	var status []string
	require.NoError(t, DB.Model(&model.SSHLogin{}).Order("id").Pluck("status", &status).Error)
	require.Equal(t, []string{"local", "usual", "away", "usual", "unknown", "away"}, status)
	attempts := 0
	notify := func(group uint64, message, key string, server ...*model.Server) bool {
		attempts++
		require.EqualValues(t, 5, group)
		require.Contains(t, message, "8.8.8.8")
		require.Contains(t, message, "California")
		require.Contains(t, message, "admin")
		require.Contains(t, message, "test")
		return attempts > 1
	}
	require.NoError(t, deliverSSH(DB, notify))
	require.NoError(t, deliverSSH(DB, notify))
	require.Equal(t, 1, attempts)
	require.NoError(t, DB.Model(&model.SSHLogin{}).Where("delivery=?", "retry").Update("retry_at", 0).Error)
	require.NoError(t, deliverSSH(DB, notify))
	require.NoError(t, deliverSSH(DB, notify))
	require.Equal(t, 2, attempts)
	require.Equal(t, "away", sshStatus("山", "中国 / 山东省"))
	require.Equal(t, "unconfigured", sshStatus("", "中国 / 广东省"))
}
