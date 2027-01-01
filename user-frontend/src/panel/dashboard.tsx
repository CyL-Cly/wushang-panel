import {
	Activity,
	ArrowDown,
	ArrowUp,
	ArrowUpDown,
	BellRing,
	CalendarDays,
	ChartNoAxesCombined,
	ChartSpline,
	ChevronRight,
	Cpu,
	Globe2,
	HardDrive,
	MemoryStick,
	Network,
	Plus,
	Radio,
	Search,
	SlidersHorizontal,
	TriangleAlert,
	X,
} from "lucide-react";
import {
	lazy,
	memo,
	type ReactNode,
	Suspense,
	useContext,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { useTranslation } from "react-i18next";
import { WebSocketContext } from "@/context/websocket-context";
import type { NezhaServer } from "@/types/nezha-api";
import { displayFields, type Machine, stamp } from "./data";
import {
	detectPlatform,
	formatOfflineDuration,
	LoadingServers,
	loadSortKey,
	type PlatformKind,
	parseLastActive,
	platforms,
	ServerGrid,
	type SortKey,
	saveSortKey,
	sortMachines,
	sortOptions,
} from "./ServerGrid";

const Wave = memo(function Wave({
	sample,
	value,
	second,
	seed = [],
	color = "blue",
}: {
	sample?: number;
	value: number;
	second?: number;
	seed?: number[][];
	color?: string;
}) {
	const id = useId();
	const [points, set] = useState<{ at?: number; values: number[] }[]>([]);
	const samples = [...seed, ...points.map((p) => p.values)].slice(-60);
	useEffect(() => {
		if (sample === undefined) {
			set((old) => (old.length ? [] : old));
			return;
		}
		set((old) => {
			const history =
				old.length && old[old.length - 1].at === sample
					? old.slice(0, -1)
					: old;
			return [
				...history.slice(-59),
				{ at: sample, values: [value, second ?? 0] },
			];
		});
	}, [value, second, sample]);
	const peak = Math.max(second === undefined ? 100 : 0.001, ...samples.flat());
	return (
		<svg
			className="wave"
			viewBox="0 0 240 60"
			preserveAspectRatio="none"
			aria-hidden="true"
		>
			{(second === undefined ? [color] : [color, "purple"]).map((tone, j) => {
				const points = samples
					.map(
						(p, i) =>
							`${((240 * i) / Math.max(1, samples.length - 1)).toFixed(1)},${(56 - (52 * p[j]) / peak).toFixed(1)}`,
					)
					.join(" ");
				const gradient = `${id}-${tone}`;
				return (
					<g key={tone} className={tone}>
						<defs>
							<linearGradient id={gradient} x2="0" y2="1">
								<stop stopColor="currentColor" stopOpacity=".28" />
								<stop offset="1" stopColor="currentColor" stopOpacity="0" />
							</linearGradient>
						</defs>
						{samples.length > 1 && (
							<polygon
								points={`0,60 ${points} 240,60`}
								fill={`url(#${gradient})`}
							/>
						)}
						<polyline
							points={points}
							fill="none"
							stroke="currentColor"
							strokeWidth="1.8"
							strokeLinejoin="round"
							vectorEffect="non-scaling-stroke"
						/>
					</g>
				);
			})}
		</svg>
	);
});
const resources = ["CPU", "内存", "磁盘"];
const colors = ["blue", "purple", "teal"];
const icons = [Cpu, MemoryStick, HardDrive];
const values = (m: Machine) => [m.cpu, m.mem, m.storage];
function Gauge({ amount }: { amount?: number }) {
	return (
		<div className="gauge">
			<svg viewBox="0 0 100 100" fill="none" strokeWidth="8" aria-hidden="true">
				<circle cx="50" cy="50" r="44" stroke="var(--track)" />
				{!!amount && (
					<circle
						cx="50"
						cy="50"
						r="44"
						stroke="currentColor"
						strokeLinecap="round"
						transform="rotate(-90 50 50)"
						pathLength="100"
						strokeDasharray="100"
						strokeDashoffset={100 - Math.min(100, Math.max(0, amount))}
					/>
				)}
			</svg>
			<b>
				{amount === undefined ? (
					"—"
				) : (
					<>
						{amount.toFixed(1)}
						<small>%</small>
					</>
				)}
			</b>
		</div>
	);
}
function units(n: number, labels: string[]) {
	if (!Number.isFinite(n)) return "—";
	let i = 0;
	while (n > 0 && n < 1 && i < labels.length - 1) {
		n *= 1024;
		i++;
	}
	return `${n.toFixed(n === 0 || n >= 100 ? 0 : 1)} ${labels[i]}`;
}
export const speed = (n: number) => units(n, ["MB/s", "KB/s", "B/s"]);
function Rate({ value }: { value: number }) {
	const [amount, unit] = speed(value).split(" ");
	return (
		<b>
			{amount} <em>{unit}</em>
		</b>
	);
}
const bytes = (n: number) => units(n, ["GB", "MB", "KB", "B"]);
const AccessMap = lazy(() => import("./AccessMap"));

export function Overview({
	list,
	privileged,
}: {
	list: Machine[];
	privileged: boolean;
}) {
	const used = [0, 0, 0];
	const capacity = [0, 0, 0];
	let up = 0,
		down = 0,
		traffic = 0,
		day = 0;
	for (const m of list) {
		traffic += m.traffic;
		day += m.day;
		if (m.offline) continue;
		up += m.up;
		down += m.down;
		used[0] += m.cpu;
		used[1] += m.mem * m.ram;
		used[2] += m.storage * m.disk;
		capacity[0]++;
		capacity[1] += m.ram;
		capacity[2] += m.disk;
	}
	return (
		<section className="overview">
			<Suspense
				fallback={
					<article className="panel access-map" aria-busy="true">
						<Globe2 aria-hidden="true" />
						正在加载地图…
					</article>
				}
			>
				<AccessMap
					key={privileged ? "admin" : "guest"}
					privileged={privileged}
					list={list}
				/>
			</Suspense>
			<article className="panel usage">
				<h3>
					<ChartNoAxesCombined />
					资源使用率
				</h3>
				<div className="gauges">
					{resources.map((label, i) => {
						const Icon = icons[i];
						const amount = capacity[i] ? used[i] / capacity[i] : undefined;
						return (
							<div className={`usage-line ${colors[i]}`} key={label}>
								<Gauge amount={amount} />
								<span>
									<Icon size={16} />
									{label}
								</span>
								<Wave
									sample={amount === undefined ? undefined : list[0]?.sample}
									value={amount ?? 0}
									color={colors[i]}
								/>
							</div>
						);
					})}
				</div>
			</article>
			<article className="panel net">
				<h3>
					<Activity />
					网络流量
				</h3>
				<div className="netstat">
					<div>
						<small>
							<ArrowUp className="purple" />
							上行
						</small>
						<Rate value={list.length ? up : NaN} />
					</div>
					<div>
						<small>
							<ArrowDown className="blue" />
							下行
						</small>
						<Rate value={list.length ? down : NaN} />
					</div>
				</div>
				<Wave sample={list[0]?.sample} value={down} second={up} />
				<div className="totals">
					<span>
						今日 <b>{bytes(list.length ? day : NaN)}</b>
					</span>
					<span>
						本月 <b>{bytes(list.length ? traffic : NaN)}</b>
					</span>
				</div>
			</article>
		</section>
	);
}
export function Flag({ m }: { m: Machine }) {
	return m.place ? (
		<span className={`fi fi-${m.place}`} />
	) : (
		<HardDrive size={18} className="blue" />
	);
}
type MachineMeta = {
	last_active?: unknown;
	public_note?: string | null;
	note?: string | null;
	tags?: string[] | string | null;
	tag?: string | string[] | null;
	platform?: string | null;
};

function noteStrings(value: unknown, depth = 0): string[] {
	if (depth > 4) return [];
	if (typeof value === "string") {
		const text = value.trim();
		if (!text) return [];
		if (text.startsWith("{") || text.startsWith("[")) {
			try {
				return noteStrings(JSON.parse(text), depth + 1);
			} catch {
				return [text];
			}
		}
		return [text];
	}
	if (Array.isArray(value))
		return value.flatMap((item) => noteStrings(item, depth + 1));
	if (value && typeof value === "object")
		return Object.values(value).flatMap((item) => noteStrings(item, depth + 1));
	return [];
}

function machineHaystack(
	m: Machine,
	server: NezhaServer | undefined,
	kind: PlatformKind | null,
): string {
	const meta = m as MachineMeta;
	return [
		m.name,
		m.os,
		m.chip,
		kind ?? "",
		(m.groups ?? []).join(" "),
		meta.platform ?? "",
		server?.host?.platform ?? "",
		...noteStrings(meta.note),
		...noteStrings(meta.tag),
		...noteStrings(meta.tags),
		...noteStrings(meta.public_note ?? server?.public_note),
	]
		.filter(Boolean)
		.join(" ")
		.toLowerCase();
}

export function Status({
	m,
	now,
	lastActive,
}: {
	m: Machine;
	now?: number;
	lastActive?: unknown;
}) {
	const ws = useContext(WebSocketContext);
	const meta = m as MachineMeta;
	const rawLast =
		lastActive ??
		meta.last_active ??
		ws?.lastData?.servers?.find((s) => s.id === m.id)?.last_active;
	const ts = m.offline ? parseLastActive(rawLast) : null;
	const label = m.offline
		? formatOfflineDuration(rawLast, now) || "离线"
		: "在线";
	return (
		<span
			className={`state ${m.offline ? "offline" : ""}`}
			title={ts ? `最后在线：${stamp(ts)}` : undefined}
		>
			<i />
			{label}
		</span>
	);
}
export function PlatformBadge({ m }: { m: Machine }) {
	const ws = useContext(WebSocketContext);
	const meta = m as MachineMeta;
	const server = ws?.lastData?.servers?.find((s) => s.id === m.id);
	const kind = detectPlatform(
		m.os,
		meta.platform ?? server?.host?.platform ?? undefined,
	);
	if (!kind) return null;
	return (
		<span className={`platform-badge platform-${kind.toLowerCase()}`}>
			{kind}
		</span>
	);
}
export function Card({
	m,
	fields,
	alert,
	open,
	network,
	now,
}: {
	m: Machine;
	fields: string[];
	alert: boolean;
	open?: () => void;
	network?: number[][];
	now?: number;
}) {
	const show = (i: number) => fields.includes(displayFields[i]);
	const display = (val: string) => (m.offline ? "—" : val);
	const Container = open ? "button" : "article";
	return (
		<Container className="panel card" data-offline={m.offline} onClick={open}>
			<div className="row">
				<Flag m={m} />
				<strong title={m.name}>{m.name}</strong>
				<PlatformBadge m={m} />
				{alert && <TriangleAlert size={16} className="orange" />}
				<Status m={m} now={now} />
				{open && <ChevronRight size={16} className="muted" />}
			</div>
			{(show(0) || show(1)) && (
				<div className="system">
					{[show(0) && m.os, show(1) && !m.offline && `已运行 ${m.uptime}`]
						.filter(Boolean)
						.join("  ·  ")}
				</div>
			)}
			{show(2) && (
				<div className="hardware" title={m.chip}>
					{m.chip} · {m.ram ? `${m.ram} GB` : "—"}
				</div>
			)}
			<div className="meters">
				{resources.map((label, i) => {
					const v = values(m)[i],
						cap = i === 1 ? m.ram : m.disk;
					return (
						show(i + 3) && (
							<div
								key={label}
								className={`meter ${v >= 90 ? "orange" : colors[i]}`}
							>
								<span>{label}</span>
								<div
									className="track"
									title={
										i ? `${((v * cap) / 100).toFixed(1)} / ${cap} GB` : label
									}
								>
									<div
										style={{ width: m.offline ? 0 : `${Math.min(v, 100)}%` }}
									/>
								</div>
								<b>{display(`${v}%`)}</b>
							</div>
						)
					);
				})}
			</div>
			{(show(6) || show(7)) && (
				<div className="speeds">
					{show(6) && (
						<div>
							<span>
								<ArrowUp className="purple" />
								{display(speed(m.up))}
							</span>
							<span>
								<ArrowDown className="blue" />
								{display(speed(m.down))}
							</span>
						</div>
					)}
					{show(7) && !m.offline && (
						<Wave
							sample={m.sample}
							value={m.down}
							second={m.up}
							seed={network}
						/>
					)}
				</div>
			)}
			<div className="bottom">
				{show(8) && (
					<div>
						<ChartSpline />
						负载 / 连接
						<b>{display(`${m.load} / ${m.connections}`)}</b>
					</div>
				)}
				{show(9) && (
					<div>
						<Radio />
						延迟 / 丢包
						<b>
							{display(
								[
									m.latency === "—" ? "—" : `${m.latency} ms`,
									m.loss === "—" ? "—" : `${m.loss}%`,
								].join(" / "),
							)}
						</b>
					</div>
				)}
				{show(10) && (
					<div>
						<Network />
						本月流量<b>{bytes(m.traffic)}</b>
					</div>
				)}
				{show(11) && m.billing && (
					<div>
						<CalendarDays />
						{String(m.billing.amount || "")}
						<b>{String(m.billing.endDate || "")} 到期</b>
					</div>
				)}
			</div>
		</Container>
	);
}
export type ServerListView = {
	group: string;
	query: string;
	status: string;
	page: number;
};
export function Servers({
	overview,
	initialView,
	loading = false,
	list,
	active,
	fields,
	open,
	customize,
	add,
	alertCenter,
}: {
	overview?: ReactNode;
	loading?: boolean;
	alertCenter?: () => void;
	list: Machine[];
	active: number[];
	fields: string[];
	initialView?: ServerListView;
	open: (m: Machine, view: ServerListView) => void;
	customize: () => void;
	add?: () => void;
}) {
	const { t } = useTranslation();
	const [selectedGroup, setGroup] = useState(initialView?.group ?? "全部");
	const [query, setQuery] = useState(initialView?.query ?? "");
	const [status, setStatus] = useState(initialView?.status ?? "");
	const [platform, setPlatform] = useState<PlatformKind | "">("");
	const [sort, setSort] = useState<SortKey>(loadSortKey);
	const [now, setNow] = useState(() => Date.now());
	const gridWrap = useRef<HTMLDivElement>(null);
	const ws = useContext(WebSocketContext);
	useEffect(() => {
		saveSortKey(sort);
	}, [sort]);
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 30000);
		return () => clearInterval(timer);
	}, []);

	const serverById = new Map(
		(ws?.lastData?.servers ?? []).map((s) => [s.id, s] as const),
	);
	const metaByMachine = new Map<
		Machine,
		{ kind: PlatformKind | null; haystack: string }
	>();
	const platformCounts: Record<PlatformKind, number> = {
		Linux: 0,
		Windows: 0,
		OpenWrt: 0,
	};
	let totalUp = 0,
		totalDown = 0,
		offlineTotal = 0;
	const groupCounts = new Map<string, number>();
	for (const m of list) {
		const server = serverById.get(m.id);
		const kind = detectPlatform(
			m.os,
			(m as MachineMeta).platform ?? server?.host?.platform,
		);
		if (kind) platformCounts[kind]++;
		metaByMachine.set(m, {
			kind,
			haystack: machineHaystack(m, server, kind),
		});
		if (m.offline) offlineTotal++;
		else {
			if (Number.isFinite(m.up)) totalUp += m.up;
			if (Number.isFinite(m.down)) totalDown += m.down;
		}
		for (const name of new Set(m.groups ?? []))
			groupCounts.set(name, (groupCounts.get(name) ?? 0) + 1);
	}
	groupCounts.set("全部", list.length);
	const group = groupCounts.has(selectedGroup) ? selectedGroup : "全部";
	const onlineTotal = list.length - offlineTotal;
	const groups = [
		"全部",
		...Array.from(groupCounts.keys()).filter((g) => g !== "全部"),
	];
	const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
	const matching = list.filter(
		(m) =>
			(group === "全部" || (m.groups ?? []).includes(group)) &&
			(!tokens.length ||
				tokens.every((t) => metaByMachine.get(m)?.haystack.includes(t))),
	);
	const offline = matching.filter((m) => m.offline).length;
	const filtered = matching.filter(
		(m) =>
			(!status || m.offline === (status === "离线")) &&
			(!platform || metaByMachine.get(m)?.kind === platform),
	);
	const result = sortMachines(filtered, sort);
	const visiblePlatforms = platforms.filter(
		(p) => platformCounts[p] > 0 || platform === p,
	);
	const hasFilters = Boolean(query || status || platform || group !== "全部");
	function resetFilters(nextStatus = "") {
		setGroup("全部");
		setQuery("");
		setStatus(nextStatus);
		setPlatform("");
	}
	function jumpToStatus(nextStatus: "在线" | "离线") {
		resetFilters(nextStatus);
		gridWrap.current?.focus({ preventScroll: true });
		// Wait for the cards to mount when jumping from an empty search result.
		requestAnimationFrame(() =>
			gridWrap.current?.scrollIntoView({ block: "start" }),
		);
	}
	return (
		<>
			{!loading && list.length > 0 && (
				<div className="fleet-meta">
					<div className="fleet-jumps">
						<button
							className="online-jump"
							disabled={!onlineTotal}
							aria-label={t("serverOverview.jumpOnline", {
								count: onlineTotal,
							})}
							onClick={() => jumpToStatus("在线")}
						>
							<i aria-hidden="true" />
							{t("online")} <b>{onlineTotal}</b>
						</button>
						<button
							className="offline-jump"
							disabled={!offlineTotal}
							aria-label={t("serverOverview.jumpOffline", {
								count: offlineTotal,
							})}
							onClick={() => jumpToStatus("离线")}
						>
							{offlineTotal ? (
								<TriangleAlert size={13} aria-hidden="true" />
							) : (
								<i aria-hidden="true" />
							)}
							{t("offline")} <b>{offlineTotal}</b>
						</button>
					</div>
					<div className="fleet-rates">
						<small>{t("serverOverview.liveBandwidth")}</small>
						<span>
							<ArrowDown
								size={13}
								className="blue"
								aria-label={t("serverCard.download")}
							/>
							{speed(totalDown)}
						</span>
						<span>
							<ArrowUp
								size={13}
								className="purple"
								aria-label={t("serverCard.upload")}
							/>
							{speed(totalUp)}
						</span>
					</div>
				</div>
			)}
			{overview}
			<div className="servers-head row">
				<h2>服务器</h2>
				<div className="status-filters">
					<button
						className="all"
						aria-pressed={status === ""}
						onClick={() => setStatus("")}
					>
						<i />
						全部 <b>{matching.length}</b>
					</button>
					{["在线", "离线"].map((label, i) => (
						<button
							key={label}
							className={i ? "offline" : ""}
							aria-pressed={status === label}
							onClick={() => setStatus(status === label ? "" : label)}
						>
							<i />
							{label} <b>{i ? offline : matching.length - offline}</b>
						</button>
					))}
				</div>
				<div className="search">
					<Search size={16} />
					<input
						type="search"
						aria-label="搜索服务器"
						placeholder="搜索名称 / 平台 / 备注"
						value={query}
						onChange={(e) => setQuery(e.target.value)}
					/>
					{query && (
						<button
							className="search-clear"
							aria-label="清空搜索"
							onClick={() => setQuery("")}
						>
							<X size={13} />
						</button>
					)}
				</div>
				<div className="sort-control">
					<ArrowUpDown size={15} aria-hidden="true" />
					<select
						aria-label="排序方式"
						value={sort}
						onChange={(e) => setSort(e.target.value as SortKey)}
					>
						{sortOptions.map((o) => (
							<option key={o.value} value={o.value}>
								{o.label}
							</option>
						))}
					</select>
				</div>
				<button className="icon" title="卡片显示设置" onClick={customize}>
					<SlidersHorizontal size={17} />
				</button>
				{alertCenter && (
					<button className="shortcut" onClick={alertCenter}>
						<BellRing />
						告警中心
					</button>
				)}
				{add && (
					<button className="primary" aria-label="添加服务器" onClick={add}>
						<Plus />
						<span>添加服务器</span>
					</button>
				)}
			</div>
			{groups.length > 1 && (
				<div className="groups">
					{groups.map((g) => (
						<button
							className={g === group ? "selected" : ""}
							aria-pressed={g === group}
							key={g}
							onClick={() => setGroup(g)}
						>
							{g}
							<span>{groupCounts.get(g)}</span>
						</button>
					))}
				</div>
			)}
			{!loading && list.length > 0 && visiblePlatforms.length > 0 && (
				<div className="platform-filters">
					{visiblePlatforms.map((p) => (
						<button
							key={p}
							aria-pressed={platform === p}
							onClick={() => setPlatform(platform === p ? "" : p)}
						>
							{p} <b>{platformCounts[p]}</b>
						</button>
					))}
				</div>
			)}
			<div ref={gridWrap} className="server-grid-wrap" tabIndex={-1}>
				{loading ? (
					<LoadingServers />
				) : (
					<ServerGrid
						initialPage={initialView?.page}
						filterKey={JSON.stringify([query, group, status, platform, sort])}
						list={result}
					>
						{(m, page) => (
							<Card
								m={m}
								key={m.id}
								fields={fields}
								alert={active.includes(m.id)}
								now={now}
								open={() => open(m, { group, query, status, page })}
							/>
						)}
					</ServerGrid>
				)}
			</div>
			{!loading && !result.length && (
				<div className="panel empty">
					{list.length ? "没有匹配的服务器" : "暂无服务器"}
					{hasFilters && (
						<div>
							<button className="reset-filters" onClick={() => resetFilters()}>
								清除筛选
							</button>
						</div>
					)}
				</div>
			)}
		</>
	);
}
