# Wushang Panel

Wushang Panel 是一套自托管的服务器监控面板，由 Go 后端、React 管理后台和 React 展示站组成。两套前端在构建时嵌入同一个可执行文件，运行时不需要 Node.js 或外部前端服务。

Panel 仅支持完成配对的 [Wushang Agent v2](https://github.com/CyL-Cly/wushang-agent)。设备通过独立凭据和 WSS/Protobuf 协议连接，旧版 Agent 不能注册。

> [!WARNING]
> 当前为 2.0 开发版，尚未完成正式发布验收。不要直接覆盖生产目录或让 v2 使用旧数据库。升级旧数据前，请先阅读[离线升级与回滚](docs/migration.md)。

## 功能

- 服务器监控：在线状态、主机指标、流量、地址变化和历史曲线。
- 任务管理器：查看进程、性能、服务、启动项、网络连接及进程观察。
- 服务探测：HTTP、TCP、ICMP 监控，以及通知和告警规则。
- 设备管理：一次性配对码、按设备撤销凭据、分组与监控目标配置。
- 统一首页。游客可以查看公开服务器，登录后同一首页显示告警、任务管理器和系统管理入口。
- 单文件部署：前端、后端、SQLite 与 TSDB 访问逻辑集成在一个服务中。
- 本地权限边界：设备操作需要登录会话、CSRF 校验和 Agent 本地允许列表，不接受通用远程命令。

任务管理器的订阅、历史与操作细节见[架构与协议说明](docs/architecture.md)。

## 项目结构

| 目录 | 说明 |
| --- | --- |
| `cmd/dashboard/` | Dashboard 入口、HTTP/WSS 接口及内嵌前端 |
| `model/`、`service/`、`pkg/` | 数据模型、监控服务与公共组件 |
| `admin-frontend/` | React 管理后台，使用 npm 管理依赖 |
| `user-frontend/` | React 展示站，使用 pnpm 管理依赖 |
| `protocol/` | 与 Agent 同步的 v2 Protobuf 协议及摘要 |
| `docs/` | 架构、部署和迁移文档 |

## 快速开始

### 1. 初始化管理员

在只有运维账户可写的独立工作目录中运行：

```sh
wushang-dashboard -init myadmin
```

Windows 可执行文件名为 `wushang-dashboard.exe`。命令会从标准输入读取一次 **12–72 字节**的新密码，不提供默认账号或默认密码。请在私密终端中输入，或通过安全的标准输入管道传递。

初始化只适用于空数据库。正常运行要求数据库中有且只有一名管理员。

### 2. 配置并启动

初始化后检查 `data-v2/config.yaml`，保留自动生成的密钥，然后在同一工作目录启动：

```sh
wushang-dashboard
```

默认监听 `127.0.0.1:8008`：

- 登录入口 `http://127.0.0.1:8008/dashboard/login`，登录后返回首页。
- 监控首页 `http://127.0.0.1:8008/`

生产环境必须配置直接 TLS 或同源 TLS 反向代理，并仅向客户端开放 HTTPS/WSS 入口。`force_auth: true` 可要求展示首页也先登录。证书、Nginx WebSocket 透传、真实 IP 请求头及排障说明见[部署文档](docs/deployment.md)。

### 网站访问 IP

首页左上角显示访问地图。管理员可查看已定位的累计访问次数，点击中国或使用「中国」按钮切换省级视图，「世界」返回。颜色越深访问越多，流线按来源地和服务器所在地区合并，最多显示访问量最高的 32 条。服务器按 GeoIP 国家或地区示意，省级视图右侧列出主要目的地。流线是累计数据的动画，并非实时请求。没有管理员权限时仅展示可见服务器的分布。

管理员可在服务器详情打开「访问 IP」，开关默认关闭。启用前可以选择在线 API 或 ip2region 离线库。在线模式会将待查公网 IP 发送给 AA1，首次和后续每小时只要待查数量超过 1000，Agent 就会将整轮切为离线，并保持到手动切回。面板可查看实际方式、库状态、处理时间和错误信息。

按 IP 汇总整机日志，筛选支持 IP 或地区片段，访问次数可排序，每页 50 条。多面板共用同一份累计数据，任一启用中的连接要求离线时优先使用离线库。停用保留已收到的数据，删除服务器同步清理面板统计。旧 Agent 需更新后才能上报。

### 告警中心

先在「系统管理」中配置通知渠道和通知组，再到「告警中心」新建规则。可以选择多台服务器，并让规则自动覆盖将来新增的机器。一个通知组可包含多个渠道。

- 每 3 秒检查一次。「立即」在下一轮有效采样时判断。「持续时间」要求连续满足条件，采样中断会重置计时。未提供的读数不按 0 判断。
- 每台机器独立生成事件。开启「首次告警后停用整条规则」时，同一轮触发的机器分别通知，规则随后保持停用，直至手动开启。已触发的事件仍跟踪恢复状态。确认只标记事件，临时静默会抑制静默期内的恢复通知。
- 进程异常退出根据进程列表判断。首次发现指定进程后，所有同名进程消失会触发条件。采样无法区分主动关闭和崩溃。网络延迟取成功的 TCP 或 ICMP 探测平均值，丢包率按失败比例计算，窗口为最近 5 分钟内最多 20 个样本。
- 今日与本月流量按面板本地时间统计，包含尚未写入小时记录的增量。升级前已清理的记录无法补回。CPU 总览按在线机器平均，内存和磁盘按容量加权。
- 旧规则继续按原采样窗口、流量周期与触发模式运行，可在告警中心编辑兼容规则。

### 3. 配对设备

1. 登录后，在首页选择「添加服务器」并填写名称。
2. 复制十分钟有效的一次性配对码。
3. 在被监控设备上配置 Agent 的 `host`、`port` 和受信 CA，然后在设备本地完成配对。
4. 刷新服务器列表，按需设置分组、监控目标和告警。

不要在 URL、脚本或日志中保存配对码。删除服务器会同时撤销该设备凭据。Panel 不提供通用 Agent 密钥，也不会远程安装或升级 Agent。

## 从源码构建

### 环境要求

- Go 1.26.6（以 [go.mod](go.mod) 为准）
- CGO C 编译器
- Node.js 24 与 npm
- pnpm 11.5.1
- Windows 构建还需要在 `PATH` 中提供 GCC、`tar.exe` 和 PowerShell

### 构建命令

```cmd
:: Windows
build.cmd
```

```sh
# Linux amd64 / arm64
sh build.sh
```

脚本会构建两套前端，将产物复制到 `cmd/dashboard/`，再编译 Dashboard 并生成 `dist/` 下的软件包与 SHA-256 摘要。不要在空的 `dist` 目录上直接执行 `go build` 来制作发布包。

### Docker

```sh
docker build -t wushang-panel .
```

Dockerfile 使用多阶段构建。容器以 UID 10001 运行，数据目录为 `/app/data-v2`；挂载卷必须允许该 UID 写入。首次正常运行前仍需初始化管理员，并配置监听地址与 TLS，只发布 TLS 端口。

## 测试

```sh
go test ./...
go vet ./...
npm --prefix admin-frontend test
pnpm --dir user-frontend test
```

前端可单独执行完整检查：

```sh
npm --prefix admin-frontend run lint
pnpm --dir user-frontend run check
pnpm --dir user-frontend run build
```

测试覆盖不代表已经完成生产验收。OpenWrt 与其他平台的实测范围以 Agent 仓库中的验证记录为准。

## 数据、备份与升级

默认数据位于：

- 配置：`data-v2/config.yaml`
- SQLite：`data-v2/sqlite.db`
- TSDB：`data-v2/metrics-v2/`，默认保留 30 天

备份前应停止写入，并同时保存配置、SQLite（含 WAL/SHM）和 TSDB。旧版数据不能直接交给 v2 打开；迁移工具默认只读预览，只有明确指定管理员、目标新目录和 `-apply` 后才执行迁移。节点、设备凭据、旧会话和历史不会被自动继承，迁移后需要逐台重新配对。

完整的预览、应用与回滚步骤见[离线升级与回滚](docs/migration.md)。

## 安全说明

- 只向受信人员开放管理后台，使用单管理员、强密码和最小化 OAuth 回调配置。
- 必须使用 TLS，并隔离内部 HTTP、调试端口与数据目录。
- 配置中的会话、通知、DDNS 和 OAuth 密钥均属于机密；备份和日志也应限制访问。
- 反向代理不得记录 `Authorization`、`X-Pairing-Code`、Cookie 或私有接口请求体。
- Agent 的操作权限由设备本地策略最终约束，Panel 不能绕过该限制。

更多信息见 [SECURITY.md](SECURITY.md)。

## 许可与来源

本项目是基于 Nezha Monitoring、Nezha Admin Frontend 和 nezha-dash 的二次开发版本，不是上游项目的官方发布版。各组件许可与修改说明见 [LICENSE](LICENSE)、[NOTICE](NOTICE)、[admin-frontend/LICENSE](admin-frontend/LICENSE) 和 [user-frontend/LICENSE](user-frontend/LICENSE)。
