# 无伤监控面板接入 MyWeb 统一登录

[返回首页](../README.md) · [部署与排障](deployment.md)

## 登记客户端

在统一认证站登记保密客户端 `wushang`，启用 PKCE S256 和应用授权。将回调设为 `https://面板域名/api/sso/callback`，主动注销地址为 `https://面板域名/api/sso/backchannel-logout`。反代须保留 Host 和 HTTPS 协议信息，访问日志请对回调省略参数。

## 配置环境变量

通过 systemd 的受限 EnvironmentFile 配置下列变量。密钥文件仅允许 root 读写。

| 变量 | 值 |
| --- | --- |
| WUSHANG_MYWEB_ISSUER | 统一认证站 HTTPS 源地址，不带尾斜杠 |
| WUSHANG_MYWEB_ORIGIN | 面板 HTTPS 源地址，不带尾斜杠 |
| WUSHANG_MYWEB_SECRET | 本应用独享的客户端密钥 |
| WUSHANG_MYWEB_SUBJECT | 获准使用面板管理员账号的唯一 MyWeb 用户 ID |

## 登录与退出

只有指定用户 ID 能登录本地 ID 为 1 且仍为管理员的账号。未配置时保留密码登录。两个站点应处于同一站点域下，浏览器在隐藏框架中执行 prompt=none，面板后端兑换授权码并查询用户身份。浏览器无法静默授权时，可在登录页主动选择统一登录或使用密码。

面板退出会在当前浏览器会话中暂停自动登录。主动点击统一登录成功后恢复。认证站签名注销只撤销对应的 MyWeb 登录，不影响密码登录。

## 维护 SDK

面板使用 myweb 仓库 `d495d74` 的 `sdk/go`，随项目存放在 [`third_party/myweb-sso`](../third_party/myweb-sso)。更新时同步 SDK 的 go.mod 和非测试 Go 文件，再运行面板控制器测试。
