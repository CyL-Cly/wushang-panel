import { useCallback, useEffect, useMemo, useState } from "react";
import { OpenWrtWake, useWakeTargets } from "./OpenWrtWake";
import styles from "./openwrt.css?inline";
import {
	bandLabel,
	clockArcPath,
	clockArcs,
	DASH,
	formatBytes,
	formatClockTime,
	formatDateTime,
	formatDuration,
	formatLinkRate,
	formatPercent,
	formatRate,
	formatSignal,
	formatUptime,
	percentOf,
	signalQuality,
	sparkArea,
	sparkPath,
} from "./openwrt-format";
import type {
	OpenWrtClient,
	OpenWrtDashboardData,
	OpenWrtInterface,
	OpenWrtRadio,
	OpenWrtTimeline,
} from "./openwrt-types";

const REFRESH_MS = 5000;
const CHART_WIDTH = 640;
const CHART_HEIGHT = 120;

async function getJson<T>(path: string): Promise<T> {
	const response = await fetch(path, {
		headers: { Accept: "application/json" },
	});
	if (!response.ok) throw new Error(`请求失败（${response.status}）`);
	return (await response.json()) as T;
}

function clientTraffic(client: OpenWrtClient): number {
	return (client.rx_rate ?? 0) + (client.tx_rate ?? 0);
}

function StatusCard({
	title,
	value,
	hint,
	tone,
}: {
	title: string;
	value: string;
	hint?: string;
	tone?: "good" | "warn" | "bad";
}) {
	return (
		<div className="owrt-card" data-tone={tone}>
			<span className="owrt-card-title">{title}</span>
			<strong className="owrt-card-value">{value}</strong>
			{hint && <span className="owrt-card-hint">{hint}</span>}
		</div>
	);
}

function PathNode({
	title,
	subtitle,
	rate,
	up,
	kind,
}: {
	title: string;
	subtitle: string;
	rate?: string;
	up: boolean;
	kind: string;
}) {
	return (
		<div className="owrt-node" data-kind={kind} data-up={up}>
			<span className="owrt-node-title">{title}</span>
			<span className="owrt-node-sub">{subtitle}</span>
			{rate && <span className="owrt-node-rate">{rate}</span>}
		</div>
	);
}

function Throughput({ data }: { data: OpenWrtDashboardData }) {
	const { down, up, max } = useMemo(() => {
		const samples = data.samples ?? [];
		const downValues = samples.map((s) => s.rx_rate ?? 0);
		const upValues = samples.map((s) => s.tx_rate ?? 0);
		const peak = Math.max(1, ...downValues, ...upValues);
		return { down: downValues, up: upValues, max: peak };
	}, [data.samples]);
	const empty = down.length === 0;
	return (
		<section className="owrt-panel">
			<header className="owrt-panel-head">
				<h2>吞吐量</h2>
				<span className="owrt-muted">最近 5 分钟</span>
			</header>
			{empty ? (
				<p className="owrt-empty">暂无曲线数据</p>
			) : (
				<svg
					className="owrt-chart"
					viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
					preserveAspectRatio="none"
					role="img"
					aria-label="上下行速率曲线"
				>
					<path
						d={sparkArea(down, CHART_WIDTH, CHART_HEIGHT, max)}
						className="owrt-area down"
					/>
					<path
						d={sparkPath(down, CHART_WIDTH, CHART_HEIGHT, max)}
						className="owrt-line down"
					/>
					<path
						d={sparkPath(up, CHART_WIDTH, CHART_HEIGHT, max)}
						className="owrt-line up"
					/>
				</svg>
			)}
			<footer className="owrt-legend">
				<span>
					<i className="owrt-dot down" /> 下行 {formatRate(data.rx_rate)}
				</span>
				<span>
					<i className="owrt-dot up" /> 上行 {formatRate(data.tx_rate)}
				</span>
				<span className="owrt-muted">
					峰值 {formatRate(max === 1 && empty ? undefined : max)}
				</span>
			</footer>
		</section>
	);
}

function Radios({ radios }: { radios: OpenWrtRadio[] }) {
	if (radios.length === 0) {
		return (
			<section className="owrt-panel">
				<header className="owrt-panel-head">
					<h2>射频</h2>
				</header>
				<p className="owrt-empty">该节点没有上报无线射频</p>
			</section>
		);
	}
	return (
		<section className="owrt-panel">
			<header className="owrt-panel-head">
				<h2>射频</h2>
				<span className="owrt-muted">{radios.length} 个</span>
			</header>
			<ul className="owrt-list">
				{radios.map((radio) => (
					<li key={radio.name} className="owrt-row" data-up={radio.up}>
						<div className="owrt-row-main">
							<strong>{radio.ssid || radio.name}</strong>
							<span className="owrt-muted">
								{bandLabel(radio.band)} · {radio.name}
							</span>
						</div>
						<div className="owrt-row-meta">
							<span>信道 {radio.channel ? radio.channel : DASH}</span>
							<span>频宽 {radio.width ? `${radio.width} MHz` : DASH}</span>
							<span>
								功率 {radio.tx_power ? `${radio.tx_power} dBm` : DASH}
							</span>
							<span>底噪 {formatSignal(radio.noise)}</span>
							<span>终端 {radio.clients}</span>
							<span>
								↓ {formatRate(radio.rx_rate)} ↑ {formatRate(radio.tx_rate)}
							</span>
						</div>
					</li>
				))}
			</ul>
		</section>
	);
}

function NetworkPath({
	data,
	name,
}: {
	data: OpenWrtDashboardData;
	name: string;
}) {
	const interfaces = data.interfaces ?? [];
	const wan = interfaces.find((item) => item.kind === "wan");
	const gateway = interfaces.find((item) => item.kind === "gateway");
	const ports = interfaces.filter((item) => item.kind === "port");
	return (
		<section className="owrt-panel">
			<header className="owrt-panel-head">
				<h2>网络路径</h2>
				<span className="owrt-muted">
					{data.internet ? "互联网可达" : "互联网不可达"}
				</span>
			</header>
			<div className="owrt-path">
				<PathNode
					kind="internet"
					title="互联网"
					subtitle={data.wan_ip || DASH}
					rate={
						wan
							? `↓ ${formatRate(wan.rx_rate)} ↑ ${formatRate(wan.tx_rate)}`
							: undefined
					}
					up={data.internet}
				/>
				<PathNode
					kind="gateway"
					title="网关"
					subtitle={data.gateway || DASH}
					rate={gateway?.mac ? gateway.mac : undefined}
					up={gateway ? gateway.up : false}
				/>
				<PathNode
					kind="router"
					title={name}
					subtitle={data.system?.model || DASH}
					rate={`${data.online_clients} 台在线`}
					up={data.available}
				/>
				{(data.radios ?? []).map((radio) => (
					<PathNode
						key={radio.name}
						kind="wifi"
						title={`${bandLabel(radio.band)}`}
						subtitle={radio.ssid || radio.name}
						rate={`${radio.clients} 台 · ↓ ${formatRate(radio.rx_rate)}`}
						up={radio.up}
					/>
				))}
				{ports.map((port: OpenWrtInterface) => (
					<PathNode
						key={port.name}
						kind="port"
						title={port.name}
						subtitle={port.link || DASH}
						rate={port.peer ? port.peer : undefined}
						up={port.up}
					/>
				))}
			</div>
		</section>
	);
}

function SystemPanel({ data }: { data: OpenWrtDashboardData }) {
	const system = data.system;
	if (!system) {
		return (
			<section className="owrt-panel">
				<header className="owrt-panel-head">
					<h2>系统</h2>
				</header>
				<p className="owrt-empty">暂无系统数据</p>
			</section>
		);
	}
	const memory = percentOf(system.mem_used, system.mem_total);
	return (
		<section className="owrt-panel">
			<header className="owrt-panel-head">
				<h2>系统</h2>
				<span className="owrt-muted">运行 {formatUptime(system.uptime)}</span>
			</header>
			<div className="owrt-kv">
				<span>固件</span>
				<strong>{system.firmware || DASH}</strong>
				<span>内核</span>
				<strong>{system.kernel || DASH}</strong>
				<span>负载</span>
				<strong>
					{system.load1?.toFixed(2) ?? DASH} /{" "}
					{system.load5?.toFixed(2) ?? DASH} /{" "}
					{system.load15?.toFixed(2) ?? DASH}
				</strong>
				<span>温度</span>
				<strong>
					{system.temperature === undefined
						? DASH
						: `${system.temperature.toFixed(1)} °C`}
				</strong>
				<span>内存</span>
				<strong>
					{formatBytes(system.mem_used)} / {formatBytes(system.mem_total)}
					{memory === null ? "" : `（${formatPercent(memory)}）`}
				</strong>
			</div>
			<div className="owrt-cores">
				{(system.cpu_cores ?? []).map((usage, index) => (
					<div key={index} className="owrt-core">
						<span>CPU{index}</span>
						<div className="owrt-bar">
							<i style={{ width: `${Math.min(100, Math.max(0, usage))}%` }} />
						</div>
						<span>{formatPercent(usage)}</span>
					</div>
				))}
			</div>
			<ul className="owrt-list">
				{(system.mounts ?? []).map((mount) => {
					const used = percentOf(mount.used, mount.total);
					return (
						<li key={mount.mount} className="owrt-row">
							<div className="owrt-row-main">
								<strong>{mount.mount}</strong>
								<span className="owrt-muted">{mount.filesystem || DASH}</span>
							</div>
							<div className="owrt-row-meta">
								<span>
									{formatBytes(mount.used)} / {formatBytes(mount.total)}
								</span>
								<span>{used === null ? DASH : formatPercent(used)}</span>
							</div>
						</li>
					);
				})}
			</ul>
		</section>
	);
}

function TopTalkers({ clients }: { clients: OpenWrtClient[] }) {
	const ranked = useMemo(() => {
		const withTraffic = clients
			.filter(
				(client) =>
					client.rx_rate !== undefined || client.tx_rate !== undefined,
			)
			.map((client) => ({ client, total: clientTraffic(client) }))
			.sort((a, b) => b.total - a.total)
			.slice(0, 5);
		const sum = withTraffic.reduce((acc, item) => acc + item.total, 0);
		return { items: withTraffic, sum };
	}, [clients]);
	return (
		<section className="owrt-panel">
			<header className="owrt-panel-head">
				<h2>流量大户</h2>
				<span className="owrt-muted">实时速率占比</span>
			</header>
			{ranked.items.length === 0 ? (
				<p className="owrt-empty">固件未提供按设备的流量统计</p>
			) : (
				<ul className="owrt-list">
					{ranked.items.map(({ client, total }) => (
						<li key={client.mac} className="owrt-row">
							<div className="owrt-row-main">
								<strong>{client.name || client.mac}</strong>
								<span className="owrt-muted">{client.connection || DASH}</span>
							</div>
							<div className="owrt-row-meta">
								<span>{formatRate(total)}</span>
								<span>
									{ranked.sum > 0
										? formatPercent((total / ranked.sum) * 100)
										: DASH}
								</span>
							</div>
							<div className="owrt-bar">
								<i
									style={{
										width: `${ranked.sum > 0 ? Math.round((total / ranked.sum) * 100) : 0}%`,
									}}
								/>
							</div>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}

function Ssids({ radios }: { radios: OpenWrtRadio[] }) {
	return (
		<section className="owrt-panel">
			<header className="owrt-panel-head">
				<h2>无线网络</h2>
				<span className="owrt-muted">{radios.length} 个</span>
			</header>
			{radios.length === 0 ? (
				<p className="owrt-empty">没有无线网络</p>
			) : (
				<ul className="owrt-list">
					{radios.map((radio) => (
						<li key={radio.name} className="owrt-row">
							<div className="owrt-row-main">
								<strong>{radio.ssid || DASH}</strong>
								<span className="owrt-muted">
									{bandLabel(radio.band)} · {radio.encryption || DASH}
								</span>
							</div>
							<div className="owrt-row-meta">
								<span>{radio.clients} 台</span>
								<span>累计 {formatBytes(radio.rx_total + radio.tx_total)}</span>
							</div>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}

function OnlineClock({
	day,
	timezone,
}: {
	day: OpenWrtTimeline["days"][number];
	timezone: string;
}) {
	const arcs = clockArcs(day.segments ?? [], day.day_start, day.day_end);
	const size = 220;
	const center = size / 2;
	const radius = 84;
	return (
		<div className="owrt-clock">
			<svg
				viewBox={`0 0 ${size} ${size}`}
				role="img"
				aria-label="24 小时在线时钟"
			>
				<circle cx={center} cy={center} r={radius} className="owrt-ring-bg" />
				{arcs.map((arc, index) => (
					<path
						key={`${arc.from}-${arc.to}-${index}`}
						d={clockArcPath(arc.from, arc.to, center, center, radius)}
						className={`owrt-ring ${arc.kind}`}
					/>
				))}
				{[0, 6, 12, 18].map((hour) => {
					const angle = (hour / 24) * Math.PI * 2 - Math.PI / 2;
					return (
						<text
							key={hour}
							x={center + (radius + 18) * Math.cos(angle)}
							y={center + (radius + 18) * Math.sin(angle)}
							className="owrt-ring-label"
							textAnchor="middle"
							dominantBaseline="middle"
						>
							{String(hour).padStart(2, "0")}
						</text>
					);
				})}
				<text
					x={center}
					y={center - 6}
					className="owrt-ring-center"
					textAnchor="middle"
				>
					{formatDuration(day.summary.online_seconds)}
				</text>
				<text
					x={center}
					y={center + 16}
					className="owrt-ring-sub"
					textAnchor="middle"
				>
					在线
				</text>
			</svg>
			<ul className="owrt-legend">
				<li>
					<i className="owrt-dot online" /> 在线{" "}
					{formatDuration(day.summary.online_seconds)}
				</li>
				<li>
					<i className="owrt-dot unknown" /> 未知{" "}
					{formatDuration(day.summary.unknown_seconds)}
				</li>
				<li>
					<i className="owrt-dot offline" /> 离线{" "}
					{formatDuration(day.summary.offline_seconds)}
				</li>
			</ul>
			<p className="owrt-muted">
				{day.date} · {formatClockTime(day.day_start, timezone)} –{" "}
				{formatClockTime(day.day_end, timezone)}
			</p>
		</div>
	);
}

function ClientDrawer({
	serverId,
	client,
	timezone,
	retentionDays,
	wake,
	onClose,
}: {
	serverId: number;
	client: OpenWrtClient;
	timezone: string;
	retentionDays: number;
	wake: ReturnType<typeof useWakeTargets>;
	onClose: () => void;
}) {
	const [timeline, setTimeline] = useState<OpenWrtTimeline | null>(null);
	const [date, setDate] = useState(() => new Date());
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let cancelled = false;
		const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
			date.getDate(),
		).padStart(2, "0")}`;
		getJson<OpenWrtTimeline>(
			`/api/v2/servers/${serverId}/openwrt/clients/${encodeURIComponent(client.mac)}/timeline?date=${day}`,
		)
			.then((result) => {
				if (!cancelled) {
					setTimeline(result);
					setError(null);
				}
			})
			.catch((cause: unknown) => {
				if (!cancelled)
					setError(cause instanceof Error ? cause.message : "加载失败");
			});
		return () => {
			cancelled = true;
		};
	}, [serverId, client.mac, date]);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") onClose();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [onClose]);

	const shift = (days: number) =>
		setDate((current) => new Date(current.getTime() + days * 86400 * 1000));
	const quality = signalQuality(client.signal);
	const day = timeline?.days?.[0];

	return (
		<div
			className="owrt-drawer"
			role="dialog"
			aria-modal="true"
			aria-label="设备详情"
		>
			<div className="owrt-drawer-body">
				<header className="owrt-drawer-head">
					<div>
						<h2>{client.name || client.mac}</h2>
						<p className="owrt-muted">{client.mac}</p>
					</div>
					<button
						type="button"
						className="owrt-close"
						onClick={onClose}
						aria-label="关闭"
					>
						×
					</button>
				</header>
				<div className="owrt-drawer-actions">
					{wake.addButton(client, onClose)}
					<button type="button" onClick={() => shift(-1)}>
						前一天
					</button>
					<button type="button" onClick={() => setDate(new Date())}>
						今天
					</button>
					<button type="button" onClick={() => shift(1)}>
						后一天
					</button>
					<span className="owrt-muted">可回看 {retentionDays} 天</span>
				</div>
				{error && <p role="alert">{error}</p>}
				{day ? (
					<OnlineClock day={day} timezone={timeline?.timezone || timezone} />
				) : (
					<p className="owrt-empty">正在加载在线时钟…</p>
				)}
				<div className="owrt-kv">
					<span>状态</span>
					<strong>{client.online ? "在线" : "离线"}</strong>
					<span>连接</span>
					<strong>{client.connection || DASH}</strong>
					<span>IP</span>
					<strong>{client.ip || DASH}</strong>
					<span>IPv6</span>
					<strong>{(client.ipv6 ?? []).join("、") || DASH}</strong>
					<span>信号</span>
					<strong>
						{formatSignal(client.signal)}（{quality.label}）
					</strong>
					<span>链路速率</span>
					<strong>{formatLinkRate(client.link_rate)}</strong>
					<span>重试</span>
					<strong>
						{client.retries === undefined ? DASH : client.retries}
					</strong>
					<span>实时速率</span>
					<strong>
						↓ {formatRate(client.rx_rate)} ↑ {formatRate(client.tx_rate)}
					</strong>
					<span>累计流量</span>
					<strong>
						{client.rx_total === undefined && client.tx_total === undefined
							? DASH
							: formatBytes((client.rx_total ?? 0) + (client.tx_total ?? 0))}
					</strong>
					<span>本次上线</span>
					<strong>
						{client.online_since
							? formatDateTime(client.online_since, timezone)
							: DASH}
					</strong>
					<span>最后在线</span>
					<strong>{formatDateTime(client.last_seen, timezone)}</strong>
					<span>首次发现</span>
					<strong>{formatDateTime(client.first_seen, timezone)}</strong>
				</div>
			</div>
		</div>
	);
}

export function OpenWrtDashboard({
	serverId,
	name,
}: {
	serverId: number;
	name: string;
}) {
	const wake = useWakeTargets(serverId);
	const [data, setData] = useState<OpenWrtDashboardData | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [filter, setFilter] = useState<"all" | "online" | "offline">("all");
	const [search, setSearch] = useState("");
	const [selected, setSelected] = useState<OpenWrtClient | null>(null);

	const load = useCallback(() => {
		getJson<OpenWrtDashboardData>(
			`/api/v2/servers/${serverId}/openwrt/dashboard`,
		)
			.then((result) => {
				setData(result);
				setError(null);
			})
			.catch((cause: unknown) => {
				setError(cause instanceof Error ? cause.message : "加载失败");
			});
	}, [serverId]);

	useEffect(() => {
		load();
		const timer = window.setInterval(load, REFRESH_MS);
		return () => window.clearInterval(timer);
	}, [load]);

	const clients = useMemo(() => {
		const all = data?.clients ?? [];
		const keyword = search.trim().toLowerCase();
		return all
			.filter((client) => {
				if (filter === "online" && !client.online) return false;
				if (filter === "offline" && client.online) return false;
				if (!keyword) return true;
				return `${client.name} ${client.mac} ${client.ip} ${client.ssid} ${client.port}`
					.toLowerCase()
					.includes(keyword);
			})
			.sort((a, b) => clientTraffic(b) - clientTraffic(a));
	}, [data?.clients, filter, search]);

	if (error && !data) {
		return (
			<section className="owrt">
				<style>{styles}</style>
				<p className="owrt-panel owrt-empty" role="alert">
					{error}
				</p>
			</section>
		);
	}
	if (!data) {
		return (
			<section className="owrt">
				<style>{styles}</style>
				<p className="owrt-panel owrt-empty">正在加载网络仪表盘…</p>
			</section>
		);
	}
	if (!data.available) {
		return (
			<section className="owrt">
				<style>{styles}</style>
				<OpenWrtWake wake={wake} data={data} stale />
				<p className="owrt-panel owrt-empty">
					该节点尚未上报网络仪表盘数据。请确认 agent 支持 openwrt-dashboard-v1
					并已连接。
				</p>
			</section>
		);
	}

	const memory = data.system
		? percentOf(data.system.mem_used, data.system.mem_total)
		: null;
	const storage = data.system?.mounts?.[0]
		? percentOf(data.system.mounts[0].used, data.system.mounts[0].total)
		: null;
	const bestSignal = (data.clients ?? [])
		.filter((client) => client.online && client.signal !== undefined)
		.sort((a, b) => (b.signal ?? -200) - (a.signal ?? -200))[0];

	return (
		<section className="owrt">
			<style>{styles}</style>
			{!data.complete && (
				<p className="owrt-banner" role="status">
					数据未知：{data.error || "最近一次采集失败"}
					。以下为最后一次成功采集的快照。
				</p>
			)}
			{!data.live && data.complete && (
				<p className="owrt-banner" role="status">
					节点已超过 20 秒没有上报，实时数据可能过期。
				</p>
			)}
			{(data.alerts ?? []).length > 0 && (
				<ul className="owrt-alerts">
					{data.alerts.map((alert, index) => (
						<li
							key={`${alert.key}-${alert.target ?? index}`}
							data-level={alert.level}
						>
							{alert.key === "cpu_high" &&
								`CPU 使用率 ${formatPercent(alert.value)}`}
							{alert.key === "memory_high" &&
								`内存使用率 ${formatPercent(alert.value)}`}
							{alert.key === "storage_high" &&
								`存储 ${alert.target} 使用率 ${formatPercent(alert.value)}`}
							{alert.key === "wan_down" && "互联网连接不可用"}
							{alert.key === "radio_down" && `射频 ${alert.target} 未启用`}
							{alert.key === "collect_failed" && "采集失败，数据未知"}
						</li>
					))}
				</ul>
			)}

			<section className="owrt-hero">
				<div>
					<h2>{data.system?.hostname || name}</h2>
					<p className="owrt-muted">
						{data.system?.model || DASH} · 固件 {data.system?.firmware || DASH}{" "}
						· 内核 {data.system?.kernel || DASH}
					</p>
				</div>
				<div className="owrt-chips">
					<span
						className="owrt-chip"
						data-tone={data.internet ? "good" : "bad"}
					>
						{data.internet ? "互联网正常" : "互联网异常"}
					</span>
					<span className="owrt-chip">{data.online_clients} 台在线</span>
					<span className="owrt-chip">{data.offline_clients} 台离线</span>
					<span className="owrt-chip">
						运行 {formatUptime(data.system?.uptime)}
					</span>
					<span className="owrt-chip">
						更新 {formatClockTime(data.at, data.timezone)}
					</span>
				</div>
			</section>

			<OpenWrtWake wake={wake} data={data} stale={!!error} />
			<div className="owrt-cards">
				<StatusCard
					title="下行"
					value={formatRate(data.rx_rate)}
					hint="互联网入口"
				/>
				<StatusCard
					title="上行"
					value={formatRate(data.tx_rate)}
					hint="互联网出口"
				/>
				<StatusCard
					title="CPU"
					value={formatPercent(data.system?.cpu)}
					hint={`负载 ${data.system?.load1?.toFixed(2) ?? DASH}`}
					tone={(data.system?.cpu ?? 0) >= 90 ? "warn" : undefined}
				/>
				<StatusCard
					title="内存"
					value={memory === null ? DASH : formatPercent(memory)}
					hint={`${formatBytes(data.system?.mem_used)} / ${formatBytes(data.system?.mem_total)}`}
					tone={(memory ?? 0) >= 90 ? "warn" : undefined}
				/>
				<StatusCard
					title="存储"
					value={storage === null ? DASH : formatPercent(storage)}
					hint={data.system?.mounts?.[0]?.mount ?? DASH}
					tone={(storage ?? 0) >= 90 ? "warn" : undefined}
				/>
				<StatusCard
					title="无线"
					value={`${(data.radios ?? []).filter((radio) => radio.up).length} / ${(data.radios ?? []).length}`}
					hint={`最强信号 ${formatSignal(bestSignal?.signal)}`}
				/>
			</div>

			<NetworkPath data={data} name={name} />

			<div className="owrt-split">
				<Throughput data={data} />
				<Radios radios={data.radios ?? []} />
			</div>

			<div className="owrt-split">
				<section className="owrt-panel">
					<header className="owrt-panel-head">
						<h2>客户端</h2>
						<div className="owrt-filters">
							{(["all", "online", "offline"] as const).map((value) => (
								<button
									key={value}
									type="button"
									data-current={filter === value}
									onClick={() => setFilter(value)}
								>
									{value === "all"
										? "全部"
										: value === "online"
											? "在线"
											: "离线"}
								</button>
							))}
							<input
								type="search"
								value={search}
								placeholder="搜索名称 / MAC / IP"
								onChange={(event) => setSearch(event.target.value)}
								aria-label="搜索客户端"
							/>
						</div>
					</header>
					<div className="owrt-table-wrap">
						<table className="owrt-table">
							<thead>
								<tr>
									<th>设备</th>
									<th>连接</th>
									<th>信号</th>
									<th>速率</th>
									<th>今日在线</th>
									<th>状态</th>
									<th>快捷开机</th>
								</tr>
							</thead>
							<tbody>
								{clients.map((client) => {
									const quality = signalQuality(client.signal);
									return (
										<tr key={client.mac} data-online={client.online}>
											<td>
												<button
													type="button"
													className="owrt-link"
													onClick={() => setSelected(client)}
												>
													{client.name || client.mac}
												</button>
												<span className="owrt-muted">
													{client.ip || client.mac}
												</span>
											</td>
											<td>{client.connection || DASH}</td>
											<td data-tone={quality.tone}>
												{formatSignal(client.signal)}
											</td>
											<td>
												↓ {formatRate(client.rx_rate)} ↑{" "}
												{formatRate(client.tx_rate)}
											</td>
											<td>{formatDuration(client.today_online_seconds)}</td>
											<td>{client.online ? "在线" : "离线"}</td>
											<td>{wake.addButton(client)}</td>
										</tr>
									);
								})}
								{clients.length === 0 && (
									<tr>
										<td colSpan={7} className="owrt-empty">
											没有符合条件的设备
										</td>
									</tr>
								)}
							</tbody>
						</table>
					</div>
				</section>
				<div className="owrt-side">
					<SystemPanel data={data} />
					<TopTalkers clients={data.clients ?? []} />
					<Ssids radios={data.radios ?? []} />
				</div>
			</div>

			{selected && (
				<ClientDrawer
					wake={wake}
					serverId={serverId}
					client={selected}
					timezone={data.timezone}
					retentionDays={data.retention_days}
					onClose={() => setSelected(null)}
				/>
			)}
		</section>
	);
}
