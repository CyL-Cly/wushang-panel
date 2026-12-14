package main

import (
	"net"
	"strconv"
	"strings"
)

func dashboardListenerAddress(host string, port uint16) string {
	return net.JoinHostPort(strings.Trim(host, "[]"), strconv.Itoa(int(port)))
}
