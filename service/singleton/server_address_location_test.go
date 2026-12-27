package singleton

import (
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/CyL-Cly/wushang-panel/model"
)

// TestReviewUpdateAddressLocationCAS covers the refresh path: a location update
// computed from a snapshot must not overwrite an IP that was recorded while the
// refresh was running, and a province that is no longer valid for the current
// country must be cleared.
func TestReviewUpdateAddressLocationCAS(t *testing.T) {
	server := &model.Server{Common: model.Common{ID: 1}, UUID: "uuid-1"}
	model.InitServer(server)
	server.GeoIP = &model.GeoIP{
		IP:          model.IP{IPv4Addr: "1.1.1.1"},
		CountryCode: "cn",
		Province:    "广东",
	}

	c := &ServerClass{
		class: class[uint64, *model.Server]{
			list: map[uint64]*model.Server{1: server},
		},
		uuidToID: map[string]uint64{"uuid-1": 1},
	}

	// The node reconnected and recorded a new IP: the stale refresh loses.
	require.False(t, c.UpdateAddressLocation(1, model.IP{IPv4Addr: "2.2.2.2"}, 0, "us", "", true))
	require.Equal(t, "cn", c.list[1].GeoIP.CountryCode)
	require.Equal(t, "广东", c.list[1].GeoIP.Province)
	require.Equal(t, "1.1.1.1", c.list[1].GeoIP.IP.IPv4Addr)

	// Unchanged IP: the location fields are replaced and the stale province of the
	// previous country is cleared.
	require.True(t, c.UpdateAddressLocation(1, model.IP{IPv4Addr: "1.1.1.1"}, 0, "us", "", true))
	require.Equal(t, "us", c.list[1].GeoIP.CountryCode)
	require.Empty(t, c.list[1].GeoIP.Province)
	require.Equal(t, "1.1.1.1", c.list[1].GeoIP.IP.IPv4Addr, "the recorded IP must survive a location update")

	// An unresolved lookup keeps the previous province instead of blanking it.
	require.True(t, c.UpdateAddressLocation(1, model.IP{IPv4Addr: "1.1.1.1"}, 1, "cn", "广东", true))
	require.True(t, c.UpdateAddressLocation(1, model.IP{IPv4Addr: "1.1.1.1"}, 2, "cn", "", false))
	require.Equal(t, "广东", c.list[1].GeoIP.Province)

	// Unknown server: nothing to update.
	require.False(t, c.UpdateAddressLocation(999, model.IP{IPv4Addr: "1.1.1.1"}, 0, "cn", "广东", true))
}
