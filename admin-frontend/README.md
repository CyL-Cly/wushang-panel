# 无伤管理后台

React 管理后台挂载在 `/dashboard/`，提供服务器管理、任务管理器、应用商店和系统设置。完整打包见[无伤构建说明](../README.md#从源码构建)。

## 本地开发

在本目录使用 Node.js 24 和 npm。启动开发服务器前，先让本地后端监听 `127.0.0.1:8008`。

```sh
npm ci
npm run dev
```

## 检查与构建

```sh
npm run lint
npm test
npm run build
```

任务管理器端到端测试使用隔离的同源 HTTPS 实例、受信证书和已配对的 v2 Agent。设置 `E2E_SKIP_WEBSERVER=1`、`E2E_BASE_URL`、`E2E_SERVER_ID`、`E2E_ADMIN_USER` 和 `E2E_ADMIN_PASS` 后执行 `npm run e2e -- agent-dashboard.spec.ts`。测试报告可能包含隐私数据，请勿公开。
