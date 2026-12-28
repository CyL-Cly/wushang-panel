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
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MetricDataPoint, NezhaServer } from "@/types/nezha-api";
import { Alerts } from "@/panel/Alerts";
import {
	buildUptimeSummary,
	Detail,
	formatDurationMs,
	summarizeTraffic,
} from "@/panel/Detail";
import { machine } from "@/panel/data";
import { SSHLogins } from "@/panel/SSHLogins";
import { computeTrendSummary, TrendChart } from "@/panel/TrendChart";

const NOW = Date.UTC(2026, 11, 27, 12, 0, 0);
const HOUR = 3_600_000;
const MINUTE = 60_000;

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

function jsonResponse(data: unknown) {
	return Promise.resolve(Response.json({ success: true, data }));
}

function renderWithQuery(ui: React.ReactElement) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return {
		...render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>),
		client,
	};
}

function makeMachine(overrides: Partial<NezhaServer> = {}, online = true) {
	const server = {
		id: 7,
		name: "gcus_free",
		last_active: new Date(NOW - 15_000).toISOString(),
		host: { mem_total: 8 * 1024 ** 3, disk_total: 64 * 1024 ** 3, arch: "amd64" },
		state: {
			cpu: 12,
			mem_used: 2 * 1024 ** 3,
			disk_used: 20 * 1024 ** 3,
			net_in_speed: 2 * 1024 ** 2,
			net_out_speed: 1024 ** 2,
			temperatures: [{ Name: "cpu_thermal", Temperature: 58 }],
		},
		...overrides,
	} as NezhaServer;
	return {
		m: machine(server, online, [], undefined, NOW),
		server,
	};
}

function buildUptimePayload(sessions: Array<[number, number]>, online = true) {
	return {
		server_id: 7,
		days: 1,
		max_days: 7,
		window_start: new Date(NOW - 24 * HOUR).toISOString(),
		window_end: new Date(NOW).toISOString(),
		total_online_seconds: sessions.reduce(
			(sum, [s, e]) => sum + Math.round((e - s) / 1000),
			0,
		),
		online_rate: 0,
		currently_online: online,
		last_active: new Date(sessions[sessions.length - 1]?.[1] ?? NOW).toISOString(),
		periods: sessions.map(([s, e], i) => ({
			start: new Date(s).toISOString(),
			end: new Date(e).toISOString(),
			ongoing: online && i === sessions.length - 1,
		})),
		daily: [],
	};
}

describe("Detail analytics helpers", () => {
	it("formats durations in compact human units and guards invalid values", () => {
		expect(formatDurationMs(Number.NaN)).toBe("—");
		expect(formatDurationMs(-10)).toBe("—");
		expect(formatDurationMs(500)).toBe("1 秒");
		expect(formatDurationMs(45_000)).toBe("45 秒");
		expect(formatDurationMs(3 * MINUTE + 20_000)).toBe("3 分 20 秒");
		expect(formatDurationMs(42 * MINUTE)).toBe("42 分钟");
		expect(formatDurationMs(2 * HOUR + 15 * MINUTE)).toBe("2 小时 15 分");
		expect(formatDurationMs(51 * HOUR)).toBe("2 天 3 小时");
	});

	it("computes uptime KPIs, reconnect instability and sorted offline gaps", () => {
		const sessions: Array<[number, number]> = [];
		let cursor = NOW - 24 * HOUR + 10 * MINUTE;
		// 9 sessions -> 8 short offline gaps (unstable: 8 reconnects/day >= 5).
		for (let i = 0; i < 9; i++) {
			const start = cursor;
			const end = start + 90 * MINUTE;
			sessions.push([start, end]);
			cursor = end + (i + 2) * MINUTE;
		}
		sessions[sessions.length - 1][1] = NOW;
		const payload = {
			...buildUptimePayload(sessions, true),
			online_rate: 94.25,
		};
		const summary = buildUptimeSummary(payload, NOW);
		expect(summary).not.toBeNull();
		expect(summary?.sessionCount).toBe(9);
		expect(summary?.reconnectCount).toBe(8);
		expect(summary?.onlineRate).toBeCloseTo(94.25, 5);
		expect(summary?.unstable).toBe(true);
		expect(summary?.currentlyOnline).toBe(true);
		expect(summary?.avgSessionMs).toBeGreaterThan(0);
		expect(summary?.offlineEvents).toHaveLength(8);
		// Newest offline gap first; durations match inter-session gaps.
		expect(summary?.offlineEvents[0].start).toBeGreaterThan(
			summary?.offlineEvents[1].start ?? 0,
		);
		expect(summary?.offlineEvents[0].ongoing).toBe(false);
		expect(summary?.offlineEvents.every((g) => g.durationMs > 1000)).toBe(true);
	});

	it("represents an offline-since-Dec-25 node with no in-window sessions", () => {
		const lastActive = NOW - 2 * 24 * HOUR - 3 * HOUR;
		const payload = {
			window_start: new Date(NOW - 24 * HOUR).toISOString(),
			window_end: new Date(NOW).toISOString(),
			online_rate: 0,
			currently_online: false,
			last_active: new Date(lastActive).toISOString(),
			periods: [],
		};
		const summary = buildUptimeSummary(payload, NOW);
		expect(summary?.onlineRate).toBe(0);
		expect(summary?.sessionCount).toBe(0);
		expect(summary?.avgSessionMs).toBeNull();
		expect(summary?.currentlyOnline).toBe(false);
		expect(summary?.offlineEvents).toHaveLength(1);
		expect(summary?.offlineEvents[0].ongoing).toBe(true);
		expect(summary?.offlineEvents[0].durationMs).toBe(NOW - lastActive);
		expect(
			formatDurationMs(summary?.offlineEvents[0].durationMs ?? 0),
		).toContain("天");
	});

	it("ignores sub-second boundary jitter and handles malformed payloads", () => {
		const s1 = NOW - 2 * HOUR;
		const e1 = s1 + 50 * MINUTE;
		const payload = {
			window_start: new Date(NOW - 24 * HOUR).toISOString(),
			window_end: new Date(NOW).toISOString(),
			currently_online: true,
			periods: [
				{ start: new Date(s1).toISOString(), end: new Date(e1).toISOString() },
				{
					start: new Date(e1 + 200).toISOString(),
					end: new Date(NOW).toISOString(),
					ongoing: true,
				},
			],
		};
		const summary = buildUptimeSummary(payload, NOW);
		expect(summary?.sessionCount).toBe(2);
		expect(summary?.reconnectCount).toBe(0);
		expect(summary?.offlineEvents).toHaveLength(0);
		expect(summary?.unstable).toBe(false);

		expect(buildUptimeSummary(undefined, NOW)).toBeNull();
		expect(buildUptimeSummary([], NOW)).toBeNull();
		expect(buildUptimeSummary({}, NOW)).toBeNull();
	});

	it("summarizes cumulative traffic deltas with reset guard and hourly peak", () => {
		const base = new Date(2026, 11, 20, 8, 0, 0).getTime();
		const inTransfer: MetricDataPoint[] = [
			{ ts: base + 10 * MINUTE, value: 1000 },
			{ ts: base + 50 * MINUTE, value: 1000 + 1024 ** 3 }, // hour 8: +1 GiB
			{ ts: base + 70 * MINUTE, value: 50 }, // counter reset -> skipped
			{ ts: base + 110 * MINUTE, value: 50 + 256 * 1024 ** 2 }, // hour 9: +256 MiB
		];
		const outTransfer: MetricDataPoint[] = [
			{ ts: base + 10 * MINUTE, value: 2000 },
			{ ts: base + 50 * MINUTE, value: 2000 + 128 * 1024 ** 2 }, // hour 8: +128 MiB
			{ ts: base + 110 * MINUTE, value: 2000 + 128 * 1024 ** 2 + 512 * 1024 ** 2 }, // hour 9: +512 MiB
		];
		const result = summarizeTraffic(inTransfer, outTransfer);
		expect(result.inBytes).toBe(1024 ** 3 + 256 * 1024 ** 2);
		expect(result.outBytes).toBe(128 * 1024 ** 2 + 512 * 1024 ** 2);
		// Hour 8 total = 1 GiB + 128 MiB = 1.125 GiB > hour 9 (768 MiB).
		expect(result.peakHourBytes).toBe(1024 ** 3 + 128 * 1024 ** 2);
		expect(result.peakHourIn).toBe(1024 ** 3);
		expect(result.peakHourOut).toBe(128 * 1024 ** 2);
		expect(result.peakHourStart).toBe(base);
	});

	it("falls back to speed integration when cumulative transfer counters are missing", () => {
		const speedRows: MetricDataPoint[] = [];
		for (let i = 0; i <= 12; i++) {
			speedRows.push({
				ts: NOW - HOUR + i * 5 * MINUTE,
				value: 1024 ** 2, // 1 MiB/s
			});
		}
		const result = summarizeTraffic([], [], speedRows, []);
		expect(result.inBytes).toBeGreaterThan(0);
		expect(result.outBytes).toBe(0);
		expect(result.peakHourBytes).toBeGreaterThan(0);
		// ~1 hour * 1 MiB/s ≈ 3600 MiB (accounting partial bucket boundaries)
		expect(result.inBytes).toBeLessThanOrEqual(3700 * 1024 ** 2);
	});
});

describe("computeTrendSummary", () => {
	it("handles sparse, missing and out-of-window points gracefully", () => {
		const s = computeTrendSummary(
			[
				[
					{ ts: 100, value: 50 },
					{ ts: 200, value: 60 },
					{ ts: 250, value: Number.NaN },
				],
				[{ ts: 200, value: 40 }],
				[{ ts: 50, value: 999 }],
			],
			100,
			200,
		);
		expect(s.min).toBe(40);
		expect(s.max).toBe(60);
		expect(s.avg).toBe(50);
		// Latest shared timestamp ties resolve deterministically to the higher reading.
		expect(s.latest).toBe(60);
		expect(s.latestTs).toBe(200);
		expect(s.count).toBe(3);

		const empty = computeTrendSummary([[{ ts: 1, value: Number.NaN }]], 0, 10);
		expect(empty).toMatchObject({
			min: null,
			max: null,
			avg: null,
			latest: null,
			count: 0,
		});
	});
});

describe("TrendChart legend & summary polish", () => {
	const baseTs = NOW - HOUR;
	const multiSeries = [
		{
			name: "cpu_thermal",
			points: [
				{ ts: baseTs + 50 * MINUTE, value: 60 },
				{ ts: baseTs + 51 * MINUTE, value: 80 },
				{ ts: baseTs + 52 * MINUTE, value: 85 },
			],
		},
		{
			name: "mt7915_phy0",
			points: [
				{ ts: baseTs + 50 * MINUTE, value: 40 },
				{ ts: baseTs + 51 * MINUTE, value: 43 },
				{ ts: baseTs + 52 * MINUTE, value: 46 },
			],
		},
		{
			name: "nvme0",
			points: [
				{ ts: baseTs + 50 * MINUTE, value: 32 },
				{ ts: baseTs + 51 * MINUTE, value: 34 },
				{ ts: baseTs + 52 * MINUTE, value: 35 },
			],
		},
	];

	function renderMulti() {
		return render(
			<TrendChart
				points={[]}
				series={multiSeries}
				end={NOW}
				span={HOUR}
				rangeLabel="1 小时"
				format={(v) => `${v.toFixed(1)}°`}
				scaleMode="number"
				empty="该时段暂无采样"
			/>,
		);
	}

	it("toggles sensors with keyboard-accessible buttons and keeps colors stable", async () => {
		const user = userEvent.setup();
		const { container } = renderMulti();
		const cpuBtn = screen.getByRole("button", { name: "cpu_thermal" });
		const wifiBtn = screen.getByRole("button", { name: "mt7915_phy0" });
		const nvmeBtn = screen.getByRole("button", { name: "nvme0" });

		expect(cpuBtn).toHaveAttribute("aria-pressed", "true");
		expect(wifiBtn).toHaveAttribute("aria-pressed", "true");
		expect(nvmeBtn).toHaveAttribute("aria-pressed", "true");
		expect(container.querySelectorAll('path[fill="none"]')).toHaveLength(3);
		const fullPeakYMax = Number(
			container.querySelector("svg")?.getAttribute("data-y-max"),
		);
		expect(fullPeakYMax).toBe(100);

		// Hide hottest sensor: paths drop, Y axis rescales to cooler sensors.
		await user.click(cpuBtn);
		expect(cpuBtn).toHaveAttribute("aria-pressed", "false");
		expect(container.querySelectorAll('path[fill="none"]')).toHaveLength(2);
		const reducedYMax = Number(
			container.querySelector("svg")?.getAttribute("data-y-max"),
		);
		expect(reducedYMax).toBeLessThan(fullPeakYMax);

		// Remaining stroke colors are unchanged (orange stays orange for wifi).
		const wifiStroke = Array.from(
			container.querySelectorAll('path[fill="none"]'),
		).map((p) => p.getAttribute("stroke"));
		expect(wifiStroke[0]).toBe("var(--orange)");

		// Keyboard Enter toggles via native button semantics.
		wifiBtn.focus();
		await user.keyboard("{Enter}");
		expect(wifiBtn).toHaveAttribute("aria-pressed", "false");

		// Cannot hide the final remaining visible sensor by accident.
		await user.click(nvmeBtn);
		expect(nvmeBtn).toHaveAttribute("aria-pressed", "true");
		expect(nvmeBtn.getAttribute("aria-pressed")).toBe("true");

		// Reset restores all sensors.
		await user.click(screen.getByRole("button", { name: "显示全部" }));
		expect(cpuBtn).toHaveAttribute("aria-pressed", "true");
		expect(wifiBtn).toHaveAttribute("aria-pressed", "true");
		expect(container.querySelectorAll('path[fill="none"]')).toHaveLength(3);
	});

	it("shows 最低/最高/平均/最新 pills that follow isolated sensor selection", async () => {
		const user = userEvent.setup();
		const { container } = renderMulti();
		const summary = container.querySelector(".trend-summary") as HTMLElement;
		expect(summary).not.toBeNull();
		expect(within(summary).getByText("最低")).toBeVisible();
		expect(within(summary).getByText("最高")).toBeVisible();
		expect(within(summary).getByText("平均")).toBeVisible();
		expect(within(summary).getByText("最新")).toBeVisible();
		expect(summary.textContent).toContain("32.0°");
		expect(summary.textContent).toContain("85.0°");

		// Double-click isolates wifi sensor and updates pills to its stats.
		await user.dblClick(screen.getByRole("button", { name: "mt7915_phy0" }));
		expect(screen.getByRole("button", { name: "cpu_thermal" })).toHaveAttribute(
			"aria-pressed",
			"false",
		);
		const summaryTexts = Array.from(
			summary.querySelectorAll(".trend-summary-pill"),
		).map((el) => el.textContent);
		expect(summaryTexts).toEqual([
			"最低40.0°",
			"最高46.0°",
			"平均43.0°",
			"最新46.0°",
		]);

		// Clicking an additional sensor toggles it back on alongside isolated one.
		await user.click(screen.getByRole("button", { name: "cpu_thermal" }));
		expect(screen.getByRole("button", { name: "cpu_thermal" })).toHaveAttribute(
			"aria-pressed",
			"true",
		);
	});

	it("handles sensors with no in-window samples in legend and summary pills", () => {
		const { container } = render(
			<TrendChart
				points={[]}
				series={[
					{
						name: "sensor_a",
						points: [
							{ ts: baseTs + 10 * MINUTE, value: 51 },
							{ ts: baseTs + 20 * MINUTE, value: 53 },
						],
					},
					{ name: "sensor_stale", points: [{ ts: baseTs - 5 * HOUR, value: 70 }] },
				]}
				end={NOW}
				span={HOUR}
				rangeLabel="1 小时"
				format={(v) => `${v.toFixed(1)}°`}
				scaleMode="number"
				empty="该时段暂无采样"
			/>,
		);
		const staleBtn = screen.getByRole("button", { name: "sensor_stale" });
		expect(staleBtn).toHaveTextContent("—");
		const summary = container.querySelector(".trend-summary") as HTMLElement;
		expect(summary.textContent).toContain("51.0°");
		expect(summary.textContent).toContain("53.0°");
		expect(summary.textContent).not.toContain("NaN");
	});

	it("keeps tooltip inside a narrow 340px mobile canvas near edges", () => {
		const spy = vi
			.spyOn(HTMLElement.prototype, "getBoundingClientRect")
			.mockImplementation(function (this: HTMLElement) {
				if (this.classList?.contains("detail-trend-canvas")) {
					return {
						x: 0,
						y: 0,
						left: 0,
						top: 0,
						right: 340,
						bottom: 240,
						width: 340,
						height: 240,
						toJSON: () => ({}),
					} as DOMRect;
				}
				return {
					x: 0,
					y: 0,
					left: 0,
					top: 0,
					right: 0,
					bottom: 0,
					width: 0,
					height: 0,
					toJSON: () => ({}),
				} as DOMRect;
			});
		vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(220);

		const { container } = renderMulti();
		const canvas = container.querySelector(".detail-trend-canvas") as HTMLElement;
		fireEvent.pointerMove(canvas, {
			pointerType: "mouse",
			clientX: 4,
			clientY: 100,
		});
		const tip = container.querySelector("output") as HTMLOutputElement;
		expect(tip).not.toBeNull();
		const leftPx = (parseFloat(tip.style.left) / 100) * 340;
		// halfWidth = 110 -> clamped center must stay >= 116px.
		expect(leftPx).toBeGreaterThanOrEqual(115);

		fireEvent.pointerMove(canvas, {
			pointerType: "mouse",
			clientX: 336,
			clientY: 100,
		});
		const rightLeftPx =
			(parseFloat((container.querySelector("output") as HTMLOutputElement).style.left) /
				100) *
			340;
		expect(rightLeftPx).toBeLessThanOrEqual(340 - 115);
		spy.mockRestore();
	});
});

describe("Detail real-data driven sections", () => {
	function stubDetailFetch(options: {
		onlinePayload?: unknown;
		temperatureSeries?: Array<{ name: string; data_points: MetricDataPoint[] }>;
		metricsByName?: Record<string, MetricDataPoint[]>;
		probes?: unknown[];
	}) {
		const calls: string[] = [];
		const fn = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			calls.push(url);
			if (url.includes("/online-history")) {
				return jsonResponse(
					options.onlinePayload ?? buildUptimePayload([], false),
				);
			}
			if (url.includes("/temperatures")) {
				return jsonResponse({
					server_id: 7,
					series: options.temperatureSeries ?? [],
				});
			}
			if (url.includes("/service?")) {
				return jsonResponse(options.probes ?? []);
			}
			if (url.includes("/metrics?")) {
				const metric =
					new URL(url, "http://localhost").searchParams.get("metric") ?? "";
				return jsonResponse({
					server_id: 7,
					metric,
					data_points: options.metricsByName?.[metric] ?? [
						{ ts: NOW - 30 * MINUTE, value: 20 },
						{ ts: NOW - 2 * MINUTE, value: 35 },
					],
				});
			}
			return jsonResponse([]);
		});
		vi.stubGlobal("fetch", fn);
		return { fn, calls };
	}

	it("renders a full hour as one line and breaks only at a real gap", async () => {
		const cpu = Array.from({ length: 120 }, (_, i) => ({
			ts: NOW - HOUR + i * 30_000,
			value: i % 9,
		}));
		const { calls } = stubDetailFetch({
			metricsByName: { cpu, memory: [...cpu.slice(0, 50), ...cpu.slice(60)] },
		});
		const { m, server } = makeMachine();
		const user = userEvent.setup();
		renderWithQuery(
			<Detail m={m} server={server} admin={true} openwrt={false} />,
		);
		const chart = await screen.findByRole("img", { name: /共 120 个样本/ });
		expect(chart.querySelectorAll('path[fill="none"]')).toHaveLength(1);
		expect(calls).toContain("/api/v1/server/7/metrics?metric=cpu&period=1h");
		await user.click(screen.getByRole("button", { name: "内存" }));
		const memory = await screen.findByRole("img", { name: /共 110 个样本/ });
		expect(memory.querySelectorAll('path[fill="none"]')).toHaveLength(2);
		expect(calls).toContain("/api/v1/server/7/metrics?metric=memory&period=1h");
	});

	it("highlights unstable reconnect KPIs and expands recent offline timeline", async () => {
		const sessions: Array<[number, number]> = [];
		let cursor = NOW - 22 * HOUR;
		for (let i = 0; i < 5; i++) {
			const start = cursor;
			const end = start + 150 * MINUTE;
			sessions.push([start, end]);
			cursor = end + 15 * MINUTE;
		}
		sessions.push([cursor, NOW]);
		const payload = {
			...buildUptimePayload(sessions, true),
			online_rate: 97.12,
		};
		stubDetailFetch({ onlinePayload: payload });
		const { m, server } = makeMachine();
		const user = userEvent.setup();
		const { container } = renderWithQuery(
			<Detail
				m={m}
				server={server}
				admin={true}
				openwrt={false}
			/>,
		);

		const panel = await screen.findByRole("region", {
			name: "在线与重连稳定性",
		});
		expect(panel).toBeInTheDocument();
		const section = container.querySelector(".uptime-panel") as HTMLElement;
		expect(within(section).getByText("在线率")).toBeInTheDocument();
		expect(within(section).getByText("97.12%")).toBeInTheDocument();
		expect(within(section).getByText("会话/重连次数")).toBeInTheDocument();
		expect(within(section).getByText("6 / 5")).toBeInTheDocument();
		expect(within(section).getByText("重连频繁")).toBeInTheDocument();
		expect(within(section).getByText("平均在线时长")).toBeInTheDocument();

		// 5 gaps -> collapsed to 3 most recent, expandable to all 5.
		expect(section.querySelectorAll(".offline-row")).toHaveLength(3);
		const moreBtn = within(section).getByRole("button", { name: "全部 5 次" });
		expect(moreBtn).toHaveAttribute("aria-expanded", "false");
		await user.click(moreBtn);
		expect(section.querySelectorAll(".offline-row")).toHaveLength(5);
		await user.click(within(section).getByRole("button", { name: "收起" }));
		expect(section.querySelectorAll(".offline-row")).toHaveLength(3);
		expect(container.querySelector(".uptime-status-strip")).toBeNull();
	});

	it("shows compact online strip without crashing on unexpected payload shape", async () => {
		stubDetailFetch({ onlinePayload: [] });
		const { m, server } = makeMachine({}, false);
		const { container } = renderWithQuery(
			<Detail m={m} server={server} admin={false} openwrt={false} />,
		);
		await screen.findByText("历史趋势");
		await screen.findByText("在线历史数据待生成");
		expect(container.querySelector(".uptime-panel")).toBeNull();
	});

	it("renders period traffic summary alongside network trend charts", async () => {
		const h0 = new Date(2026, 11, 27, 8, 0, 0).getTime();
		const inTransfer = [
			{ ts: h0 + 5 * MINUTE, value: 0 },
			{ ts: h0 + 55 * MINUTE, value: 2 * 1024 ** 3 }, // hour 8: 2 GiB
			{ ts: h0 + 65 * MINUTE, value: 2 * 1024 ** 3 },
			{ ts: h0 + 115 * MINUTE, value: 2.5 * 1024 ** 3 }, // hour 9: 0.5 GiB
		];
		const outTransfer = [
			{ ts: h0 + 5 * MINUTE, value: 0 },
			{ ts: h0 + 55 * MINUTE, value: 512 * 1024 ** 2 }, // hour 8: 512 MiB
			{ ts: h0 + 115 * MINUTE, value: 768 * 1024 ** 2 }, // hour 9: 256 MiB
		];
		stubDetailFetch({
			metricsByName: {
				net_in_transfer: inTransfer,
				net_out_transfer: outTransfer,
			},
		});
		const { m, server } = makeMachine();
		const user = userEvent.setup();
		renderWithQuery(
			<Detail m={m} server={server} admin={true} openwrt={false} />,
		);
		await screen.findByText("历史趋势");
		await user.click(screen.getByRole("button", { name: "下行" }));

		const trafficEl = await screen.findByRole("region", {
			name: "时段流量统计",
		});
		expect(trafficEl.textContent).toContain("总入站");
		expect(trafficEl.textContent).toContain("总出站");
		expect(trafficEl.textContent).toContain("每小时峰值流量");
		await waitFor(() => {
			const values = Array.from(
				trafficEl.querySelectorAll(".traffic-value"),
			).map((el) => el.textContent);
			expect(values).toEqual(["2.5 GB", "768 MB", "2.5 GB"]);
		});
	});

	it("wires multi-sensor temperature series with summary and legend toggles", async () => {
		const { calls } = stubDetailFetch({
			temperatureSeries: [
				{
					name: "cpu_thermal",
					data_points: [
						{ ts: NOW - 20 * MINUTE, value: 55 },
						{ ts: NOW - 5 * MINUTE, value: 82 },
					],
				},
				{
					name: "wifi_phy",
					data_points: [
						{ ts: NOW - 20 * MINUTE, value: 38 },
						{ ts: NOW - 5 * MINUTE, value: 41 },
					],
				},
			],
		});
		const { m, server } = makeMachine();
		const user = userEvent.setup();
		renderWithQuery(
			<Detail m={m} server={server} admin={true} openwrt={false} />,
		);
		await screen.findByText("历史趋势");
		await user.selectOptions(screen.getByLabelText("更多指标"), "温度");

		const cpuBtn = await screen.findByRole("button", { name: "cpu_thermal" });
		expect(calls).toContain("/api/v1/server/7/temperatures?period=1h");
		const wifiBtn = screen.getByRole("button", { name: "wifi_phy" });
		expect(cpuBtn).toHaveAttribute("aria-pressed", "true");
		await user.click(cpuBtn);
		expect(cpuBtn).toHaveAttribute("aria-pressed", "false");
		expect(wifiBtn).toHaveAttribute("aria-pressed", "true");
		const summary = document.querySelector(".trend-summary") as HTMLElement;
		expect(summary.textContent).toContain("41.0 °C");
		expect(summary.textContent).not.toContain("82.0 °C");
	});

	it("collapses zero-record latency probes into an expandable one-line strip", async () => {
		const { calls } = stubDetailFetch({ probes: [] });
		const { m, server } = makeMachine();
		const user = userEvent.setup();
		const { container } = renderWithQuery(
			<Detail m={m} server={server} admin={true} openwrt={false} />,
		);
		await screen.findByText("历史趋势");
		await user.click(screen.getByRole("button", { name: "延迟" }));

		const msg = await screen.findByText(/暂无延迟探测记录 ·/);
		expect(calls).toContain("/api/v1/server/7/service?period=1h");
		const strip = msg.closest(".empty-strip") as HTMLElement;
		expect(strip).not.toBeNull();
		expect(container.querySelector(".graph .trend-empty")).toBeNull();

		const toggle = within(strip).getByRole("button", { name: "展开" });
		expect(toggle).toHaveAttribute("aria-expanded", "false");
		await user.click(toggle);
		expect(
			container.querySelector(".graph .trend-empty"),
		).not.toBeNull();
		expect(container.querySelector(".graph .trend-empty")?.textContent).toContain(
			"暂无延迟探测记录",
		);
		await user.click(
			within(strip).getByRole("button", { name: "收起" }),
		);
		expect(container.querySelector(".graph .trend-empty")).toBeNull();
	});

	it("restricts guest online-history requests to 1 day window", async () => {
		const { calls } = stubDetailFetch({
			onlinePayload: buildUptimePayload([[NOW - HOUR, NOW]], true),
		});
		const { m, server } = makeMachine({}, false);
		const user = userEvent.setup();
		renderWithQuery(
			<Detail m={m} server={server} admin={false} openwrt={false} />,
		);
		await screen.findByText("在线率");
		await user.click(screen.getByRole("button", { name: "24 小时" }));
		expect(calls.some((u) => u.includes("online-history?days=1"))).toBe(true);
		expect(calls.some((u) => u.includes("online-history?days=7"))).toBe(false);
	});
});

describe("Compact empty chrome for Alerts and SSHLogins", () => {
	beforeEachDialog();
	function beforeEachDialog() {
		HTMLDialogElement.prototype.showModal = function () {
			this.open = true;
		};
		HTMLDialogElement.prototype.close = function () {
			this.open = false;
		};
	}

	it("renders Alerts zero-data tabs as compact expandable strips and full cards when data > 0", async () => {
		let incidents: unknown[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes("/alert-rule")) return jsonResponse([]);
				if (url.includes("/notification-group")) return jsonResponse([]);
				if (url.includes("/alert-events")) return jsonResponse(incidents);
				return jsonResponse([]);
			}),
		);
		const user = userEvent.setup();
		const { container, client } = renderWithQuery(
			<Alerts machines={[]} now={NOW} />,
		);

		const initialMsg = await screen.findByText(/暂无当前异常/);
		const strip = initialMsg.closest(".empty-strip") as HTMLElement;
		expect(strip).not.toBeNull();
		expect(container.querySelector(".alerts-empty-expanded")).toBeNull();

		await user.click(within(strip).getByRole("button", { name: "展开视图" }));
		expect(container.querySelector(".alerts-empty-expanded")).not.toBeNull();
		expect(
			container.querySelector(".alerts-empty-expanded")?.textContent,
		).toContain("暂无当前异常");
		await user.click(within(strip).getByRole("button", { name: "收起" }));
		expect(container.querySelector(".alerts-empty-expanded")).toBeNull();

		await user.click(screen.getByRole("button", { name: "告警规则" }));
		expect(await screen.findByText(/暂无告警规则 ·/)).toBeVisible();

		// Data present -> full incident card renders immediately, no empty strip.
		incidents = [
			{
				id: 99,
				name: "CPU 使用率过高",
				server_name: "node-a",
				created_at: new Date(NOW - 5 * MINUTE).toISOString(),
				acknowledged: false,
				delivery: "sent",
				recovery: "",
			},
		];
		await user.click(screen.getByRole("button", { name: "当前异常" }));
		await act(async () => {
			await client.invalidateQueries({ queryKey: ["incidents"] });
		});
		expect(await screen.findByText("node-a · CPU 使用率过高")).toBeVisible();
		expect(container.querySelector(".empty-strip")).toBeNull();
	});

	it("renders SSH login empty records compactly and full table when rows exist", async () => {
		let rows: unknown[] = [];
		const makeFetch = () =>
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.endsWith("notification-group")) return jsonResponse([]);
				return jsonResponse({
					setting: { enabled: false, locations: "", group_id: 0, scanned: 0 },
					online: true,
					supported: true,
					v4: "就绪",
					v6: "就绪",
					more: false,
					rows,
				});
			});
		vi.stubGlobal("fetch", makeFetch());
		const user = userEvent.setup();
		const { container, unmount } = renderWithQuery(
			<SSHLogins id={7} close={() => {}} />,
		);

		const msg = await screen.findByText(/暂无登录记录 · 采集未开启/);
		const strip = msg.closest(".empty-strip") as HTMLElement;
		expect(strip).not.toBeNull();
		expect(container.querySelector(".access-table")).toBeNull();

		await user.click(within(strip).getByRole("button", { name: "展开" }));
		expect(container.querySelector(".access-table")).not.toBeNull();
		await user.click(within(strip).getByRole("button", { name: "收起" }));
		expect(container.querySelector(".access-table")).toBeNull();

		rows = [
			{
				id: 1,
				at: Math.floor(NOW / 1000),
				ip: "203.0.113.5",
				port: 22,
				user: "root",
				method: "publickey",
				region: "内网",
				status: "local",
				delivery: "",
			},
		];
		vi.stubGlobal("fetch", makeFetch());
		unmount();
		const second = renderWithQuery(<SSHLogins id={7} close={() => {}} />);
		expect(await second.findByText("203.0.113.5")).toBeVisible();
		expect(second.container.querySelector(".empty-strip")).toBeNull();
	});
});
