import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import App from "@/App";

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
					host: { platform: "openwrt", mem_total: 1024 },
					state: { cpu: 7, mem_used: 512 },
				},
			],
		},
	}),
}));
vi.mock("@/components/ServiceTracker", () => ({ ServiceTracker: () => null }));
afterEach(() => {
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
								data_points: [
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
	openDetail(false);
	expect(
		await screen.findByText("历史趋势", {}, { timeout: 5000 }),
	).toBeVisible();
	expect(screen.getByText("设备信息")).toBeVisible();
	expect(screen.queryByText("7 天")).toBeNull();
	expect(screen.queryByText("快捷远程开机")).toBeNull();
	expect(screen.queryByText("仪表盘")).toBeNull();
	expect(screen.queryByText("新建告警")).toBeNull();
	expect(await screen.findByRole("img", { name: /共 1 个样本/ })).toBeVisible();
	await user.click(screen.getByRole("button", { name: "24 小时" }));
	expect(await screen.findByRole("img", { name: /共 2 个样本/ })).toBeVisible();
	await user.click(screen.getByRole("button", { name: "返回首页" }));
	expect(window.location.pathname).toBe("/");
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
