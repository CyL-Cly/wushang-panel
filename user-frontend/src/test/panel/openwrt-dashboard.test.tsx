import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OnlineClock, PanelClock } from "@/panel/OpenWrtClock";
import { OpenWrtDashboard } from "@/panel/OpenWrtDashboard";
import type {
	OpenWrtDashboardData,
	OpenWrtTimeline,
} from "@/panel/openwrt-types";

const dashboard: OpenWrtDashboardData = {
	server_id: 1,
	available: true,
	complete: true,
	live: true,
	at: 1_700_000_000,
	coverage_from: 1_699_990_000,
	covered_until: 1_700_000_000,
	system: {
		model: "GL-MT6000",
		hostname: "router",
		firmware: "OpenWrt 24.10",
		kernel: "6.6.63",
		uptime: 3600 * 30,
		cpu: 12.5,
		cpu_cores: [10, 15],
		load1: 0.42,
		load5: 0.3,
		load15: 0.2,
		mem_total: 1024 ** 3,
		mem_used: 512 * 1024 ** 2,
		mem_free: 256 * 1024 ** 2,
		mem_cache: 128 * 1024 ** 2,
		mounts: [
			{
				mount: "/",
				device: "/dev/root",
				filesystem: "squashfs",
				total: 1024 ** 3,
				used: 512 * 1024 ** 2,
				free: 512 * 1024 ** 2,
			},
		],
	},
	interfaces: [
		{
			name: "wan",
			label: "互联网",
			kind: "wan",
			up: true,
			mac: "aa:bb:cc:00:00:01",
			ipv4: ["10.0.0.2"],
			ipv6: [],
			rx_rate: 1024 * 1024,
			tx_rate: 512 * 1024,
			rx_total: 1024 ** 3,
			tx_total: 512 * 1024 ** 2,
			link: "1000 Mb/s 全双工",
			peer: "",
		},
		{
			name: "lan1",
			label: "lan1",
			kind: "port",
			up: true,
			mac: "",
			ipv4: [],
			ipv6: [],
			rx_rate: 0,
			tx_rate: 0,
			rx_total: 0,
			tx_total: 0,
			link: "1000 Mb/s 全双工",
			peer: "aa:bb:cc:dd:ee:02",
		},
	],
	radios: [
		{
			name: "wlan0",
			band: "5g",
			ssid: "Home",
			encryption: "WPA2-PSK",
			up: true,
			channel: 36,
			width: 80,
			tx_power: 20,
			clients: 1,
			rx_rate: 2048,
			tx_rate: 1024,
			rx_total: 1024,
			tx_total: 512,
			standard: "a/g/n/ac/ax",
		},
	],
	rx_rate: 1024 * 1024,
	tx_rate: 512 * 1024,
	gateway: "192.168.1.1",
	wan_ip: "10.0.0.2",
	internet: true,
	online_clients: 1,
	offline_clients: 1,
	clients: [
		{
			mac: "aa:bb:cc:dd:ee:01",
			name: "手机",
			ip: "192.168.1.20",
			ipv6: [],
			kind: "wifi",
			online: true,
			radio: "wlan0",
			band: "5g",
			ssid: "Home",
			port: "",
			connection: "Home · 5g",
			signal: -52,
			link_rate: 866_700_000,
			rx_rate: 2048,
			tx_rate: 1024,
			rx_total: 1024,
			tx_total: 512,
			online_since: 1_699_990_000,
			last_seen: 1_700_000_000,
			first_seen: 1_699_900_000,
			today_online_seconds: 3600,
			today_unknown_seconds: 0,
		},
		{
			mac: "aa:bb:cc:dd:ee:02",
			name: "",
			ip: "192.168.1.30",
			ipv6: [],
			kind: "wired",
			online: false,
			radio: "",
			band: "",
			ssid: "",
			port: "lan1",
			connection: "有线 · lan1",
			online_since: 0,
			last_seen: 1_699_000_000,
			first_seen: 1_698_000_000,
			today_online_seconds: 0,
			today_unknown_seconds: 0,
		},
	],
	samples: [
		{ at: 1_699_999_900, rx_rate: 1024, tx_rate: 512 },
		{ at: 1_700_000_000, rx_rate: 2048, tx_rate: 1024 },
	],
	alerts: [],
	timezone: "Asia/Shanghai",
	retention_days: 7,
};

const timeline: OpenWrtTimeline = {
	server_id: 1,
	mac: "aa:bb:cc:dd:ee:01",
	timezone: "Asia/Shanghai",
	retention_days: 7,
	days: [
		{
			date: "2026-12-19",
			day_start: 1_700_000_000 - 3600,
			day_end: 1_700_000_000 + 86400 - 3600,
			segments: [
				{ start: 1_700_000_000 - 3600, end: 1_700_000_000, kind: "unknown" },
				{ start: 1_700_000_000, end: 1_700_000_000 + 3600, kind: "online" },
			],
			summary: {
				date: "2026-12-19",
				day_start: 1_700_000_000 - 3600,
				day_end: 1_700_000_000 + 86400 - 3600,
				online_seconds: 3600,
				unknown_seconds: 3600,
				offline_seconds: 86400 - 7200,
				online_rate: 3600 / 86400,
			},
		},
	],
};

function mockFetch(data: OpenWrtDashboardData) {
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			const body = url.includes("/timeline") ? timeline : data;
			return new Response(JSON.stringify(body), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}),
	);
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("OpenWrt 网络仪表盘", () => {
	it("展示概览、状态卡片、网络路径与客户端", async () => {
		mockFetch(dashboard);
		render(<OpenWrtDashboard serverId={1} name="主路由" />);

		await waitFor(() => expect(screen.getByText("GL-MT6000")).toBeTruthy());
		expect(
			screen.getByText(/1 个客户端/, { selector: ".owrt-hero p" }),
		).toBeVisible();
		expect(screen.getByText("在线设备")).toBeVisible();
		expect(screen.getByText("离线设备")).toBeVisible();
		expect(screen.getByText("一切正常")).toBeTruthy();
		expect(screen.getByText("网络路径")).toBeTruthy();
		expect(screen.getByText("吞吐量")).toBeTruthy();
		expect(screen.getByText("流量大户")).toBeTruthy();
		expect(screen.getByRole("button", { name: "手机" })).toBeTruthy();
		// 固件未提供的指标显示破折号，而不是 0。
		expect(screen.getAllByText("—").length).toBeGreaterThan(0);
	});

	it("点击设备打开详情抽屉与 24 小时在线时钟", async () => {
		mockFetch(dashboard);
		render(<OpenWrtDashboard serverId={1} name="主路由" />);

		const row = await screen.findByRole("button", { name: "手机" });
		await userEvent.click(row);

		const dialog = await screen.findByRole("dialog", { name: "设备详情" });
		expect(dialog).toBeTruthy();
		await waitFor(() =>
			expect(screen.getByRole("img", { name: "24 小时在线时钟" })).toBeTruthy(),
		);
		expect(screen.getByText(/未知 1 小时/)).toBeTruthy();
	});

	it("采集失败时标记数据未知而不是全部离线", async () => {
		mockFetch({
			...dashboard,
			complete: false,
			error: "邻居表或网桥转发表不可用",
			online_clients: 0,
		});
		render(<OpenWrtDashboard serverId={1} name="主路由" />);

		await waitFor(() =>
			expect(
				screen.getByText(/数据未知：邻居表或网桥转发表不可用/),
			).toBeTruthy(),
		);
	});

	it("节点未上报时给出说明而不是空白页", async () => {
		mockFetch({ ...dashboard, available: false, clients: [], radios: [] });
		render(<OpenWrtDashboard serverId={1} name="主路由" />);

		await waitFor(() =>
			expect(screen.getByText(/尚未上报网络仪表盘数据/)).toBeTruthy(),
		);
	});
});

it("shows clocks in both groups and opens the offline device on the panel day", async () => {
	const user = userEvent.setup();
	const day = timeline.days[0];
	mockFetch({
		...dashboard,
		now: Date.parse("2026-12-18T18:00:00Z") / 1000,
		clients: dashboard.clients.map((c) => ({ ...c, day })),
	});
	render(<OpenWrtDashboard serverId={1} name="路由器" />);
	expect(
		await screen.findAllByRole("img", { name: "当日在线时段" }),
	).toHaveLength(2);
	expect(screen.getByLabelText("在线记录日期")).toHaveValue("2026-12-19");
	await user.click(screen.getByRole("button", { name: "离线" }));
	expect(screen.getAllByRole("img", { name: "当日在线时段" })).toHaveLength(1);
	await user.click(screen.getByRole("button", { name: /查看在线时段 aa:bb/ }));
	expect(await screen.findByText("在线时段 · 1 段")).toBeVisible();
	expect(screen.getByText("最长 01:00:00")).toBeVisible();
	await user.keyboard("{Escape}");
	await user.click(screen.getByRole("button", { name: "前一天" }));
	expect(screen.getByLabelText("在线记录日期")).toHaveValue("2026-12-18");
	expect(
		vi
			.mocked(fetch)
			.mock.calls.some(([url]) =>
				String(url).endsWith("/dashboard?date=2026-12-18"),
			),
	).toBe(true);
});

it("ticks all hands across panel midnight without altering historic intervals", () => {
	vi.useFakeTimers();
	try {
		const now = Date.parse("2026-12-19T15:59:59Z") / 1000;
		vi.setSystemTime(new Date("2026-12-17T06:00:00Z"));
		const day = timeline.days[0];
		const { container, unmount } = render(
			<PanelClock now={now} timezone="Asia/Shanghai">
				<OnlineClock day={day} timezone="Asia/Shanghai" small />
				<OnlineClock day={day} timezone="Asia/Shanghai" />
			</PanelClock>,
		);
		const rotations = () =>
			Array.from(container.querySelectorAll(".owrt-hands path"), (p) =>
				Number(p.getAttribute("transform")?.split(" ")[0].slice(7)),
			);
		expect(screen.getByText("23:59:59", { selector: "time" })).toBeVisible();
		expect(rotations()[0]).toBeCloseTo(359.99167);
		expect(rotations()[1]).toBeCloseTo(359.9);
		expect(rotations()[2]).toBe(354);
		const arc = container.querySelector(".owrt-ring.online")?.getAttribute("d");
		act(() => vi.advanceTimersByTime(1000));
		expect(screen.getByText("00:00:00", { selector: "time" })).toBeVisible();
		expect(rotations()).toEqual([0, 0, 0, 0, 0, 0]);
		act(() => vi.advanceTimersByTime(15000));
		expect(rotations()).toEqual([0.125, 1.5, 90, 0.125, 1.5, 90]);
		expect(container.querySelector(".owrt-ring.online")).toHaveAttribute(
			"d",
			arc,
		);
		unmount();
		expect(vi.getTimerCount()).toBe(0);
	} finally {
		vi.useRealTimers();
	}
});
it("keeps the reference overview and independent radio charts backed by samples", async () => {
	mockFetch({
		...dashboard,
		samples: dashboard.samples.map((s) => ({
			...s,
			cpu: 0,
			radios: [{ name: "wlan0", rx_rate: 1, tx_rate: 2 }],
		})),
	});
	const user = userEvent.setup();
	const { container } = render(<OpenWrtDashboard serverId={1} name="主路由" />);
	expect(
		await screen.findByText("上行链路", { selector: ".owrt-card b" }),
	).toBeVisible();
	expect(container.querySelectorAll(".owrt-card")).toHaveLength(6);
	expect(screen.getAllByRole("img", { name: "CPU 使用率趋势" })).toHaveLength(
		2,
	);
	expect(screen.getAllByRole("img", { name: /上下行速率曲线/ })).toHaveLength(
		3,
	);
	await user.selectOptions(screen.getByLabelText("吞吐量来源"), "wlan0");
	expect(
		screen.queryByRole("img", { name: "上行链路 上下行速率曲线" }),
	).toBeNull();
	await user.click(screen.getByRole("button", { name: "镜像" }));
	await user.click(screen.getByRole("button", { name: "自定义" }));
	await user.click(screen.getByRole("button", { name: "网络路径" }));
	expect(screen.queryByRole("heading", { name: "网络路径" })).toBeNull();
});
