import { useEffect, useMemo, useState } from "react";
import { DayPicker, OnlineClock } from "./OpenWrtClock";
import { OpenWrtWake, useWakeTargets } from "./OpenWrtWake";
import styles from "./openwrt.css?inline";
import {
	bandLabel,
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
		signal: AbortSignal.timeout(12000),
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
	const [mode, setMode] = useState("叠加");
	const [source, setSource] = useState("");
	const { down, up, max } = useMemo(() => {
		const samples = (data.samples ?? []).flatMap<{
			rx_rate: number;
			tx_rate: number;
		}>((point) =>
			source ? (point.radios?.filter((r) => r.name === source) ?? []) : [point],
		);
		const downValues = samples.map((s) => s.rx_rate ?? 0);
		const upValues = samples.map((s) => s.tx_rate ?? 0);
		const peak = Math.max(1, ...downValues, ...upValues);
		return { down: downValues, up: upValues, max: peak };
	}, [data.samples, source]);
	const empty = down.length === 0;
	const height = mode === "叠加" ? CHART_HEIGHT : CHART_HEIGHT / 2 - 4;
	const peakDown = mode === "叠加" ? max : Math.max(1, ...down);
	const peakUp = mode === "叠加" ? max : Math.max(1, ...up);
	return (
		<section className="owrt-panel">
			<header className="owrt-panel-head">
				<h2>吞吐量</h2>
				<span className="owrt-muted">最近 5 分钟</span>
				<div className="owrt-filters">
					<select
						aria-label="吞吐量来源"
						value={source}
						onChange={(e) => setSource(e.target.value)}
					>
						<option value="">上行链路</option>
						{data.radios?.map((r) => (
							<option key={r.name} value={r.name}>
								{bandLabel(r.band)} · {r.name}
							</option>
						))}
					</select>
					{["叠加", "镜像", "分开显示"].map((m) => (
						<button
							type="button"
							key={m}
							data-current={mode === m}
							onClick={() => setMode(m)}
						>
							{m}
						</button>
					))}
				</div>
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
						d={sparkArea(down, CHART_WIDTH, height, peakDown)}
						className="owrt-area down"
					/>
					<path
						d={sparkPath(down, CHART_WIDTH, height, peakDown)}
						className="owrt-line down"
					/>
					<path
						transform={
							mode === "镜像"
								? "translate(0 64) scale(1 -1)"
								: mode === "分开显示"
									? "translate(0 64)"
									: undefined
						}
						d={sparkPath(up, CHART_WIDTH, height, peakUp)}
						className="owrt-line up"
					/>
				</svg>
			)}
			<footer className="owrt-legend">
				<span>
					<i className="owrt-dot down" /> 下行{" "}
					{formatRate(down[down.length - 1])}
				</span>
				<span>
					<i className="owrt-dot up" /> 上行 {formatRate(up[up.length - 1])}
				</span>
				<span className="owrt-muted">
					峰值 {formatRate(empty ? undefined : Math.max(...down, ...up))}
				</span>
			</footer>
		</section>
	);
}

function Radios({
	radios,
	samples,
}: {
	radios: OpenWrtRadio[];
	samples: OpenWrtDashboardData["samples"];
}) {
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
				{radios.map((radio) => {
					const points = samples.flatMap(
						(s) => s.radios?.filter((r) => r.name === radio.name) ?? [],
					);
					const down = points.map((p) => p.rx_rate);
					const up = points.map((p) => p.tx_rate);
					const peak = Math.max(1, ...down, ...up);
					return (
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
								<span>终端 {radio.clients ?? 0}</span>
								<span>空口 {formatPercent(radio.airtime)}</span>
								<span>{radio.standard ? "802.11" + radio.standard : DASH}</span>
								<span>
									↓ {formatRate(radio.rx_rate)} ↑ {formatRate(radio.tx_rate)}
								</span>
							</div>
							{points.length > 1 && (
								<svg
									role="img"
									aria-label={radio.name + " 吞吐量"}
									className="owrt-trend"
									viewBox="0 0 320 48"
									preserveAspectRatio="none"
								>
									<path
										d={sparkPath(down, 320, 48, peak)}
										className="owrt-line down"
									/>
									<path
										d={sparkPath(up, 320, 48, peak)}
										className="owrt-line up"
									/>
								</svg>
							)}
						</li>
					);
				})}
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
					{!data.live || !data.complete
						? "上行状态未知"
						: data.internet
							? "上行链路已连接"
							: "上行链路未连接"}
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
						rate={`${radio.clients ?? 0} 台 · ↓ ${formatRate(radio.rx_rate)}`}
						up={radio.up}
					/>
				))}
				{ports.map((port: OpenWrtInterface) => (
					<PathNode
						key={port.name}
						kind="port"
						title={port.name}
						subtitle={port.link || DASH}
						rate={
							port.up
								? "↓ " +
									formatRate(port.tx_rate) +
									" ↑ " +
									formatRate(port.rx_rate)
								: "未连接"
						}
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
					client.online &&
					(client.rx_rate !== undefined || client.tx_rate !== undefined),
			)
			.map((client) => ({ client, total: clientTraffic(client) }))
			.sort((a, b) => b.total - a.total);
		const sum = withTraffic.reduce((acc, item) => acc + item.total, 0);
		return { items: withTraffic.slice(0, 5), sum };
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
								<span>
									↓ {formatRate(client.rx_rate)} ↑ {formatRate(client.tx_rate)}
								</span>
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
								<span>{radio.clients ?? 0} 台</span>
								<span>
									累计{" "}
									{formatBytes((radio.rx_total ?? 0) + (radio.tx_total ?? 0))}
								</span>
							</div>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}

function ClientDrawer({
	date,
	today,
	onDate,
	now,
	stale,
	serverId,
	client,
	timezone,
	retentionDays,
	wake,
	onClose,
}: {
	serverId: number;
	date: string;
	today: string;
	onDate: (date: string) => void;
	now: number;
	stale: boolean;
	client: OpenWrtClient;
	timezone: string;
	retentionDays: number;
	wake: ReturnType<typeof useWakeTargets>;
	onClose: () => void;
}) {
	const [timeline, setTimeline] = useState<OpenWrtTimeline | null>(null);
	const [error, setError] = useState("");
	useEffect(() => {
		let cancelled = false;
		setTimeline(null);
		const load = () =>
			getJson<OpenWrtTimeline>(
				"/api/v2/servers/" +
					serverId +
					"/openwrt/clients/" +
					encodeURIComponent(client.mac) +
					"/timeline?date=" +
					(date || today),
			)
				.then((result) => {
					if (!cancelled) {
						setTimeline(result);
						setError("");
					}
				})
				.catch(() => {
					if (!cancelled) setError("设备详情加载失败");
				});
		load();
		const timer = window.setInterval(load, REFRESH_MS);
		return () => {
			cancelled = true;
			window.clearInterval(timer);
		};
	}, [serverId, client.mac, date, today]);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") onClose();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [onClose]);

	const quality = signalQuality(client.signal);
	const day =
		client.day?.date === (date || today) ? client.day : timeline?.days?.[0];
	const points = timeline?.samples ?? [];
	const signal = points.flatMap((p) =>
		p.signal === undefined ? [] : [p.signal + 110],
	);
	const traffic = points.flatMap((p) =>
		p.rx_rate === undefined && p.tx_rate === undefined
			? []
			: [(p.rx_rate ?? 0) + (p.tx_rate ?? 0)],
	);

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
					<DayPicker
						today={today}
						keep={retentionDays}
						value={date}
						onChange={onDate}
					/>
					<span className="owrt-muted">可回看 {retentionDays} 天</span>
				</div>
				{error && <p role="alert">{error}</p>}
				{day ? (
					<OnlineClock key={day.date} day={day} timezone={timezone} now={now} />
				) : (
					<p className="owrt-empty">正在加载在线时钟…</p>
				)}
				{(
					[
						["信号变化", signal],
						["吞吐量", traffic],
					] as const
				).map(([label, series]) => {
					return (
						series.length > 1 && (
							<div key={String(label)} className="owrt-muted">
								{String(label)} · 最近 5 分钟
								<svg
									className="owrt-trend"
									viewBox="0 0 320 48"
									aria-label={String(label)}
									role="img"
									preserveAspectRatio="none"
								>
									<path
										className="owrt-line down"
										d={sparkPath(series, 320, 48, Math.max(1, ...series))}
									/>
								</svg>
							</div>
						)
					);
				})}
				<div className="owrt-kv">
					<span>状态</span>
					<strong>{stale ? "未知" : client.online ? "在线" : "离线"}</strong>
					<span>连接</span>
					<strong>{client.connection || DASH}</strong>
					<span>IP</span>
					<strong>{client.ip || DASH}</strong>
					<span>IPv6</span>
					<strong>{(client.ipv6 ?? []).join("、") || DASH}</strong>
					<span>信号</span>
					<strong>
						{client.signal === undefined
							? DASH
							: formatSignal(client.signal) + "（" + quality.label + "）"}
					</strong>
					<span>链路速率</span>
					<strong>{formatLinkRate(client.link_rate)}</strong>
					<span>重试</span>
					<strong>
						{client.retries === undefined ? DASH : client.retries}
					</strong>
					<span>实时速率</span>
					<strong>
						{stale
							? "未知"
							: client.online
								? "↓ " +
									formatRate(client.rx_rate) +
									" ↑ " +
									formatRate(client.tx_rate)
								: "离线"}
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
	const [selected, setSelected] = useState<string | null>(null);
	const [date, setDate] = useState("");
	const [sort, setSort] = useState("traffic");
	const [kind, setKind] = useState("");
	const [refresh, setRefresh] = useState(0);

	useEffect(() => {
		let cancelled = false;
		let timer: number;
		if (refresh > 0) setError(null);
		async function load() {
			try {
				const result = await getJson<OpenWrtDashboardData>(
					"/api/v2/servers/" +
						serverId +
						"/openwrt/dashboard" +
						(date ? "?date=" + date : ""),
				);
				if (!cancelled) {
					setData(result);
					setError(null);
				}
			} catch (cause) {
				if (!cancelled)
					setError(cause instanceof Error ? cause.message : "加载失败");
			}
			if (!cancelled) timer = window.setTimeout(load, REFRESH_MS);
		}
		load();
		return () => {
			cancelled = true;
			window.clearTimeout(timer);
		};
	}, [serverId, date, refresh]);
	const current = data?.clients?.find((c) => c.mac === selected);
	const clients = useMemo(() => {
		const all = data?.clients ?? [];
		const keyword = search.trim().toLowerCase();
		return all
			.filter((client) => {
				if (filter === "online" && !client.online) return false;
				if (filter === "offline" && client.online) return false;
				if (kind && client.kind !== kind && client.band !== kind) return false;
				if (!keyword) return true;
				return `${client.name} ${client.mac} ${client.ip} ${client.ssid} ${client.port}`
					.toLowerCase()
					.includes(keyword);
			})
			.sort((a, b) =>
				a.online !== b.online
					? Number(b.online) - Number(a.online)
					: sort === "name"
						? (a.name || a.mac).localeCompare(b.name || b.mac)
						: sort === "duration"
							? (b.day?.summary.online_seconds ?? 0) -
								(a.day?.summary.online_seconds ?? 0)
							: sort === "seen" || !a.online || !b.online
								? b.last_seen - a.last_seen
								: clientTraffic(b) - clientTraffic(a),
			);
	}, [data?.clients, filter, search, kind, sort]);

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
	if (!data.available && !data.clients?.length) {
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

	const now = data.now ?? Math.floor(Date.now() / 1000);
	const today = new Intl.DateTimeFormat("sv-SE", {
		timeZone: data.timezone,
	}).format(new Date(now * 1000));
	const stale = !!error || !data.live || !data.complete;
	const memory = data.system
		? percentOf(data.system.mem_used, data.system.mem_total)
		: null;
	const disk =
		data.system?.mounts?.find((m) => m.mount === "/overlay") ??
		data.system?.mounts?.find((m) => m.mount === "/") ??
		data.system?.mounts?.[0];
	const storage = disk ? percentOf(disk.used, disk.total) : null;
	const weakest = (data.clients ?? [])
		.filter((client) => client.online && client.signal !== undefined)
		.sort((a, b) => (a.signal ?? -200) - (b.signal ?? -200))[0];

	return (
		<section className="owrt">
			<style>{styles}</style>
			{error && (
				<p className="owrt-banner" role="alert">
					刷新失败，显示上次数据 · {error}
				</p>
			)}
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
					<button type="button" onClick={() => setRefresh((v) => v + 1)}>
						刷新
					</button>
					<span
						className="owrt-chip"
						data-tone={data.internet ? "good" : "bad"}
					>
						{stale ? "状态未知" : data.internet ? "互联网正常" : "互联网异常"}
					</span>
					<span className="owrt-chip">{data.online_clients} 台在线</span>
					<span className="owrt-chip">{data.offline_clients} 台离线</span>
					<span className="owrt-chip">
						运行 {formatUptime(data.system?.uptime)}
					</span>
					<span className="owrt-chip">
						更新 {data.at ? formatClockTime(data.at, data.timezone) : DASH}
					</span>
				</div>
			</section>

			{wake.items.length > 0 && (
				<OpenWrtWake wake={wake} data={data} stale={!!error} />
			)}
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
					hint={disk?.mount ?? DASH}
					tone={(storage ?? 0) >= 90 ? "warn" : undefined}
				/>
				<StatusCard
					title="无线"
					value={`${(data.radios ?? []).filter((radio) => radio.up).length} / ${(data.radios ?? []).length}`}
					hint={`最弱信号 ${formatSignal(weakest?.signal)}`}
				/>
			</div>

			<NetworkPath data={data} name={name} />

			<div className="owrt-split owrt-charts">
				<Throughput data={data} />
				<Radios radios={data.radios ?? []} samples={data.samples ?? []} />
			</div>

			<div className="owrt-split">
				<section className="owrt-panel">
					<header className="owrt-panel-head">
						<h2>客户端</h2>
						<DayPicker
							today={today}
							keep={data.retention_days}
							value={date}
							onChange={setDate}
						/>
						<span className="owrt-muted">{data.timezone} · 24 小时</span>
					</header>
					<header className="owrt-panel-head">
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
							<select
								aria-label="连接筛选"
								value={kind}
								onChange={(e) => setKind(e.target.value)}
							>
								<option value="">所有网络</option>
								<option value="wifi">Wi-Fi</option>
								<option value="wired">有线</option>
								{Array.from(
									new Set(
										(data.radios ?? []).map((r) => r.band).filter(Boolean),
									),
								).map((b) => (
									<option key={b} value={b}>
										{bandLabel(b)}
									</option>
								))}
							</select>
							<select
								aria-label="设备排序"
								value={sort}
								onChange={(e) => setSort(e.target.value)}
							>
								<option value="traffic">实时流量</option>
								<option value="duration">当日在线</option>
								<option value="seen">最后在线</option>
								<option value="name">设备名称</option>
							</select>
							<input
								type="search"
								value={search}
								placeholder="搜索名称 / MAC / IP"
								onChange={(event) => setSearch(event.target.value)}
								aria-label="搜索客户端"
							/>
						</div>
					</header>
					<div className="owrt-legend">
						<span>
							<i className="owrt-dot online" /> 在线
						</span>
						<span>
							<i className="owrt-dot offline" /> 离线
						</span>
						<span>
							<i className="owrt-dot unknown" /> 未知
						</span>
						{stale && <span>以下为最后已知状态</span>}
					</div>
					{[true, false].map((online) => {
						const group = clients.filter((c) => c.online === online);
						if (filter !== "all" && online !== (filter === "online"))
							return null;
						return (
							<section key={String(online)} className="owrt-group">
								<h3>
									<i
										className={"owrt-dot " + (online ? "online" : "offline")}
									/>
									{online ? "在线设备" : "离线设备"} <span>{group.length}</span>
								</h3>
								{!group.length && (
									<p className="owrt-empty">没有符合条件的设备</p>
								)}
								{group.map((c) => {
									const quality = signalQuality(c.signal);
									const day =
										c.day?.date === (date || today) ? c.day : undefined;
									const open = () => setSelected(c.mac);
									return (
										<article key={c.mac} className="owrt-device">
											<div>
												<button
													type="button"
													className="owrt-link"
													onClick={open}
												>
													{c.name || c.mac}
												</button>
												<span>{c.ip || DASH}</span>
												{c.name && <small>{c.mac}</small>}
											</div>
											<div>
												<strong>
													{c.ssid || c.port || c.connection || DASH}
												</strong>
												<span>
													{c.kind === "wired" ? "有线" : bandLabel(c.band)}{" "}
													{online && formatLinkRate(c.link_rate)}
												</span>
												{online && c.signal !== undefined && (
													<span data-tone={quality.tone}>
														{formatSignal(c.signal)} · {quality.label}
													</span>
												)}
											</div>
											<div>
												{online ? (
													<>
														<strong>
															{stale
																? "数据未知"
																: "↓ " + formatRate(c.rx_rate)}
														</strong>
														<span>
															{!stale && "↑ " + formatRate(c.tx_rate)}
														</span>
														<small>
															已连接{" "}
															{formatDuration(
																c.online_since
																	? (data.covered_until || data.at) -
																			c.online_since
																	: null,
															)}
														</small>
													</>
												) : (
													<>
														<strong>最后在线</strong>
														<span>
															{formatDateTime(c.last_seen, data.timezone)}
														</span>
														<small>
															已离线{" "}
															{formatDuration(
																c.last_seen
																	? (data.covered_until || data.at) -
																			c.last_seen
																	: null,
															)}
														</small>
													</>
												)}
											</div>
											<button
												type="button"
												className="owrt-dial"
												onClick={open}
												aria-label={"查看在线时段 " + (c.name || c.mac)}
											>
												{day ? (
													<OnlineClock
														day={day}
														timezone={data.timezone}
														small
														now={now}
													/>
												) : c.day ? (
													"加载中"
												) : (
													formatDuration(c.today_online_seconds)
												)}
											</button>
											<div className="owrt-device-action">
												{wake.addButton(c)}
											</div>
										</article>
									);
								})}
							</section>
						);
					})}
				</section>
				<div className="owrt-side">
					<SystemPanel data={data} />
					<TopTalkers clients={stale ? [] : (data.clients ?? [])} />
					<Ssids radios={data.radios ?? []} />
				</div>
			</div>

			{!wake.items.length && (
				<OpenWrtWake wake={wake} data={data} stale={!!error} />
			)}
			{current && (
				<ClientDrawer
					wake={wake}
					serverId={serverId}
					client={current}
					key={current.mac}
					now={now}
					today={today}
					date={date}
					onDate={setDate}
					stale={stale}
					timezone={data.timezone}
					retentionDays={data.retention_days}
					onClose={() => setSelected(null)}
				/>
			)}
		</section>
	);
}
