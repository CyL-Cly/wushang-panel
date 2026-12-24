import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import AccessMap from "@/panel/AccessMap";
import { plot, provinces, world } from "@/panel/access-geo";

const list = [
	{ id: 1, place: "sg", name: "节点一" },
	{ id: 2, place: "us", name: "节点二" },
	{ id: 3, name: "未知位置" },
];
const flows = [
	{ server_id: 1, country: "CN", province: "广东", visits: 91 },
	{ server_id: 1, country: "CN", province: "北京", visits: 1 },
	{ server_id: 2, country: "CN", province: "广东", visits: 8 },
	{ server_id: 2, country: "CN", visits: 2 },
	{ server_id: 3, country: "DE", visits: 1 },
];
afterEach(() => vi.unstubAllGlobals());
function show(privileged: boolean) {
	const fetch = vi.fn(async () => Response.json({ data: flows }));
	vi.stubGlobal("fetch", fetch);
	const view = render(
		<QueryClientProvider client={new QueryClient()}>
			<AccessMap list={list} privileged={privileged} />
		</QueryClientProvider>,
	);
	return { ...view, fetch };
}
it("merges routes by destination, keeps unlocated servers out of lines", () => {
	const { lines, pins, origins, counts } = plot(list, flows, false);
	expect(lines).toHaveLength(2);
	expect(counts.get("DE")).toBe(1);
	expect(lines[0]).toMatchObject({ from: "CN", to: "SG", visits: 92 });
	expect(lines[0].d.startsWith(`M${origins[0].point.join(" ")}`)).toBe(true);
	expect(lines[0].d.endsWith(` ${pins.get("SG")?.join(" ")}`)).toBe(true);
	expect(world.filter((f) => f.d)).toHaveLength(world.length);
	expect(provinces.filter((f) => f.code && f.d)).toHaveLength(34);
});
it("opens provinces on China click, scales by visits and returns to the world", async () => {
	const user = userEvent.setup();
	const { container, fetch } = show(true);
	await screen.findByText("累计 103 次");
	expect(fetch).toHaveBeenCalledWith("/api/v2/access-map", expect.anything());
	const area = (code: string) =>
		container.querySelector(`[data-region="${code}"]`) as SVGPathElement;
	expect(area("CN").getAttribute("fill")).not.toBe(
		area("DE").getAttribute("fill"),
	);
	expect(container.querySelectorAll(".flow-beam")).toHaveLength(2);
	fireEvent.click(area("CN"));
	expect(screen.getByLabelText("中国省级地图")).toBeVisible();
	expect(screen.getByText("累计 100 次")).toBeVisible();
	expect(area("广东").getAttribute("fill")).not.toBe(
		area("北京").getAttribute("fill"),
	);
	fireEvent.pointerEnter(area("广东"));
	expect(screen.getByText("广东 · 99 次", { selector: "span" })).toBeVisible();
	expect(container.querySelectorAll(".flow-beam")).toHaveLength(3);
	await user.click(screen.getByRole("button", { name: "世界" }));
	expect(screen.getByLabelText("世界地图")).toBeVisible();
	HTMLDialogElement.prototype.showModal = function () {
		this.open = true;
	};
	HTMLDialogElement.prototype.close = function () {
		this.open = false;
	};
	await user.click(screen.getByRole("button", { name: "放大地图" }));
	expect(screen.getByRole("dialog")).toBeVisible();
	await user.click(screen.getByRole("button", { name: "关闭" }));
	expect(screen.queryByRole("dialog")).toBeNull();
});
it("never requests private visit data for guests", () => {
	const { container, fetch } = show(false);
	expect(fetch).not.toHaveBeenCalled();
	expect(container.querySelectorAll(".flow-pin")).toHaveLength(2);
	expect(container.querySelector(".flow-beam")).toBeNull();
	expect(screen.getByText("服务器地图")).toBeVisible();
	expect(
		screen.queryByRole("button", { name: "刷新 GeoIP 数据库" }),
	).toBeNull();
});
it("allows admin to refresh GeoIP database and reloads access map data", async () => {
	const user = userEvent.setup();
	const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		if (String(input) === "/api/v1/geoip/refresh") {
			expect(init?.method).toBe("POST");
			return Response.json({
				success: true,
				data: { status: { state: "ready" }, updated_servers: 2 },
			});
		}
		return Response.json({ data: flows });
	});
	vi.stubGlobal("fetch", fetch);
	render(
		<QueryClientProvider client={new QueryClient()}>
			<AccessMap list={list} privileged={true} />
		</QueryClientProvider>,
	);
	await screen.findByText("累计 103 次");
	const accessMapCallsBefore = fetch.mock.calls.filter(
		([url]) => String(url) === "/api/v2/access-map",
	).length;
	await user.click(screen.getByRole("button", { name: "刷新 GeoIP 数据库" }));
	await screen.findByText("GeoIP 已更新（更新 2 台服务器）");
	expect(fetch).toHaveBeenCalledWith(
		"/api/v1/geoip/refresh",
		expect.objectContaining({ method: "POST" }),
	);
	const accessMapCallsAfter = fetch.mock.calls.filter(
		([url]) => String(url) === "/api/v2/access-map",
	).length;
	expect(accessMapCallsAfter).toBeGreaterThan(accessMapCallsBefore);
});
it("pins Chinese and HK/MO/TW servers directly on China map provinces and keeps overseas servers on the right", async () => {
	const user = userEvent.setup();
	const chinaNodes = [
		{ id: 1, place: "cn", province: "广东", name: "深圳节点" },
		{ id: 2, place: "hk", name: "香港节点" },
		{ id: 3, place: "us", name: "美国节点" },
	];
	const chinaFlows = [
		{ server_id: 1, country: "CN", province: "北京", visits: 10 },
		{ server_id: 2, country: "CN", province: "广东", visits: 20 },
		{ server_id: 3, country: "CN", province: "上海", visits: 5 },
	];
	const plotted = plot(chinaNodes, chinaFlows, true);
	expect(plotted.pins.has("广东")).toBe(true);
	expect(plotted.pins.has("香港")).toBe(true);
	expect(plotted.pins.has("US")).toBe(true);
	expect(plotted.externalPins.has("广东")).toBe(false);
	expect(plotted.externalPins.has("香港")).toBe(false);
	expect(plotted.externalPins.has("US")).toBe(true);
	const gdPoint = provinces.find((p) => p.code === "广东")?.point;
	const hkPoint = provinces.find((p) => p.code === "香港")?.point;
	expect(plotted.pins.get("广东")).toEqual(gdPoint);
	expect(plotted.pins.get("香港")).toEqual(hkPoint);

	vi.stubGlobal(
		"fetch",
		vi.fn(async () => Response.json({ data: chinaFlows })),
	);
	const queryClient = new QueryClient();
	const view = render(
		<QueryClientProvider client={queryClient}>
			<AccessMap list={chinaNodes} privileged={true} />
		</QueryClientProvider>,
	);
	await user.click(screen.getByRole("button", { name: "中国" }));
	expect(view.container.querySelector('[data-pin="广东"]')?.getAttribute("data-external")).toBeNull();
	expect(view.container.querySelector('[data-pin="香港"]')?.getAttribute("data-external")).toBeNull();
	expect(view.container.querySelector('[data-pin="US"]')?.getAttribute("data-external")).toBe("true");
	expect(view.container.querySelector('[data-pin="US"] text')?.textContent).toBe("美国");

	// Guest mode also pins Chinese provinces directly and ranks only provincial targets.
	view.rerender(
		<QueryClientProvider client={queryClient}>
			<AccessMap list={[{ id: 1, place: "cn", name: "深圳节点" }, { id: 2, place: "hk", name: "香港节点" }]} privileged={false} />
		</QueryClientProvider>,
	);
	expect(view.container.querySelector('[data-pin="广东"]')).toBeNull();
	expect(view.container.querySelector('[data-pin="香港"]')).not.toBeNull();
	// Re-render when province arrives asynchronously — memo comparator must detect province change.
	view.rerender(
		<QueryClientProvider client={queryClient}>
			<AccessMap list={[{ id: 1, place: "cn", province: "广东", name: "深圳节点" }, { id: 2, place: "hk", name: "香港节点" }]} privileged={false} />
		</QueryClientProvider>,
	);
	expect(view.container.querySelector('[data-pin="广东"]')).not.toBeNull();
	expect(view.container.querySelector('[data-pin="香港"]')).not.toBeNull();
});
