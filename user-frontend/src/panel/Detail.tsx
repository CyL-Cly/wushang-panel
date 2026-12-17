import { useQuery } from "@tanstack/react-query";
import { BellPlus, MonitorCog } from "lucide-react";
import { useId, useState } from "react";
import { fetchMonitor, fetchServerMetrics } from "@/lib/nezha-api";
import type {
	MetricDataPoint,
	MetricPeriod,
	MetricType,
	NezhaServer,
} from "@/types/nezha-api";
import { AccessIPs } from "./AccessIPs";
import { Tabs } from "./controls";
import { Card, Flag, Status, speed } from "./dashboard";
import { displayFields, type Machine } from "./data";
import { SSHLogins } from "./SSHLogins";

const hour = 3600000;
const ranges: Record<string, [MetricPeriod, number]> = {
	"1 小时": ["1d", hour],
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

function Trend({
	points,
	end,
	span,
	format,
	empty,
}: {
	points: MetricDataPoint[];
	end: number;
	span: number;
	format: (value: number) => string;
	empty: string;
}) {
	const id = useId();
	const [cursor, setCursor] = useState<number>();
	const rows = points.filter(
		(p) => Number.isFinite(p.value) && p.ts >= end - span && p.ts <= end,
	);
	if (!rows.length) return <div className="wave trend-empty">{empty}</div>;
	const peak = rows.reduce((v, p) => Math.max(v, p.value), 0);
	const xy = rows.map(({ ts, value }) => [
		240 * (1 - (end - ts) / span),
		56 - (52 * value) / (peak || 1),
	]);
	// Keep gaps in the timeline when the agent has stopped reporting.
	const segments: number[][][] = [];
	xy.forEach((point, i) => {
		if (!i || rows[i].ts - rows[i - 1].ts > Math.max(120000, span / 50))
			segments.push([]);
		segments[segments.length - 1].push(point);
	});
	const hovered =
		cursor === undefined
			? -1
			: xy.reduce(
					(best, p, i) =>
						Math.abs(p[0] - cursor) < Math.abs(xy[best][0] - cursor) ? i : best,
					0,
				);
	return (
		<div className="detail-trend">
			<svg
				viewBox="0 0 240 60"
				className="wave"
				preserveAspectRatio="none"
				role="img"
				aria-label={`历史趋势，共 ${rows.length} 个样本，峰值 ${format(peak)}`}
				onPointerMove={(e) => {
					const rect = e.currentTarget.getBoundingClientRect();
					setCursor(((e.clientX - rect.left) * 240) / rect.width);
				}}
				onPointerLeave={() => setCursor(undefined)}
			>
				<defs>
					<linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
						<stop stopColor="currentColor" stopOpacity=".27" />
						<stop offset="1" stopColor="currentColor" stopOpacity=".01" />
					</linearGradient>
				</defs>
				{segments.map((segment) => {
					let line = `M${segment[0]}`;
					for (let i = 1; i < segment.length; i++) {
						const [x, y] = segment[i],
							[prev, py] = segment[i - 1],
							mid = (prev + x) / 2;
						line += ` C${mid},${py} ${mid},${y} ${x},${y}`;
					}
					const left = segment[0][0],
						right = segment[segment.length - 1][0];
					return (
						<g key={left}>
							<path
								d={`${line} L${right},60 L${left},60Z`}
								fill={`url(#${id})`}
							/>
							<path
								d={segment.length === 1 ? `${line}h0.1` : line}
								fill="none"
								stroke="currentColor"
								vectorEffect="non-scaling-stroke"
								strokeWidth={segment.length === 1 ? 5 : 2.3}
								strokeLinecap="round"
							/>
						</g>
					);
				})}
				{hovered >= 0 && (
					<path
						d={`M${xy[hovered][0]},0v60`}
						stroke="currentColor"
						opacity=".55"
						vectorEffect="non-scaling-stroke"
					/>
				)}
			</svg>
			{hovered >= 0 && (
				<output
					style={{ left: `clamp(80px, ${xy[hovered][0] / 2.4}%, 100% - 80px)` }}
				>
					{formatTime(rows[hovered].ts)}
					<br />
					<b>{format(rows[hovered].value)}</b>
				</output>
			)}
		</div>
	);
}

export function Detail({
	m,
	server,
	admin,
	tasks,
	alert,
}: {
	m: Machine;
	server: NezhaServer;
	admin: boolean;
	tasks?: () => void;
	alert?: () => void;
}) {
	const [range, setTime] = useState("1 小时");
	const [metric, pick] = useState("CPU");
	const [probe, choose] = useState<number>();
	const [showAccess, setAccess] = useState(false);
	const [showSSH, setSSH] = useState(false);
	const time = !admin && ranges[range][0] !== "1d" ? "1 小时" : range;
	const [period, span] = ranges[time];
	const key = metrics[metric] ?? more[metric];
	const h = server.host,
		s = server.state;
	const { data: network } = useQuery({
		queryKey: ["detail-network", m.id, admin],
		queryFn: async () => {
			const [down, up] = await Promise.all([
				fetchServerMetrics(m.id, "net_in_speed", "1d"),
				fetchServerMetrics(m.id, "net_out_speed", "1d"),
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
	const history = useQuery({
		queryKey: ["detail", m.id, key, period, admin],
		queryFn: async () =>
			key === "latency"
				? ((await fetchMonitor(m.id, period)).data ?? [])
				: ((await fetchServerMetrics(m.id, key, period)).data.data_points ??
					[]),
		refetchInterval: 30000,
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
	const total =
		key === "memory"
			? h?.mem_total
			: key === "disk"
				? h?.disk_total
				: key === "swap"
					? h?.swap_total
					: 0;
	const format = (value: number) => {
		if (!Number.isFinite(value)) return "—";
		if (key === "net_in_speed" || key === "net_out_speed")
			return speed(value / 2 ** 20);
		if (key === "latency") return `${value.toFixed(1)} ms`;
		if (key === "temperature") return `${value.toFixed(1)} °C`;
		if (total) return `${+((value / total) * 100).toFixed(1)}%`;
		if (key === "memory" || key === "disk" || key === "swap")
			return size(value);
		return +value.toFixed(2) + (["cpu", "gpu"].includes(key) ? "%" : "");
	};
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
		temperature: s?.temperatures?.[0]?.Temperature,
		gpu: s?.gpu?.[0],
		latency: selected
			? selected.avg_delay[selected.avg_delay.length - 1]
			: parseFloat(m.latency),
	};
	const info = [
		["操作系统", m.os],
		["处理器", m.chip],
		["架构", h?.arch],
		["内存", size(h?.mem_total)],
		["磁盘", size(h?.disk_total)],
		[
			"位置",
			m.place && /^[a-z]{2}$/.test(m.place)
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
						{tasks && <button onClick={() => setAccess(true)}>访问 IP</button>}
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
			{admin && tasks && showAccess && (
				<AccessIPs id={m.id} close={() => setAccess(false)} />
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
					<h1>{m.offline ? "—" : format(live[key] ?? NaN)}</h1>
					<Trend
						key={key + time}
						points={points}
						end={m.sample}
						span={span}
						format={format}
						empty={
							history.isPending
								? "正在读取历史数据…"
								: history.isError
									? "历史数据暂不可用"
									: key === "latency"
										? "暂无延迟探测记录"
										: "该时段暂无采样"
						}
					/>
					<div className="row">
						<small>{time}前</small>
						<small>现在</small>
					</div>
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
