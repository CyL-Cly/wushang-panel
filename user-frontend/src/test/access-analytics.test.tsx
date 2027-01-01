import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { beforeAll, describe, expect, it, vi } from "vitest";
import "@/i18n";
import { AccessIPs } from "@/panel/AccessIPs";
import AccessMap from "@/panel/AccessMap";
import { normalizeAccessRegion } from "@/panel/access-geo";

vi.unmock("react-i18next");

type Row = { ip: string; region: string; visits: number; last_seen: number };

const baseRows: Row[] = [
	{
		ip: "113.73.20.1",
		region: "中国 广东省 阳江市 电信",
		visits: 575283,
		last_seen: 1000,
	},
	{
		ip: "113.73.20.2",
		region: "广东省阳江市 电信",
		visits: 163137,
		last_seen: 2000,
	},
	{
		ip: "113.73.20.3",
		region: "广东省阳江市 联通",
		visits: 5507,
		last_seen: 3000,
	},
	{
		ip: "60.208.1.1",
		region: "山东省济宁市 电信",
		visits: 173214,
		last_seen: 2500,
	},
	{ ip: "120.80.1.1", region: "广东省 移动", visits: 1050, last_seen: 1500 },
	{
		ip: "47.240.1.1",
		region: "中国 香港特别行政区 阿里",
		visits: 10346,
		last_seen: 4000,
	},
	{
		ip: "8.8.8.8",
		region: "United States Oregon The Dalles Google",
		visits: 128725,
		last_seen: 5000,
	},
	{
		ip: "139.162.1.1",
		region: "Australia New South Wales Sydney Linode",
		visits: 16676,
		last_seen: 6000,
	},
	{ ip: "172.16.0.1", region: "内网 / 本机", visits: 9594, last_seen: 7000 },
	{
		ip: "203.0.113.1",
		region: "ip有误或查询失败",
		visits: 13707,
		last_seen: 8000,
	},
];

const mapFlows = [
	{
		server_id: 1,
		country: "CN",
		province: "广东",
		visits: 738420,
		unique_ips: 300,
	},
	{ server_id: 1, country: "CN", visits: 200, unique_ips: 20 },
	{
		server_id: 1,
		country: "US",
		province: "广东",
		visits: 999999,
		unique_ips: 50,
	},
];

function installFetchMock() {
	const fetch = vi.fn(async (input: RequestInfo | URL) => {
		const url = new URL(String(input), "https://localhost");
		if (url.pathname === "/api/v2/access-map") {
			return Response.json({ data: mapFlows });
		}
		if (url.pathname.endsWith("/settings")) {
			return Response.json({
				data: {
					supported: true,
					online: true,
					setting: {
						enabled: true,
						offline: true,
						forced: false,
						effective_offline: true,
						processed: 1000,
						warning: "",
						database: "就绪",
					},
				},
			});
		}
		const q = url.searchParams.get("region") ?? "";
		const ipQ = (url.searchParams.get("ip") ?? "").toLowerCase();
		const order = url.searchParams.get("order") === "asc" ? 1 : -1;
		const page = Math.max(1, Number(url.searchParams.get("page") ?? "1"));
		const compactQ = q.replace(/\s+/g, "");
		let matched = baseRows.filter((r) => {
			if (ipQ && !r.ip.toLowerCase().includes(ipQ)) return false;
			if (!q) return true;
			const norm = normalizeAccessRegion(r.region);
			return (
				norm.includes(q) ||
				r.region.includes(q) ||
				(compactQ !== "" && norm.replace(/\s+/g, "").includes(compactQ))
			);
		});
		matched = [...matched].sort((a, b) => order * (a.visits - b.visits));
		const rows = matched.slice((page - 1) * 50, page * 50);
		return Response.json({
			data: {
				unique: baseRows.length,
				visits: baseRows.reduce((s, r) => s + r.visits, 0),
				pending: 0,
				total: matched.length,
				rows,
			},
		});
	});
	vi.stubGlobal("fetch", fetch);
	return fetch;
}

function renderWithQuery(ui: React.ReactElement) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false, gcTime: 0 } },
	});
	return render(
		<QueryClientProvider client={client}>{ui}</QueryClientProvider>,
	);
}

beforeAll(async () => {
	await i18n.changeLanguage("zh-CN");
	HTMLDialogElement.prototype.showModal = function () {
		this.open = true;
	};
	HTMLDialogElement.prototype.close = function () {
		this.open = false;
	};
});

describe("AccessIPs analytics workspace", () => {
	it("shows summary chips, merges raw region shards, and filters by bucket/ISP/search/kind", async () => {
		const user = userEvent.setup();
		installFetchMock();
		const { container } = renderWithQuery(
			<AccessIPs id={1} close={() => {}} />,
		);
		const dialog = await screen.findByRole("dialog");

		// Merged region bucket: 575,283 + 163,137 = 738,420 visits, accurate 2 IPs.
		const mergedBtn = await within(dialog).findByRole("button", {
			name: /中国 广东省 阳江市 电信/,
		});
		expect(mergedBtn.textContent).toContain("738,420");
		expect(mergedBtn.textContent).toContain("2 IP");
		expect(
			within(dialog).getAllByRole("button", { name: /阳江市 电信/ }),
		).toHaveLength(1);

		// Private and failed summary chips are separated from geographic rankings.
		const privateChip = within(dialog).getByRole("button", {
			name: /内网 \/ 本机/,
		});
		const failedChip = within(dialog).getByRole("button", { name: /查询失败/ });
		await waitFor(() => expect(privateChip.textContent).toContain("9,594"));
		expect(privateChip.textContent).not.toContain("738,420");
		expect(failedChip.textContent).toContain("13,707");
		// Non-geo chips are not in the geographic bucket ranking.
		expect(
			within(dialog).queryByRole("button", { name: /内网 \/ 本机.*归属地/ }),
		).toBeNull();

		// ISP pills exist and are toggleable.
		const telecomPill = within(dialog).getByRole("button", { name: /^电信/ });
		expect(telecomPill.getAttribute("aria-pressed")).toBe("false");

		// Click merged bucket -> immediate table filter + active-filter chip.
		await user.click(mergedBtn);
		expect(mergedBtn.getAttribute("aria-pressed")).toBe("true");
		const activeBar = await within(dialog).findByLabelText("当前筛选条件");
		expect(activeBar.textContent).toContain("中国 广东省 阳江市 电信");
		const table = () => container.querySelector(".access-table") as HTMLElement;
		expect(within(table()).getByText("113.73.20.1")).toBeVisible();
		expect(within(table()).getByText("113.73.20.2")).toBeVisible();
		expect(within(table()).queryByText("8.8.8.8")).toBeNull();
		expect(within(table()).queryByText("172.16.0.1")).toBeNull();

		// One-click reset restores full list.
		await user.click(within(dialog).getByRole("button", { name: "重置筛选" }));
		expect(within(dialog).queryByLabelText("当前筛选条件")).toBeNull();
		await waitFor(() =>
			expect(within(table()).getByText("8.8.8.8")).toBeVisible(),
		);

		// ISP pill filter.
		await user.click(telecomPill);
		expect(telecomPill.getAttribute("aria-pressed")).toBe("true");
		await waitFor(() => {
			expect(within(table()).getByText("113.73.20.1")).toBeVisible();
			expect(within(table()).queryByText("113.73.20.3")).toBeNull();
		});
		await user.click(within(dialog).getByRole("button", { name: "重置筛选" }));

		// Instant search across ISP and normalized region (not just IP digits).
		const search = within(dialog).getByLabelText("搜索 IP");
		await user.type(search, "Linode");
		await waitFor(() => {
			expect(within(table()).getByText("139.162.1.1")).toBeVisible();
			expect(within(table()).queryByText("113.73.20.1")).toBeNull();
		});
		await user.clear(search);
		await user.type(search, "山东省济宁市");
		await waitFor(() => {
			expect(within(table()).getByText("60.208.1.1")).toBeVisible();
			expect(within(table()).queryByText("113.73.20.1")).toBeNull();
		});
		await user.clear(search);

		// Summary chips themselves are clickable filters.
		await user.click(privateChip);
		expect(privateChip.getAttribute("aria-pressed")).toBe("true");
		await waitFor(() => {
			expect(within(table()).getByText("172.16.0.1")).toBeVisible();
			expect(within(table()).queryByText("113.73.20.1")).toBeNull();
		});
		await user.click(failedChip);
		await waitFor(() => {
			expect(within(table()).getByText("203.0.113.1")).toBeVisible();
			expect(within(table()).queryByText("172.16.0.1")).toBeNull();
		});

		// Sort options are keyboard-native buttons with aria-pressed.
		const recent = within(dialog).getByRole("button", { name: "最近活跃" });
		await user.click(recent);
		expect(recent.getAttribute("aria-pressed")).toBe("true");
		const byRegion = within(dialog).getByRole("button", { name: "地区排序" });
		await user.click(byRegion);
		expect(byRegion.getAttribute("aria-pressed")).toBe("true");
	});

	it("supports initialBucket drill-down merging shards with exact active chip", async () => {
		installFetchMock();
		const { container } = renderWithQuery(
			<AccessIPs
				id={1}
				close={() => {}}
				initialBucket="中国 广东省 阳江市 电信"
			/>,
		);
		const dialog = await screen.findByRole("dialog");
		const bar = await within(dialog).findByLabelText("当前筛选条件");
		expect(bar.textContent).toContain("归属地：中国 广东省 阳江市 电信");
		expect(
			dialog.querySelector(".access-settings-fold")?.hasAttribute("open"),
		).toBe(false);
		const table = () => container.querySelector(".access-table") as HTMLElement;
		await waitFor(() => {
			expect(within(table()).getByText("113.73.20.1")).toBeVisible();
			expect(within(table()).getByText("113.73.20.2")).toBeVisible();
		});
		expect(within(table()).queryByText("113.73.20.3")).toBeNull();
		expect(within(table()).queryByText("60.208.1.1")).toBeNull();
	});

	it("supports initialRegion drill-down props with active filter chip and reset", async () => {
		installFetchMock();
		const { container } = renderWithQuery(
			<AccessIPs
				id={1}
				close={() => {}}
				initialRegion="广东"
				initialProvince="广东"
				initialCountry="CN"
			/>,
		);
		const dialog = await screen.findByRole("dialog");
		const bar = await within(dialog).findByLabelText("当前筛选条件");
		expect(bar.textContent).toContain("省份：广东");
		const table = () => container.querySelector(".access-table") as HTMLElement;
		expect(within(table()).getByText("113.73.20.1")).toBeVisible();
		expect(within(table()).queryByText("60.208.1.1")).toBeNull();
		expect(within(table()).queryByText("8.8.8.8")).toBeNull();
	});
});

describe("AccessMap drill-down into AccessIPs", () => {
	it("keeps expanded analytics scoped to the chosen node without refetching on a view change", async () => {
		const user = userEvent.setup();
		const fetch = installFetchMock();
		const list = [
			{ id: 1, place: "hk", name: "香港节点" },
			{ id: 2, place: "cn", name: "深圳节点" },
		];
		renderWithQuery(<AccessMap list={list} privileged={true} />);
		await screen.findByLabelText("世界地图");
		await user.selectOptions(screen.getByLabelText("按节点筛选"), "2");
		expect(screen.getByText("暂无已定位的访问")).toBeVisible();
		await user.click(screen.getByRole("button", { name: "查看全部节点" }));
		await user.selectOptions(screen.getByLabelText("按节点筛选"), "1");
		await user.click(screen.getByRole("button", { name: "来源分析" }));
		expect(screen.getByLabelText("按节点筛选")).toHaveValue("1");
		await screen.findByText("9,594 次");
		const requests = fetch.mock.calls.map(([input]) => String(input));
		expect(requests.some((url) => url.includes("/servers/1/access-ips"))).toBe(
			true,
		);
		expect(requests.some((url) => url.includes("/servers/2/"))).toBe(false);
		await user.click(screen.getByRole("button", { name: "中国" }));
		expect(fetch).toHaveBeenCalledTimes(requests.length);
	});

	it("guards P2-06, drills province on China map click into filtered AccessIPs, and resets", async () => {
		const user = userEvent.setup();
		installFetchMock();
		const list = [
			{ id: 1, place: "hk", name: "香港节点" },
			{ id: 2, place: "cn", province: "广东", name: "深圳节点" },
		];
		const { container } = renderWithQuery(
			<AccessMap list={list} privileged={true} />,
		);
		await screen.findByLabelText("世界地图");
		await user.click(screen.getByRole("button", { name: "中国" }));
		// Only CN flows with a province count in detail total — US stale province 999,999 excluded.
		expect(
			within(screen.getByLabelText("访问概览")).getByText("738,420"),
		).toBeVisible();

		const gd = container.querySelector(
			'[data-region="广东"]',
		) as SVGPathElement;
		expect(gd.getAttribute("role")).toBe("button");
		expect(gd.getAttribute("tabindex")).toBe("0");
		fireEvent.click(gd);

		const dialogs = await screen.findAllByRole("dialog");
		const ipDialog = dialogs[dialogs.length - 1];
		expect(
			within(ipDialog).getByRole("heading", { name: "访问 IP" }),
		).toBeVisible();
		const bar = await within(ipDialog).findByLabelText("当前筛选条件");
		expect(bar.textContent).toContain("省份：广东");

		const table = ipDialog.querySelector(".access-table") as HTMLElement;
		expect(within(table).getByText("113.73.20.1")).toBeVisible();
		expect(within(table).getByText("113.73.20.2")).toBeVisible();
		expect(within(table).queryByText("8.8.8.8")).toBeNull();
		expect(within(table).queryByText("60.208.1.1")).toBeNull();

		await user.click(
			within(ipDialog).getByRole("button", { name: "重置筛选" }),
		);
		await waitFor(() =>
			expect(within(table).getByText("8.8.8.8")).toBeVisible(),
		);
	});

	it("supports keyboard activation on map paths and shows ISP/private/failed insights in expanded modal", async () => {
		const user = userEvent.setup();
		installFetchMock();
		const list = [{ id: 1, place: "hk", name: "香港节点" }];
		renderWithQuery(<AccessMap list={list} privileged={true} />);
		await screen.findByLabelText("世界地图");
		await user.click(screen.getByRole("button", { name: "放大地图" }));

		const mapDialog = (await screen.findAllByRole("dialog")).slice(-1)[0];
		const insights = within(mapDialog).getByLabelText("访问来源分析面板");
		await waitFor(() => {
			expect(
				within(insights).getByRole("button", { name: /内网 \/ 本机/ })
					.textContent,
			).toContain("9,594");
		});
		expect(
			within(insights).getByRole("button", { name: /查询失败/ }).textContent,
		).toContain("13,707");

		// Click private summary chip -> opens AccessIPs filtered to private IPs.
		await user.click(
			within(insights).getByRole("button", { name: /内网 \/ 本机/ }),
		);
		const allDialogs = await screen.findAllByRole("dialog");
		const ipDialog = allDialogs[allDialogs.length - 1];
		const table = ipDialog.querySelector(".access-table") as HTMLElement;
		await waitFor(() => {
			expect(within(table).getByText("172.16.0.1")).toBeVisible();
			expect(within(table).queryByText("113.73.20.1")).toBeNull();
		});
		await user.click(within(ipDialog).getByRole("button", { name: "关闭" }));
		await waitFor(() =>
			expect((ipDialog as HTMLDialogElement).open).toBe(false),
		);

		// Keyboard Enter on foreign country path on world map opens AccessIPs for that country.
		await user.click(within(mapDialog).getByRole("button", { name: "世界" }));
		const us = mapDialog.querySelector('[data-region="US"]') as SVGPathElement;
		fireEvent.keyDown(us, { key: "Enter" });
		const dialogsAfter = await screen.findAllByRole("dialog");
		const openIpDialogs = dialogsAfter.filter(
			(d) => (d as HTMLDialogElement).open,
		);
		const usDialog = openIpDialogs[openIpDialogs.length - 1];
		const bar = await within(usDialog).findByLabelText("当前筛选条件");
		expect(bar.textContent).toContain("国家/地区：美国");
	});
});
