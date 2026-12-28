import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import App from "@/App";

const host = vi.hoisted(() => ({ platform: "openwrt" }));
vi.mock("@/hooks/use-theme", () => ({
	useTheme: () => ({ theme: "dark", setTheme: vi.fn() }),
}));
vi.mock("@/hooks/use-websocket-context", () => ({
	useWebSocketContext: () => ({
		connected: true,
		reconnect: vi.fn(),
		lastData: {
			now: Date.now(),
			servers: [
				{
					id: 2,
					name: "路由器",
					last_active: new Date().toISOString(),
					online: true,
					host: {
						platform: host.platform,
						mem_total: 1024,
						swap_total: 1024 ** 3,
					},
					state: {
						cpu: 7,
						mem_used: 512,
						swap_used: 256 * 1024 ** 2,
					},
				},
			],
		},
	}),
}));
vi.mock("@/components/ServiceTracker", () => ({ ServiceTracker: () => null }));
afterEach(() => {
	host.platform = "openwrt";
	vi.unstubAllGlobals();
	window.history.replaceState(null, "", "/");
});
function openDetail(admin: boolean) {
	window.history.replaceState(null, "", "/server/2");
	const fetch = vi.fn(async (path: string) => {
		const data =
			path === "/api/v1/setting"
				? { config: {} }
				: path === "/api/v1/profile"
					? admin
						? { id: 1, username: "admin", role: 0 }
						: null
					: path.includes("/metrics?")
						? {
								data_points: path.includes("metric=memory")
									? [
											{ ts: Date.now() - 1800000, value: 512 },
											{ ts: Date.now() - 2000, value: 768 },
										]
									: path.includes("metric=swap")
										? [
												{ ts: Date.now() - 1800000, value: 256 * 1024 ** 2 },
												{ ts: Date.now() - 2000, value: 128 * 1024 ** 2 },
											]
										: [
												{ ts: Date.now() - 3601000, value: 8 },
												{ ts: Date.now() - 2000, value: 7 },
											],
							}
						: path === "/api/v1/overview"
							? {}
							: [];
		return Response.json({ success: true, data });
	});
	vi.stubGlobal("fetch", fetch);
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	render(
		<QueryClientProvider client={client}>
			<App />
		</QueryClientProvider>,
	);
	return fetch;
}
it("opens /server/2 in the shared panel and limits guest history", async () => {
	const user = userEvent.setup();
	const fetch = openDetail(false);
	expect(
		await screen.findByText("历史趋势", {}, { timeout: 5000 }),
	).toBeVisible();
	expect(screen.getByText("设备信息")).toBeVisible();
	expect(screen.queryByText("7 天")).toBeNull();
	expect(screen.queryByText("快捷远程开机")).toBeNull();
	expect(screen.queryByText("仪表盘")).toBeNull();
	expect(screen.queryByText("新建告警")).toBeNull();
	expect(await screen.findByRole("img", { name: /共 1 个样本/ })).toBeVisible();
	expect(fetch).toHaveBeenCalledWith(
		"/api/v1/server/2/metrics?metric=cpu&period=1h",
	);
	await user.click(screen.getByRole("button", { name: "24 小时" }));
	expect(await screen.findByRole("img", { name: /共 2 个样本/ })).toBeVisible();
	expect(fetch).toHaveBeenCalledWith(
		"/api/v1/server/2/metrics?metric=cpu&period=1d",
	);
	await user.click(screen.getByRole("button", { name: "返回首页" }));
	expect(window.location.pathname).toBe("/");
});
it.each([
	"linux",
	"windows",
])("keeps website IP statistics on %s", async (platform) => {
	host.platform = platform;
	openDetail(true);
	expect(await screen.findByRole("button", { name: "访问 IP" })).toBeVisible();
});
it("opens an alert for the current machine and requests authenticated history", async () => {
	// jsdom does not implement the native modal methods.
	HTMLDialogElement.prototype.showModal = function () {
		this.open = true;
	};
	HTMLDialogElement.prototype.close = function () {
		this.open = false;
	};
	const user = userEvent.setup();
	const fetch = openDetail(true);
	expect(
		await screen.findByText("快捷远程开机", {}, { timeout: 5000 }),
	).toBeVisible();
	await user.click(screen.getByRole("button", { name: "监控详情" }));
	expect(screen.queryByRole("button", { name: "访问 IP" })).toBeNull();
	expect(screen.getByRole("button", { name: "SSH 登录" })).toBeVisible();
	const range = await screen.findByRole("button", { name: "7 天" });
	await user.click(range);
	expect(fetch).toHaveBeenCalledWith(
		"/api/v1/server/2/metrics?metric=cpu&period=7d",
	);
	expect(
		screen.getByText("任务管理器", { selector: "button.primary" }),
	).toBeVisible();
	await user.click(screen.getByText("新建告警"));
	const dialog = await screen.findByRole("dialog");
	expect(
		within(dialog).getByRole("button", { name: /路由器/ }),
	).toHaveAttribute("aria-pressed", "true");
});
it("shows concrete byte values alongside totals and percentages for memory and swap", async () => {
	const user = userEvent.setup();
	openDetail(false);
	expect(
		await screen.findByText("历史趋势", {}, { timeout: 5000 }),
	).toBeVisible();

	await user.click(screen.getByRole("button", { name: "内存" }));
	expect(
		await screen.findByRole("heading", { level: 1, name: "512 B" }),
	).toBeVisible();
	expect(screen.getByText("/ 1 KB · 50%")).toBeVisible();

	const memSvg = await screen.findByRole("img", {
		name: /768 B \/ 1 KB \(75%\)/,
	});
	const memAxisLabels = Array.from(
		memSvg.querySelectorAll(".trend-axis-label"),
	).map((el) => el.textContent ?? "");
	expect(memAxisLabels.some((l) => l.endsWith(" B") || l.endsWith(" KB"))).toBe(
		true,
	);
	expect(memAxisLabels.some((l) => l.includes("%"))).toBe(false);

	const memCanvas = memSvg.closest(".detail-trend-canvas") as HTMLElement;
	vi.spyOn(memCanvas, "getBoundingClientRect").mockReturnValue({
		x: 0,
		y: 0,
		left: 0,
		top: 0,
		right: 640,
		bottom: 240,
		width: 640,
		height: 240,
		toJSON: () => ({}),
	} as DOMRect);
	fireEvent.pointerMove(memCanvas, {
		pointerType: "mouse",
		clientX: 600,
		clientY: 120,
	});
	expect(memCanvas.querySelector("output")?.textContent).toContain(
		"768 B / 1 KB (75%)",
	);

	await user.selectOptions(screen.getByLabelText("更多指标"), "Swap");
	expect(
		await screen.findByRole("heading", { level: 1, name: "256 MB" }),
	).toBeVisible();
	expect(screen.getByText("/ 1 GB · 25%")).toBeVisible();

	const swapSvg = await screen.findByRole("img", {
		name: /256 MB \/ 1 GB \(25%\)/,
	});
	const swapAxisLabels = Array.from(
		swapSvg.querySelectorAll(".trend-axis-label"),
	).map((el) => el.textContent ?? "");
	expect(swapAxisLabels.some((l) => l.endsWith(" MB"))).toBe(true);
	expect(swapAxisLabels.some((l) => l.includes("%"))).toBe(false);

	const swapCanvas = swapSvg.closest(".detail-trend-canvas") as HTMLElement;
	vi.spyOn(swapCanvas, "getBoundingClientRect").mockReturnValue({
		x: 0,
		y: 0,
		left: 0,
		top: 0,
		right: 640,
		bottom: 240,
		width: 640,
		height: 240,
		toJSON: () => ({}),
	} as DOMRect);
	fireEvent.pointerMove(swapCanvas, {
		pointerType: "mouse",
		clientX: 320,
		clientY: 120,
	});
	expect(swapCanvas.querySelector("output")?.textContent).toContain(
		"256 MB / 1 GB (25%)",
	);
});
