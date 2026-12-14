package singleton

import (
	"net"
	"net/netip"
	"strings"
)

func IsReservedDashboardHost(domain string) bool {
	if Conf == nil {
		return false
	}

	target := splitDashboardHostname(domain)
	if target == "" {
		return false
	}

	hosts := []string{Conf.DashboardHost, Conf.ListenHost}
	hosts = append(hosts, strings.Split(Conf.ReservedHosts, ",")...)
	for _, host := range hosts {
		if reserved := splitDashboardHostname(host); reserved != "" && reserved == target {
			return true
		}
	}
	return false
}

// splitDashboardHostname 归一化为小写 hostname，对 bracketed IPv6（[::1]、
// [::1]:8008）与裸 host:port 一视同仁，避免 candidate 与 reserved 解析形态不
// 一致导致漏拦。两类等价形态也必须收敛，否则 guard 放行而 r.Host 精确命中
// 仍能劫持路由：
//   - DNS absolute name 的尾点（panel.example.com. 与 panel.example.com 指向同
//     一主机），去掉单个尾点；
//   - IP literal 的压缩/展开写法（::1 与 0:0:0:0:0:0:0:1），用 netip 归一到
//     规范文本。
func splitDashboardHostname(host string) string {
	host = strings.ToLower(strings.TrimSpace(host))
	if host == "" {
		return ""
	}
	if h, _, err := net.SplitHostPort(host); err == nil && h != "" {
		host = h
	} else {
		host = strings.Trim(host, "[]")
	}
	host = strings.TrimSuffix(host, ".")
	if addr, err := netip.ParseAddr(host); err == nil {
		return addr.String()
	}
	return host
}
