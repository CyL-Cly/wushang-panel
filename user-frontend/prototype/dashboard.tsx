import { geoEquirectangular, geoPath } from "d3-geo";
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
	Globe2,
	HardDrive,
	Maximize2,
	MemoryStick,
	Network,
	Plus,
	Radio,
	Search,
	SlidersHorizontal,
	TriangleAlert,
} from "lucide-react";
import { memo, useId, useMemo, useState } from "react";
import { geoJsonString } from "../src/lib/geo-json-string";
import { displayFields, locations, type Machine } from "./data";

export function Wave({
	seed = 1,
	color = "blue",
	second = false,
	small = false,
}: {
	seed?: number;
	color?: string;
	second?: boolean;
	small?: boolean;
}) {
	const uid = useId();
	function layer(s: number, tint: string, scale: number) {
		const id = uid + tint;
		const n = small ? 24 : 52;
		const pts = Array.from({ length: n + 1 }, (_, i) => {
			const a = i + s * 12;
			const y =
				55 -
				(22 +
					10 * Math.sin(a * 0.32) +
					5 * Math.sin(a * 0.78) +
					6 * Math.cos(a * 1.47) +
					7 * Math.cos(a * 2.37)) *
					scale;
			return [(i * 240) / n, y];
		});
		let line = `M${pts[0]}`;
		for (let i = 1; i < pts.length; i++) {
			const [x, y] = pts[i],
				prev = pts[i - 1],
				mid = (prev[0] + x) / 2;
			line += ` C${mid},${prev[1]} ${mid},${y} ${x},${y}`;
		}
		return (
			<g style={{ color: `var(--${tint})` }}>
				<defs>
					<linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
						<stop stopColor="currentColor" stopOpacity=".27" />
						<stop offset="1" stopColor="currentColor" stopOpacity=".01" />
					</linearGradient>
				</defs>
				<path d={`${line} L240,60 L0,60Z`} fill={`url(#${id})`} />
				<path
					d={line}
					fill="none"
					stroke="currentColor"
					vectorEffect="non-scaling-stroke"
					strokeWidth={small ? 1.55 : 2}
					strokeLinecap="round"
				/>
			</g>
		);
	}
	return (
		<svg
			className="wave"
			viewBox="0 0 240 60"
			preserveAspectRatio="none"
			aria-hidden="true"
		>
			{layer(seed, color, 1)}
			{second && layer(seed + 3, "purple", 0.57)}
		</svg>
	);
}

const projection = geoEquirectangular()
	.scale(450 / Math.PI / 2)
	.translate([225, 108]);
const Land = memo(function Land() {
	const dots = useMemo(() => {
		const canvas = document.createElement("canvas");
		canvas.width = 450;
		canvas.height = 183;
		const ctx = canvas.getContext("2d");
		if (!ctx) return "";
		geoPath(projection, ctx)(JSON.parse(geoJsonString));
		ctx.fill();
		const pixels = ctx.getImageData(0, 0, 450, 183).data;
		let d = "";
		for (let y = 3; y < 182; y += 3.5)
			for (let x = 0; x < 450; x += 3.5)
				if (pixels[(Math.floor(y) * 450 + Math.floor(x)) * 4 + 3] > 90)
					d += `M${x},${y}h.01`;
		return d;
	}, []);
	return (
		<path
			d={dots}
			stroke="var(--land)"
			strokeWidth="2.45"
			strokeLinecap="round"
		/>
	);
});

export function World({
	list,
	open,
}: {
	list: Machine[];
	open: (m: Machine) => void;
}) {
	const points = list.map((m) => {
		const l = locations[m.place];
		const [x, y] = projection([l.lon, l.lat]) ?? [0, 0];
		return { x, y, m };
	});
	return (
		<svg viewBox="0 0 450 183" className="world" aria-label="服务器分布地图">
			<Land />
			{points.slice(1, 7).map(({ x, y, m }) => (
				<path
					key={m.id}
					d={
						"M" +
						x +
						"," +
						y +
						" Q" +
						(x + points[0].x) / 2 +
						"," +
						(Math.min(y, points[0].y) - Math.abs(x - points[0].x) * 0.24) +
						" " +
						points[0].x +
						"," +
						points[0].y
					}
					fill="none"
					stroke="var(--blue)"
					strokeOpacity=".46"
					strokeDasharray="3 3"
					strokeWidth="1.2"
				/>
			))}
			{points.map(({ x, y, m }) => (
				<g
					key={m.id}
					className="pin"
					transform={`translate(${x} ${y})`}
					onClick={() => open(m)}
					style={{ color: m.offline ? "var(--orange)" : "var(--blue)" }}
				>
					<title>{m.name}</title>
					<circle r="10" fill="currentColor" opacity=".17" />
					<circle
						r="4.5"
						stroke="white"
						strokeWidth="1.5"
						fill="currentColor"
					/>
				</g>
			))}
		</svg>
	);
}
const resources = ["CPU", "内存", "磁盘"];
const colors = ["blue", "purple", "teal"];
const icons = [Cpu, MemoryStick, HardDrive];
const values = (m: Machine) => [m.cpu, m.mem, m.storage];
const speeds = (n: number) => n.toFixed(1);
export function Overview({
	list,
	open,
	expand,
}: {
	list: Machine[];
	open: (m: Machine) => void;
	expand: () => void;
}) {
	const online = list.filter((m) => !m.offline);
	const sum = (key: "up" | "down" | "traffic") =>
		list.reduce((s, m) => s + m[key], 0);
	const capacity = (m: Machine) => [m.cores, m.ram, m.disk];
	return (
		<section className="overview">
			<article className="panel map">
				<h3>
					<Globe2 />
					全球分布{" "}
					<button aria-label="展开地图" className="plain icon" onClick={expand}>
						<Maximize2 size={16} />
					</button>
				</h3>
				<World list={list} open={open} />
				<div className="map-caption">
					<span>
						<i />
						{online.length} 在线
					</span>
					<span>
						<i />
						{list.length - online.length} 离线
					</span>
				</div>
			</article>
			<article className="panel usage">
				<h3>
					<ChartNoAxesCombined />
					资源使用率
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
								{amount.toFixed(1)}
								<small>%</small>
							</b>
							<Wave seed={i + 3} color={colors[i]} small />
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
						<b>
							{speeds(sum("up"))} <em>MB/s</em>
						</b>
					</div>
					<div>
						<small>
							<ArrowDown className="blue" />
							下行
						</small>
						<b>
							{speeds(sum("down"))} <em>MB/s</em>
						</b>
					</div>
				</div>
				<Wave second seed={7} />
				<div className="totals">
					<span>
						今日 <b>{(sum("traffic") * 39.5).toFixed(1)} GB</b>
					</span>
					<span>
						本月 <b>{sum("traffic").toFixed(2)} TB</b>
					</span>
				</div>
			</article>
		</section>
	);
}
export function Flag({ m }: { m: Machine }) {
	const Icon = locations[m.place].flag;
	return <Icon className="flag" />;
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
}: {
	m: Machine;
	fields: string[];
	alert: boolean;
	open?: () => void;
}) {
	const show = (i: number) => fields.includes(displayFields[i]);
	const display = (val: string) => (m.offline ? "—" : val);
	const until = new Date(Date.now() + (m.id + 1) * 19 * 86400000);
	const date = until
		.toLocaleDateString("zh-CN", {
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
		})
		.split("/")
		.join("-");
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
					{[show(0) && m.os, show(1) && !m.offline && `已运行 ${m.days} 天`]
						.filter(Boolean)
						.join("  ·  ")}
				</div>
			)}
			{show(2) && (
				<div className="hardware">
					{m.chip} · {m.cores} 核 · {m.ram} GB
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
								{display(`${speeds(m.up)} MB/s`)}
							</span>
							<span>
								<ArrowDown className="blue" />
								{display(`${speeds(m.down)} MB/s`)}
							</span>
						</div>
					)}
					{show(7) && !m.offline && <Wave small second seed={m.id + 1} />}
				</div>
			)}
			<div className="bottom">
				{show(8) && (
					<div>
						<ChartSpline />
						负载 / 连接
						<b>{display(`${(m.cpu / 34).toFixed(2)} / ${m.cpu * 13}`)}</b>
					</div>
				)}
				{show(9) && (
					<div>
						<Radio />
						延迟 / 丢包<b>{display(`${m.latency} ms / 0%`)}</b>
					</div>
				)}
				{show(10) && (
					<div>
						<Network />
						累计流量<b>{m.traffic} TB</b>
					</div>
				)}
				{show(11) && (
					<div>
						<CalendarDays />¥{18 + m.id * 6}/月<b>{date} 到期</b>
					</div>
				)}
			</div>
		</Container>
	);
}
export function Servers({
	list,
	active,
	fields,
	open,
	customize,
	add,
	alertCenter,
}: {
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
	const groups = [
		"全部",
		...new Set(list.map((m) => locations[m.place].group)),
	];
	const byGroup = (g: string) =>
		list.filter((m) => g === "全部" || locations[m.place].group === g);
	const result = byGroup(group).filter((m) =>
		(m.name + m.os + m.chip).toLowerCase().includes(query.trim().toLowerCase()),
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
						<span>{byGroup(g).length}</span>
					</button>
				))}
			</div>
			<section className="cards">
				{result.map((m) => (
					<Card
						m={m}
						key={m.id}
						fields={fields}
						alert={active.includes(m.id)}
						open={() => open(m)}
					/>
				))}
			</section>
			{!result.length && <p className="empty">没有匹配的服务器</p>}
		</>
	);
}
