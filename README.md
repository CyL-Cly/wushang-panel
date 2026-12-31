# 无伤（Wushang Panel）

无伤是一套自托管的服务器监控面板。你可以在同一个首页查看多台设备的在线状态、资源用量、流量和历史曲线，登录后可配置服务探测、告警和通知，或打开任务管理器排查问题。

本仓库提供集中监控服务 `wushang-dashboard`。Go 后端内嵌 React 管理后台和展示站，运行时无需 Node.js。被监控设备安装 [Wushang Agent](https://github.com/CyL-Cly/wushang-agent)。管理单台 Linux 主机上的网站、证书和文件，请看 [无伤 Linux 服务器管理面板](https://github.com/CyL-Cly/wushang-agent#无伤-linux-服务器管理面板)。

> [!WARNING]
> v2 仅接受已配对的 v2 Agent。旧版用户请先阅读[离线升级与回滚](docs/migration.md)，不要直接覆盖生产目录或让 v2 打开旧数据库。

从 [GitHub Releases](https://github.com/CyL-Cly/wushang-panel/releases) 下载 Windows amd64、Linux amd64 或 Linux arm64 安装包。用同一版本的 `SHA256SUMS` 校验压缩包后解压。

## 功能预览

[跳到快速开始](#快速开始) · [查看使用指南](docs/usage.md)

![无伤监控概览，显示访问分布、资源使用率、网络流量和分组服务器卡片](docs/screenshots/overview.png)

以 9 台演示设备为例，首页有 8 台在线、1 台离线。展开分组可查看展示站和管理后台，截图中的设备与访问记录均为模拟数据。

<details>
<summary>节点详情、访问地图与界面外观</summary>

**服务器详情**　缩放历史曲线，对照当前负载、网络速率和硬件信息。

![服务器详情界面](docs/screenshots/detail.png)

**网站访问地图**　从世界地图切换到中国视图，按省份查看访问来源和目标节点。

![网站访问地图界面](docs/screenshots/china.png)

**外观设置**　选择主题和页面背景。

![外观设置界面](docs/screenshots/appearance.png)

**深色主题**　在深色界面查看同一组节点的状态和流量。

![深色主题界面](docs/screenshots/dark.png)

</details>

<details>
<summary>添加服务器、分组与动态域名解析</summary>

**安装与配对**　先填写服务器名称。生成的安装命令含一次性配对码，请妥善保管。

![安装与配对界面](docs/screenshots/pair.png)

**服务器管理**　核对节点状态、Agent 版本和分组，可逐台或批量检查更新。

![服务器管理界面](docs/screenshots/d-servers.png)

**服务器分组**　按生产服务、边缘网络和内部工具组织节点。

![服务器分组界面](docs/screenshots/d-server-group.png)

**动态域名解析**　查看各服务商的域名、地址类型和重试设置。

![动态域名解析界面](docs/screenshots/d-ddns.png)

</details>

<details>
<summary>服务状态与 HTTP、TCP、ICMP 探测</summary>

**服务监控**　对照近 30 天的可用率和响应时间。

![服务监控界面](docs/screenshots/service.png)

**探测配置**　查看各项探测的目标、类型、间隔和通知组。

![探测配置界面](docs/screenshots/d-service.png)

</details>

<details>
<summary>告警规则、异常处理与通知</summary>

**告警规则**　按指标定义触发阈值、持续时间和接收通知的组。

![告警规则界面](docs/screenshots/rules.png)

**当前异常**　确认磁盘容量告警，或按需临时静默。

![当前异常界面](docs/screenshots/alerts.png)

**历史告警**　追溯异常开始时间、持续时长和恢复时间。

![历史告警界面](docs/screenshots/events.png)

**通知渠道**　集中管理 Webhook、钉钉和 Server 酱。

![通知渠道界面](docs/screenshots/d-notification.png)

**通知组**　将多个渠道组合成值班组，供探测和告警规则使用。

![通知组界面](docs/screenshots/d-notification-group.png)

</details>

<details>
<summary>任务管理器、进程、性能与网络连接</summary>

**选择设备**　从在线节点进入任务管理器。

![选择设备界面](docs/screenshots/tasklist.png)

**进程**　对照各进程的 CPU、内存和磁盘读写量。图中节点为只读模式。

![进程界面](docs/screenshots/d-task-manager.png)

**性能**　观察 CPU 曲线，在侧栏切换到内存、磁盘、网卡或 GPU。

![性能界面](docs/screenshots/performance.png)

**服务**　按服务查看进程号、运行状态和说明。

![服务界面](docs/screenshots/units.png)

**启动项**　检查服务自启方式和来源。

![启动项界面](docs/screenshots/startup.png)

**网络连接**　按进程核对协议、本地端口和远端地址。

![网络连接界面](docs/screenshots/connections.png)

</details>

<details>
<summary>SSH 登录、异地通知与网站访问 IP</summary>

**SSH 登录**　设置常用登录地和通知组，核对登录来源及通知结果。

![SSH 登录界面](docs/screenshots/ssh.png)

**访问 IP**　按地址或地区筛选，查看访问次数和最近访问时间。

![访问 IP界面](docs/screenshots/access.png)

</details>

<details>
<summary>OpenWrt 网络、远程开机与在线时钟</summary>

**网络仪表盘**　查看上行链路、路由器负载和无线网络路径。

![网络仪表盘界面](docs/screenshots/router.png)

**客户端与快捷远程开机**　查看设备在线状态、信号和流量，选择已保存的设备进行唤醒。

![客户端与快捷远程开机界面](docs/screenshots/clients.png)

**在线时钟**　选中客户端，查看一天内的在线时段和流量变化。

![在线时钟界面](docs/screenshots/clock.png)

</details>

<details>
<summary>系统管理、应用商店与访问控制</summary>

**系统管理**　从首页进入各项管理功能。

![系统管理界面](docs/screenshots/manage.png)

**托管应用商店**　查看应用版本、支持架构和目录发布状态。

![托管应用商店界面](docs/screenshots/d-app-store.png)

**系统设置**　配置站点名称、语言和自定义内容。

![系统设置界面](docs/screenshots/d-settings.png)

**在线用户**　查看当前连接的来源和建立时间。

![在线用户界面](docs/screenshots/d-online-user.png)

**Web 应用防火墙**　查看拦截原因、次数和最近拦截时间。

![Web 应用防火墙界面](docs/screenshots/d-waf.png)

**个人信息**　查看账号资料和登录地址。

![个人信息界面](docs/screenshots/d-profile.png)

</details>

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

Agent 只从 GitHub Releases 更新，国内优先使用 https://gh-proxy.com/ 前缀。下方命令适用于 Go Dashboard，Agent 请看[发布指南](https://github.com/CyL-Cly/wushang-agent/blob/main/docs/release.md)。

| 编译目标 | 编译环境 |
| --- | --- |
| Go Dashboard（Windows 和 Linux） | **本机** |
| Linux Agent（含服务器管理面板）、OpenWrt Agent | **GitHub Actions** |
| Windows Agent | **本机 Windows** |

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
