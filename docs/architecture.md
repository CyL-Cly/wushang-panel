# 无伤监控面板架构与协议

[返回首页](../README.md) · [任务管理器使用说明](usage.md#任务管理器)

## 项目结构

| 目录 | 说明 |
| --- | --- |
| `cmd/dashboard/` | Dashboard 入口、HTTP/WSS 接口及内嵌前端 |
| `model/`、`service/`、`pkg/` | 数据模型、监控服务与公共组件 |
| `admin-frontend/` | React 管理后台，使用 npm 管理依赖 |
| `user-frontend/` | React 展示站，使用 pnpm 管理依赖 |
| `protocol/` | 与 Agent 同步的 v2 Protobuf 协议及摘要 |
| `docs/` | 架构、部署、使用、统一登录和迁移文档 |

`admin-frontend/src/routes/task-manager.tsx`、`admin-frontend/src/components/task-{table,charts}.tsx`、`admin-frontend/src/hooks/useMonitor.ts` 和 `admin-frontend/src/lib/task.ts` 负责详细浏览和内存历史。`user-frontend` 用独立 Vite 构建，保留本地国旗资源。产物嵌入 `cmd/dashboard` 的两份 dist，不从其他仓库下载页面。

## 设备配对与会话

设备使用一次性配对码通过 HTTPS POST `/api/v2/agent/pair` 换取独立凭据，面板存摘要。`/api/v2/agent/connect` 为二进制 WSS，子协议 `wushang-v3`。首包 `Hello(version=3)`，随后 `Welcome` 提供连接实例 ID。新会话取代旧会话，不接收 v1 的注册、心跳或通用任务。

## 数据与订阅

`cmd/dashboard/controller/agent_v2.go` 管理配对与连接。`metrics_v2.go` 和 `geo_v2.go` 连接原有监控、流量、地址变动与历史逻辑。`task_manager.go` 合并订阅、组装分块和增量、管理操作请求与审计。`server_status.go` 与 `/api/v1/ws/server` 提供服务器状态实时推送，`agent_update.go` 负责单台与批量检查 Agent 更新，`app_store.go` 提供 `/app-store/apps.json` 与启用的安装脚本，`openwrt_wol.go` 负责 OpenWrt 主 LAN 快捷远程开机。详情由已登录同源管理员通过 WebSocket 订阅。公开首页只使用现有展示模型，不订阅这些表。整机数据写 TSDB，服务探测分 HTTP/TCP/ICMP。外网 IP 来自当前设备连接，不保证双栈地址同时可见。

## 管理操作

管理操作使用登录 Cookie、CSRF 和单独的 POST，按 UUID 去重。面板按 Agent 上报的可用操作与本地远程控制开关显示动作，执行前复核会话、当前快照和对象身份。响应未知时不自动重试。操作审计保留 90 天，界面显示最近 200 条中的当前设备记录。退出时撤销会话，订阅按秒校验。

管理员手动提交 `POST /api/v2/servers/:id/install-qwenwork`，请求体只含 UUID v4 字段 `id`。仅向开启远程控制并声明 `install-qwenwork-v1` 的 Windows 会话下发 `INSTALL_QWENWORK`，不接受路径、下载地址或命令行参数。返回 202 后通过 `GET /api/v2/servers/:id/operations/:requestId` 查询结果。安装等待上限为 45 分钟，其他管理操作仍为 15 秒。

## 同步协议

以 [Agent 协议](https://github.com/CyL-Cly/wushang-agent/blob/main/protocol/wushang.proto) 为准。同步 [本仓库副本](../protocol/wushang.proto) 后，在仓库根目录重新生成 Go 代码。

```sh
protoc -I. --go_out=. --go_opt=paths=source_relative protocol/wushang.proto
```

更新两端的 `protocol/SHA256SUMS`，并在两端验证 Hello 黄金样例 `0a020802`。


## Mandatory Agent security baseline

The gateway requires security protocol 3 and the single release header
`X-Wushang-Agent-Release: 3/<platform>/<version>` at pairing and WSS admission.
The current minimum releases are Windows 2.2.12, Linux 2.3.7 and OpenWrt 2.2.13.
Old Agents cannot consume new pairing codes. Already paired agents using protocol
2 or a well-formed below-floor protocol 3 may establish a three-minute isolated
update-only connection. It sends Welcome and UpdateCheck immediately, replies to
heartbeats, and discards Host and State frames. No management, state persistence,
probe, snapshot, network settings or normal online stream is available. It
retries busy/failed checks at most every 65 seconds, respects the absolute grace
deadline, and disconnects if the Agent has not reconnected using the current
security protocol and minimum release. Devices without update-check support
require manual installation; malformed and unsupported handshakes are refused.
No old connection can evict a current authenticated session. The persisted
security-update requirement clears only on valid current-version admission.

Release installers verify signed archive metadata and enforce the same minimum
before extraction or execution. Publish signed Agent releases for all three
platforms **before** deploying this Dashboard. Installed devices with an enabled
signed updater can use it; protocol-3 Agents also initiate a signed update
check on an authenticated HTTP 426 response; an old device lacking an updater or with updates
disabled must be upgraded locally. No bypass or unsigned remote execution path
is provided. Version and protocol claims are not remote attestation: a stolen
credential or modified binary can lie, so the gateway still treats all frames
as untrusted.

For the next mandatory security release, update platform releases in Agent
`packaging/versions.json`, the Dashboard floor in `agent_security.go` and both
embedded installer floors, then rerun the TLS admission tests. If a client must
change its protocol behavior, increment the security protocol on both sides.
