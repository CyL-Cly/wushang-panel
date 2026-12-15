import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "../../admin-frontend/node_modules/playwright/index.mjs";

const browser = await chromium.launch({ channel: "msedge" });
const url = new URL("./dist/index.html", import.meta.url);
const output = new URL("../../../.work/panel-prototype/", import.meta.url);
await mkdir(output, { recursive: true });
try {
	const p = await browser.newPage({
		viewport: { width: 1400, height: 980 },
		colorScheme: "light",
	});
	const errors = [];
	p.on("pageerror", (err) => errors.push(err.message));
	p.on("request", (r) => {
		if (!r.url().startsWith("file:") && !r.url().startsWith("blob:"))
			errors.push(r.url());
	});
	p.setDefaultTimeout(3500);
	const button = (name, root = p) =>
		root.getByRole("button", { name, exact: true }).first();
	const click = async (name, root = p) => button(name, root).click();
	const dlg = p.locator("dialog");
	const pref = (key) =>
		p.evaluate((k) => JSON.parse(localStorage.getItem(`ws-demo-${k}`)), key);
	const snap = async (name) => {
		await p.mouse.move(280, 8);
		await p.waitForTimeout(650);
		await p.screenshot({ path: fileURLToPath(new URL(`${name}.png`, output)) });
	};
	const fits = async (width, height = 852) => {
		await p.setViewportSize({ width, height });
		assert.equal(
			await p.evaluate(() => document.documentElement.scrollWidth),
			width,
		);
		if (await dlg.count())
			assert.equal(
				await dlg
					.locator(".formbody")
					.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
				true,
				`form overflow ${width}`,
			);
	};
	await p.goto(url.href);
	assert.equal(await p.locator("button.card").count(), 8);
	assert.equal(await p.getByText("告警中心").count(), 0);
	assert.equal(await p.locator(".overview article").count(), 2);
	await snap("desktop");
	for (const w of [
		320, 360, 375, 412, 620, 680, 768, 1024, 1060, 1280, 1680, 393,
	])
		await fits(w);
	await snap("mobile");
	await click("卡片显示设置");
	await dlg.getByRole("switch", { name: "趋势图" }).click();
	await click("完成");
	assert.equal(await p.locator(".cards .wave").count(), 0);
	await click("卡片显示设置");
	await click("恢复默认");
	await click("完成");
	await p.locator(".groups button").nth(2).click();
	assert.equal(await p.locator(".card").count(), 2);
	await p.locator(".card").first().click();
	await click("返回首页");
	await click("登录");
	await click("以管理员身份体验");
	await p.locator(".mobilebar").getByText("告警中心").click();
	await click("新建规则");
	await dlg.getByPlaceholder("例如，生产节点资源过载").fill("节点资源异常");
	await click("新加坡 01", dlg);
	await click("东京 02", dlg);
	await dlg.getByRole("switch", { name: /自动包含/ }).click();
	await click("满足全部");
	await click("添加条件");
	await dlg.getByLabel("指标").nth(1).selectOption({ label: "内存使用率" });
	await dlg.getByLabel("比较").nth(1).selectOption({ label: "小于" });
	await dlg.getByLabel("阈值").nth(1).fill("20");
	await click("持续时间");
	await dlg.getByRole("switch", { name: /首次告警/ }).click();
	for (const w of [320, 375, 393]) await fits(w);
	await dlg.locator(".formbody").evaluate((el) => (el.scrollTop = 0));
	await snap("editor-mobile");
	await fits(1400, 1020);
	await dlg.locator(".formbody").evaluate((el) => (el.scrollTop = 0));
	await snap("editor");
	await dlg
		.locator(".formbody")
		.evaluate((el) => (el.scrollTop = el.scrollHeight));
	await snap("editor-options");
	await click("保存规则");
	const r = (await pref("rules"))[0];
	assert.ok(
		r.once &&
			r.recovery &&
			r.all &&
			r.future &&
			r.timed &&
			r.conditions[1].operator === "小于",
	);
	await click("监控概览");
	await click("添加服务器");
	await dlg.locator("[name=name]").fill("测试机器");
	await click("添加", dlg);
	assert.deepEqual((await pref("rules"))[0].ids, [0, 1, 8]);
	await click("告警中心");
	await click("模拟触发");
	await click("触发 3 台");
	assert.equal((await pref("rules"))[0].enabled, false);
	assert.equal(
		(await pref("incidents")).filter((e) => e.rid === r.id && !e.end).length,
		3,
	);
	await click("确认");
	await p.getByLabel("临时静默").first().selectOption("15");
	await click("模拟恢复");
	await click("模拟恢复");
	await click("模拟恢复");
	await click("历史告警");
	assert.equal(await p.getByText(/节点资源异常/).count(), 3);
	await click("通知记录");
	assert.equal(await p.getByText(/节点资源异常/).count(), 5);
	await click("告警规则");
	const toggle = p.getByRole("switch", { name: "启用节点资源异常" });
	assert.equal(await toggle.getAttribute("aria-checked"), "false");
	await toggle.click();
	assert.equal((await pref("rules"))[0].enabled, true);
	await click("监控概览");
	await p.locator(".card").first().click();
	await click("任务管理器", p.locator("main"));
	await click("观察");
	await click("历史");
	await click("进程观察");
	assert.equal(await p.getByText("取消观察").count(), 1);
	await click("监控概览");
	await click("主题与背景");
	await click("深色");
	await click("动态背景");
	await click("完成");
	await p.waitForTimeout(2700);
	await snap("dark");
	await click("任务管理器");
	await exercise();
	await click("admin");
	await click("退出登录");
	assert.equal(await p.getByText("告警中心").count(), 0);
	await p.reload();
	assert.ok((await pref("rules"))[0].enabled);
	assert.deepEqual(errors, []);
	console.log("Prototype smoke test passed");
	async function exercise() {
		await fits(1680, 1020);
		const machine = p.getByLabel("选择机器");
		await machine.selectOption("2");
		await snap("process");
		await click("展开 WebView2");
		await p.getByLabel("任务搜索").fill("dwm");
		assert.equal(await p.locator(".tm-data tbody tr").count(), 1);
		await p.locator(".tm-data tbody tr").first().click();
		await click("观察");
		await click("性能");
		await snap("performance");
		await click("详情");
		assert.equal(await p.locator(".tm-cores > div").count(), 16);
		await click("概览");
		await p.locator(".tm-devices button").nth(1).click();
		await click("暂停刷新");
		await click("继续刷新");
		await click("启动");
		await snap("startup");
		const first = p.locator('.tm-start [role="switch"]').first();
		await first.click();
		assert.equal(await first.getAttribute("aria-checked"), "false");
		await click("历史");
		await snap("history");
		await p.getByLabel("历史时间范围").selectOption("900");
		await click("进程观察");
		assert.equal(await p.locator(".tm-rank tbody tr").count(), 1);
		await click("系统历史");
		await fits(393, 852);
		await snap("history-mobile");
		await click("进程");
		await click("关闭详情");
		await snap("process-mobile");
		await p.locator(".tm-data tbody tr").first().click();
		await click("结束进程");
		await click("确认结束");
		await click("性能");
		await snap("performance-mobile");
		await click("启动");
		await snap("startup-mobile");
		for (const w of [320, 375, 768, 1024, 1280]) {
			await fits(w);
			for (const name of [
				"进程",
				"性能",
				"服务",
				"启动",
				"连接",
				"历史",
				"组件",
				"设置",
				"关于",
			]) {
				await click(name);
				assert.equal(
					await p
						.locator(".tm")
						.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
					true,
					name + w,
				);
			}
		}
		await machine.selectOption("7");
		await click("性能");
		assert.equal(await p.getByText(/服务器离线/).count(), 1);
		await click("监控概览");
	}
} finally {
	await browser.close();
}
