package singleton

import (
	"fmt"

	"gorm.io/gorm"

	"github.com/CyL-Cly/wushang-panel/model"
)

const codexRMServerInstallScript = `#!/usr/bin/env bash
set -euo pipefail

if [[ "$(id -u)" != "0" ]]; then
  echo "请使用 root 权限运行安装脚本" >&2
  exit 1
fi

machine="$(uname -m)"
if [[ "$machine" != "x86_64" && "$machine" != "amd64" ]]; then
  echo "CodexRM Server 预编译包目前仅支持 x86_64/amd64，当前架构：$machine" >&2
  exit 1
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

archive="$work/codexrm-server.tar.gz"
proxy_url="https://v4.gh-proxy.org/https://github.com/CyL-Cly/CodexRM/releases/download/261206/CodexRM-261206-linux-amd64-server.tar.gz"
origin_url="https://github.com/CyL-Cly/CodexRM/releases/download/261206/CodexRM-261206-linux-amd64-server.tar.gz"
expected_sha256="d8d659fdb3f2c53be288c36d3ef5a191ee8dc2436af0c91cdabe4a0b842700ad"

echo "正在下载 CodexRM Server v1.7.0 (261206)..."
if ! curl -fSL --retry 3 --connect-timeout 20 -o "$archive" "$proxy_url"; then
  echo "加速源下载失败，回退至 GitHub 官方源..."
  curl -fSL --retry 3 --connect-timeout 20 -o "$archive" "$origin_url"
fi

if command -v sha256sum >/dev/null 2>&1; then
  actual_sha256="$(sha256sum "$archive" | awk '{print $1}')"
  if [[ "$actual_sha256" != "$expected_sha256" ]]; then
    echo "SHA-256 校验失败：期望 $expected_sha256，实际 $actual_sha256" >&2
    exit 1
  fi
  echo "SHA-256 校验通过"
fi

mkdir -p "$work/pkg"
tar -xzf "$archive" -C "$work/pkg"
bash "$work/pkg/install-server.sh"

echo ""
echo "健康检查："
curl -fsS http://127.0.0.1:18080/api/v1/health || true
echo ""
echo "CodexRM Server 安装完成。注册密钥位于 /opt/codexrm/server.env（CODEXRM_ENROLL_KEY）。"
`

const codexRMServerUninstallScript = `#!/usr/bin/env bash
set -euo pipefail

if [[ "$(id -u)" != "0" ]]; then
  echo "请使用 root 权限运行卸载脚本" >&2
  exit 1
fi

if command -v systemctl >/dev/null 2>&1; then
  systemctl disable --now codexrm-server-update.timer 2>/dev/null || true
  systemctl disable --now codexrm.service 2>/dev/null || true
  rm -f /etc/systemd/system/codexrm-server-update.timer \
        /etc/systemd/system/codexrm-server-update.service \
        /etc/systemd/system/codexrm.service
  systemctl daemon-reload || true
fi

rm -rf /opt/codexrm/bin /opt/codexrm/web
echo "CodexRM Server 已卸载（数据与配置 /opt/codexrm/data、/opt/codexrm/server.env 已保留）。"
`

const codexRMAgentInstallScript = `#!/usr/bin/env bash
set -euo pipefail

if [[ "$(id -u)" != "0" ]]; then
  echo "请使用 root 权限运行安装脚本" >&2
  exit 1
fi

machine="$(uname -m)"
case "$machine" in
  x86_64|amd64)
    arch="amd64"
    expected_sha256="fdeda95809d03477b5cf707b332a09306b95895dff7ff12879ad05dc900de285"
    ;;
  aarch64|arm64)
    arch="arm64"
    expected_sha256="af65fbd4380f5d4b6c531c2f37114f20d612aa6c71dc3a0b0d533b7fd0347953"
    ;;
  *)
    echo "CodexRM Agent 预编译包暂不支持当前架构：$machine" >&2
    exit 1
    ;;
esac

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

archive="$work/codexrm-agent.tar.gz"
filename="CodexRM-261206-linux-${arch}-agent.tar.gz"
proxy_url="https://v4.gh-proxy.org/https://github.com/CyL-Cly/CodexRM/releases/download/261206/${filename}"
origin_url="https://github.com/CyL-Cly/CodexRM/releases/download/261206/${filename}"

echo "正在下载 CodexRM Agent v1.7.0 (${arch}, 261206)..."
if ! curl -fSL --retry 3 --connect-timeout 20 -o "$archive" "$proxy_url"; then
  echo "加速源下载失败，回退至 GitHub 官方源..."
  curl -fSL --retry 3 --connect-timeout 20 -o "$archive" "$origin_url"
fi

if command -v sha256sum >/dev/null 2>&1; then
  actual_sha256="$(sha256sum "$archive" | awk '{print $1}')"
  if [[ "$actual_sha256" != "$expected_sha256" ]]; then
    echo "SHA-256 校验失败：期望 $expected_sha256，实际 $actual_sha256" >&2
    exit 1
  fi
  echo "SHA-256 校验通过"
fi

mkdir -p "$work/pkg"
tar -xzf "$archive" -C "$work/pkg"

if [[ ! -f "$work/pkg/codexrm-agent" ]]; then
  echo "压缩包内未找到 codexrm-agent 可执行文件" >&2
  exit 1
fi

install -d -m 0755 /opt/codexrm-agent /opt/codexrm-agent/bin
install -d -m 0700 /opt/codexrm-agent/.state
install -m 0755 "$work/pkg/codexrm-agent" /opt/codexrm-agent/bin/.codexrm-agent.new
mv -fT /opt/codexrm-agent/bin/.codexrm-agent.new /opt/codexrm-agent/bin/codexrm-agent
ln -sfn /opt/codexrm-agent/bin/codexrm-agent /usr/local/bin/codexrm-agent

cat >/etc/systemd/system/codexrm-agent.service <<'EOF'
[Unit]
Description=CodexRM Linux Agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/codexrm-agent
ExecStart=/opt/codexrm-agent/bin/codexrm-agent --loopback-settings --config /opt/codexrm-agent/.state/connection.json
Restart=on-failure
RestartSec=3
TimeoutStopSec=15

[Install]
WantedBy=multi-user.target
EOF

if command -v systemctl >/dev/null 2>&1; then
  systemctl daemon-reload
  systemctl enable --now codexrm-agent.service
fi

/opt/codexrm-agent/bin/codexrm-agent --version || true
echo "CodexRM Agent 安装完成。本地设置页凭据位于 /opt/codexrm-agent/.state/settings-access.json。"
`

const codexRMAgentUninstallScript = `#!/usr/bin/env bash
set -euo pipefail

if [[ "$(id -u)" != "0" ]]; then
  echo "请使用 root 权限运行卸载脚本" >&2
  exit 1
fi

if command -v systemctl >/dev/null 2>&1; then
  systemctl disable --now codexrm-agent.service 2>/dev/null || true
  rm -f /etc/systemd/system/codexrm-agent.service
  systemctl daemon-reload || true
fi

rm -f /usr/local/bin/codexrm-agent
rm -rf /opt/codexrm-agent/bin
echo "CodexRM Agent 已卸载（配置目录 /opt/codexrm-agent/.state 已保留）。"
`

func SeedDefaultAppStoreApps(db *gorm.DB) error {
	var count int64
	if err := db.Model(&model.AppStoreApp{}).Count(&count).Error; err != nil {
		return fmt.Errorf("count app store apps: %w", err)
	}
	if count > 0 {
		return nil
	}

	defaults := []model.AppStoreApp{
		{
			Slug:             "codexrm-server",
			Name:             "CodexRM Server",
			Version:          "1.7.0",
			Category:         "CodexRM",
			Description:      "CodexRM 中继服务端（含 Web/PWA、配对认证与自动更新定时器），安装至 /opt/codexrm 并监听 127.0.0.1:18080。",
			Homepage:         "https://github.com/CyL-Cly/CodexRM",
			Arch:             "amd64",
			InstallType:      "script",
			InstallCommand:   codexRMServerInstallScript,
			UninstallCommand: codexRMServerUninstallScript,
			CheckPath:        "/opt/codexrm/bin/codexrm-server",
			ServiceName:      "codexrm",
			Enabled:          true,
			SortOrder:        10,
		},
		{
			Slug:             "codexrm-agent",
			Name:             "CodexRM Agent",
			Version:          "1.7.0",
			Category:         "CodexRM",
			Description:      "CodexRM Linux 连接器（支持无桌面本地设置页、OneBot 11、微信机器人及远程操作本地 Codex），安装至 /opt/codexrm-agent。",
			Homepage:         "https://github.com/CyL-Cly/CodexRM",
			Arch:             "amd64,arm64",
			InstallType:      "script",
			InstallCommand:   codexRMAgentInstallScript,
			UninstallCommand: codexRMAgentUninstallScript,
			CheckPath:        "/opt/codexrm-agent/bin/codexrm-agent",
			ServiceName:      "codexrm-agent",
			Enabled:          true,
			SortOrder:        20,
		},
	}

	if err := db.Create(&defaults).Error; err != nil {
		return fmt.Errorf("seed default app store apps: %w", err)
	}
	return nil
}
