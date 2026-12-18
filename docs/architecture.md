# 架构与任务管理器

- 设备使用一次性配对码通过 HTTPS POST `/api/v2/agent/pair` 换取独立凭据，面板存摘要。`/api/v2/agent/connect` 为二进制 WSS，子协议 `wushang-v2`。首包 `Hello(version=2)`，随后 `Welcome` 提供连接实例 ID。新会话取代旧会话，不接收 v1 的注册、心跳或通用任务。协议以 Agent 的 `protocol/wushang.proto` 为准，同步本仓库副本，运行 `protoc -I. --go_out=. --go_opt=paths=source_relative protocol/wushang.proto` 后更新两端摘要。双方都测试 `0a020802`。
- `cmd/dashboard/controller/agent_v2.go` 管理配对与连接；`metrics_v2.go` 和 `geo_v2.go` 连接原有监控、流量、地址变动与历史逻辑。`task_manager.go` 合并订阅、组装分块和增量、管理操作请求与审计。详情由已登录同源管理员通过 WebSocket 订阅。公开首页只使用现有展示模型，不订阅这些表。整机数据写 TSDB，服务探测分 HTTP/TCP/ICMP。外网 IP 来自当前设备连接，不保证双栈地址同时可见。
- Alt+1 至 Alt+9 切换栏目，Ctrl+F 搜索。点击表头排序，右键复制字段，列偏好保留在当前浏览器。进程页默认按应用分组，点击箭头展开，点击行查看详情。I/O 为读取和写入速率之和。也可切换到进程树或平铺视图。性能页选择设备和 CPU 核心，服务及启动页按本地授权显示可用按钮，连接页可筛选 TCP/UDP、地址族或状态，双击定位进程。组件页列出设备上报的硬件，设置页调整主题及刷新间隔，关于页显示主机和 Agent 信息。
- 实时订阅默认每秒刷新。页面隐藏后，刷新间隔至少为 5 秒，恢复可见时回到用户选择的间隔。暂停状态跨可见性切换保留。系统历史的定时查询从前台每 30 秒一次调整为后台每 120 秒一次。
- 历史页分别查看系统历史与进程观察。只有打开进程或进程观察时才收集进程明细。每个标签页按设备会话及实例键在内存最多保留 1500 个实例、每个不超过 740 点。窗口为 30 分钟，前 10 分钟精度较高，刷新页面即丢失。系统历史的长周期粒度比实时曲线粗。
- 操作使用登录 Cookie、CSRF 和单独的 POST，按 UUID 去重。设备按面板切换只读或可控。开启远程控制后，进程、服务和服务自启动无需逐项授权。面板按 Agent 上报的可用操作显示按钮，执行前复核会话、当前快照和对象身份。响应未知时不自动重试，先刷新确认。操作审计保留 90 天，界面显示最近 200 条中的当前设备记录。退出时撤销会话，订阅按秒校验。
- 管理员手动提交 `POST /api/v2/servers/:id/install-qwenwork`，请求体只含 UUID v4 字段 `id`。仅向开启远程控制并声明 `install-qwenwork-v1` 的 Windows 会话下发 `INSTALL_QWENWORK`，不接受路径、下载地址或命令行参数。返回 202 后通过 `GET /api/v2/servers/:id/operations/:requestId` 查询结果。安装等待上限为 45 分钟，其他管理操作仍为 15 秒。
- 源码分工：`admin-frontend/src/routes/task-manager.tsx`、`src/components/task-{table,charts}.tsx`、`src/hooks/useMonitor.ts` 和 `src/lib/task.ts` 负责详细浏览和内存历史。`user-frontend` 用独立 Vite 构建，保留本地国旗资源。产物嵌入 `cmd/dashboard` 的两份 dist，不从其他仓库下载页面。
