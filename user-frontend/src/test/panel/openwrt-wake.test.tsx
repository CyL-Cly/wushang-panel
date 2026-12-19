import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { OpenWrtWake, useWakeTargets } from "@/panel/OpenWrtWake";
import type { OpenWrtDashboardData } from "@/panel/openwrt-types";

const mac = "02:00:00:01:02:03";
const data = {
	complete: true,
	available: true,
	live: true,
	clients: [
		{ mac, name: "工作站", kind: "wired", online: false, ip: "192.168.1.11" },
	],
} as OpenWrtDashboardData;
function Page({ stale = false }: { stale?: boolean }) {
	const wake = useWakeTargets(7);
	return <OpenWrtWake wake={wake} data={data} stale={stale} />;
}
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

it("从离线历史选择 MAC，保存快捷设备并区分已发送与上线核验", async () => {
	HTMLDialogElement.prototype.showModal = function () {
		this.open = true;
	};
	HTMLDialogElement.prototype.close = function () {
		this.open = false;
	};
	const items: { id: number; name: string; mac: string }[] = [];
	const fetch = vi.fn(async (url: string, init: RequestInit) => {
		if (url.endsWith("/wake"))
			return Response.json({ id: "request", status: "sent" });
		if (url.endsWith("/operations/request"))
			return Response.json({ id: "request", status: "verified" });
		if (init.method === "POST") {
			const item = { id: 42, ...JSON.parse(String(init.body)) };
			items.push(item);
			return Response.json(item);
		}
		return Response.json({ items, connected: true, supported: true });
	});
	vi.stubGlobal("fetch", fetch);
	const user = userEvent.setup();
	render(<Page />);
	await screen.findByText("先用睡眠模式测试");
	await user.click(screen.getByRole("button", { name: /添加设备/ }));
	await user.click(screen.getByRole("button", { name: /工作站/ }));
	expect((screen.getByLabelText("MAC 地址") as HTMLInputElement).value).toBe(
		mac,
	);
	await user.click(screen.getByRole("button", { name: "保存" }));
	await screen.findByText("离线");
	expect(items).toEqual([{ id: 42, name: "工作站", mac }]);
	await user.click(screen.getByRole("button", { name: "远程开机" }));
	await screen.findByText(/魔术包已发送/);
	expect(screen.queryByText("在线")).toBeNull();
	const request = fetch.mock.calls.find(([url]) => url.endsWith("/42/wake"));
	expect(JSON.parse(String(request?.[1].body))).toEqual({
		id: expect.any(String),
		mac,
	});
	await waitFor(
		() => expect(screen.getByText("已检测到设备在线")).toBeTruthy(),
		{ timeout: 3000 },
	);
	expect(screen.getByText("在线")).toBeTruthy();
});
it("采集过期和旧版 Agent 不误报设备状态", async () => {
	vi.stubGlobal("fetch", async () =>
		Response.json({
			items: [{ id: 1, mac, name: "工作站" }],
			connected: true,
			supported: false,
		}),
	);
	render(<Page stale />);
	await screen.findByText("状态未知");
	expect(screen.getByText(/需要升级/)).toBeTruthy();
	expect(
		(screen.getByRole("button", { name: "远程开机" }) as HTMLButtonElement)
			.disabled,
	).toBe(true);
});
