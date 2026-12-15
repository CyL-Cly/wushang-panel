# Wushang 统一面板交互原型

原型独立于正式构建。页面中的机器、统计、图表、通知渠道与进程均为模拟数据，登录按钮仅用于切换界面。不会访问 Dashboard 或 Agent。

在 user-frontend 目录使用项目现有依赖运行以下命令。

```powershell
node prototype/build.mjs
node prototype/preview.mjs
```

浏览器访问 http://127.0.0.1:4187/ 或直接打开 prototype/dist/index.html。预览服务仅返回构建好的单个 HTML，重新构建后刷新页面即可。模拟数据保存在本地浏览器存储，可从管理员菜单重置。自选背景图仅在当前页面生效。

## 体验流程

1. 在公开首页切换分组，调整卡片字段，打开服务器详情。登录后在同一首页使用管理入口。
2. 从告警中心新建规则，选中多台机器，开启自动包含新增机器并设置多个条件。可从首页添加模拟服务器检查规则范围。
3. 在告警规则中选择模拟触发，勾选同一时刻符合条件的机器。该操作直接模拟判断结果，未执行指标采集、阈值计算或计时。每台机器分别生成通知记录。
4. 首次触发后停用整条规则时，保留已触发事件的恢复跟踪。静默期间跳过恢复通知。恢复不会重新开启已停用的规则。
5. 从服务器详情或侧栏进入任务管理器。可按 Ctrl+F 搜索进程，在详情中添加观察后到「历史」的「进程观察」查看曲线。点击顶部资源摘要可进入性能页，点击 CPU 详情可查看各核心。启动开关和结束进程只影响当前演示会话。系统管理开关仅演示交互，不改变访问控制或站点设置。

## 验证

```powershell
.\node_modules\.bin\tsc.cmd --project prototype
.\node_modules\.bin\biome.cmd check prototype
node prototype/build.mjs
node prototype/smoke.mjs
```

冒烟测试使用 admin-frontend 已安装的 Playwright 和本机 Edge，截图输出到工作区 .work/panel-prototype 目录。
