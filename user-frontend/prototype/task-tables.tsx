import {
	Activity,
	AppWindow,
	Box,
	ChevronDown,
	ChevronRight,
	Cloud,
	Cpu,
	Database,
	Eye,
	EyeOff,
	Folder,
	Globe,
	Layers,
	Server,
	Shield,
	Terminal,
	X,
} from "lucide-react";
import { useState } from "react";
import { flip, Modal } from "../src/panel/controls";
import type { Machine } from "./data";
import { Trace } from "./task-charts";
import {
	colors,
	number,
	type Program,
	processCPU,
	rate,
	startup,
	windows,
} from "./task-data";

const glyphs = [
	Globe,
	Database,
	Layers,
	Terminal,
	Box,
	Cpu,
	Folder,
	Activity,
	Server,
	Shield,
	Cloud,
	AppWindow,
];
function Glyph({ id }: { id: number }) {
	const Icon = glyphs[id % glyphs.length];
	return <Icon color={colors[id % 5]} size={16} />;
}
const fields = ["name", "pid", "cpu", "ram", "read", "write", "io"] as const;
const titles = ["名称", "PID", "CPU", "内存", "磁盘读取", "磁盘写入", "I/O"];
function matches(text: string, q: string) {
	return text.toLowerCase().includes(q.trim().toLowerCase());
}
function line(p: Program, t: number, k = 0) {
	return Array.from({ length: 45 }, (_, i) =>
		Math.max(
			1,
			(k ? 44 : 6 + p.cpu * 0.35) +
				Math.sin((t + i + p.id * 13) * 0.31) * 4 +
				Math.abs(Math.cos((t + i + p.id * 13) * 0.09)) ** 35 *
					(k ? 3 : 13 + (p.id % 5) * 6),
		),
	);
}
type TableProps = {
	items: Program[];
	query: string;
	t: number;
	selected: Program | undefined;
	select: (id: number) => void;
	flat: boolean;
	watch: number[];
	observe: (id: number) => void;
	stop: (id: number) => void;
};
export function ProcessTable({
	items,
	query,
	t,
	selected,
	select,
	flat,
	watch,
	observe,
	stop,
}: TableProps) {
	const [sort, by] = useState(2);
	const [asc, direction] = useState(false);
	const [expanded, expand] = useState<number[]>([]);
	const [confirm, ask] = useState(false);
	const [copied, copy] = useState(false);
	const p = selected;
	const list = items
		.filter((x) =>
			matches([x.name, x.file, x.pid, x.path, x.publisher].join(" "), query),
		)
		.sort((a, b) => {
			const k = fields[sort];
			return (
				(asc ? 1 : -1) *
				(k === "name"
					? a.name.localeCompare(b.name)
					: Number(a[k]) - Number(b[k]))
			);
		});
	const watched = p && watch.includes(p.id);
	const total = (key: "cpu" | "ram" | "read" | "write" | "io") =>
		items.reduce((s, x) => s + x[key], 0);
	const sums = [
		`${list.reduce((s, x) => s + x.count, 0)} 个进程`,
		"",
		`${number(total("cpu"))}%`,
		`${number(total("ram") / 1024)} GB`,
		rate(total("read")),
		rate(total("write")),
		rate(total("io")),
	];
	function row(x: Program, child?: number) {
		const grouped = x.count > 1 && child === undefined;
		const isOpen = expanded.includes(x.id);
		const share = child === undefined ? 1 : 1 / x.count;
		const pid = x.pid + (child ?? 0);
		return (
			<tr
				key={`${x.id}-${child}`}
				className={
					(p?.id === x.id ? "picked " : "") +
					(child === undefined ? "" : "subrow")
				}
				onClick={() => select(x.id)}
			>
				<td>
					<div className="tm-name">
						{grouped ? (
							<button
								aria-label={`展开 ${x.name}`}
								aria-expanded={isOpen}
								onClick={(e) => {
									e.stopPropagation();
									expand(flip(expanded, x.id));
								}}
							>
								{isOpen ? <ChevronDown /> : <ChevronRight />}
							</button>
						) : (
							<span />
						)}
						<Glyph id={x.id} />
						<button onClick={() => select(x.id)}>{x.name}</button>
						{grouped && <small>{x.count}</small>}
						<em>{x.file}</em>
					</div>
				</td>
				<td>{grouped ? "" : pid}</td>
				{[x.cpu, x.ram, x.read, x.write, x.io].map((v, i) => (
					<td
						key={i}
						className={v ? "" : "dim"}
						style={{
							background: `rgba(239,142,70,${Math.min(0.27, (v * share) / [43, 3300, 2900, 2900, 25000][i])})`,
						}}
					>
						{i === 0
							? `${number(v * share)}%`
							: i === 1
								? `${number(v * share)} MB`
								: rate(v * share)}
					</td>
				))}
			</tr>
		);
	}
	return (
		<div className="tm-box tm-process">
			<div className="tm-scroll">
				<table className="tm-data">
					<thead>
						<tr>
							{titles.map((title, i) => (
								<th key={title}>
									<button
										onClick={() => {
											by(i);
											direction(i === sort ? !asc : i < 2);
										}}
									>
										<b>{sums[i]}</b>
										{title}
										{sort === i ? (asc ? " ↑" : " ↓") : ""}
									</button>
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{list.flatMap((x) =>
							flat || expanded.includes(x.id)
								? [
										...(flat ? [] : [row(x)]),
										...Array.from({ length: x.count }, (_, i) => row(x, i)),
									]
								: [row(x)],
						)}
					</tbody>
				</table>
				{!list.length && <div className="empty">没有匹配的进程</div>}
			</div>
			{p && (
				<section className="tm-inspect">
					<div className="tm-line">
						<Glyph id={p.id} />
						<div className="grow">
							<h3>{p.name}</h3>
							<small>
								{p.file} · {p.count} 个进程
							</small>
							<small>{p.publisher}</small>
						</div>
						<button aria-label="关闭详情" onClick={() => select(-1)}>
							<X />
						</button>
					</div>
					<div className="tm-pair">
						{["CPU", "内存"].map((label, i) => (
							<div key={label}>
								<small>{label}</small>
								{i ? `${p.ram} MB` : `${p.cpu}%`}
								<Trace values={line(p, t, i)} max={100} shade={colors[i]} />
							</div>
						))}
					</div>
					<div className="tm-scrolldetail">
						<small>资源</small>
						<dl>
							{Object.entries({
								"内核 CPU": `${number(p.cpu * 0.32)}%`,
								"用户 CPU": `${number(p.cpu * 0.68)}%`,
								上下文切换: `${Math.floor(p.cpu * 1200)} 次/秒`,
								专用工作集: `${p.ram} MB`,
								工作集: `${number(p.ram * 1.42)} MB`,
								共享工作集: `${number(p.ram * 0.42)} MB`,
								提交大小: `${number(p.ram * 1.61)} MB`,
								线程: p.count * 12,
								句柄: p.count * 128,
								磁盘读取: rate(p.read),
								磁盘写入: rate(p.write),
								"I/O": rate(p.io),
								路径: p.path,
							}).map(([k, v]) => (
								<div key={k}>
									<dt>{k}</dt>
									<dd>{v}</dd>
								</div>
							))}
						</dl>
					</div>
					<div className="tm-actions">
						<button onClick={() => observe(p.id)}>
							{watched ? <EyeOff /> : <Eye />}
							{watched ? "取消观察" : "观察"}
						</button>
						<button
							onClick={async () => {
								try {
									await navigator.clipboard.writeText(p.path);
									copy(true);
									setTimeout(() => copy(false), 1200);
								} catch {
									window.prompt("复制路径", p.path);
								}
							}}
						>
							{copied ? "已复制" : "复制路径"}
						</button>
						<button className="tm-end" onClick={() => ask(true)}>
							{p.count > 1 ? "全部结束" : "结束进程"}
						</button>
					</div>
					{confirm && (
						<Modal title="结束模拟进程" close={() => ask(false)}>
							<div className="formbody">
								<p>
									从演示列表中移除 {p.name} 的 {p.count}{" "}
									个进程？此操作不会影响真实设备。
								</p>
								<button
									className="danger"
									onClick={() => {
										stop(p.id);
										ask(false);
									}}
								>
									确认结束
								</button>
							</div>
						</Modal>
					)}
				</section>
			)}
		</div>
	);
}
export function Startup({
	m,
	query,
	changed,
	change,
}: {
	m: Machine;
	query: string;
	changed: string[];
	change: (key: string) => void;
}) {
	const [sort, order] = useState(-1);
	const [ascending, setAsc] = useState(true);
	const all = startup(m).map((x) => ({
		...x,
		enabled: x.enabled !== changed.includes(x.name),
	}));
	const keys = ["name", "author", "enabled", "location", "command"] as const;
	const rows = all
		.filter((x) => matches(x.name + x.author + x.command, query))
		.sort((a, b) =>
			sort < 0
				? 0
				: String(a[keys[sort]]).localeCompare(String(b[keys[sort]])) *
					(ascending ? 1 : -1),
		);
	return (
		<div className="tm-box tm-start">
			<div className="tm-scroll">
				<table>
					<thead>
						<tr>
							{["名称", "发布者", "状态", "位置", "命令"].map((label, i) => (
								<th key={label}>
									<button
										onClick={() => {
											order(i);
											setAsc(i !== sort || !ascending);
										}}
									>
										{label}
										{sort === i ? (ascending ? " ↑" : " ↓") : ""}
									</button>
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{rows.map((x) => (
							<tr key={x.name} className={x.enabled ? "" : "dim"}>
								<td>
									<div className="tm-name">
										<AppWindow size={16} />
										{x.name}
										{x.missing && <em>文件不存在</em>}
									</div>
								</td>
								<td>{x.author}</td>
								<td>
									<button
										aria-label={x.name}
										disabled={x.missing}
										role="switch"
										aria-checked={x.enabled}
										onClick={() => change(x.name)}
									>
										<span />
										{x.enabled ? "已启用" : "已禁用"}
									</button>
								</td>
								<td>{x.location}</td>
								<td title={x.command}>{x.command}</td>
							</tr>
						))}
					</tbody>
				</table>
				{!rows.length && <div className="empty">无匹配启动项</div>}
			</div>
			<div className="tm-note">
				已启用 {all.filter((x) => x.enabled).length} / 共 {all.length} 项{" "}
				<span>模拟操作，仅在本次任务管理器会话中生效。</span>
			</div>
		</div>
	);
}
export function ProcessHistory({
	m,
	duration,
	items,
	t,
	watch,
	observe,
	focus,
	select,
}: {
	items: Program[];
	t: number;
	watch: boolean;
	m: Machine;
	duration: number;
	observe: (id: number) => void;
	focus?: Program;
	select: (id: number) => void;
}) {
	const [q, set] = useState("");
	const [average, averageMode] = useState(false);
	const history = items
		.filter((x) => matches(x.name + x.pid, q))
		.map((x) => {
			const samples = Array.from({ length: 45 }, (_, i) =>
				processCPU(m, x.id, t - duration * (1 - i / 44)),
			);
			return {
				...x,
				samples,
				cpu: average
					? samples.reduce((total, v) => total + v, 0) / samples.length
					: samples[44],
			};
		});
	return (
		<div className="tm-box tm-rank">
			<div className="tm-line">
				<b>{watch ? "进程观察" : "最新的进程"}</b>
				{["此刻", "区间"].map((v, i) => (
					<button
						key={v}
						aria-pressed={average === !!i}
						onClick={() => averageMode(!!i)}
					>
						{v}
					</button>
				))}
				<input
					aria-label="历史进程搜索"
					placeholder="搜索进程"
					value={q}
					onChange={(e) => set(e.target.value)}
				/>
			</div>
			<div className="tm-scroll">
				<table>
					<thead>
						<tr>
							{[
								"名称",
								"趋势 · CPU",
								"CPU ↓",
								"内存",
								"磁盘",
								"网络",
								"GPU",
								"电源使用情况",
							].map((v) => (
								<th key={v}>{v}</th>
							))}
						</tr>
					</thead>
					<tbody>
						{history.map((x) => (
							<tr
								key={x.id}
								onClick={() => select(x.id)}
								className={focus?.id === x.id ? "picked" : ""}
							>
								<td>
									<div className="tm-name">
										<Glyph id={x.id} />
										<button onClick={() => select(x.id)}>{x.name}</button>
										<em>PID {x.pid}</em>
									</div>
								</td>
								<td>
									<Trace
										values={x.samples}
										max={Math.max(1, ...x.samples) * 1.4}
										shade={colors[0]}
									/>
								</td>
								<td>{number(x.cpu)}%</td>
								<td>{x.ram} MB</td>
								<td>{rate(x.read + x.write)}</td>
								<td>{rate(x.write / 3)}</td>
								<td>{number(x.cpu * 0.43)}%</td>
								<td>
									{watch ? (
										<button
											onClick={(e) => {
												e.stopPropagation();
												observe(x.id);
											}}
										>
											取消观察
										</button>
									) : x.cpu > 5 ? (
										"中"
									) : (
										"低"
									)}
								</td>
							</tr>
						))}
					</tbody>
				</table>
				{!history.length && (
					<div className="empty">
						{q ? "没有匹配的进程" : "在进程详情中选择「观察」后查看趋势"}
					</div>
				)}
			</div>
		</div>
	);
}
export function OtherTable({
	items,
	m,
	network,
	q,
}: {
	items: Program[];
	m: Machine;
	network: boolean;
	q: string;
}) {
	return (
		<div className="tm-box tm-scroll">
			<table>
				<thead>
					<tr>
						{(network
							? ["进程", "PID", "协议", "本地地址", "远程地址", "状态"]
							: ["服务名称", "PID", "状态", "启动方式", "管理器"]
						).map((v) => (
							<th key={v}>{v}</th>
						))}
					</tr>
				</thead>
				<tbody>
					{items
						.filter((x) => matches(x.name + x.pid, q))
						.map((x, i) => (
							<tr key={x.id}>
								<td>{x.name}</td>
								<td>{x.pid}</td>
								{network ? (
									<>
										<td>TCP</td>
										<td>192.0.2.1:{3100 + i}</td>
										<td>192.0.2.{i + 10}:443</td>
										<td>已建立</td>
									</>
								) : (
									<>
										<td>运行中</td>
										<td>{i % 3 ? "自动" : "手动"}</td>
										<td>{windows(m) ? "Windows" : "systemd"}</td>
									</>
								)}
							</tr>
						))}
				</tbody>
			</table>
		</div>
	);
}
