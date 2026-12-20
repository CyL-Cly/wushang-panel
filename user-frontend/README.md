# 无伤展示站

展示站挂载在 `/`。游客可查看公开服务器，管理员登录后可在同一首页打开告警中心、任务管理器和系统管理。后台源码见[管理后台](../admin-frontend/README.md)。

## 本地开发

在本目录使用 Node.js 24 和 pnpm 11.5.1。开发服务器默认将 `/api/v1/` 请求代理到 `http://localhost:8008`。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

## 检查与构建

```sh
pnpm check
pnpm test
pnpm build
```

[完整构建](../README.md#从源码构建)会将展示站和管理后台一同嵌入服务端程序。[交互原型](prototype/README.md)只使用模拟数据，独立运行。

本项目基于 nezha-dash 二次开发，来源及许可见 [NOTICE](../NOTICE) 和 [LICENSE](LICENSE)。
