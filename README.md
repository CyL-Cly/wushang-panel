# 无伤（Wushang Panel）

无伤是一套自托管的服务器监控面板。你可以在同一个首页查看多台设备的在线状态、资源用量、流量和历史曲线，登录后可配置服务探测、告警和通知，或打开任务管理器排查问题。

本仓库提供集中监控服务 `wushang-dashboard`。Go 后端内嵌 React 管理后台和展示站，运行时无需 Node.js。被监控设备安装 [Wushang Agent](https://github.com/CyL-Cly/wushang-agent)。管理单台 Linux 主机上的网站、证书和文件，请看 [无伤 Linux 服务器管理面板](https://github.com/CyL-Cly/wushang-agent#无伤-linux-服务器管理面板)。

> [!WARNING]
> v2 仅接受已配对的 v2 Agent。旧版用户请先阅读[离线升级与回滚](docs/migration.md)，不要直接覆盖生产目录或让 v2 打开旧数据库。

从 [GitHub Releases](https://github.com/CyL-Cly/wushang-panel/releases) 下载 Windows amd64、Linux amd64 或 Linux arm64 安装包。用同一版本的 `SHA256SUMS` 校验压缩包后解压。

## 快速开始

### 1. 初始化管理员

解压对应平台的软件包，或按下文[从源码构建](#从源码构建)。在只有运维账户可写的独立目录中执行以下命令，将 `myadmin` 换成你的管理员用户名。

| 平台 | 初始化空库 | 启动服务 |
| --- | --- | --- |
| Linux | `./wushang-dashboard -init myadmin` | `./wushang-dashboard` |
| Windows PowerShell | `.\wushang-dashboard.exe -init myadmin` | `.\wushang-dashboard.exe` |

按提示从标准输入提供 **12–72 字节**的密码。请使用私密终端，输入可能回显。没有默认账号或密码，正常运行要求数据库中恰好有一名管理员。

### 2. 配置 HTTPS 并启动

检查生成的 `data-v2/config.yaml`，保留自动生成的密钥。按[部署指南](docs/deployment.md)配置直接 TLS 或同机 HTTPS 反向代理，在原工作目录运行表中的启动命令。

默认 HTTP 监听 `127.0.0.1:8008`。通过 HTTPS 访问 `/dashboard/login` 登录，成功后返回首页 `/`。游客可查看公开服务器，设置 `force_auth: true` 可要求先登录。

### 3. 添加第一台服务器

1. 用目标设备可访问的 HTTPS 地址登录无伤。点击「添加服务器」，填写服务器名称，选择「生成安装命令」。
2. 选择 Linux x86_64、Windows x64 或 OpenWrt ARM64。核对面板地址和平台，再在目标设备上按提示执行。**Linux 非交互安装默认还会启用本机管理面板**。仅需监控时，请按 [Agent 手动配对说明](https://github.com/CyL-Cly/wushang-agent#接入无伤监控面板) 配对，在解压目录执行 `sh install.sh --no-panel`。
3. 回到服务器列表，确认节点在线并有指标更新，再配置分组、HTTP/TCP/ICMP 探测和告警。

安装命令含有十分钟内有效的一次性配对码。请勿分享命令、截图或终端历史。未使用的码可在对话框中撤销。配对后每台设备持有独立凭据，删除节点会撤销对应凭据。

## 文档导航

| 需要做什么 | 文档 |
| --- | --- |
| 配置 HTTPS、反向代理和备份 | [部署与排障](docs/deployment.md) · [离线升级与回滚](docs/migration.md) |
| 管理登录和权限 | [MyWeb 统一登录](docs/myweb-sso.md) · [安全说明](SECURITY.md) |
| 排查设备问题、更新 Agent | [任务管理器](docs/usage.md#任务管理器) · [检查更新](docs/usage.md#主动检查-agent-更新) · [安装千问办公](docs/usage.md#手动安装千问办公) |
| 设置监控与通知 | [告警中心](docs/usage.md#告警中心) · [SSH 登录](docs/usage.md#ssh-登录与异地通知) · [网站访问 IP](docs/usage.md#网站访问-ip) |
| 管理网络设备和软件源 | [OpenWrt 网络仪表盘](docs/usage.md#openwrt-网络仪表盘) · [托管应用商店](docs/usage.md#托管应用商店) |
| 开发与联调 | [架构与协议](docs/architecture.md) · [管理后台](admin-frontend/README.md) · [展示站](user-frontend/README.md) |

## 从源码构建

为缩短编译时间，按下表选择编译环境。下方命令适用于 Go Dashboard，Agent 请看[发布指南](https://github.com/CyL-Cly/wushang-agent/blob/main/docs/release.md)。

| 编译目标 | 编译环境 |
| --- | --- |
| Go Dashboard（Windows 和 Linux） | **本机** |
| Linux Agent（含服务器管理面板）、OpenWrt Agent | **CNB** |
| Windows Agent | **GitHub Actions** |

### 环境要求

- Go 1.27.1（与发布构建一致）
- CGO C 编译器
- Node.js 24 与 npm
- pnpm 11.5.1
- Windows 构建还需要在 `PATH` 中提供 GCC 和支持 ZIP 的 `tar.exe`

### 构建命令

在本仓库根目录运行对应的脚本，Windows x64 用 [`build.cmd`](build.cmd)，Linux amd64 / arm64 用 [`sh build.sh`](build.sh)。

脚本会构建两套前端，将产物复制到 `cmd/dashboard/`，再编译无伤监控服务并生成 `dist/` 下的软件包与 SHA-256 摘要。直接执行 `go build` 不会构建前端，请用上述脚本制作发布包。

### Docker

```sh
docker build -t wushang-panel .
```

Dockerfile 使用多阶段构建。容器以 UID 10001 运行，数据目录为 `/app/data-v2`。挂载卷必须允许该 UID 写入。首次正常运行前仍需初始化管理员，并配置监听地址与 TLS，只发布 TLS 端口。

## 测试

```sh
go test ./...
go vet ./...
npm --prefix admin-frontend test
pnpm --dir user-frontend test
```

也可以单独检查两套前端。

```sh
npm --prefix admin-frontend run lint
pnpm --dir user-frontend run check
pnpm --dir user-frontend run build
```

测试覆盖不代表已经完成生产验收。OpenWrt 与其他平台的实测范围以 Agent 仓库中的验证记录为准。

## 许可与来源

本项目是基于 Nezha Monitoring、Nezha Admin Frontend 和 nezha-dash 的二次开发版本，不是上游项目的官方发布版。各组件许可与修改说明见 [LICENSE](LICENSE)、[NOTICE](NOTICE)、[admin-frontend/LICENSE](admin-frontend/LICENSE) 和 [user-frontend/LICENSE](user-frontend/LICENSE)。
