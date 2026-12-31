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
  linux)
    asset=wushang-agent-linux-amd64.tar.gz
    release_platform=linux-amd64
    minimum_agent_version=2.3.7 ;;
  openwrt)
    asset=wushang-agent-openwrt-25.12-arm64.tar.gz
    release_platform=openwrt-25.12-arm64
    minimum_agent_version=2.2.13 ;;
  *) fail "Unsupported platform: $platform" ;;
esac

# Release signing key (Ed25519). Must stay identical to src/app/update.cpp.
release_pubkey='-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAq5BQEbUjGyZ+h2XFjAE969nTQhdW7aWZ/HoE9CnTZJg=
-----END PUBLIC KEY-----'
github=https://github.com/CyL-Cly/wushang-agent/releases
defaultRegion='auto'
region=${WUSHANG_UPDATE_REGION:-$defaultRegion}
if [ "$region" = auto ]; then
  zone=${TZ:-$(cat /etc/timezone 2>/dev/null || readlink /etc/localtime 2>/dev/null || true)}
  case "$zone" in
    *Asia/Shanghai|*Asia/Chongqing|*Asia/Harbin|*Asia/Urumqi|*PRC|CST-8) region=cn ;;
  esac
fi
primary=$github
fallback=https://gh-proxy.com/$github
if [ "$region" = cn ]; then
  primary=$fallback
  fallback=$github
fi
manifest=wushang-agent-$release_platform.archive.manifest

fetch_url() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --proto '=https' --proto-redir '=https' --max-redirs 5 --retry 2 \
      --connect-timeout 15 --max-time 600 "$1" -o "$2"
  elif command -v wget >/dev/null 2>&1; then
    wget -q --max-redirect=5 --tries=2 --timeout=15 "$1" -O "$2"
  else
    fail "curl or wget is required"
  fi
}

fetch_release() {
  fetch_url "$primary/$1/$2" "$2" || fetch_url "$fallback/$1/$2" "$2"
}

# Numeric stable release comparison; never execute a previously signed but
# now vulnerable build. Keep floors synchronized with agent_security.go.
security_version_allowed() {
  awk -v candidate="$1" -v floor="$2" 'BEGIN {
    if (split(candidate, c, /[.]/) != 3 || split(floor, f, /[.]/) != 3) exit 1
    for (i=1; i<=3; i++) {
      if (c[i] !~ /^(0|[1-9][0-9]*)$/ || length(c[i]) > 10 || c[i]+0 > 4294967295) exit 1
    }
    for (i=1; i<=3; i++) {
      if (c[i]+0 > f[i]+0) exit 0
      if (c[i]+0 < f[i]+0) exit 1
    }
    exit 0
  }'
}

# Authenticate the archive with the pinned release key *before* anything is
# unpacked or executed. The manifest is 64 raw signature bytes followed by
# "wushang-archive-v1 <platform> <version> <size> <sha256>".
verify_release() {
  command -v openssl >/dev/null 2>&1 || fail "openssl is required to verify the release signature"
  command -v sha256sum >/dev/null 2>&1 || fail "sha256sum is required to verify the release"
  manifest_bytes=$(wc -c < "$manifest" | tr -d ' ')
  [ "$manifest_bytes" -gt 64 ] && [ "$manifest_bytes" -le 512 ] || fail "Invalid release manifest"
  dd if="$manifest" of=manifest.sig bs=1 count=64 2>/dev/null
  dd if="$manifest" of=manifest.meta bs=1 skip=64 2>/dev/null
  printf '%s\n' "$release_pubkey" > release-pub.pem
  openssl pkeyutl -verify -rawin -pubin -inkey release-pub.pem -in manifest.meta -sigfile manifest.sig >/dev/null 2>&1 ||
    fail "Release signature verification failed; refusing to install (OpenSSL 3.0+ with Ed25519 is required)"
  set -- $(cat manifest.meta)
  [ "$#" -eq 5 ] || fail "Invalid release metadata"
  [ "$1" = wushang-archive-v1 ] || fail "Unexpected release manifest type"
  [ "$2" = "$release_platform" ] || fail "Release manifest belongs to a different platform"
  security_version_allowed "$3" "$minimum_agent_version" || fail "Agent security update required: signed release below $minimum_agent_version"
  case "$4" in ''|*[!0-9]*) fail "Invalid release size" ;; esac
  case "$5" in ''|*[!0-9a-f]*) fail "Invalid release checksum" ;; esac
  [ "${#5}" -eq 64 ] || fail "Invalid release checksum"
  fetch_release "download/$platform-v$3" "$asset"
  [ "$4" = "$(wc -c < "$asset" | tr -d ' ')" ] || fail "Archive size does not match the signed manifest"
  [ "$5" = "$(sha256sum "$asset" | cut -d' ' -f1)" ] || fail "Archive checksum does not match the signed manifest"
}

# Reject archives that could write outside the extraction directory, carry links
# or exceed the unpacked size budget, before a single byte is extracted.
check_listing() {
  while IFS= read -r entry; do
    case "$entry" in
      /*|*..*) fail "Unsafe path in release archive: $entry" ;;
      ./*) entry=${entry#./} ;;
    esac
    case "$entry" in
      ''|*/) ;;
      */*) fail "Nested path in release archive: $entry" ;;
      *) ;;
    esac
  done < "$1"
  awk '
    { type = substr($1, 1, 1); total += $3 + 0;
      if (type != "-" && type != "d") { printf "unsafe entry type: %s\n", $0; exit 1 } }
    END { if (total > 536870912) { printf "unpacked archive too large: %d bytes\n", total; exit 1 } }
  ' "$2" || fail "Unsafe release archive structure"
}

inspect_archive() {
  tar -tzf "$asset" > archive.list 2>/dev/null || fail "Cannot read the release archive"
  [ -s archive.list ] || fail "Empty release archive"
  tar -tzvf "$asset" > archive.verbose 2>/dev/null || fail "Cannot inspect the release archive"
  check_listing archive.list archive.verbose
}

umask 077
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
fetch_release latest/download "$manifest"
verify_release
inspect_archive
mkdir package
tar -xzf "$asset" -C package || fail "Cannot unpack the release archive"
cd package
[ -f wushang-agent ] && [ ! -L wushang-agent ] || fail "Release archive does not contain the agent binary"
sha256sum -c SHA256SUMS >/dev/null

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
