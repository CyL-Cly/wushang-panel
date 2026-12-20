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

面板只信任回环对端的 `X-Forwarded-Proto: https`。仅在 HTTP 后端不能被客户端直连、反代覆盖了对应头的情况下设置 `web_real_ip_header` 和 `agent_real_ip_header` 为 `X-Real-IP`。否则客户端地址来自直连对端，内网地址不会触发公网地理位置更新。不得记录 `Authorization`、`X-Pairing-Code`、Cookie。WebSocket 需透传 `Sec-WebSocket-Protocol`，不要改写 Origin 或将 API 回退到 SPA。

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
