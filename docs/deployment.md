# 部署

在 `data-v2/config.yaml` 中配置直接 TLS，以下用于本机联调，合并到现有配置而非替换整份文件：

```yaml
listen_host: 127.0.0.1
listen_port: 8008
https:
  listen_port: 8443
  tls_cert_path: /etc/wushang/tls/fullchain.pem
  tls_key_path: /etc/wushang/tls/key.pem
force_auth: true
```

设备直连时改为目标监听地址，并用主机防火墙隔离明文端口。证书必须与主机名匹配，自签名 CA 需在浏览器和 Agent 所在设备上显式信任。不要将私钥复制到 Agent。

也可在同一主机的 TLS 站点使用以下 Nginx 配置（示意）：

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

排障：401 检查登录、过期配对码和设备凭据；403 检查 TLS、同源、CSRF 与会话；409 表示请求重复或目标已变化；503 表示节点未连接。无曲线请检查磁盘空间、时间同步、TSDB 目录和可用指标。数据库默认位于 `data-v2/sqlite.db`，TSDB 默认在其同级 `metrics-v2/`，保留 30 天。日常备份请停写后同时备份配置、SQLite 和 TSDB。
