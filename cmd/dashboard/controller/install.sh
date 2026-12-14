#!/bin/sh
set -eu

fail() {
  echo "$1" >&2
  exit 1
}

[ "$#" -ge 2 ] && [ "$#" -le 3 ] || fail "Usage: install.sh https://panel.example.com PAIRING_CODE [linux|openwrt]"
panel_url=$1
pairing_code=$2
platform=${3:-auto}

case "$panel_url" in
  https://*) ;;
  *) fail "Panel URL must use HTTPS" ;;
esac
authority=${panel_url#https://}
authority=${authority%%/*}
case "$authority" in
  ""|*@*|*\?*|*\#*) fail "Invalid panel URL" ;;
esac
case "$authority" in
  \[*\]*)
    host=${authority#\[}
    host=${host%%\]*}
    suffix=${authority#*\]}
    case "$suffix" in
      "") port=443 ;;
      :*) port=${suffix#:} ;;
      *) fail "Invalid panel address" ;;
    esac
    ;;
  *)
    host=${authority%%:*}
    case "$authority" in
      *:*) port=${authority##*:} ;;
      *) port=443 ;;
    esac
    ;;
esac
case "$host" in
  ""|*[!0-9A-Za-z.:-]*) fail "Invalid panel host" ;;
esac
case "$port" in
  ""|*[!0-9]*) fail "Invalid panel port" ;;
esac
[ "$port" -ge 1 ] && [ "$port" -le 65535 ] || fail "Invalid panel port"
[ "${#pairing_code}" -eq 64 ] || fail "Invalid pairing code"
case "$pairing_code" in
  *[!0-9a-f]*) fail "Invalid pairing code" ;;
esac
[ "$(id -u)" = 0 ] || fail "Run this installer as root"

if [ "$platform" = auto ]; then
  if [ -f /etc/openwrt_release ]; then platform=openwrt; else platform=linux; fi
fi
case "$platform" in
  linux) asset=wushang-agent-linux-amd64.tar.gz ;;
  openwrt) asset=wushang-agent-openwrt-25.12-arm64.tar.gz ;;
  *) fail "Unsupported platform: $platform" ;;
esac

umask 077
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
download_url="https://cnb.cool/runner_action/wushang-agent/-/releases/latest/download/$asset"
if command -v curl >/dev/null 2>&1; then
  curl -fL "$download_url" -o agent.tar.gz
else
  wget -O agent.tar.gz "$download_url"
fi
tar -xzf agent.tar.gz
sha256sum -c SHA256SUMS

if [ -f wushang-agent.init ]; then
  [ -f /etc/openwrt_release ] || fail "This package requires OpenWrt"
  bin=/usr/bin/wushang-agent
  init=/etc/init.d/wushang-agent
else
  [ -d /run/systemd/system ] || fail "This package requires systemd"
  bin=/usr/local/bin/wushang-agent
  init=/etc/systemd/system/wushang-agent.service
fi
[ ! -e "$bin" ] && [ ! -e "$init" ] || fail "Uninstall the previous service first"
[ ! -L /etc/wushang ] || fail "Invalid configuration directory"
mkdir -p /etc/wushang
chown root:root /etc/wushang
chmod 700 /etc/wushang
config=/etc/wushang/config.toml
if [ ! -f "$config" ]; then
  printf '%s\n' \
    "host = \"$host\"" \
    "port = $port" \
    "management = false" \
    "processes = []" \
    "services = []" \
    "interfaces = []" \
    "disks = []" \
    "private_targets = []" > "$config"
fi
if [ ! -s /etc/wushang/device.token ]; then
  printf '%s\n' "$pairing_code" | ./wushang-agent pair "$config"
fi
sh install.sh
printf '%s\n' "Wushang Agent installed and paired with $panel_url"
