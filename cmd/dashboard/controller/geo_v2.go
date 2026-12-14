package controller

import (
	"fmt"
	"log"
	"net"

	"github.com/CyL-Cly/wushang-panel/model"
	geoipx "github.com/CyL-Cly/wushang-panel/pkg/geoip"

	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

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
	if err != nil {
		log.Printf("NEZHA>> geoip.Lookup: %v", err)
	}
	geoIP.CountryCode = location
	singleton.ServerShared.SetAddress(clientID, geoIP)
	return nil
}
