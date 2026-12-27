import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OpenWrtDashboard } from "@/panel/OpenWrtDashboard";
import {
	BRIDGED_WIRED_HINT,
	clientAnomalies,
	clientDisplayName,
	collectionGaps,
	connectionMedium,
	deviceCategory,
	qualityScoreLabel,
	sortOpenWrtClients,
	wifiQualityScore,
} from "@/panel/openwrt-format";
import type {
	OpenWrtClient,
	OpenWrtDashboardData,
} from "@/panel/openwrt-types";

const T0 = 1_700_000_000;

function makeClient(partial: Partial<OpenWrtClient>): OpenWrtClient {
	return {
		mac: "aa:bb:cc:00:00:01",
		name: "",
		ip: "192.168.1.2",
		ipv6: [],
		kind: "wifi",
		online: true,
		radio: "wlan0",
		band: "5g",
		ssid: "Home",
		port: "",
		connection: "",
		signal: -60,
		noise: -92,
		link_rate: 400_000_000,
		rx_rate: 1024,
		tx_rate: 512,
		rx_total: 1024,
		tx_total: 1024,
		retries: 0,
		quality: null,
		online_since: T0 - 3600,
		last_seen: T0,
		first_seen: T0 - 86400,
		today_online_seconds: 3600,
		today_unknown_seconds: 0,
		...partial,
	};
}

const asgard = makeClient({
	name: "Asgard",
	mac: "aa:bb:cc:00:00:10",
	ip: "192.168.1.10",
	signal: -54,
	noise: -90,
	link_rate: 6_000_000,
	retries: 491_306,
	rx_total: 9.1 * 1024 ** 3,
	tx_total: 2.1 * 1024 ** 3,
	rx_rate: 2048,
});

const desktopRetry = makeClient({
	name: "DESKTOP-HQCU0BR",
	mac: "aa:bb:cc:00:00:11",
	ip: "192.168.1.11",
	signal: -62,
	noise: -90,
	link_rate: 866_700_000,
	retries: 123_381,
	rx_total: 5.1 * 1024 ** 3,
	tx_total: 2.4 * 1024 ** 3,
});

const iphone = makeClient({
	name: "iPhone",
	mac: "aa:bb:cc:00:00:12",
	ip: "192.168.1.12",
	signal: -66,
	noise: -92,
	link_rate: 433_000_000,
	retries: 64_525,
});

const redmiBridged = makeClient({
	name: "Redmi-K50-Ultra",
	mac: "aa:bb:cc:00:00:13",
	ip: "192.168.1.13",
	kind: "wired",
	radio: "",
	band: "",
	ssid: "",
	port: "",
	signal: null,
	noise: null,
	link_rate: null,
	retries: null,
	connection: "有线 · br-lan",
});

const yeelinkBridged = makeClient({
	name: "yeelink-light-bslamp2_mibt8B6D",
	mac: "aa:bb:cc:00:00:14",
	ip: "192.168.1.14",
	kind: "wired",
	radio: "",
	band: "",
	ssid: "",
	port: "",
	signal: null,
	noise: null,
	link_rate: null,
	retries: null,
});

const oppoPadBridged = makeClient({
	name: "OPPO-Pad-3-Pro",
	mac: "aa:bb:cc:00:00:15",
	ip: "192.168.1.15",
	kind: "wired",
	radio: "",
	band: "",
	ssid: "",
	port: "br-lan",
	signal: undefined,
});

const weakUnnamed = makeClient({
	name: "",
	mac: "aa:bb:cc:6e:5a:d4",
	ip: "192.168.1.20",
	signal: -76,
	noise: -94,
	link_rate: 72_000_000,
	retries: 320,
});

const healthyWifi = makeClient({
	name: "MacBook-Air",
	mac: "aa:bb:cc:00:00:21",
	ip: "192.168.1.21",
	signal: -51,
	noise: -95,
	link_rate: 866_700_000,
	retries: 40,
});

const wiredDesktop = makeClient({
	name: "NAS-Storage",
	mac: "aa:bb:cc:00:00:22",
	ip: "192.168.1.22",
	kind: "wired",
	radio: "",
	band: "",
	ssid: "",
	port: "lan1",
	signal: null,
	link_rate: null,
	connection: "有线 · lan1",
	online: false,
	last_seen: T0 - 1800,
});

const allClients = [
	asgard,
	desktopRetry,
	iphone,
	redmiBridged,
	yeelinkBridged,
	oppoPadBridged,
	weakUnnamed,
	healthyWifi,
	wiredDesktop,
];

function makeDashboard(
	partial: Partial<OpenWrtDashboardData> = {},
): OpenWrtDashboardData {
	return {
		server_id: 2,
		now: T0,
		available: true,
		complete: true,
		live: true,
		at: T0,
		coverage_from: T0 - 86400,
		covered_until: T0,
		interfaces: [],
		radios: [
			{
				name: "wlan0",
				band: "5g",
				ssid: "Home",
				encryption: "WPA3",
				up: true,
				channel: 36,
				width: 80,
				tx_power: 23,
				clients: 4,
				rx_rate: 1024,
				tx_rate: 1024,
				rx_total: 1024,
				tx_total: 1024,
				standard: "ax",
			},
		],
		rx_rate: 4096,
		tx_rate: 2048,
		gateway: "192.168.1.1",
		wan_ip: "100.64.0.2",
		internet: true,
		online_clients: allClients.filter((c) => c.online).length,
		offline_clients: allClients.filter((c) => !c.online).length,
		clients: allClients,
		samples: [],
		alerts: [],
		timezone: "Asia/Shanghai",
		retention_days: 7,
		...partial,
	};
}

function mockFetch(data: OpenWrtDashboardData) {
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/wol")) {
				return Response.json({ items: [], connected: true, supported: true });
			}
			if (url.includes("/timeline")) {
				return Response.json({
					server_id: 2,
					mac: "aa",
					timezone: "Asia/Shanghai",
					retention_days: 7,
					days: [],
				});
			}
			return Response.json(data);
		}),
	);
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("回退 Wi-Fi 质量分", () => {
	it("对 Asgard 真实异常样本给出低分较差而非只看信号良好", () => {
		const q = wifiQualityScore(asgard);
		expect(q.source).toBe("estimated");
		expect(q.score).not.toBeNull();
		expect(q.score).toBeGreaterThanOrEqual(0);
		expect(q.score).toBeLessThan(40);
		expect(q.label).toBe("较差");
		expect(wifiQualityScore(asgard)).toEqual(q);
	});

	it("健康 Wi-Fi 与较弱 Wi-Fi 分别落在对应档位，SNR 截断合理", () => {
		const good = wifiQualityScore(healthyWifi);
		expect(good.score).toBeGreaterThanOrEqual(80);
		expect(good.label).toBe("优秀");

		const mid = wifiQualityScore({
			...makeClient({}),
			quality: null,
			signal: -64,
			noise: -92,
			link_rate: 150_000_000,
			retries: 2_000,
		});
		expect(mid.score).toBeGreaterThanOrEqual(40);
		expect(mid.score).toBeLessThan(80);

		const saturated = wifiQualityScore({
			...makeClient({}),
			quality: null,
			signal: -35,
			noise: -100,
			link_rate: 1_200_000_000,
			retries: 0,
		});
		expect(saturated.snr).toBe(65);
		expect(saturated.score).toBe(100);

		expect(qualityScoreLabel(90).label).toBe("优秀");
		expect(qualityScoreLabel(70).label).toBe("良好");
		expect(qualityScoreLabel(50).label).toBe("一般");
		expect(qualityScoreLabel(20).label).toBe("较差");
	});

	it("优先采用非空 quality 上报值，有线无信号客户端不强行评分", () => {
		const reported = wifiQualityScore({ ...healthyWifi, quality: 73 });
		expect(reported).toMatchObject({
			score: 73,
			label: "良好",
			source: "reported",
		});

		const wired = wifiQualityScore(wiredDesktop);
		expect(wired.score).toBeNull();
		const brLanOnly = wifiQualityScore(redmiBridged);
		expect(brLanOnly.score).toBeNull();
	});

	it("缺 noise 时按 -95 dBm 底噪估算并在 tooltip 说明", () => {
		const q = wifiQualityScore({ ...healthyWifi, noise: undefined });
		expect(q.snr).toBe(44);
		expect(q.detail).toContain("估算");
	});
});

describe("异常角标判定", () => {
	it("捕获真实重传与低链路速率样本", () => {
		const asgardKeys = clientAnomalies(asgard).map((a) => a.label);
		expect(asgardKeys).toContain("链路速率低");
		expect(asgardKeys).toContain("重传高");
		expect(asgardKeys).not.toContain("信号弱");

		expect(clientAnomalies(desktopRetry).map((a) => a.label)).toContain(
			"重传高",
		);
		expect(clientAnomalies(iphone).map((a) => a.label)).toEqual(["重传高"]);
	});

	it("遵守 54 Mbps、10k 重传与 -70 dBm 阈值边界", () => {
		expect(
			clientAnomalies({
				...makeClient({}),
				link_rate: 54_000_000,
				retries: 9_999,
				signal: -69,
			}),
		).toEqual([]);
		const exact = clientAnomalies({
			...makeClient({}),
			link_rate: 53_999_999,
			retries: 10_000,
			signal: -70,
		}).map((a) => a.key);
		expect(exact).toEqual(["low_link", "high_retry", "weak_signal"]);
	});
});

describe("桥接 / ARP 连接标识与设备类别", () => {
	it("br-lan / 无端口有线记录显示 有线 / 桥接 并带 AP 提示", () => {
		const m = connectionMedium(redmiBridged);
		expect(m.ambiguous).toBe(true);
		expect(m.label).toBe("有线 / 桥接");
		expect(m.hint).toContain("AP");
		expect(BRIDGED_WIRED_HINT).toBe(
			"仅通过桥接转发表看到该设备可能位于 AP 下方",
		);
		expect(connectionMedium(oppoPadBridged).ambiguous).toBe(true);
		expect(connectionMedium(wiredDesktop).ambiguous).toBe(false);
		expect(connectionMedium(wiredDesktop).label).toBe("有线");
	});

	it("按主机名识别 IoT / 手机 / 平板 / 音箱类别且避免误标", () => {
		expect(deviceCategory(yeelinkBridged)?.label).toBe("智能家居");
		expect(deviceCategory({ name: "midea_ac_0432" })?.label).toBe("智能家居");
		expect(deviceCategory({ name: "yunmi-waterpurifier-v2_miio1155117" })?.label).toBe(
			"智能家居",
		);
		expect(deviceCategory({ name: "MiAiSoundbox-L06A" })?.label).toBe(
			"智能音箱",
		);
		expect(deviceCategory(redmiBridged)?.label).toBe("手机");
		expect(deviceCategory({ name: "iphone" })?.label).toBe("手机");
		expect(deviceCategory({ name: "vivo-X100" })?.label).toBe("手机");
		expect(deviceCategory(oppoPadBridged)?.label).toBe("平板电脑");
		expect(deviceCategory(desktopRetry)).toBeNull();
		expect(deviceCategory({ name: "" })).toBeNull();
	});
});

describe("未命名客户端友好标签", () => {
	it("空名称显示 MAC 后三段短标签，非空名称保持原样", () => {
		expect(clientDisplayName(weakUnnamed)).toBe("未命名 · 6e:5a:d4");
		expect(clientDisplayName({ name: "", mac: "" })).toBe("未命名设备");
		expect(clientDisplayName(asgard)).toBe("Asgard");
	});
});

describe("筛选与排序纯函数", () => {
	it("支持累计流量、重传数与信号强度排序且不修改原数组", () => {
		const input = [asgard, desktopRetry, healthyWifi];
		const copy = [...input];
		expect(sortOpenWrtClients(input, "total").map((c) => c.name)).toEqual([
			"Asgard",
			"DESKTOP-HQCU0BR",
			"MacBook-Air",
		]);
		expect(sortOpenWrtClients(input, "retries")[0].name).toBe("Asgard");
		expect(sortOpenWrtClients(input, "signal")[0].name).toBe("MacBook-Air");
		expect(input).toEqual(copy);
	});
});

describe("采集缺口汇总", () => {
	it("优先使用 data.gaps 并按最新缺口排序、去除重复区间", () => {
		const gaps = collectionGaps({
			gaps: [
				{ started_at: T0 - 3600, ended_at: T0 - 3600 + 120 },
				{ started_at: T0 - 1200, ended_at: T0 - 420 },
				{ started_at: T0 - 1200, ended_at: T0 - 420 },
			],
			clients: [],
		});
		expect(gaps).toHaveLength(2);
		expect(gaps[0]).toEqual({
			start: T0 - 1200,
			end: T0 - 420,
			seconds: 780,
		});
	});

	it("后端未下发 gaps 时合并客户端 day 中的 unknown 时间段", () => {
		const day = {
			date: "2023-11-14",
			day_start: T0 - 86400,
			day_end: T0 + 3600,
			segments: [
				{ start: T0 - 1000, end: T0 - 400, kind: "unknown" as const },
				{ start: T0 - 800, end: T0 - 200, kind: "unknown" as const },
			],
			summary: {
				date: "2023-11-14",
				day_start: T0 - 86400,
				day_end: T0 + 3600,
				online_seconds: 100,
				unknown_seconds: 800,
				offline_seconds: 0,
				online_rate: 1,
			},
		};
		const gaps = collectionGaps({
			clients: [
				makeClient({ mac: "m1", day }),
				makeClient({ mac: "m2", day }),
			],
		});
		expect(gaps).toEqual([{ start: T0 - 1000, end: T0 - 200, seconds: 800 }]);
	});
});

describe("OpenWrt 仪表盘 UX 集成", () => {
	it("渲染质量条、异常角标、类别徽标与诚实的连接标签", async () => {
		mockFetch(makeDashboard());
		const { container } = render(
			<OpenWrtDashboard serverId={2} name="OpenWrt主路由" />,
		);

		expect(await screen.findByRole("button", { name: "Asgard" })).toBeVisible();
		expect(screen.getAllByText("链路速率低").length).toBeGreaterThan(0);
		expect(screen.getAllByText("重传高").length).toBeGreaterThan(0);
		expect(screen.getAllByText("信号弱").length).toBeGreaterThan(0);
		expect(screen.getByText("智能家居")).toBeVisible();
		expect(screen.getByText("平板电脑")).toBeVisible();
		expect(screen.getByText("未命名 · 6e:5a:d4")).toBeVisible();

		// 有线直连仍显示“有线”，桥接客户端显示“有线 / 桥接”。
		expect(screen.getAllByText("有线 / 桥接").length).toBeGreaterThanOrEqual(3);
		expect(container.querySelectorAll(".owrt-qbar").length).toBeGreaterThan(0);
		expect(container.querySelectorAll(".owrt-qbar-fill").length).toBeGreaterThan(
			0,
		);
		// 直连有线 NAS 不被误导性标成桥接，也不给虚假 Wi-Fi 质量分。
		const nasRow = screen
			.getByRole("button", { name: "NAS-Storage" })
			.closest("article") as HTMLElement;
		expect(within(nasRow).getByText("有线")).toBeVisible();
		expect(within(nasRow).queryByText("有线 / 桥接")).toBeNull();
	});

	it("筛选 pills、搜索、排序与空状态重置协同工作", async () => {
		const user = userEvent.setup();
		mockFetch(makeDashboard());
		render(<OpenWrtDashboard serverId={2} name="主路由" />);
		await screen.findByRole("button", { name: "Asgard" });

		// 6 个筛选 pill 的可访问名称精确匹配文案。
		for (const label of [
			"全部",
			"在线",
			"离线",
			"异常",
			"信号较弱",
			"未命名",
		]) {
			expect(screen.getByRole("button", { name: label })).toBeTruthy();
		}

		await user.click(screen.getByRole("button", { name: "异常" }));
		expect(screen.getByRole("button", { name: "Asgard" })).toBeVisible();
		expect(screen.queryByRole("button", { name: "MacBook-Air" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Redmi-K50-Ultra" })).toBeNull();

		await user.click(screen.getByRole("button", { name: "信号较弱" }));
		expect(screen.getByText("192.168.1.20")).toBeVisible();
		expect(
			screen.getByRole("button", { name: "未命名 · 6e:5a:d4" }),
		).toBeVisible();
		expect(screen.queryByRole("button", { name: "iPhone" })).toBeNull();

		await user.click(screen.getByRole("button", { name: "未命名" }));
		expect(
			screen.getByRole("button", { name: "未命名 · 6e:5a:d4" }),
		).toBeVisible();
		expect(screen.queryByRole("button", { name: "Asgard" })).toBeNull();

		await user.click(screen.getByRole("button", { name: "全部" }));
		const search = screen.getByLabelText("搜索客户端");
		await user.type(search, "192.168.1.13");
		expect(screen.getByRole("button", { name: "Redmi-K50-Ultra" })).toBeVisible();
		expect(screen.queryByRole("button", { name: "Asgard" })).toBeNull();

		await user.clear(search);
		await user.type(search, "6e:5a:d4");
		expect(
			screen.getByRole("button", { name: "未命名 · 6e:5a:d4" }),
		).toBeVisible();

		await user.clear(search);
		await user.selectOptions(screen.getByLabelText("设备排序"), "total");
		const articles = Array.from(
			document.querySelectorAll(".owrt-device .owrt-link"),
		).map((n) => n.textContent);
		expect(articles[0]).toBe("Asgard");

		await user.type(search, "zzz-no-such-device-999");
		expect(
			screen.getByText("没有符合当前筛选条件的设备"),
		).toBeVisible();
		await user.click(screen.getByRole("button", { name: "重置筛选" }));
		await waitFor(() => {
			expect(search).toHaveValue("");
			expect(screen.getByRole("button", { name: "Asgard" })).toBeVisible();
			expect(screen.getByRole("button", { name: "全部" })).toHaveAttribute(
				"aria-pressed",
				"true",
			);
		});
		expect(screen.getByLabelText("设备排序")).toHaveValue("default");
	}, 15_000);

	it("空状态只有唯一 重置筛选 按钮可点击恢复", async () => {
		const user = userEvent.setup();
		mockFetch(makeDashboard());
		render(<OpenWrtDashboard serverId={2} name="主路由" />);
		await screen.findByRole("button", { name: "Asgard" });
		await user.type(screen.getByLabelText("搜索客户端"), "not-found-xyz");
		const resetButtons = screen.getAllByRole("button", { name: "重置筛选" });
		expect(resetButtons).toHaveLength(1);
		await user.click(resetButtons[0]);
		expect(screen.getByRole("button", { name: "Asgard" })).toBeVisible();
	});

	it("采集缺口横幅默认折叠、可展开显示时长与列表", async () => {
		const user = userEvent.setup();
		mockFetch(
			makeDashboard({
				gaps: [
					{ started_at: T0 - 3600, ended_at: T0 - 3600 + 120 },
					{ started_at: T0 - 1200, ended_at: T0 - 420 },
				],
			}),
		);
		render(<OpenWrtDashboard serverId={2} name="主路由" />);
		const banner = await screen.findByRole("region", {
			name: "采集缺口提醒",
		});
		const toggle = within(banner).getByRole("button", {
			name: /采集缺口提醒/,
		});
		expect(toggle).toHaveAttribute("aria-expanded", "false");
		expect(within(banner).getByText("2 次")).toBeVisible();
		expect(within(banner).getByText(/最近缺口 13 分/)).toBeVisible();
		expect(document.querySelectorAll(".owrt-gap-list li")).toHaveLength(0);

		await user.click(toggle);
		expect(toggle).toHaveAttribute("aria-expanded", "true");
		expect(document.querySelectorAll(".owrt-gap-list li")).toHaveLength(2);
		expect(screen.getAllByText("13 分").length).toBeGreaterThanOrEqual(1);

		await user.click(toggle);
		expect(toggle).toHaveAttribute("aria-expanded", "false");
	});

	it("没有 data.gaps 时从当日 unknown 段感知采集缺口", async () => {
		const day = {
			date: new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(
				new Date(T0 * 1000),
			),
			day_start: T0 - 3600,
			day_end: T0 + 3600,
			segments: [
				{ start: T0 - 1800, end: T0 - 1020, kind: "unknown" as const },
			],
			summary: {
				date: "",
				day_start: T0 - 3600,
				day_end: T0 + 3600,
				online_seconds: 3000,
				unknown_seconds: 780,
				offline_seconds: 0,
				online_rate: 0.8,
			},
		};
		mockFetch(
			makeDashboard({
				gaps: undefined,
				clients: [makeClient({ ...asgard, day })],
			}),
		);
		render(<OpenWrtDashboard serverId={2} name="主路由" />);
		await screen.findByRole("button", { name: "Asgard" });
		expect(document.querySelector(".owrt-gap-banner")).toBeTruthy();
		expect(screen.getByText(/最近缺口 13 分/)).toBeVisible();
	});

	it("详情抽屉展示质量估算、SNR 与桥接提示", async () => {
		const user = userEvent.setup();
		mockFetch(makeDashboard());
		render(<OpenWrtDashboard serverId={2} name="主路由" />);
		await user.click(await screen.findByRole("button", { name: "Asgard" }));
		const dialog = await screen.findByRole("dialog", { name: "设备详情" });
		expect(within(dialog).getByText("6.0 Mbit/s")).toBeVisible();
		expect(within(dialog).getByText(/36 dB/)).toBeVisible();
		expect(within(dialog).getByText(/分 · 较差/)).toBeVisible();
		expect(within(dialog).getAllByText("链路速率低").length).toBeGreaterThan(0);

		await user.keyboard("{Escape}");
		await user.click(screen.getByRole("button", { name: "Redmi-K50-Ultra" }));
		const dialog2 = await screen.findByRole("dialog", { name: "设备详情" });
		expect(within(dialog2).getByText(/有线 \/ 桥接/)).toBeVisible();
	});
});
