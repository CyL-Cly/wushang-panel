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
- 展示与管理分离：公开展示首页和需要登录的管理后台使用独立前端。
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

- 管理后台：`http://127.0.0.1:8008/dashboard/`
- 展示首页：`http://127.0.0.1:8008/`

生产环境必须配置直接 TLS 或同源 TLS 反向代理，并仅向客户端开放 HTTPS/WSS 入口。`force_auth: true` 可要求展示首页也先登录。证书、Nginx WebSocket 透传、真实 IP 请求头及排障说明见[部署文档](docs/deployment.md)。

### 3. 配对设备

1. 登录管理后台，在服务器列表选择「添加服务器」并填写名称。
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
