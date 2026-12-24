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

func lookupProvince(countryCode, ipStr string) string {
	switch countryCode {
	case "hk":
		return "香港"
	case "mo":
		return "澳门"
	case "tw":
		return "台湾"
	case "cn":
		addr, err := netip.ParseAddr(ipStr)
		if err != nil {
			return ""
		}
		region, ready := singleton.LookupRegion(addr.Unmap())
		if !ready || region == "" {
			return ""
		}
		_, province := accessLocation(region)
		return province
	default:
		return ""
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
func RefreshServerGeoIP() int {
	if singleton.ServerShared == nil {
		return 0
	}
	updated := 0
	for _, server := range singleton.ServerShared.GetSortedList() {
		if server == nil || server.GeoIP == nil {
			continue
		}
		ip := server.GeoIP.IP.IPv4Addr
		if ip == "" {
			ip = server.GeoIP.IP.IPv6Addr
		}
		if ip == "" {
			continue
		}
		location, err := geoipx.Lookup(net.ParseIP(ip))
		if err != nil {
			location = ""
		}
		cc := location
		if cc == "" {
			cc = server.GeoIP.CountryCode
		}
		province := lookupProvince(cc, ip)
		countryChanged := location != "" && location != server.GeoIP.CountryCode
		provinceChanged := province != "" && province != server.GeoIP.Province
		if !countryChanged && !provinceChanged {
			continue
		}
		next := *server.GeoIP
		if countryChanged {
			next.CountryCode = location
		}
		if provinceChanged {
			next.Province = province
		}
		singleton.ServerShared.SetAddress(server.ID, next)
		updated++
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
