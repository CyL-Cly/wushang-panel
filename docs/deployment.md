# 部署无伤监控面板

[初始化管理员](../README.md#1-初始化管理员) · [MyWeb 统一登录](myweb-sso.md) · [升级与回滚](migration.md)

先选择 HTTPS 入口。直接 TLS 和同机反向代理任选一种。浏览器和 Agent 都要信任证书，证书中的主机名须与访问地址匹配。使用私有 CA 时，只分发 CA 证书，私钥留在服务端。

## 直接 TLS

把以下配置合并到 `data-v2/config.yaml`，保留已有密钥。示例只监听本机，HTTPS 端口为 `8443`。

```yaml
listen_host: 127.0.0.1
listen_port: 8008
https:
  listen_port: 8443
  tls_cert_path: /etc/wushang/tls/fullchain.pem
  tls_key_path: /etc/wushang/tls/key.pem
force_auth: true
```

设备直连时将 `listen_host` 改为设备可达的监听地址。HTTP 和 HTTPS 共用这个地址，需用防火墙隔离明文端口 `8008`。例如 HTTPS 地址为 `https://monitor.example.com:8443` 时，登录页为 `https://monitor.example.com:8443/dashboard/login`。

## 同机 Nginx 反向代理

保留后端默认监听地址 `127.0.0.1:8008`，由同机 Nginx 终止 TLS。将 `map` 和 `location` 分别放入已有的 `http` 和 HTTPS `server` 块。

```nginx
# http 块
map $http_upgrade $ws_connection { default upgrade; '' close; }
# 相应 HTTPS server 块中
location / {
    proxy_pass http://127.0.0.1:8008;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $ws_connection;
    proxy_read_timeout 90s;
    proxy_buffering off;
    proxy_cache off;
}
```

只有回环对端或 `trusted_proxies` 中的反代可以设置 `X-Forwarded-Proto: https`。真实 IP 头仅对 `trusted_proxies` 生效，回环反代也需要显式配置。直连部署保持列表为空。使用上面的本机反代时，可在 YAML 中设置

```yaml
trusted_proxies: ["127.0.0.1/32", "::1/128"]
web_real_ip_header: X-Real-IP
agent_real_ip_header: X-Real-IP
```

只填写实际代理的 CIDR，并让入口代理覆盖客户端提供的头。多级代理使用 `X-Forwarded-For` 时从右往左选择第一个非受信地址。缺失或无法解析时使用连接对端。HTTPS 会话改用 `__Host-nz-jwt`，升级后原 HTTPS 登录需要重新认证。调试模式也不提供公开 pprof。

同一账号 5 分钟内最多连续尝试 8 次，登录全局每分钟最多 120 次，配对每个 IP 每分钟最多 15 次。自动封禁从同一 IP 的同类失败累计 5 次开始，最长 30 分钟，限于对应认证入口。手动封禁仍适用于全站。

不得记录 `Authorization`、`X-Pairing-Code`、Cookie。WebSocket 需透传 `Sec-WebSocket-Protocol`，不要改写 Origin 或将 API 回退到 SPA。

## 部署后检查

1. 通过对外 HTTPS 地址访问 `/dashboard/login`，登录后确认能返回首页。
2. [添加设备](../README.md#3-添加第一台服务器)，确认服务器列表显示在线，再打开任务管理器检查实时数据。
3. 如需限制首页访问，设置 `force_auth: true`，重启后用未登录的浏览器验证。

## 常见问题

| 现象 | 检查项 |
| --- | --- |
| 401 | 管理员会话、一次性配对码是否过期或已使用、设备凭据是否已撤销 |
| 403 | HTTPS、反代来源、同源请求、CSRF 和会话 |
| 409 | 是否重复提交，目标设备或进程是否已变化 |
| 503 | 节点连接状态、WSS 转发和 Agent 日志 |
| 没有历史曲线 | 磁盘空间、时钟同步、TSDB 目录权限和设备是否提供对应指标 |

## 数据与备份

默认配置文件是 `data-v2/config.yaml`，SQLite 数据库是 `data-v2/sqlite.db`。TSDB 默认在数据库同级的 `metrics-v2/`，保留 30 天。自定义路径时以服务的启动参数和实际配置为准。

停写后同时备份配置、SQLite（含 WAL/SHM）和 TSDB，限制备份访问权限。旧版迁移请先做[只读预览](migration.md)，迁移后需要重新配对设备。


### OAuth2 HTTPS origin requirement

Configure `dashboard_host` (exact hostname and optional port) or an exact additional
`reserved_hosts` entry before using OAuth2, and register its HTTPS callback URL
(`/api/v1/oauth2/callback`) with the identity provider. OAuth2 does not accept HTTP,
unconfigured hosts, or an untrusted proxy's forwarded protocol. Even a loopback
TLS-terminating proxy must be explicitly listed in `trusted_proxies` for OAuth2.
Previously begun OAuth2 flows must be restarted.

### Windows release builds
Windows Dashboard packages are built and tested on the local Windows workstation
with `build.cmd` and `go test -race ./...`. GitHub Actions builds/publishes only
the two Linux platforms. Upload the locally verified Windows archive and its
separate SHA-256 checksum as a new release asset without replacing existing
published assets; use `go version -m` to verify exact source revision and GOOS/GOARCH.
