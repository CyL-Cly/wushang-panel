import {
	Activity,
	ArrowDown,
	ArrowUp,
	BellRing,
	CalendarDays,
	ChartNoAxesCombined,
	ChartSpline,
	ChevronRight,
	Cpu,
	HardDrive,
	MemoryStick,
	Network,
	Plus,
	Radio,
	Search,
	SlidersHorizontal,
	TriangleAlert,
} from "lucide-react";
import { lazy, memo, Suspense, useEffect, useState } from "react";
import { displayFields, type Machine } from "./data";
import { LoadingServers, ServerGrid } from "./ServerGrid";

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
	const [points, set] = useState<{ at?: number; values: number[] }[]>([]);
	const samples = [...seed, ...points.map((p) => p.values)].slice(-60);
	useEffect(() => {
		if (sample === undefined) return;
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
			{[color, ...(second === undefined ? [] : ["purple"])].map((tone, j) => (
				<polyline
					key={tone}
					points={samples
						.map((p, i) =>
							[
								(240 * i) / Math.max(1, samples.length - 1),
								56 - (52 * p[j]) / peak,
							].join(","),
						)
						.join(" ")}
					fill="none"
					stroke={`var(--${tone})`}
					strokeWidth="2"
					vectorEffect="non-scaling-stroke"
				/>
			))}
		</svg>
	);
});
const resources = ["CPU", "内存", "磁盘"];
const colors = ["blue", "purple", "teal"];
const icons = [Cpu, MemoryStick, HardDrive];
const values = (m: Machine) => [m.cpu, m.mem, m.storage];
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
const bytes = (n: number) => units(n, ["GB", "MB", "KB", "B"]);
const AccessMap = lazy(() => import("./AccessMap"));

export function Overview({
	list,
	privileged,
}: {
	list: Machine[];
	privileged: boolean;
}) {
	const online = list.filter((m) => !m.offline);
	const sum = (key: "up" | "down" | "traffic" | "day") =>
		list.reduce((s, m) => s + m[key], 0);
	const capacity = (m: Machine) => [1, m.ram, m.disk];
	return (
		<section className="overview">
			<Suspense
				fallback={<article className="panel access-map" aria-busy="true" />}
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
					资源使用率{" "}
					<small className="fleet-count">
						{online.length} 在线 · {list.length - online.length} 离线
					</small>
				</h3>
				{resources.map((label, i) => {
					const Icon = icons[i];
					const amount =
						online.reduce((s, m) => s + values(m)[i] * capacity(m)[i], 0) /
						Math.max(
							1,
							online.reduce((s, m) => s + capacity(m)[i], 0),
						);
					return (
						<div className="usage-line" key={label}>
							<div className={`tint ${colors[i]}`}>
								<Icon size={19} />
							</div>
							<span>{label}</span>
							<b>
								{online.length ? amount.toFixed(1) : "—"}
								<small>%</small>
							</b>
							<Wave sample={list[0]?.sample} value={amount} color={colors[i]} />
						</div>
					);
				})}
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
						<b>{speed(sum("up"))}</b>
					</div>
					<div>
						<small>
							<ArrowDown className="blue" />
							下行
						</small>
						<b>{speed(sum("down"))}</b>
					</div>
				</div>
				<Wave sample={list[0]?.sample} value={sum("down")} second={sum("up")} />
				<div className="totals">
					<span>
						今日 <b>{bytes(sum("day"))}</b>
					</span>
					<span>
						本月 <b>{bytes(sum("traffic"))}</b>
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
export function Status({ m }: { m: Machine }) {
	return (
		<span className={`state ${m.offline ? "offline" : ""}`}>
			<i />
			{m.offline ? "离线" : "在线"}
		</span>
	);
}
export function Card({
	m,
	fields,
	alert,
	open,
	network,
}: {
	m: Machine;
	fields: string[];
	alert: boolean;
	open?: () => void;
	network?: number[][];
}) {
	const show = (i: number) => fields.includes(displayFields[i]);
	const display = (val: string) => (m.offline ? "—" : val);
	const Container = open ? "button" : "article";
	return (
		<Container className="panel card" onClick={open}>
			<div className="row">
				<Flag m={m} />
				<strong>{m.name}</strong>
				{alert && <TriangleAlert size={16} className="orange" />}
				<Status m={m} />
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
				<div className="hardware">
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
									<div style={{ width: `${v}%` }} />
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
export function Servers({
	loading = false,
	list,
	active,
	fields,
	open,
	customize,
	add,
	alertCenter,
}: {
	loading?: boolean;
	alertCenter?: () => void;
	list: Machine[];
	active: number[];
	fields: string[];
	open: (m: Machine) => void;
	customize: () => void;
	add?: () => void;
}) {
	const [group, setGroup] = useState("全部");
	const [query, setQuery] = useState("");
	const groupCounts = new Map<string, number>();
	for (const m of list) {
		for (const name of new Set(m.groups))
			groupCounts.set(name, (groupCounts.get(name) ?? 0) + 1);
	}
	groupCounts.set("全部", list.length);
	const groups = [
		"全部",
		...Array.from(groupCounts.keys()).filter((g) => g !== "全部"),
	];
	const keyword = query.trim().toLowerCase();
	const result = list.filter(
		(m) =>
			(group === "全部" || m.groups.includes(group)) &&
			(!keyword || (m.name + m.os + m.chip).toLowerCase().includes(keyword)),
	);
	return (
		<>
			<div className="servers-head row">
				<h2>服务器</h2>
				<div className="search">
					<Search size={16} />
					<input
						aria-label="搜索服务器"
						placeholder="搜索服务器"
						value={query}
						onChange={(e) => setQuery(e.target.value)}
					/>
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
					<button className="primary" onClick={add}>
						<Plus />
						添加服务器
					</button>
				)}
			</div>
			<div className="groups">
				{groups.map((g) => (
					<button
						className={g === group ? "selected" : ""}
						key={g}
						onClick={() => setGroup(g)}
					>
						{g}
						<span>{groupCounts.get(g)}</span>
					</button>
				))}
			</div>
			{loading ? (
				<LoadingServers />
			) : (
				<ServerGrid
					filterKey={JSON.stringify([query, group])}
					list={result}
				>
					{(m) => (
						<Card
							m={m}
							key={m.id}
							fields={fields}
							alert={active.includes(m.id)}
							open={() => open(m)}
						/>
					)}
				</ServerGrid>
			)}
			{!loading && !result.length && <p className="empty">没有匹配的服务器</p>}
		</>
	);
}
