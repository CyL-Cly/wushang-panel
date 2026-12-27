import {
	Activity,
	ChevronDown,
	Cpu,
	History,
	LayoutDashboard,
	Monitor,
	RotateCcw,
	Search,
	Smartphone,
	Users,
	Wifi,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
	DayPicker,
	MissingDayClock,
	OnlineClock,
	PanelClock,
} from "./OpenWrtClock";
import {
	Band,
	elapsed,
	Memory,
	Meter,
	NetworkPath,
	pct,
	rate,
	Spark,
	StatusCards,
	size,
	standard,
	Throughput,
} from "./OpenWrtOverview";
import { OpenWrtWake, useWakeTargets } from "./OpenWrtWake";
import styles from "./openwrt.css?inline";
import {
	bandLabel,
	type ClientQuickFilter,
	type CollectionGap,
	type ClientSortKey,
	clientAnomalies,
	clientDisplayName,
	collectionGaps,
	connectionMedium,
	DASH,
	deviceCategory,
	formatBytes,
	formatClockTime,
	formatDateTime,
	formatDuration,
	formatLinkRate,
	formatPercent,
	formatSignal,
	isUnnamedClient,
	matchesClientQuickFilter,
	percentOf,
	shortMacSuffix,
	signalQuality,
	sortOpenWrtClients,
	sparkPath,
	wifiQualityScore,
} from "./openwrt-format";
import type {
	OpenWrtClient,
	OpenWrtDashboardData,
	OpenWrtRadio,
	OpenWrtTimeline,
} from "./openwrt-types";

const REFRESH_MS = 5000;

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

function Avatar({ client: c }: { client: OpenWrtClient }) {
	const category = deviceCategory(c);
	const medium = connectionMedium(c);
	const mobileLike =
		category?.key === "phone" ||
		category?.key === "tablet" ||
		category?.key === "speaker";
	const Icon =
		category?.key === "laptop" || /desktop|laptop|pc-/i.test(c.name)
			? Monitor
			: mobileLike
				? Smartphone
				: medium.ambiguous
					? Wifi
					: c.kind === "wired"
						? Monitor
						: Smartphone;
	return (
		<span
			className="owrt-avatar"
			style={{
				color:
					"hsl(" +
					(((Number.parseInt(c.mac.slice(-4).replace(":", ""), 16) || 0) *
						137) %
						360) +
					" 52% 76%)",
			}}
		>
			<Icon size={17} />
		</span>
	);
}

function ClientBadges({ client }: { client: OpenWrtClient }) {
	const anomalies = clientAnomalies(client);
	const category = deviceCategory(client);
	if (!anomalies.length && !category) return null;
	return (
		<div className="owrt-badges">
			{anomalies.map((a) => (
				<span
					key={a.key}
					className="owrt-badge"
					data-kind={a.key}
					title={a.hint}
				>
					{a.label}
				</span>
			))}
			{category && (
				<span
					className="owrt-cat-badge"
					title={`按主机名特征识别为${category.label}`}
				>
					{category.label}
				</span>
			)}
		</div>
	);
}

function QualityIndicator({ client }: { client: OpenWrtClient }) {
	const q = wifiQualityScore(client);
	if (q.score == null) {
		return (
			<div className="owrt-quality" title={q.detail}>
				<div>{client.online ? signalQuality(client.signal).label : DASH}</div>
			</div>
		);
	}
	return (
		<div className="owrt-quality">
			<div
				className="owrt-qscore"
				data-grade={q.grade}
				data-source={q.source}
				title={q.detail}
			>
				<div className="owrt-qscore-head">
					<b>{q.score}</b>
					<span>{q.label}</span>
				</div>
				<div
					className="owrt-qbar"
					role="img"
					aria-label={`Wi-Fi 质量 ${q.score} 分 ${q.label}`}
				>
					<span className="owrt-qbar-fill" style={{ width: `${q.score}%` }} />
				</div>
				<small className="owrt-qscore-meta">
					{q.source === "estimated" ? "本地估算" : "设备上报"}
				</small>
			</div>
		</div>
	);
}

function CollectionGapBanner({
	gaps,
	timezone,
}: {
	gaps: CollectionGap[];
	timezone: string;
}) {
	const [open, setOpen] = useState(false);
	if (!gaps.length) return null;
	const latest = gaps[0];
	return (
		<section
			className="owrt-gap-banner"
			aria-label="采集缺口提醒"
			data-open={open}
		>
			<button
				type="button"
				className="owrt-gap-toggle"
				aria-expanded={open}
				onClick={() => setOpen((v) => !v)}
			>
				<History size={15} />
				<strong>采集缺口提醒</strong>
				<span className="owrt-gap-count">{gaps.length} 次</span>
				<span className="owrt-gap-latest">
					最近缺口 {formatDuration(latest.seconds)}
				</span>
				<ChevronDown size={15} className="owrt-gap-chevron" />
			</button>
			<p className="owrt-gap-hint">
				采集缺口期间 agent 未上报数据，在线时钟记为「未知」而非设备离线。
			</p>
			{open && (
				<ul className="owrt-gap-list">
					{gaps.map((g) => (
						<li key={`${g.start}-${g.end}`}>
							<span>
								{formatDateTime(g.start, timezone)} –{" "}
								{formatDateTime(g.end, timezone)}
							</span>
							<b>{formatDuration(g.seconds)}</b>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}

function SystemPanel({ data }: { data: OpenWrtDashboardData }) {
	const s = data.system;
	if (!s)
		return (
			<section className="owrt-panel">
				<h2>
					<Cpu />
					系统
				</h2>
				<p className="owrt-empty">暂无系统数据</p>
			</section>
		);
	const used = percentOf(s.mem_used, s.mem_total);
	const samples = (data.samples ?? []).flatMap((p) => p.cpu ?? []);
	return (
		<section className="owrt-panel owrt-sys">
			<header className="owrt-panel-head">
				<h2>
					<Cpu />
					系统
				</h2>
				<span className="owrt-muted">已运行 {elapsed(s.uptime)}</span>
			</header>
			<h4>CPU</h4>
			<strong>{pct(s.cpu ?? 0)}</strong>
			<div>
				平均负载{" "}
				{[s.load1, s.load5, s.load15]
					.map((v) => (v ?? 0).toFixed(2))
					.join(" · ")}
			</div>
			<div>
				温度 {s.temperature == null ? DASH : Math.round(s.temperature) + " °C"}
			</div>
			<div className="owrt-cpu">
				<Spark cpu values={samples} />
				{s.cpu_cores?.map((v, i) => (
					<div key={i} title={"CPU" + i + " " + pct(v)}>
						<span style={{ height: pct(v) }} />
					</div>
				))}
			</div>
			<div className="owrt-row-main">
				<small>最近 5 分钟</small>
				<small>每核</small>
			</div>
			<h4>内存</h4>
			<div className="owrt-row-main">
				<strong>可用 {used == null ? DASH : pct(100 - used)}</strong>
				<code>
					{size(s.mem_total ? s.mem_total - (s.mem_used ?? 0) : undefined)} /{" "}
					{size(s.mem_total)}
				</code>
			</div>
			<Memory data={data} />
			<div className="owrt-ram">
				<span>
					已用 <b>{size(s.mem_used)}</b>
				</span>
				<span>
					缓存（可回收） <b>{size(s.mem_cache)}</b>
				</span>
				<span>
					空闲 <b>{size(s.mem_free)}</b>
				</span>
			</div>
			<h4>存储</h4>
			{s.mounts?.map((m) => (
				<div key={m.mount}>
					<div className="owrt-row-main">
						<b title={m.filesystem}>
							{m.mount === "/overlay"
								? "Root（overlay）"
								: m.mount === "/tmp"
									? "临时（RAM）"
									: m.mount}
						</b>
						<code>
							已用 {size(m.used)} / 共 {size(m.total)}
						</code>
					</div>
					<Meter value={percentOf(m.used, m.total)} />
				</div>
			))}
			<footer>
				{s.firmware || DASH}
				<br />
				内核 {s.kernel || DASH}
			</footer>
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
				<h2>
					<Activity />
					流量大户
				</h2>
			</header>
			{!ranked.items.length && (
				<p className="owrt-empty">暂无按设备的流量统计</p>
			)}
			{ranked.items.map(({ client: c, total }, i) => {
				const share = percentOf(total, ranked.sum);
				return (
					<div className="owrt-ranked" key={c.mac}>
						{i + 1}
						<Avatar client={c} />
						<div>
							<strong>{clientDisplayName(c)}</strong>
							<Meter value={share} />
							<small>
								<b>{rate(total)}</b>　{pct(share)}　↓ {rate(c.rx_rate)} ↑{" "}
								{rate(c.tx_rate)}
							</small>
						</div>
					</div>
				);
			})}
		</section>
	);
}

function Ssids({ radios }: { radios: OpenWrtRadio[] }) {
	return (
		<section className="owrt-panel">
			<header className="owrt-panel-head">
				<h2>
					<Wifi />
					无线网络
				</h2>
			</header>
			{!radios.length && <p className="owrt-empty">没有无线网络</p>}
			{radios.map((r) => (
				<div
					key={r.name}
					className="owrt-ssid"
					title={"累计 " + formatBytes((r.rx_total ?? 0) + (r.tx_total ?? 0))}
				>
					<div>
						<strong>{r.ssid || r.name}</strong>
						<Band band={r.band} /> {r.encryption || DASH}
					</div>
					<div>
						<strong>{r.clients ?? 0}</strong>
						{!r.up
							? "已下线"
							: !r.clients
								? "空闲"
								: "↓ " + rate(r.rx_rate ?? 0)}
					</div>
				</div>
			))}
		</section>
	);
}

function focusSearch() {
	const input = document.getElementById("owrt-client-search");
	input?.scrollIntoView?.({ block: "center" });
	input?.focus();
}

function Toolbar({
	data,
	refresh,
}: {
	data: OpenWrtDashboardData;
	refresh: () => void;
}) {
	const host = document.getElementById("owrt-toolbar");
	useEffect(() => {
		function shortcut(e: KeyboardEvent) {
			if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
				e.preventDefault();
				focusSearch();
			}
		}
		window.addEventListener("keydown", shortcut);
		return () => window.removeEventListener("keydown", shortcut);
	}, []);
	const controls = (
		<div className="owrt-controls">
			<button type="button" onClick={focusSearch}>
				<Search size={14} />
				搜索客户端<kbd>Ctrl K</kbd>
			</button>
			<button
				type="button"
				onClick={refresh}
				title={"更新 " + formatClockTime(data.at, data.timezone)}
			>
				<i
					className={
						"owrt-dot " + (data.live && data.complete ? "online" : "offline")
					}
				/>
				刷新
			</button>
			{data.system && (
				<span>
					<b>{data.system.hostname}</b> · {data.system.model}
				</span>
			)}
		</div>
	);
	return host ? createPortal(controls, host) : controls;
}
function ClientDrawer({
	date,
	today,
	onDate,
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
	const medium = connectionMedium(client);
	const wifiScore = wifiQualityScore(client);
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
					<Avatar client={client} />
					<div>
						<h2>{clientDisplayName(client)}</h2>
						<p className="owrt-muted">
							{client.mac}
							{isUnnamedClient(client) ? " · 未命名客户端" : ""}
						</p>
						<ClientBadges client={client} />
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
					<OnlineClock key={day.date} day={day} timezone={timezone} />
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
					<strong title={medium.hint}>
						{medium.ambiguous
							? medium.label
							: client.connection || medium.label}
						{medium.ambiguous && client.port
							? `（接口 ${client.port}）`
							: ""}
					</strong>
					<span>IP</span>
					<strong>{client.ip || DASH}</strong>
					<span>IPv6</span>
					<strong>{(client.ipv6 ?? []).join("、") || DASH}</strong>
					<span>信号</span>
					<strong>
						{client.signal == null
							? DASH
							: `${formatSignal(client.signal)}（${quality.label}）`}
					</strong>
					<span>噪声 / SNR</span>
					<strong>
						{client.noise == null
							? DASH
							: formatSignal(client.noise)}
						{wifiScore.snr != null
							? ` / ${Math.round(wifiScore.snr)} dB`
							: ""}
					</strong>
					<span>链路速率</span>
					<strong>{formatLinkRate(client.link_rate)}</strong>
					<span>Wi-Fi 质量</span>
					<strong title={wifiScore.detail}>
						{wifiScore.score != null
							? `${wifiScore.score} 分 · ${wifiScore.label}${wifiScore.source === "estimated" ? "（估算）" : ""}`
							: wifiScore.label}
					</strong>
					<span>重传</span>
					<strong>
						{client.retries == null
							? DASH
							: client.retries.toLocaleString("en-US")}
					</strong>
					<span>实时速率</span>
					<strong>
						{stale
							? "未知"
							: client.online
								? "↓ " + rate(client.rx_rate) + " ↑ " + rate(client.tx_rate)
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
	const [filter, setFilter] = useState<ClientQuickFilter>("all");
	const [search, setSearch] = useState("");
	const [selected, setSelected] = useState<string | null>(null);
	const [date, setDate] = useState("");
	const [sort, setSort] = useState<ClientSortKey>("default");
	const [kind, setKind] = useState("");
	const [customize, setCustomize] = useState(false);
	const [hidden, setHidden] = useState<string[]>([]);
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
		const filtered = all.filter((client) => {
			if (!matchesClientQuickFilter(client, filter)) return false;
			if (kind && client.kind !== kind && client.band !== kind) return false;
			if (!keyword) return true;
			return [
				client.name,
				clientDisplayName(client),
				client.mac,
				client.ip,
				(client.ipv6 ?? []).join(" "),
				client.ssid,
				client.port,
				client.band,
				client.connection,
				deviceCategory(client)?.label ?? "",
			]
				.join(" ")
				.toLowerCase()
				.includes(keyword);
		});
		return sortOpenWrtClients(filtered, sort);
	}, [data?.clients, filter, search, kind, sort]);
	const gaps = useMemo(() => (data ? collectionGaps(data) : []), [data]);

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
	const radios = [...(data.radios ?? [])].sort((a, b) =>
		(a.band || "").localeCompare(b.band || ""),
	);
	const peak = Math.max(
		0,
		...clients.filter((c) => c.online).map(clientTraffic),
	);
	const allClients = data.clients ?? [];
	const filterPills: { value: ClientQuickFilter; label: string }[] = [
		{ value: "all", label: "全部" },
		{ value: "online", label: "在线" },
		{ value: "offline", label: "离线" },
		{ value: "anomaly", label: "异常" },
		{ value: "weak_signal", label: "信号较弱" },
		{ value: "unnamed", label: "未命名" },
	];
	const hasActiveFilters =
		filter !== "all" || !!search.trim() || !!kind || sort !== "default";
	const resetFilters = () => {
		setFilter("all");
		setSearch("");
		setKind("");
		setSort("default");
	};
	const issues = data.alerts?.length || 0;
	const status = stale
		? "状态未知"
		: issues
			? issues + " 项需要关注"
			: data.internet
				? "一切正常"
				: "互联网异常";
	return (
		<PanelClock now={data.now} timezone={data.timezone}>
			<section className="owrt">
				<Toolbar data={data} refresh={() => setRefresh((v) => v + 1)} />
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
				<CollectionGapBanner gaps={gaps} timezone={data.timezone} />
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

				<section
					className="owrt-hero"
					data-warn={stale || !!issues || !data.internet}
				>
					<span className="owrt-beacon" />
					<div>
						<h2>{status}</h2>
						<p className="owrt-muted">
							{data.system?.model || DASH} · {data.system?.hostname || name} ·{" "}
							{data.online_clients} 个客户端
						</p>
					</div>
					<button
						type="button"
						onClick={() => setCustomize(!customize)}
						aria-expanded={customize}
					>
						<LayoutDashboard size={14} />
						自定义
					</button>
				</section>
				{customize && (
					<div className="owrt-filters">
						{["概览", "网络路径", "吞吐量与射频", "系统与排行"].map((title) => (
							<button
								type="button"
								key={title}
								data-current={!hidden.includes(title)}
								onClick={() =>
									setHidden((v) =>
										v.includes(title)
											? v.filter((t) => t !== title)
											: [...v, title],
									)
								}
							>
								{title}
							</button>
						))}
					</div>
				)}
				{!hidden.includes("概览") && (
					<StatusCards data={data} radios={radios} />
				)}
				{!hidden.includes("网络路径") && (
					<NetworkPath data={data} name={name} radios={radios} stale={stale} />
				)}
				{!hidden.includes("吞吐量与射频") && (
					<Throughput data={data} radios={radios} />
				)}
				{wake.items.length > 0 && (
					<OpenWrtWake wake={wake} data={data} stale={!!error} />
				)}
				<div className="owrt-split">
					<section className="owrt-panel owrt-clients">
						<header className="owrt-panel-head">
							<h2>
								<Users />
								客户端
							</h2>
							<span className="owrt-muted owrt-client-count">
								显示 {clients.length} / {allClients.length} 台
							</span>
						</header>
						<div className="owrt-client-bar">
							<div className="owrt-filter-row">
								<div className="owrt-filters owrt-pills">
									{filterPills.map(({ value, label }) => (
										<button
											key={value}
											type="button"
											aria-pressed={filter === value}
											data-current={filter === value}
											onClick={() => setFilter(value)}
										>
											{label}
											<small aria-hidden="true">
												{
													allClients.filter((c) =>
														matchesClientQuickFilter(c, value),
													).length
												}
											</small>
										</button>
									))}
								</div>
								<div className="owrt-filters owrt-tabs owrt-kinds">
									{["wifi", "wired"].map((k) => (
										<button
											key={k}
											type="button"
											aria-pressed={kind === k}
											data-current={kind === k}
											onClick={() => setKind((v) => (v === k ? "" : k))}
										>
											{k === "wifi" ? "Wi-Fi" : "有线"}
											<small aria-hidden="true">
												{
													allClients.filter(
														(c) =>
															c.kind === k &&
															matchesClientQuickFilter(c, filter),
													).length
												}
											</small>
										</button>
									))}
								</div>
							</div>
							<div className="owrt-tools">
								<div className="owrt-filters">
									<label className="owrt-search">
										<Search size={14} />
										<input
											type="search"
											id="owrt-client-search"
											placeholder="搜索名称、IP 或 MAC…"
											aria-label="搜索客户端"
											value={search}
											onChange={(e) => setSearch(e.target.value)}
										/>
									</label>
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
												(data.radios ?? [])
													.map((r) => r.band)
													.filter(Boolean),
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
										onChange={(e) =>
											setSort(e.target.value as ClientSortKey)
										}
									>
										<option value="default">默认</option>
										<option value="signal">信号强度</option>
										<option value="retries">重传数</option>
										<option value="traffic">实时流量</option>
										<option value="total">累计流量</option>
										<option value="duration">在线时长</option>
										<option value="seen">最近活跃</option>
										<option value="name">设备名称</option>
									</select>
									{hasActiveFilters && (
										<button
											type="button"
											className="owrt-reset-bar"
											aria-label="重置筛选栏"
											onClick={resetFilters}
										>
											<RotateCcw size={12} />
											重置
										</button>
									)}
								</div>
								<DayPicker
									today={today}
									keep={data.retention_days}
									value={date}
									onChange={setDate}
								/>
							</div>
						</div>
						{clients.length === 0 ? (
							<div className="owrt-empty owrt-empty-state">
								<p>
									{allClients.length === 0
										? "暂无客户端"
										: "没有符合当前筛选条件的设备"}
								</p>
								{allClients.length > 0 && (
									<button
										type="button"
										className="owrt-reset-empty"
										onClick={resetFilters}
									>
										重置筛选
									</button>
								)}
							</div>
						) : (
							[true, false].map((online) => {
								const group = clients.filter((c) => c.online === online);
								if (filter === "online" && !online) return null;
								if (filter === "offline" && online) return null;
								if (
									filter !== "all" &&
									filter !== "online" &&
									filter !== "offline" &&
									group.length === 0
								)
									return null;
								return (
									<section key={String(online)} className="owrt-group">
										<h3>
											{online ? "在线设备" : "离线设备"}{" "}
											<span>{group.length}</span>
										</h3>
										{group.length > 0 && (
											<div className="owrt-columns">
												<span>设备</span>
												<span>信号强度</span>
												<span>网络</span>
												<span>链路速率</span>
												<span>
													实时 {sort === "traffic" && <b>↓</b>}
												</span>
												<span>质量</span>
												<span>{online ? "在线" : "离线"}</span>
												<span>在线时钟</span>
											</div>
										)}
										{!group.length && (
											<p className="owrt-empty">
												{online ? "暂无在线设备" : "暂无离线设备"}
											</p>
										)}
										{group.map((c) => {
											const day =
												c.day?.date === (date || today)
													? c.day
													: undefined;
											const open = () => setSelected(c.mac);
											const wifi = radios.find((r) => r.name === c.radio);
											const quality = signalQuality(c.signal);
											const medium = connectionMedium(c);
											const total =
												c.rx_rate == null && c.tx_rate == null
													? undefined
													: clientTraffic(c);
											const since = online ? c.online_since : c.last_seen;
											return (
												<article key={c.mac} className="owrt-device">
													<div className="owrt-id">
														<Avatar client={c} />
														<div>
															<button
																type="button"
																className="owrt-link"
																onClick={open}
																title={
																	isUnnamedClient(c) ? c.mac : undefined
																}
															>
																{clientDisplayName(c)}
															</button>
															<code title={c.mac}>
																{c.ip || shortMacSuffix(c.mac) || c.mac}
															</code>
															<ClientBadges client={c} />
														</div>
													</div>
													<div
														className="owrt-signal"
														data-tone={quality.tone}
														title={
															c.noise != null
																? `底噪 ${formatSignal(c.noise)}`
																: undefined
														}
													>
														{online && c.signal != null && (
															<span aria-hidden="true">
																{[-90, -77, -67, -55].map((v) => (
																	<i
																		key={v}
																		data-on={(c.signal ?? -120) >= v}
																	/>
																))}
															</span>
														)}
														{online ? formatSignal(c.signal) : "离线"}
													</div>
													<div>
														<strong>
															{medium.ambiguous
																? c.ssid || "桥接网络"
																: c.ssid ||
																	c.port ||
																	c.connection ||
																	DASH}
														</strong>
														{medium.ambiguous ? (
															<small
																className="owrt-conn-ambig"
																title={medium.hint}
															>
																{medium.label}
															</small>
														) : (
															<small>
																{c.kind === "wired" ? (
																	"有线"
																) : c.band ? (
																	<>
																		<Band band={c.band} /> {standard(wifi)}
																	</>
																) : (
																	"Wi-Fi"
																)}
															</small>
														)}
													</div>
													<div>
														<b>
															{online && c.link_rate
																? formatLinkRate(c.link_rate)
																: DASH}
														</b>
														{wifi?.width && online ? (
															<small>{wifi.width} MHz</small>
														) : null}
													</div>
													<div>
														{online ? (
															<>
																<b>{stale ? "数据未知" : rate(total)}</b>
																{!stale && total != null && (
																	<>
																		<Meter value={percentOf(total, peak)} />
																		<small>
																			{total
																				? `↓ ${rate(c.rx_rate)} ↑ ${rate(c.tx_rate)}`
																				: "空闲"}
																		</small>
																	</>
																)}
															</>
														) : (
															<>
																<b>最后在线</b>
																<small>
																	{formatDateTime(
																		c.last_seen,
																		data.timezone,
																	)}
																</small>
															</>
														)}
													</div>
													<QualityIndicator client={c} />
													<div className="owrt-connected">
														{online
															? elapsed(
																	since
																		? (data.covered_until || data.at) - since
																		: undefined,
																)
															: `已离线 ${elapsed(
																	since
																		? (stale
																				? data.covered_until || data.at
																				: now) - since
																		: undefined,
																)}`}
														<div className="owrt-device-action">
															{wake.addButton(c)}
														</div>
													</div>
													<button
														type="button"
														className="owrt-dial"
														onClick={open}
														aria-label={
															"查看在线时段 " + (c.name || c.mac)
														}
														title={`${date || today} · ${clientDisplayName(c)} · 累计在线 ${formatDuration(
															day?.summary.online_seconds ??
																(date ? null : c.today_online_seconds),
														)}`}
													>
														{day ? (
															<OnlineClock
																day={day}
																timezone={data.timezone}
																small
															/>
														) : (
															<MissingDayClock />
														)}
													</button>
												</article>
											);
										})}
									</section>
								);
							})
						)}
					</section>
					{!hidden.includes("系统与排行") && (
						<div className="owrt-side">
							<SystemPanel data={data} />
							<TopTalkers clients={stale ? [] : (data.clients ?? [])} />
							<Ssids radios={radios} />
						</div>
					)}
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
		</PanelClock>
	);
}
