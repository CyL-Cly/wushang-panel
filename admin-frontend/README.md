# Wushang 2.0 管理前端

从本目录 `npm ci`、`npm test`、`npm run build`。完整构建从面板根目录用 `build.cmd` 或 `sh build.sh`，见 `../README.md`。任务管理器要求同源 HTTPS 后端及新配对的 C++ Agent。运行 `npm run e2e -- agent-dashboard.spec.ts` 前设置 `E2E_SKIP_WEBSERVER=1`、`E2E_BASE_URL`、`E2E_SERVER_ID`、`E2E_ADMIN_USER` 和 `E2E_ADMIN_PASS`，使用隔离测试实例和受信任证书。测试报告可能包含隐私数据，请勿公开。
