import {
	ArrowLeft,
	ChartSpline,
	LayoutGrid,
	List,
	Maximize,
	Minimize,
	MonitorCog,
	Moon,
	PanelRight,
	Pause,
	Play,
	RefreshCw,
	Search,
	Server,
	ShieldCheck,
	Sun,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { flip, Tabs, Toggle } from "../src/panel/controls";
import type { Machine } from "./data";
import { HistoryPlot, Performance, Strip } from "./task-charts";
import { devices, processes, sections } from "./task-data";
import {
	OtherTable,
	ProcessHistory,
	ProcessTable,
	Startup,
} from "./task-tables";
import "./tasks.css";
type Props = {
	m: Machine;
	list: Machine[];
	select: (m: Machine) => void;
	back: () => void;
	detail: () => void;
	dark: boolean;
	toggleTheme: () => void;
};
const now = () => Math.floor(Date.now() / 1000);
export function Tasks({
	m,
	list,
	select,
	back,
	detail,
	dark,
	toggleTheme,
}: Props) {
	const [tab, set] = useState(0);
	const [q, query] = useState("");
	const [seconds, speed] = useState(1);
	const [paused, pause] = useState(false);
	const [t, tick] = useState(now);
	const [device, pick] = useState(0);
	const [metric, choose] = useState(0);
	const [duration, range] = useState(300);
	const [offset, move] = useState(0);
	const [history, mode] = useState("系统历史");
	const [flat, flatten] = useState(false);
	const [strip, toggle] = useState(true);
	const [panel, inspect] = useState(() =>
		matchMedia("(min-width: 901px)").matches ? 2 : -1,
	);
	const [full, maximize] = useState(false);
	const [watched, watch] = useState<string[]>([]);
	const [startup, change] = useState<string[]>([]);
	const [stopped, stop] = useState<string[]>([]);
	const [focus, target] = useState(-1);
	const input = useRef<HTMLInputElement>(null);
	const search = [0, 2, 3, 4].includes(tab);
	const scope = { m, t };
	const key = (v: string | number) => `${m.id}-${v}`;
	const items = processes(m, t).filter((x) => !stopped.includes(key(x.id)));
	const observed = items.filter((x) => watched.includes(key(x.id)));
	const filtered = history === "系统历史" ? items : observed;
	const selected = items.find((x) => x.id === panel);
	const focused =
		filtered.find((x) => x.id === focus) ??
		(history === "进程观察" ? observed[0] : undefined);
	const observe = (id: number) => watch(flip(watched, key(id)));
	useEffect(() => {
		if (paused) return;
		const timer = setInterval(() => tick(now()), seconds * 1000);
		return () => clearInterval(timer);
	}, [paused, seconds]);
	useEffect(() => {
		function keys(e: KeyboardEvent) {
			if (e.key === "Escape") inspect(-1);
			if ((e.ctrlKey || e.metaKey) && e.key === "f" && input.current) {
				e.preventDefault();
				input.current.focus();
				input.current.select();
			}
		}
		function size() {
			maximize(!!document.fullscreenElement);
		}
		document.addEventListener("keydown", keys);
		document.addEventListener("fullscreenchange", size);
		return () => {
			document.removeEventListener("keydown", keys);
			document.removeEventListener("fullscreenchange", size);
		};
	}, []);
	function go(i: number) {
		set(i);
		query("");
	}
	function exit(fn: () => void) {
		if (document.fullscreenElement) void document.exitFullscreen();
		fn();
	}
	return (
		<main className="tm">
			<div className="tm-title">
				<div className="tm-line">
					<button
						aria-label="监控概览"
						title="返回首页"
						onClick={() => exit(back)}
					>
						<ArrowLeft />
					</button>
					<MonitorCog className="tm-logo" />
					<b>任务管理器</b>
					<select
						aria-label="选择机器"
						value={m.id}
						onChange={(e) => {
							select(list.find((x) => x.id === +e.target.value) ?? m);
							query("");
							target(-1);
							inspect(window.innerWidth > 900 ? 2 : -1);
						}}
					>
						{list.map((x) => (
							<option key={x.id} value={x.id}>
								{x.name}
							</option>
						))}
					</select>
				</div>
				{search && (
					<label className="tm-search">
						<Search />
						<input
							ref={input}
							aria-label="任务搜索"
							placeholder={
								tab === 3
									? "搜索名称、发布者或命令"
									: tab === 0
										? "搜索名称、PID、路径或服务"
										: "搜索名称或 PID"
							}
							value={q}
							onChange={(e) => query(e.target.value)}
						/>
						<kbd>Ctrl+F</kbd>
					</label>
				)}
				<div className="tm-line">
					<button
						title="服务器详情"
						aria-label="服务器详情"
						onClick={() => exit(detail)}
					>
						<Server />
					</button>
					<button aria-label="切换明暗" onClick={toggleTheme}>
						{dark ? <Sun /> : <Moon />}
					</button>
					<button
						aria-label="切换全屏"
						onClick={() =>
							full
								? document.exitFullscreen()
								: document.documentElement.requestFullscreen()
						}
					>
						{full ? <Minimize /> : <Maximize />}
					</button>
				</div>
			</div>
			<div className="tm-nav">
				<div>
					{sections.map((name, i) => (
						<button key={name} aria-pressed={tab === i} onClick={() => go(i)}>
							{name}
						</button>
					))}
				</div>
				<div className="tm-tools">
					{tab === 0 && (
						<>
							<button
								aria-label="进程分组"
								title="分组"
								aria-pressed={!flat}
								onClick={() => flatten(false)}
							>
								<LayoutGrid />
							</button>
							<button
								aria-label="平铺列表"
								title="平铺列表"
								aria-pressed={flat}
								onClick={() => flatten(true)}
							>
								<List />
							</button>
							<button
								aria-label="资源概览"
								title="资源概览"
								aria-pressed={strip}
								onClick={() => toggle(!strip)}
							>
								<ChartSpline />
							</button>
							<button
								aria-label="详情面板"
								title="详情面板"
								aria-pressed={!!selected}
								onClick={() => inspect(selected ? -1 : (items[0]?.id ?? -1))}
							>
								<PanelRight />
							</button>
						</>
					)}
					{tab === 5 && (
						<Tabs
							items={["系统历史", "进程观察"]}
							current={history}
							choose={(v) => {
								mode(v);
								target(-1);
								choose(0);
							}}
						/>
					)}
					<button
						title="立即刷新"
						aria-label="立即刷新"
						onClick={() => tick(now())}
					>
						<RefreshCw />
					</button>
				</div>
			</div>
			<div key={m.id} className="tm-body">
				{m.offline && tab < 7 ? (
					<div className="tm-box empty">服务器离线，切换机器查看任务。</div>
				) : (
					<>
						{tab === 0 && (
							<>
								{strip && (
									<Strip
										scope={scope}
										open={(i) => {
											pick(i);
											go(1);
										}}
									/>
								)}
								<ProcessTable
									items={items}
									t={t}
									query={q}
									flat={flat}
									selected={selected}
									select={inspect}
									watch={observed.map((x) => x.id)}
									observe={observe}
									stop={(id) => {
										stop([...stopped, key(id)]);
										inspect(-1);
									}}
								/>
							</>
						)}
						{tab === 1 && (
							<Performance scope={scope} index={device} select={pick} />
						)}
						{(tab === 2 || tab === 4) && (
							<OtherTable items={items} m={m} network={tab === 4} q={q} />
						)}
						{tab === 3 && (
							<Startup
								m={m}
								query={q}
								changed={startup
									.filter((x) => x.startsWith(key("")))
									.map((x) => x.slice(key("").length))}
								change={(name) => change(flip(startup, key(name)))}
							/>
						)}
						{tab === 5 && (
							<>
								<HistoryPlot
									duration={duration}
									range={range}
									offset={offset}
									move={move}
									scope={scope}
									metric={focused ? 0 : metric}
									choose={choose}
									focus={focused}
								/>
								<ProcessHistory
									m={m}
									duration={duration}
									items={filtered}
									t={t - offset}
									focus={focused}
									watch={history === "进程观察"}
									observe={observe}
									select={(id) => target(focus === id ? -1 : id)}
								/>
							</>
						)}
						{tab === 6 && (
							<div className="tm-box tm-scroll">
								<table>
									<thead>
										<tr>
											<th>组件</th>
											<th>型号</th>
											<th>当前状态</th>
										</tr>
									</thead>
									<tbody>
										{devices(m, t).map((d, i) => (
											<tr key={d.label}>
												<td>
													<button
														onClick={() => {
															pick(i);
															go(1);
														}}
													>
														{d.label}
													</button>
												</td>
												<td>{d.model}</td>
												<td>{d.summary}</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						)}
						{tab === 7 && (
							<div className="tm-box tm-options">
								<h2>任务管理器设置</h2>
								<Toggle
									label="进程分组"
									on={!flat}
									change={(v) => flatten(!v)}
								/>
								<Toggle label="显示资源概览" on={strip} change={toggle} />
								<Toggle label="深色外观" on={dark} change={toggleTheme} />
								<Toggle label="暂停刷新" on={paused} change={pause} />
							</div>
						)}
						{tab === 8 && (
							<div className="tm-box tm-options">
								<h2>Wushang · 任务管理器</h2>
								<p>
									交互原型 · {m.name} · {m.os}
								</p>
								<p>
									使用模拟数据，所有操作仅影响当前演示。退出任务管理器后，进程和启动项会恢复初始状态。
								</p>
							</div>
						)}
					</>
				)}
			</div>
			<div className="tm-status">
				<span>模拟数据</span>
				<small>
					线程 5,198　 句柄 152,202　 缓存 2.3 GB　 已运行 {m.days} 天
				</small>
				<div>
					<i style={{ color: paused ? "var(--mute)" : "var(--cpu)" }} />
					<select
						aria-label="刷新间隔"
						value={seconds}
						onChange={(e) => speed(+e.target.value)}
					>
						{[1, 2, 5, 10].map((x) => (
							<option key={x} value={x}>
								每 {x} 秒刷新
							</option>
						))}
					</select>
					<button
						aria-label={paused ? "继续刷新" : "暂停刷新"}
						onClick={() => pause(!paused)}
					>
						{paused ? <Play /> : <Pause />}
					</button>
				</div>
				<span>
					<ShieldCheck />
					管理员
				</span>
			</div>
		</main>
	);
}
