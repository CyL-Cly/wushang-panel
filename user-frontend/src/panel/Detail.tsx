import { useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, BellPlus, MonitorCog } from "lucide-react";
import { useMemo, useState } from "react";
import {
	fetchMonitor,
	fetchServerMetrics,
	fetchServerTemperatures,
} from "@/lib/nezha-api";
import type {
	MetricDataPoint,
	MetricPeriod,
	MetricType,
	NezhaServer,
} from "@/types/nezha-api";
import { request } from "./api";
import { AccessIPs } from "./AccessIPs";
import { Tabs } from "./controls";
import { Card, Flag, Status, speed } from "./dashboard";
import { displayFields, type Machine } from "./data";
import { SSHLogins } from "./SSHLogins";
import { type ScaleMode, TrendChart } from "./TrendChart";

const hour = 3600000;
const ranges: Record<string, [MetricPeriod, number]> = {
	"1 小时": ["1h", hour],
	"24 小时": ["1d", 24 * hour],
	"7 天": ["7d", 168 * hour],
	"30 天": ["30d", 720 * hour],
};
const metrics: Record<string, MetricType | "latency"> = {
	CPU: "cpu",
	内存: "memory",
	磁盘: "disk",
	下行: "net_in_speed",
	延迟: "latency",
};
const more: Record<string, MetricType> = {
	上行: "net_out_speed",
	进程: "process_count",
	TCP: "tcp_conn",
	UDP: "udp_conn",
	负载: "load1",
	温度: "temperature",
	GPU: "gpu",
	Swap: "swap",
};
const formatTime = (t: number) =>
	t > 0 ? new Date(t).toLocaleString("zh-CN", { hour12: false }) : "—";
function size(bytes?: number) {
	if (!bytes) return "—";
	return bytes >= 2 ** 30
		? `${(bytes / 2 ** 30).toFixed(2)} GB`
		: `${(bytes / 2 ** 20).toFixed(1)} MB`;
}
function formatBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) return "—";
	if (bytes === 0) return "0 B";
	const units = ["B", "KB", "MB", "GB", "TB", "PB"];
	let idx = 0;
	let val = bytes;
	while (val >= 1024 && idx < units.length - 1) {
		val /= 1024;
		idx++;
	}
	if (idx === 0) return `${Math.round(val)} B`;
	const digits = idx >= 3 ? 2 : 1;
	return `${+val.toFixed(digits)} ${units[idx]}`;
}

export interface OnlinePeriodItem {
	start: string;
	end: string;
	ongoing?: boolean;
}

export interface OnlineHistoryPayload {
	window_start?: string;
	window_end?: string;
	total_online_seconds?: number;
	online_rate?: number;
	currently_online?: boolean;
	last_active?: string | null;
	periods?: OnlinePeriodItem[];
}

export interface OfflineGap {
	key: string;
	start: number;
	end: number;
	durationMs: number;
	ongoing: boolean;
}

export interface UptimeSummary {
	windowMs: number;
	onlineMs: number;
	onlineRate: number | null;
	sessionCount: number;
	reconnectCount: number;
	avgSessionMs: number | null;
	reconnectsPerDay: number;
	unstable: boolean;
	currentlyOnline: boolean;
	offlineEvents: OfflineGap[];
}

export function formatDurationMs(ms: number): string {
	if (!Number.isFinite(ms) || ms < 0) return "—";
	const sec = Math.floor(ms / 1000);
	if (sec < 60) return `${Math.max(1, sec)} 秒`;
	const min = Math.floor(sec / 60);
	if (min < 60) {
		const rest = sec % 60;
		return min < 10 && rest > 0 ? `${min} 分 ${rest} 秒` : `${min} 分钟`;
	}
	const h = Math.floor(min / 60);
	if (h < 24) {
		const m = min % 60;
		return m > 0 ? `${h} 小时 ${m} 分` : `${h} 小时`;
	}
	const d = Math.floor(h / 24);
	const rh = h % 24;
	return rh > 0 ? `${d} 天 ${rh} 小时` : `${d} 天`;
}

const pad2 = (n: number) => (n < 10 ? `0${n}` : String(n));
const clockHM = (ts: number) => {
	const d = new Date(ts);
	return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};
const dayHM = (ts: number) => {
	const d = new Date(ts);
	return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${clockHM(ts)}`;
};
const sameDay = (a: number, b: number) => {
	const x = new Date(a);
	const y = new Date(b);
	return (
		x.getFullYear() === y.getFullYear() &&
		x.getMonth() === y.getMonth() &&
		x.getDate() === y.getDate()
	);
};
const formatGapRange = (start: number, end: number, ongoing: boolean) => {
	const left = sameDay(start, end) ? clockHM(start) : dayHM(start);
	const right = ongoing ? "至今" : sameDay(start, end) ? clockHM(end) : dayHM(end);
	return `${left} ~ ${right}`;
};

/** 根据 online-history 返回的在线时段推导在线率、重连频次与离线间隔时间线。 */
export function buildUptimeSummary(
	payload: unknown,
	now: number,
	fallbackLastActive?: string,
): UptimeSummary | null {
	if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
		return null;
	}
	const p = payload as OnlineHistoryPayload;
	if (!Array.isArray(p.periods)) return null;
	const parsedStart = Date.parse(p.window_start ?? "");
	const windowStart = Number.isFinite(parsedStart)
		? parsedStart
		: now - 24 * hour;
	const parsedEnd = Date.parse(p.window_end ?? "");
	const windowEnd =
		Number.isFinite(parsedEnd) && parsedEnd > windowStart
			? parsedEnd
			: now;
	const windowMs = Math.max(1, windowEnd - windowStart);

	const clipped: { start: number; end: number; ongoing: boolean }[] = [];
	for (const item of p.periods) {
		const s = Date.parse(item?.start ?? "");
		const e = item?.ongoing ? windowEnd : Date.parse(item?.end ?? "");
		if (!Number.isFinite(s) || !Number.isFinite(e)) continue;
		const cs = Math.max(windowStart, Math.min(windowEnd, s));
		const ce = Math.max(windowStart, Math.min(windowEnd, e));
		if (ce > cs) {
			clipped.push({ start: cs, end: ce, ongoing: Boolean(item?.ongoing) });
		}
	}
	clipped.sort((a, b) => a.start - b.start);

	const onlineMs = clipped.reduce((acc, it) => acc + (it.end - it.start), 0);
	const sessionCount = clipped.length;
	const gaps: OfflineGap[] = [];
	let closedGaps = 0;
	for (let i = 0; i < clipped.length - 1; i++) {
		const gapStart = clipped[i].end;
		const gapEnd = clipped[i + 1].start;
		if (gapEnd - gapStart > 1000) {
			closedGaps++;
			gaps.push({
				key: `${gapStart}-${gapEnd}`,
				start: gapStart,
				end: gapEnd,
				durationMs: gapEnd - gapStart,
				ongoing: false,
			});
		}
	}
	const currentlyOnline =
		typeof p.currently_online === "boolean"
			? p.currently_online
			: Boolean(clipped[clipped.length - 1]?.ongoing);
	if (!currentlyOnline) {
		const lastEnd = clipped.length
			? clipped[clipped.length - 1].end
			: Date.parse(p.last_active ?? fallbackLastActive ?? "");
		if (Number.isFinite(lastEnd) && now > lastEnd) {
			gaps.push({
				key: `ongoing-${lastEnd}`,
				start: lastEnd,
				end: now,
				durationMs: now - lastEnd,
				ongoing: true,
			});
		}
	}

	const rawRate =
		typeof p.online_rate === "number" && Number.isFinite(p.online_rate)
			? p.online_rate
			: (onlineMs / windowMs) * 100;
	const onlineRate = Math.max(0, Math.min(100, rawRate));
	const avgSessionMs = sessionCount > 0 ? onlineMs / sessionCount : null;
	const windowDays = Math.max(windowMs / (24 * hour), 1 / 24);
	const reconnectsPerDay = closedGaps / windowDays;

	return {
		windowMs,
		onlineMs,
		onlineRate,
		sessionCount,
		reconnectCount: closedGaps,
		avgSessionMs,
		reconnectsPerDay,
		unstable: reconnectsPerDay >= 5 || closedGaps >= 20,
		currentlyOnline,
		offlineEvents: gaps.sort((a, b) => b.start - a.start),
	};
}

export interface TrafficSummary {
	inBytes: number;
	outBytes: number;
	peakHourBytes: number;
	peakHourIn: number;
	peakHourOut: number;
	peakHourStart: number | null;
}

function hourBucket(ts: number) {
	const d = new Date(ts);
	d.setMinutes(0, 0, 0);
	return d.getTime();
}

function addCounterDeltas(
	rows: MetricDataPoint[],
	buckets: Map<number, { inB: number; outB: number }>,
	field: "inB" | "outB",
): boolean {
	const pts = rows
		.filter(
			(p) =>
				p && Number.isFinite(p.ts) && Number.isFinite(p.value) && p.value >= 0,
		)
		.sort((a, b) => a.ts - b.ts);
	let counted = 0;
	for (let i = 1; i < pts.length; i++) {
		const dt = pts[i].ts - pts[i - 1].ts;
		const delta = pts[i].value - pts[i - 1].value;
		// 计数器回退视为重启清零，跳过该段避免伪造突发流量。
		if (dt <= 0 || delta < 0) continue;
		const key = hourBucket(pts[i - 1].ts + dt / 2);
		const b = buckets.get(key) ?? { inB: 0, outB: 0 };
		b[field] += delta;
		buckets.set(key, b);
		counted++;
	}
	return counted > 0;
}

function addSpeedIntegrals(
	rows: MetricDataPoint[],
	maxGapMs: number,
	buckets: Map<number, { inB: number; outB: number }>,
	field: "inB" | "outB",
) {
	const pts = rows
		.filter(
			(p) =>
				p && Number.isFinite(p.ts) && Number.isFinite(p.value) && p.value >= 0,
		)
		.sort((a, b) => a.ts - b.ts);
	for (let i = 1; i < pts.length; i++) {
		const dt = pts[i].ts - pts[i - 1].ts;
		if (dt <= 0 || dt > maxGapMs) continue;
		const bytes = ((pts[i - 1].value + pts[i].value) / 2) * (dt / 1000);
		if (!Number.isFinite(bytes) || bytes <= 0) continue;
		const key = hourBucket(pts[i - 1].ts + dt / 2);
		const b = buckets.get(key) ?? { inB: 0, outB: 0 };
		b[field] += bytes;
		buckets.set(key, b);
	}
}

/** 从累计流量计数差值（或速率积分兜底）汇总时段入/出站总量与单小时峰值。 */
export function summarizeTraffic(
	inTransfer: MetricDataPoint[],
	outTransfer: MetricDataPoint[],
	inSpeed: MetricDataPoint[] = [],
	outSpeed: MetricDataPoint[] = [],
	span = 24 * hour,
): TrafficSummary {
	const buckets = new Map<number, { inB: number; outB: number }>();
	if (!addCounterDeltas(inTransfer, buckets, "inB")) {
		addSpeedIntegrals(
			inSpeed,
			Math.min(Math.max(15 * 60_000, span / 15), 6 * hour),
			buckets,
			"inB",
		);
	}
	if (!addCounterDeltas(outTransfer, buckets, "outB")) {
		addSpeedIntegrals(
			outSpeed,
			Math.min(Math.max(15 * 60_000, span / 15), 6 * hour),
			buckets,
			"outB",
		);
	}
	let inBytes = 0;
	let outBytes = 0;
	let peakHourBytes = 0;
	let peakHourIn = 0;
	let peakHourOut = 0;
	let peakHourStart: number | null = null;
	for (const [start, b] of buckets) {
		inBytes += b.inB;
		outBytes += b.outB;
		if (b.inB + b.outB > peakHourBytes) {
			peakHourBytes = b.inB + b.outB;
			peakHourIn = b.inB;
			peakHourOut = b.outB;
			peakHourStart = start;
		}
	}
	return {
		inBytes,
		outBytes,
		peakHourBytes,
		peakHourIn,
		peakHourOut,
		peakHourStart,
	};
}

export function Detail({
	m,
	server,
	admin,
	openwrt,
	tasks,
	alert,
}: {
	m: Machine;
	server: NezhaServer;
	admin: boolean;
	openwrt: boolean;
	tasks?: () => void;
	alert?: () => void;
}) {
	const [range, setTime] = useState("1 小时");
	const [metric, pick] = useState("CPU");
	const [probe, choose] = useState<number>();
	const [showAccess, setAccess] = useState(false);
	const canViewAccess = admin && tasks && !openwrt;
	const [showSSH, setSSH] = useState(false);
	const [showAllOffline, setShowAllOffline] = useState(false);
	const [expandProbeEmpty, setExpandProbeEmpty] = useState(false);
	const time = !admin && ranges[range][1] > 24 * hour ? "1 小时" : range;
	const [period, span] = ranges[time];
	const key = metrics[metric] ?? more[metric];
	const isTrafficMetric = key === "net_in_speed" || key === "net_out_speed";
	const h = server.host,
		s = server.state;
	const { data: network } = useQuery({
		queryKey: ["detail-network", m.id, admin],
		queryFn: async () => {
			const [down, up] = await Promise.all([
				fetchServerMetrics(m.id, "net_in_speed", "1h"),
				fetchServerMetrics(m.id, "net_out_speed", "1h"),
			]);
			const uploads = new Map(up.data.data_points.map((p) => [p.ts, p.value]));
			return down.data.data_points
				.slice(-42)
				.filter((p) => uploads.has(p.ts) && p.ts >= m.sample - hour)
				.map((p) => [p.value / 2 ** 20, (uploads.get(p.ts) ?? 0) / 2 ** 20]);
		},
		enabled: !m.offline,
		staleTime: 60000,
		retry: false,
	});
	// 温度按传感器拆分上报，叠加展示每个传感器的历史曲线；旧数据没有
	// 分传感器序列时回退到聚合后的最大值曲线。
	const temperatures = useQuery({
		queryKey: ["detail-temperatures", m.id, period, admin],
		queryFn: async () =>
			(await fetchServerTemperatures(m.id, period)).data.series ?? [],
		enabled: key === "temperature",
		refetchInterval: 30000,
		retry: false,
	});
	const sensorSeries = temperatures.data ?? [];
	const temperaturesFallback =
		key === "temperature" &&
		temperatures.isSuccess &&
		sensorSeries.length === 0;
	const history = useQuery({
		queryKey: ["detail", m.id, key, period, admin],
		queryFn: async () =>
			key === "latency"
				? ((await fetchMonitor(m.id, period)).data ?? [])
				: ((await fetchServerMetrics(m.id, key, period)).data.data_points ??
					[]),
		enabled: key !== "temperature" || temperaturesFallback,
		refetchInterval: 30000,
		retry: false,
	});
	const uptimeDays = admin && time === "7 天" ? 7 : 1;
	const onlineHistory = useQuery({
		queryKey: ["detail-online-history", m.id, uptimeDays],
		queryFn: () =>
			request<OnlineHistoryPayload>(
				`v1/server/${m.id}/online-history?days=${uptimeDays}`,
			),
		staleTime: 30000,
		refetchInterval: 60000,
		retry: false,
	});
	const uptime = useMemo(
		() =>
			buildUptimeSummary(
				onlineHistory.data,
				onlineHistory.dataUpdatedAt || Date.now(),
				server.last_active,
			),
		[
			onlineHistory.data,
			onlineHistory.dataUpdatedAt,
			server.last_active,
		],
	);
	const trafficTransfer = useQuery({
		queryKey: ["detail-traffic-totals", m.id, period, admin],
		queryFn: async () => {
			const [inRes, outRes] = await Promise.all([
				fetchServerMetrics(m.id, "net_in_transfer", period),
				fetchServerMetrics(m.id, "net_out_transfer", period),
			]);
			return {
				inTransfer: inRes.data?.data_points ?? [],
				outTransfer: outRes.data?.data_points ?? [],
			};
		},
		enabled: isTrafficMetric,
		staleTime: 60000,
		refetchInterval: 120000,
		retry: false,
	});
	const probes =
		key === "latency"
			? (history.data as
					| Awaited<ReturnType<typeof fetchMonitor>>["data"]
					| undefined)
			: undefined;
	const selected = probes?.find((p) => p.monitor_id === probe) ?? probes?.[0];
	const points = selected
		? selected.created_at.map((ts, i) => ({ ts, value: selected.avg_delay[i] }))
		: key === "latency"
			? []
			: ((history.data ?? []) as MetricDataPoint[]);
	const series =
		key === "temperature" && sensorSeries.length
			? sensorSeries.map((s) => ({ name: s.name, points: s.data_points ?? [] }))
			: undefined;
	const isCapacity = key === "memory" || key === "disk" || key === "swap";
	const total =
		(key === "memory"
			? h?.mem_total
			: key === "disk"
				? h?.disk_total
				: key === "swap"
					? h?.swap_total
					: 0) || 0;
	const formatPercent = (value: number) =>
		total > 0 && Number.isFinite(value)
			? `${+((value / total) * 100).toFixed(1)}%`
			: "";
	const format = (value: number) => {
		if (!Number.isFinite(value)) return "—";
		if (key === "net_in_speed" || key === "net_out_speed")
			return speed(value / 2 ** 20);
		if (key === "latency") return `${value.toFixed(1)} ms`;
		if (key === "temperature") return `${value.toFixed(1)} °C`;
		if (isCapacity) return formatBytes(value);
		return +value.toFixed(2) + (["cpu", "gpu"].includes(key) ? "%" : "");
	};
	const formatTooltip = (value: number) => {
		if (!Number.isFinite(value)) return "—";
		if (isCapacity && total > 0)
			return `${formatBytes(value)} / ${formatBytes(total)} (${formatPercent(value)})`;
		return format(value);
	};
	const scaleMode: ScaleMode =
		key === "net_in_speed" || key === "net_out_speed" || isCapacity
			? "bytes"
			: key === "cpu" || key === "gpu"
				? "percent"
				: "number";
	const live: Partial<Record<MetricType | "latency", number>> = {
		cpu: m.cpu,
		memory: s?.mem_used,
		disk: s?.disk_used,
		swap: s?.swap_used,
		net_in_speed: s?.net_in_speed ?? 0,
		net_out_speed: s?.net_out_speed ?? 0,
		process_count: s?.process_count,
		tcp_conn: s?.tcp_conn_count,
		udp_conn: s?.udp_conn_count,
		load1: s?.load_1,
		temperature: s?.temperatures?.length
			? Math.max(...s.temperatures.map((t) => t.Temperature))
			: undefined,
		gpu: s?.gpu?.[0],
		latency: selected
			? selected.avg_delay[selected.avg_delay.length - 1]
			: parseFloat(m.latency),
	};
	const liveValue = live[key] ?? Number.NaN;
	const headlineSub =
		!m.offline && isCapacity && total > 0 && Number.isFinite(liveValue)
			? `/ ${formatBytes(total)} · ${formatPercent(liveValue)}`
			: "";
	const trafficSummary = useMemo(() => {
		if (!isTrafficMetric || !trafficTransfer.data) return null;
		return summarizeTraffic(
			trafficTransfer.data.inTransfer,
			trafficTransfer.data.outTransfer,
			key === "net_in_speed" ? points : [],
			key === "net_out_speed" ? points : [],
			span,
		);
	}, [isTrafficMetric, trafficTransfer.data, points, key, span]);
	const compactProbeEmpty =
		key === "latency" && history.isSuccess && points.length === 0;
	const visibleOfflineEvents = uptime
		? showAllOffline
			? uptime.offlineEvents
			: uptime.offlineEvents.slice(0, 3)
		: [];
	const trendChart = (
		<TrendChart
			key={`${m.id}:${key}:${time}:${selected?.monitor_id ?? ""}`}
			points={points}
			series={series}
			end={m.sample}
			span={span}
			rangeLabel={time}
			format={format}
			formatTooltip={formatTooltip}
			scaleMode={scaleMode}
			total={total}
			showSummary={key === "temperature"}
			empty={
				key === "temperature"
					? temperatures.isPending
						? "正在读取历史数据…"
						: temperatures.isError
							? "历史数据暂不可用"
							: "该时段暂无采样"
					: history.isPending
						? "正在读取历史数据…"
						: history.isError
							? "历史数据暂不可用"
							: key === "latency"
								? "暂无延迟探测记录"
								: "该时段暂无采样"
			}
		/>
	);
	const info = [
		["操作系统", m.os],
		["处理器", m.chip],
		["架构", h?.arch],
		["内存", size(h?.mem_total)],
		["磁盘", size(h?.disk_total)],
		[
			"位置",
			m.place === "cn" && m.province
				? `中国 · ${m.province}`
				: m.place && /^[a-z]{2}$/.test(m.place)
					? new Intl.DisplayNames("zh-CN", { type: "region" }).of(
							m.place.toUpperCase(),
						)
					: "—",
		],
	];
	const extra = [
		["Agent 版本", h?.version],
		["启动时间", formatTime(h?.boot_time * 1000)],
		["最后上报", formatTime(Date.parse(server.last_active))],
		["进程", s?.process_count],
		[
			"TCP / UDP",
			s ? `${s.tcp_conn_count ?? 0} / ${s.udp_conn_count ?? 0}` : "—",
		],
		["累计上行", size(s?.net_out_transfer)],
		["累计下行", size(s?.net_in_transfer)],
		...(s?.temperatures ?? []).map((t) => [t.Name, `${t.Temperature} °C`]),
		...(h?.gpu ?? []).map((name, i) => [
			name,
			s?.gpu?.[i] != null ? `${s.gpu[i]}%` : "—",
		]),
	];
	return (
		<>
			<div className="toolbar">
				<div className="row detail-name">
					<Flag m={m} />
					<b>{m.name}</b>
					<Status m={m} />
				</div>
				{admin && (
					<div className="row wrap">
						{tasks && <button onClick={() => setSSH(true)}>SSH 登录</button>}
						{canViewAccess && (
							<button onClick={() => setAccess(true)}>访问 IP</button>
						)}
						{alert && (
							<button onClick={alert}>
								<BellPlus />
								新建告警
							</button>
						)}
						{tasks && (
							<button className="primary" onClick={tasks}>
								<MonitorCog />
								任务管理器
							</button>
						)}
					</div>
				)}
			</div>
			{admin && tasks && showSSH && (
				<SSHLogins key={m.id} id={m.id} close={() => setSSH(false)} />
			)}
			{canViewAccess && showAccess && (
				<AccessIPs id={m.id} close={() => setAccess(false)} />
			)}
			{uptime ? (
				<section
					className="panel uptime-panel"
					aria-label="在线与重连稳定性"
				>
					<div className="uptime-head">
						<h3>在线与稳定性</h3>
						<div className="uptime-badges">
							<span
								className="stability-badge"
								data-tone={
									uptime.unstable
										? "warn"
										: uptime.currentlyOnline
											? "ok"
											: "off"
								}
							>
								{uptime.unstable
									? "重连频繁"
									: uptime.currentlyOnline
										? "当前在线"
										: "当前离线"}
							</span>
							<small>
								{uptimeDays === 1 ? "近 24 小时" : `近 ${uptimeDays} 天`}
							</small>
						</div>
					</div>
					<div className="uptime-body">
						<div className="uptime-kpis">
							<div className="uptime-chip">
								<small className="chip-label">在线率</small>
								<b
									className="chip-value"
									data-tone={
										uptime.onlineRate === null || uptime.onlineRate >= 99
											? "ok"
											: uptime.onlineRate >= 90
												? "mid"
												: "warn"
									}
								>
									{uptime.onlineRate === null
										? "—"
										: `${+uptime.onlineRate.toFixed(2)}%`}
								</b>
							</div>
							<div
								className="uptime-chip"
								data-tone={uptime.unstable ? "warn" : undefined}
							>
								<small className="chip-label">会话/重连次数</small>
								<b className="chip-value">
									{uptime.sessionCount} / {uptime.reconnectCount}
								</b>
							</div>
							<div className="uptime-chip">
								<small className="chip-label">平均在线时长</small>
								<b className="chip-value">
									{uptime.avgSessionMs === null
										? "—"
										: formatDurationMs(uptime.avgSessionMs)}
								</b>
							</div>
						</div>
						<div className="offline-events">
							<div className="offline-events-head">
								<small className="offline-title">近期离线事件</small>
								{uptime.offlineEvents.length > 3 && (
									<button
										type="button"
										className="link offline-more"
										aria-expanded={showAllOffline}
										onClick={() => setShowAllOffline((v) => !v)}
									>
										{showAllOffline
											? "收起"
											: `全部 ${uptime.offlineEvents.length} 次`}
									</button>
								)}
							</div>
							{uptime.offlineEvents.length ? (
								<ul
									className={`offline-list${showAllOffline ? " expanded" : ""}`}
								>
									{visibleOfflineEvents.map((ev) => (
										<li
											key={ev.key}
											className="offline-row"
											data-ongoing={ev.ongoing ? "true" : "false"}
										>
											<i className="offline-dot" aria-hidden="true" />
											<span
												className="event-time"
												title={formatTime(ev.start)}
											>
												{formatGapRange(ev.start, ev.end, ev.ongoing)}
											</span>
											<b className="event-gap">
												{ev.ongoing ? "已离线 " : "中断 "}
												{formatDurationMs(ev.durationMs)}
											</b>
										</li>
									))}
								</ul>
							) : (
								<div className="offline-none">
									窗口内无断线记录
									{uptime.currentlyOnline && uptime.sessionCount > 0
										? "，连接保持稳定"
										: ""}
								</div>
							)}
						</div>
					</div>
				</section>
			) : (
				<div className="empty-strip uptime-status-strip" role="status">
					<i className="empty-dot" aria-hidden="true" />
					<span className="empty-strip-msg">
						{onlineHistory.isPending
							? "正在读取在线统计…"
							: onlineHistory.isError
								? "在线历史暂不可用"
								: "在线历史数据待生成"}
					</span>
				</div>
			)}
			<div className="details">
				<article className="panel graph">
					<div className="row wrap">
						<h3>历史趋势</h3>
						<Tabs
							items={Object.keys(ranges).slice(0, admin ? 4 : 2)}
							current={time}
							choose={setTime}
						/>
					</div>
					<div className="detail-metrics">
						<Tabs items={Object.keys(metrics)} current={metric} choose={pick} />
						<select
							aria-label="更多指标"
							value={metric in more ? metric : ""}
							onChange={(e) => pick(e.target.value)}
						>
							<option value="" disabled>
								更多
							</option>
							{Object.keys(more).map((n) => (
								<option key={n}>{n}</option>
							))}
						</select>
					</div>
					{selected && (
						<select
							aria-label="监测服务"
							value={selected.monitor_id}
							onChange={(e) => choose(Number(e.target.value))}
						>
							{probes?.map((p) => (
								<option value={p.monitor_id} key={p.monitor_id}>
									{p.monitor_name}
								</option>
							))}
						</select>
					)}
					<div className="detail-value">
						<h1>{m.offline ? "—" : format(liveValue)}</h1>
						{headlineSub && (
							<span className="detail-value-sub">{headlineSub}</span>
						)}
					</div>
					{isTrafficMetric && !trafficTransfer.isError && (
						<section className="traffic-stats" aria-label="时段流量统计">
							<div className="traffic-stat">
								<small className="traffic-label">
									<ArrowDown size={13} className="blue" aria-hidden="true" />
									总入站
								</small>
								<b className="traffic-value">
									{trafficSummary ? formatBytes(trafficSummary.inBytes) : "—"}
								</b>
							</div>
							<div className="traffic-stat">
								<small className="traffic-label">
									<ArrowUp size={13} className="purple" aria-hidden="true" />
									总出站
								</small>
								<b className="traffic-value">
									{trafficSummary ? formatBytes(trafficSummary.outBytes) : "—"}
								</b>
							</div>
							<div className="traffic-stat traffic-peak">
								<small className="traffic-label">每小时峰值流量</small>
								<b className="traffic-value">
									{trafficSummary ? formatBytes(trafficSummary.peakHourBytes) : "—"}
								</b>
								<em
									className="traffic-sub"
									title={
										trafficSummary?.peakHourStart != null
											? `峰值时段 ${dayHM(trafficSummary.peakHourStart)} 起一小时：入站 ${formatBytes(trafficSummary.peakHourIn)} / 出站 ${formatBytes(trafficSummary.peakHourOut)}`
											: undefined
									}
								>
									{trafficSummary?.peakHourStart != null
										? `${dayHM(trafficSummary.peakHourStart)} · 入 ${formatBytes(trafficSummary.peakHourIn)} / 出 ${formatBytes(trafficSummary.peakHourOut)}`
										: "时段内暂无流量"}
								</em>
							</div>
						</section>
					)}
					{compactProbeEmpty ? (
						<div className="probe-empty-compact">
							<div className="empty-strip" role="status">
								<i className="empty-dot" aria-hidden="true" />
								<span className="empty-strip-msg">
									{!probes?.length
										? "暂无延迟探测记录 · 可在服务监控添加"
										: `${selected?.monitor_name ?? "当前服务"} 在所选时段暂无延迟采样`}
								</span>
								<button
									type="button"
									className="link empty-strip-toggle"
									aria-expanded={expandProbeEmpty}
									onClick={() => setExpandProbeEmpty((v) => !v)}
								>
									{expandProbeEmpty ? "收起" : "展开"}
								</button>
							</div>
							{expandProbeEmpty && trendChart}
						</div>
					) : (
						trendChart
					)}
				</article>
				<div className="snapshot">
					<Card
						m={m}
						fields={displayFields}
						alert={!!m.alerts}
						network={network}
					/>
				</div>
			</div>
			<article className="panel item device-info">
				<h3>设备信息</h3>
				<div className="specs">
					{info.map(([label, value]) => (
						<div key={label}>
							<small>{label}</small>
							{value || "—"}
						</div>
					))}
				</div>
				<details>
					<summary>运行详情</summary>
					<div className="specs">
						{extra.map(([label, value], i) => (
							<div key={i}>
								<small>{label}</small>
								{value ?? "—"}
							</div>
						))}
					</div>
				</details>
			</article>
		</>
	);
}
