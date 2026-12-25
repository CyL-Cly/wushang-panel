import { useQuery } from "@tanstack/react-query";
import { BellPlus, MonitorCog } from "lucide-react";
import { useState } from "react";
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
import { AccessIPs } from "./AccessIPs";
import { Tabs } from "./controls";
import { Card, Flag, Status, speed } from "./dashboard";
import { displayFields, type Machine } from "./data";
import { SSHLogins } from "./SSHLogins";
import { type ScaleMode, TrendChart } from "./TrendChart";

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
