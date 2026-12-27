package controller

import (
	"net"
	"sync"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

func setupGeoIPCASTest(t *testing.T) (*singleton.ServerClass, uint64) {
	t.Helper()
	cleanup := setupJWTSessionTest(t)
	t.Cleanup(cleanup)

	require.NoError(t, singleton.DB.AutoMigrate(&model.Server{}))
	srv := model.Server{
		Common: model.Common{ID: 42, UserID: 100},
		Name:   "geo-cas-node",
		UUID:   "geo-cas-uuid",
	}
	require.NoError(t, singleton.DB.Create(&srv).Error)

	prevServers := singleton.ServerShared
	prevCountry := lookupCountryCode
	prevProvince := resolveProvinceForIP

	gateway.Lock()
	savedNodes := make(map[uint64]*deviceSession, len(gateway.nodes))
	for k, v := range gateway.nodes {
		savedNodes[k] = v
		delete(gateway.nodes, k)
	}
	gateway.Unlock()

	singleton.ServerShared = singleton.NewServerClass()
	t.Cleanup(func() {
		singleton.ServerShared = prevServers
		lookupCountryCode = prevCountry
		resolveProvinceForIP = prevProvince
		gateway.Lock()
		for k := range gateway.nodes {
			delete(gateway.nodes, k)
		}
		for k, v := range savedNodes {
			gateway.nodes[k] = v
		}
		gateway.Unlock()
	})
	return singleton.ServerShared, srv.ID
}

func TestGeoIPRefreshCountryChangeClearsStaleProvince(t *testing.T) {
	c, id := setupGeoIPCASTest(t)

	lookupCountryCode = func(net.IP) (string, error) { return "us", nil }
	resolveProvinceForIP = resolveProvince

	// cn + province -> us: province is authoritatively empty and must clear.
	c.SetAddress(id, model.GeoIP{
		IP:          model.IP{IPv4Addr: "1.1.1.1"},
		CountryCode: "cn",
		Province:    "广东",
	})
	require.Equal(t, 1, RefreshServerGeoIP())
	got, ok := c.Get(id)
	require.True(t, ok)
	require.Equal(t, "us", got.GeoIP.CountryCode)
	require.Empty(t, got.GeoIP.Province, "stale domestic province must clear when moving abroad")

	// SAR province -> country with unresolved province lookup: still clear stale SAR province.
	c.SetAddress(id, model.GeoIP{
		IP:          model.IP{IPv4Addr: "2.2.2.2"},
		CountryCode: "hk",
		Province:    "香港",
	})
	lookupCountryCode = func(net.IP) (string, error) { return "cn", nil }
	resolveProvinceForIP = func(country, _ string) (string, bool) {
		if country == "cn" {
			return "", false // region DB not ready / unmapped
		}
		return resolveProvince(country, "2.2.2.2")
	}
	require.Equal(t, 1, RefreshServerGeoIP())
	got, _ = c.Get(id)
	require.Equal(t, "cn", got.GeoIP.CountryCode)
	require.Empty(t, got.GeoIP.Province, "country changed while province unresolved must not keep old country's province")

	// Same country, unresolved province: keep known province and do not touch entry.
	c.SetAddress(id, model.GeoIP{
		IP:          model.IP{IPv4Addr: "2.2.2.2"},
		CountryCode: "cn",
		Province:    "浙江",
	})
	require.Equal(t, 0, RefreshServerGeoIP())
	got, _ = c.Get(id)
	require.Equal(t, "浙江", got.GeoIP.Province)
}

func TestGeoIPRefreshIPVersionCASBlocksConcurrentReconnect(t *testing.T) {
	c, id := setupGeoIPCASTest(t)

	resolveProvinceForIP = func(country, _ string) (string, bool) {
		switch country {
		case "us":
			return "", true
		case "jp":
			return "", true
		default:
			return "", false
		}
	}

	// 1. Same-IP reconnect between snapshot and CAS: version differs, IP matches.
	c.SetAddress(id, model.GeoIP{
		IP:          model.IP{IPv4Addr: "1.1.1.1"},
		CountryCode: "cn",
		Province:    "广东",
	})
	staleSnap, ok := c.SnapshotAddress(id)
	require.True(t, ok)
	// Reconnect from same public IP re-records fresh location metadata.
	c.SetAddress(id, model.GeoIP{
		IP:          model.IP{IPv4Addr: "1.1.1.1"},
		CountryCode: "jp",
		Province:    "fresh-jp",
	})
	require.False(t, c.UpdateAddressLocation(id, staleSnap.IP, staleSnap.Version, "us", "", true))
	freshSnap, ok := c.SnapshotAddress(id)
	require.True(t, ok)
	require.Equal(t, "jp", freshSnap.CountryCode)
	require.Equal(t, "fresh-jp", freshSnap.Province)
	require.NotEqual(t, staleSnap.Version, freshSnap.Version)

	// Fresh snapshot still succeeds, and country change clears province even
	// when provinceKnown is false.
	require.True(t, c.UpdateAddressLocation(id, freshSnap.IP, freshSnap.Version, "us", "", false))
	got, _ := c.Get(id)
	require.Equal(t, "us", got.GeoIP.CountryCode)
	require.Empty(t, got.GeoIP.Province)

	// 2. Reconnect with a different IP during geo lookup: CAS loses on IP+version.
	lookupCountryCode = func(ip net.IP) (string, error) {
		if ip.String() == "8.8.8.8" {
			c.SetAddress(id, model.GeoIP{
				IP:          model.IP{IPv4Addr: "9.9.9.9"},
				CountryCode: "jp",
				Province:    "reconnect-province",
			})
		}
		return "us", nil
	}
	c.SetAddress(id, model.GeoIP{
		IP:          model.IP{IPv4Addr: "8.8.8.8"},
		CountryCode: "cn",
		Province:    "广东",
	})
	require.Equal(t, 0, RefreshServerGeoIP())
	got, _ = c.Get(id)
	require.Equal(t, "9.9.9.9", got.GeoIP.IP.IPv4Addr, "refresh must never overwrite a newly recorded IP")
	require.Equal(t, "jp", got.GeoIP.CountryCode)
	require.Equal(t, "reconnect-province", got.GeoIP.Province)

	// 3. Reconnect from the SAME IP during geo lookup: version CAS must still reject stale refresh.
	lookupCountryCode = func(ip net.IP) (string, error) {
		if ip.String() == "9.9.9.9" {
			c.SetAddress(id, model.GeoIP{
				IP:          model.IP{IPv4Addr: "9.9.9.9"},
				CountryCode: "jp",
				Province:    "same-ip-new-session",
			})
		}
		return "us", nil
	}
	c.SetAddress(id, model.GeoIP{
		IP:          model.IP{IPv4Addr: "9.9.9.9"},
		CountryCode: "cn",
		Province:    "旧省份",
	})
	require.Equal(t, 0, RefreshServerGeoIP(), "same-IP reconnect must bump version so stale lookup loses")
	got, _ = c.Get(id)
	require.Equal(t, "9.9.9.9", got.GeoIP.IP.IPv4Addr)
	require.Equal(t, "jp", got.GeoIP.CountryCode)
	require.Equal(t, "same-ip-new-session", got.GeoIP.Province)

	// 4. IPv4 -> IPv6 switch mid-refresh is not overwritten.
	c.SetAddress(id, model.GeoIP{
		IP:          model.IP{IPv4Addr: "4.4.4.4"},
		CountryCode: "cn",
		Province:    "广东",
	})
	lookupCountryCode = func(ip net.IP) (string, error) {
		if ip.String() == "4.4.4.4" {
			c.SetAddress(id, model.GeoIP{
				IP:          model.IP{IPv6Addr: "2001:4860:4860::8888"},
				CountryCode: "us",
			})
		}
		return "jp", nil
	}
	require.Equal(t, 0, RefreshServerGeoIP())
	got, _ = c.Get(id)
	require.Empty(t, got.GeoIP.IP.IPv4Addr)
	require.Equal(t, "2001:4860:4860::8888", got.GeoIP.IP.IPv6Addr)
	require.Equal(t, "us", got.GeoIP.CountryCode)

	// 5. Without reconnect, refresh updates location normally and bumps version.
	lookupCountryCode = func(net.IP) (string, error) { return "jp", nil }
	require.Equal(t, 1, RefreshServerGeoIP())
	got, _ = c.Get(id)
	require.Equal(t, "jp", got.GeoIP.CountryCode)
	require.Equal(t, "2001:4860:4860::8888", got.GeoIP.IP.IPv6Addr, "location update preserves recorded IP")
}

func TestGeoIPConcurrentSnapshotCASVersionOrdering(t *testing.T) {
	c, id := setupGeoIPCASTest(t)

	var wg sync.WaitGroup
	stop := make(chan struct{})

	// Writers keep replacing GeoIP (both same-IP and cross-IP).
	for w := 0; w < 3; w++ {
		wg.Add(1)
		go func(n int) {
			defer wg.Done()
			for i := 0; ; i++ {
				select {
				case <-stop:
					return
				default:
				}
				ip := "1.1.1.1"
				if (i+n)%3 == 0 {
					ip = "2.2.2.2"
				}
				c.SetAddress(id, model.GeoIP{
					IP:          model.IP{IPv4Addr: ip},
					CountryCode: "us",
				})
			}
		}(w)
	}

	// Concurrent readers running CAS updates from snapshots.
	for r := 0; r < 5; r++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			var lastVersion uint64
			for i := 0; i < 300; i++ {
				snap, ok := c.SnapshotAddress(id)
				if !ok {
					continue
				}
				if snap.Version < lastVersion {
					t.Errorf("SnapshotAddress version went backwards: %d < %d", snap.Version, lastVersion)
					return
				}
				lastVersion = snap.Version
				c.UpdateAddressLocation(id, snap.IP, snap.Version, "fr", "", true)
			}
		}()
	}

	close(stop)
	// Wait for readers first, then writers exit on stop as well.
	done := make(chan struct{})
	go func() { wg.Wait(); close(done) }()
	<-done

	snap, ok := c.SnapshotAddress(id)
	require.True(t, ok)
	// Old snapshot version can never succeed now.
	require.False(t, c.UpdateAddressLocation(id, snap.IP, snap.Version-1, "de", "", true))
	_ = c.GetSortedList()
}
