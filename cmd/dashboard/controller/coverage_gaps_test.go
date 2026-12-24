package controller

import (
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

// recordAddress is the only writer of a node's observed address. It must ignore
// everything that is not a routable public address, refuse unknown nodes, and
// record the address it was given for both address families.
func TestRecordAddressRejectsNonRoutableAndRecordsPublic(t *testing.T) {
	defer setupJWTSessionTest(t)()

	prevServers := singleton.ServerShared
	prevConf := singleton.Conf
	t.Cleanup(func() {
		singleton.ServerShared = prevServers
		singleton.Conf = prevConf
	})

	require.NoError(t, singleton.DB.AutoMigrate(&model.Server{}))
	srv := model.Server{Name: "node-addr", UUID: "record-address-uuid"}
	require.NoError(t, singleton.DB.Create(&srv).Error)
	singleton.ServerShared = singleton.NewServerClass()
	// No DDNS, no IP-change notification: recordAddress must not reach out.
	singleton.Conf = &singleton.ConfigClass{Config: &model.Config{}}

	current := func() *model.Server {
		server, ok := singleton.ServerShared.Get(srv.ID)
		require.True(t, ok)
		return server
	}
	// A freshly loaded server may already carry an empty GeoIP record; what
	// matters is that no address is written for a non-routable input.
	requireNoAddress := func(ip string) {
		geo := current().GeoIP
		if geo == nil {
			return
		}
		require.Empty(t, geo.IP.IPv4Addr, ip)
		require.Empty(t, geo.IP.IPv6Addr, ip)
	}

	for _, ip := range []string{
		"", "not-an-ip", "10.0.0.1", "192.168.1.10", "127.0.0.1", "169.254.1.1",
		"224.0.0.1", "0.0.0.0", "::1", "fe80::1",
	} {
		require.NoError(t, recordAddress(srv.ID, ip), ip)
		requireNoAddress(ip)
	}

	require.Error(t, recordAddress(srv.ID+987654, "8.8.8.8"))

	require.NoError(t, recordAddress(srv.ID, "8.8.8.8"))
	recorded := current().GeoIP
	require.NotNil(t, recorded)
	require.Equal(t, "8.8.8.8", recorded.IP.IPv4Addr)
	require.Empty(t, recorded.IP.IPv6Addr)

	require.NoError(t, recordAddress(srv.ID, "2606:4700:4700::1111"))
	recorded = current().GeoIP
	require.NotNil(t, recorded)
	require.Equal(t, "2606:4700:4700::1111", recorded.IP.IPv6Addr)
	require.Empty(t, recorded.IP.IPv4Addr)

	// A reconnect with a new address replaces the previous record.
	require.NoError(t, recordAddress(srv.ID, "1.1.1.1"))
	require.Equal(t, "1.1.1.1", current().GeoIP.IP.IPv4Addr)
}

// recordState must apply a report only while the lease still owns the stream:
// a node that reconnected must not have its fresh state overwritten by the
// previous connection's late report.
func TestRecordStateAppliesOnlyForCurrentLease(t *testing.T) {
	prevTSDB := singleton.TSDBShared
	prevHistory := singleton.OnlineHistoryShared
	singleton.TSDBShared = nil
	singleton.OnlineHistoryShared = nil
	t.Cleanup(func() {
		singleton.TSDBShared = prevTSDB
		singleton.OnlineHistoryShared = prevHistory
	})

	server := &model.Server{Common: model.Common{ID: 7}, Name: "state-node"}
	lease := server.AttachStateStream("stream-1")

	first := model.HostState{
		CPU:            12.5,
		MemUsed:        1024,
		NetInTransfer:  100,
		NetOutTransfer: 200,
		Temperatures:   []model.SensorTemperature{{Temperature: 40}, {Temperature: 55}},
		GPU:            []float64{10, 30},
	}
	require.True(t, recordState(lease, server.ID, first))
	require.NotNil(t, server.State)
	require.Equal(t, 12.5, server.State.CPU)
	require.False(t, server.LastActive.IsZero())

	// The node reconnects: the old lease is stale from now on.
	reconnected := server.AttachStateStream("stream-2")
	require.NotEqual(t, lease.Generation(), reconnected.Generation())

	stale := model.HostState{CPU: 99}
	require.False(t, recordState(lease, server.ID, stale))
	require.Equal(t, 12.5, server.State.CPU, "stale lease must not overwrite state")

	require.True(t, recordState(reconnected, server.ID, stale))
	require.Equal(t, 99.0, server.State.CPU)

	// A zero lease never owns a stream.
	require.False(t, recordState(model.StateStreamLease{}, server.ID, first))
	require.Equal(t, 99.0, server.State.CPU)

	// Once the stream is released, even the current lease stops applying.
	require.True(t, reconnected.Clear())
	require.False(t, recordState(reconnected, server.ID, first))
}
