import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "@/i18n";
import AccessMap from "@/panel/AccessMap";
import { plot, provinces, world } from "@/panel/access-geo";

vi.unmock("react-i18next");

beforeEach(async () => {
	await i18n.changeLanguage("zh-CN");
});

const list = [
	{ id: 1, place: "sg", name: "节点一" },
	{ id: 2, place: "us", name: "节点二" },
	{ id: 3, name: "未知位置" },
];
const flows = [
	{
		server_id: 1,
		country: "CN",
		province: "广东省",
		visits: 91,
		unique_ips: 10,
	},
	{ server_id: 1, country: "CN", province: "北京", visits: 1, unique_ips: 1 },
	{ server_id: 2, country: "CN", province: "广东", visits: 8, unique_ips: 3 },
	{ server_id: 2, country: "CN", visits: 2, unique_ips: 2 },
	{ server_id: 3, country: "DE", province: "广东", visits: 1, unique_ips: 1 },
];
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});
function show(
	privileged: boolean,
	respond = async () => Response.json({ data: flows }),
) {
	const fetch = vi.fn(respond);
	vi.stubGlobal("fetch", fetch);
	const client = new QueryClient();
	const view = render(
		<QueryClientProvider client={client}>
			<AccessMap list={list} privileged={privileged} />
		</QueryClientProvider>,
	);
	return { ...view, fetch, client };
}

function metrics() {
	return within(screen.getByLabelText("访问概览"))
		.getAllByRole("definition")
		.map((el) => el.textContent);
}

it("sums located visits and per-node IP counts without mixing countries and provinces", () => {
	expect(plot(list, flows, false)).toMatchObject({ total: 103, uniqueIPs: 17 });
	expect(plot(list, flows, true)).toMatchObject({ total: 100, uniqueIPs: 14 });
	expect(plot(list, [], true)).toMatchObject({ total: 0, uniqueIPs: 0 });
	const partial = [...flows, { country: "US", server_id: 2, visits: 5 }];
	expect(plot(list, partial, false).uniqueIPs).toBeNull();
	expect(plot(list, partial, true).uniqueIPs).toBe(14);
});

it("updates all metrics, pins and routes locally when changing node or view", async () => {
	const user = userEvent.setup();
	const { fetch, container } = show(true);
	await screen.findByLabelText("世界地图");
	const view = within(screen.getByRole("group", { name: "地图视图" }));
	const filter = screen.getByRole("combobox", { name: "按节点筛选" });
	expect(metrics()).toEqual(["103", "17", "2", "中国"]);
	expect(screen.getByText("国家/地区")).toBeVisible();
	await user.selectOptions(filter, "2");
	expect(metrics()).toEqual(["10", "5", "1", "中国"]);
	expect(container.querySelectorAll(".flow-pin")).toHaveLength(1);
	expect(container.querySelector('[data-pin="US"]')).not.toBeNull();
	expect(container.querySelectorAll(".flow-beam")).toHaveLength(1);
	await user.click(view.getByRole("button", { name: "中国" }));
	expect(
		view.getByRole("button", { name: "中国", pressed: true }),
	).toBeVisible();
	expect(screen.getByText("来源省份")).toBeVisible();
	expect(metrics()).toEqual(["8", "3", "1", "广东"]);
	await user.selectOptions(filter, "全部节点");
	expect(metrics()).toEqual(["100", "14", "2", "广东"]);
	await user.selectOptions(filter, "3");
	expect(metrics()).toEqual(["0", "0", "0", "—"]);
	expect(screen.getByText("暂无可定位到省份的访问")).toBeVisible();
	await user.click(screen.getByRole("button", { name: "查看世界地图" }));
	expect(metrics()).toEqual(["1", "1", "1", "德国"]);
	await user.click(view.getByRole("button", { name: "世界" }));
	expect(fetch).toHaveBeenCalledTimes(1);
});

it("shows a skeleton, reports a failed load and retries only the map request", async () => {
	const user = userEvent.setup();
	let rejectLoad: (error: Error) => void = () => {};
	const first = new Promise<Response>((_, reject) => {
		rejectLoad = reject;
	});
	const { fetch } = show(
		true,
		vi
			.fn(async () => Response.json({ data: flows }))
			.mockReturnValueOnce(first),
	);
	expect(screen.getByLabelText("访问概览")).toHaveAttribute(
		"aria-busy",
		"true",
	);
	expect(screen.getByRole("status")).toHaveTextContent("正在加载访问数据");
	rejectLoad(new Error("offline"));
	expect(await screen.findByRole("alert")).toHaveTextContent(
		"访问数据加载失败",
	);
	expect(screen.queryByText("暂无已定位的访问")).toBeNull();
	await user.click(screen.getByRole("button", { name: "重试" }));
	await screen.findByLabelText("世界地图");
	expect(metrics()).toEqual(["103", "17", "2", "中国"]);
	expect(fetch).toHaveBeenCalledTimes(2);
	expect(fetch).toHaveBeenLastCalledWith(
		"/api/v2/access-map",
		expect.anything(),
	);
});

it("distinguishes empty map data from a failed load", async () => {
	show(true, async () => Response.json({ data: [] }));
	expect(await screen.findByText("暂无已定位的访问")).toHaveAttribute(
		"role",
		"status",
	);
	expect(metrics()).toEqual(["0", "0", "0", "—"]);
	expect(screen.queryByRole("alert")).toBeNull();
});

it("keeps the map and last metrics on a background error", async () => {
	const { client } = show(
		true,
		vi
			.fn<() => Promise<Response>>()
			.mockResolvedValueOnce(Response.json({ data: flows }))
			.mockRejectedValue(new Error("offline")),
	);
	await screen.findByLabelText("世界地图");
	await act(async () => {
		await client.refetchQueries({ queryKey: ["access-map"] });
	});
	expect(await screen.findByRole("alert")).toHaveTextContent("显示上次数据");
	expect(screen.getByLabelText("世界地图")).toBeVisible();
	expect(metrics()).toEqual(["103", "17", "2", "中国"]);
});

it("only polls visible pages, fetching on return when stale but not when fresh", async () => {
	vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
	const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
	function setHidden(value: boolean) {
		hidden.mockReturnValue(value);
		fireEvent(document, new Event("visibilitychange"));
	}
	const { fetch } = show(true);
	expect(fetch).not.toHaveBeenCalled();
	setHidden(false);
	await screen.findByLabelText("世界地图");
	setHidden(true);
	setHidden(false);
	expect(fetch).toHaveBeenCalledTimes(1);
	setHidden(true);
	await act(async () => {
		await vi.advanceTimersByTimeAsync(240000);
	});
	expect(fetch).toHaveBeenCalledTimes(1);
	setHidden(false);
	await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
	await act(async () => {
		await vi.advanceTimersByTimeAsync(120000);
	});
	expect(fetch).toHaveBeenCalledTimes(3);
});

it("uses English controls and preserves missing IP counts", async () => {
	await i18n.changeLanguage("en-US");
	show(true, async () =>
		Response.json({ data: [{ country: "US", server_id: 1, visits: 2055682 }] }),
	);
	await screen.findByLabelText("World map");
	const summary = within(screen.getByLabelText("Visit summary"));
	expect(summary.getByText("2,055,682")).toBeVisible();
	expect(summary.getByText("—")).toBeVisible();
	expect(summary.getByText("United States")).toBeVisible();
	expect(screen.getByRole("combobox", { name: "Filter by node" })).toHaveValue(
		"",
	);
	expect(
		screen.getByRole("button", { name: "World", pressed: true }),
	).toBeVisible();
});

it("shows English province names while retaining normalized map codes", async () => {
	await i18n.changeLanguage("en-US");
	const { fetch, container } = show(true);
	await screen.findByLabelText("World map");
	fireEvent.change(screen.getByLabelText("Filter by node"), {
		target: { value: "2" },
	});
	fireEvent.click(screen.getByRole("button", { name: "China" }));
	expect(
		within(screen.getByLabelText("Visit summary")).getByText("Guangdong"),
	).toBeVisible();
	expect(container.querySelector('[data-region="广东"]')).toHaveAccessibleName(
		"View visits from Guangdong",
	);
	expect(fetch).toHaveBeenCalledTimes(1);
});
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
	await screen.findByText("103");
	expect(fetch).toHaveBeenCalledWith("/api/v2/access-map", expect.anything());
	const area = (code: string) =>
		container.querySelector(`[data-region="${code}"]`) as SVGPathElement;
	expect(area("CN").getAttribute("fill")).not.toBe(
		area("DE").getAttribute("fill"),
	);
	expect(container.querySelectorAll(".flow-beam")).toHaveLength(2);
	fireEvent.click(area("CN"));
	expect(screen.getByLabelText("中国省级地图")).toBeVisible();
	expect(
		within(screen.getByLabelText("访问概览")).getByText("100"),
	).toBeVisible();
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
	expect(screen.queryByLabelText("访问概览")).toBeNull();
	expect(screen.queryByLabelText("按节点筛选")).toBeNull();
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
	await screen.findByText("103");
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
	expect(
		view.container
			.querySelector('[data-pin="广东"]')
			?.getAttribute("data-external"),
	).toBeNull();
	expect(
		view.container
			.querySelector('[data-pin="香港"]')
			?.getAttribute("data-external"),
	).toBeNull();
	expect(
		view.container
			.querySelector('[data-pin="US"]')
			?.getAttribute("data-external"),
	).toBe("true");
	expect(
		view.container.querySelector('[data-pin="US"] text')?.textContent,
	).toBe("美国");

	// Guest mode also pins Chinese provinces directly and ranks only provincial targets.
	view.rerender(
		<QueryClientProvider client={queryClient}>
			<AccessMap
				list={[
					{ id: 1, place: "cn", name: "深圳节点" },
					{ id: 2, place: "hk", name: "香港节点" },
				]}
				privileged={false}
			/>
		</QueryClientProvider>,
	);
	expect(view.container.querySelector('[data-pin="广东"]')).toBeNull();
	expect(view.container.querySelector('[data-pin="香港"]')).not.toBeNull();
	// Re-render when province arrives asynchronously — memo comparator must detect province change.
	view.rerender(
		<QueryClientProvider client={queryClient}>
			<AccessMap
				list={[
					{ id: 1, place: "cn", province: "广东", name: "深圳节点" },
					{ id: 2, place: "hk", name: "香港节点" },
				]}
				privileged={false}
			/>
		</QueryClientProvider>,
	);
	expect(view.container.querySelector('[data-pin="广东"]')).not.toBeNull();
	expect(view.container.querySelector('[data-pin="香港"]')).not.toBeNull();
});
