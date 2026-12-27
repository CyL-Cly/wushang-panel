package controller

import (
	"errors"
	"fmt"
	"log"
	"net"
	"net/netip"

	"github.com/gin-gonic/gin"

	"github.com/CyL-Cly/wushang-panel/model"
	geoipx "github.com/CyL-Cly/wushang-panel/pkg/geoip"

	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

type geoIPRefreshResponse struct {
	Status         geoipx.Status `json:"status"`
	UpdatedServers int           `json:"updated_servers"`
}

// Indirection points keep RefreshServerGeoIP deterministic under tests without
// mutating global GeoIP/region database state.
var (
	lookupCountryCode    = geoipx.Lookup
	resolveProvinceForIP = resolveProvince
)

func lookupProvince(countryCode, ipStr string) string {
	province, _ := resolveProvince(countryCode, ipStr)
	return province
}

// resolveProvince returns the province for a country/IP pair and reports whether
// the answer is authoritative. An unresolved lookup (region database not ready,
// unmapped region) must not be mistaken for "no province": callers that refresh
// existing metadata keep the previous value in that case, while a definite
// answer — including an empty one for countries without provinces — replaces it.
func resolveProvince(countryCode, ipStr string) (string, bool) {
	switch countryCode {
	case "hk":
		return "香港", true
	case "mo":
		return "澳门", true
	case "tw":
		return "台湾", true
	case "cn":
		addr, err := netip.ParseAddr(ipStr)
		if err != nil {
			return "", false
		}
		region, ready := singleton.LookupRegion(addr.Unmap())
		if !ready || region == "" {
			return "", false
		}
		_, province := accessLocation(region)
		if province == "" {
			return "", false
		}
		return province, true
	default:
		// Countries without a province concept: an empty province is correct and
		// must clear any stale value left over from a previous country.
		return "", true
	}
}

func recordAddress(clientID uint64, ipStr string) error {
	var geoIP model.GeoIP
	ipAddr := net.ParseIP(ipStr)
	if ipAddr == nil || !ipAddr.IsGlobalUnicast() || ipAddr.IsPrivate() {
		return nil
	}
	if ipAddr.To4() != nil {
		geoIP.IP.IPv4Addr = ipStr
	} else {
		geoIP.IP.IPv6Addr = ipStr
	}
	joinedIP := geoIP.IP.Join()
	server, ok := singleton.ServerShared.Get(clientID)
	if !ok || server == nil {
		return fmt.Errorf("server not found")
	}
	if server.EnableDDNS && joinedIP != "" && (server.GeoIP == nil || server.GeoIP.IP != geoIP.IP) {
		if err := singleton.ServerShared.UpdateDDNS(server, &model.IP{IPv4Addr: geoIP.IP.IPv4Addr, IPv6Addr: geoIP.IP.IPv6Addr}); err != nil {
			log.Printf("NEZHA>> Failed to update DDNS for server %d: %v", server.ID, err)
		}
	}
	if server.GeoIP != nil && singleton.Conf.EnableIPChangeNotification &&
		singleton.Conf.IPChangeNotificationServerIncluded(clientID) &&
		server.GeoIP.IP.Join() != "" && joinedIP != "" && server.GeoIP.IP != geoIP.IP {
		singleton.NotificationShared.SendNotification(singleton.Conf.IPChangeNotificationGroupID,
			fmt.Sprintf("[%s] %s, %s => %s", singleton.Localizer.T("IP Changed"), server.Name,
				singleton.IPDesensitize(server.GeoIP.IP.Join()), singleton.IPDesensitize(joinedIP)), "")
	}
	ip := geoIP.IP.IPv4Addr
	if geoIP.IP.IPv6Addr != "" && (ip == "") {
		ip = geoIP.IP.IPv6Addr
	}
	location, err := geoipx.Lookup(net.ParseIP(ip))
	if err != nil && !errors.Is(err, geoipx.ErrNotReady) {
		log.Printf("NEZHA>> geoip.Lookup: %v", err)
	}
	geoIP.CountryCode = location
	geoIP.Province = lookupProvince(location, ip)
	singleton.ServerShared.SetAddress(clientID, geoIP)
	return nil
}

// RefreshServerGeoIP re-resolves CountryCode and Province for all servers that already have a recorded IP
// and pushes updated accessChina flags to active agent sessions.
//
// The update is a compare-and-swap on the recorded IP and address version: a
// server that reconnected (even with the same IP) or recorded a new IP while the
// refresh was running keeps its fresh metadata, and only location fields of an
// unchanged entry are replaced.
func RefreshServerGeoIP() int {
	if singleton.ServerShared == nil {
		return 0
	}
	updated := 0
	for _, server := range singleton.ServerShared.GetSortedList() {
		if server == nil {
			continue
		}
		snapshot, ok := singleton.ServerShared.SnapshotAddress(server.ID)
		if !ok {
			continue
		}
		ip := snapshot.IP.IPv4Addr
		if ip == "" {
			ip = snapshot.IP.IPv6Addr
		}
		if ip == "" {
			continue
		}
		location, err := lookupCountryCode(net.ParseIP(ip))
		if err != nil {
			location = ""
		}
		cc := location
		if cc == "" {
			cc = snapshot.CountryCode
		}
		province, provinceKnown := resolveProvinceForIP(cc, ip)
		countryChanged := cc != snapshot.CountryCode
		// A province that is no longer valid for the current country must be
		// cleared, not kept: an unresolved lookup keeps the previous province
		// only while the country itself stays the same.
		if countryChanged && !provinceKnown {
			province = ""
			provinceKnown = true
		}
		provinceChanged := provinceKnown && province != snapshot.Province
		if !countryChanged && !provinceChanged {
			continue
		}
		if singleton.ServerShared.UpdateAddressLocation(server.ID, snapshot.IP, snapshot.Version, cc, province, provinceKnown) {
			updated++
		}
	}
	refreshAccessChina()
	return updated
}

func getGeoIPStatus(c *gin.Context) (geoipx.Status, error) {
	return geoipx.GetStatus(), nil
}

func refreshGeoIP(c *gin.Context) (geoIPRefreshResponse, error) {
	status, err := geoipx.Refresh(c.Request.Context())
	if err != nil {
		return geoIPRefreshResponse{}, err
	}
	return geoIPRefreshResponse{
		Status:         status,
		UpdatedServers: RefreshServerGeoIP(),
	}, nil
}
