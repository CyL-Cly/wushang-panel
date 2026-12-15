import {
	Activity,
	ArrowLeft,
	Bell,
	Check,
	ImagePlus,
	LayoutGrid,
	LogOut,
	Menu,
	MonitorCog,
	Moon,
	Palette,
	PanelLeft,
	Settings2,
	ShieldCheck,
	Sun,
	UserRound,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Alerts, alertTabs, Editor } from "./alerts";
import { CheckMark, flip, Modal, Tabs, Toggle } from "../src/panel/controls";
import { Flag, Overview, Servers } from "./dashboard";
import {
	displayFields,
	freshRule,
	type Incident,
	incident,
	incidents,
	machines as initialMachines,
	rules as initialRules,
	locations,
	type Machine,
	type Rule,
} from "./data";
import { Detail, Management, Services } from "./pages";
import "../src/panel/style.css";
import { Tasks } from "./tasks";

const pages = [
	"监控概览",
	"服务监控",
	"告警中心",
	"任务管理器",
	"系统管理",
	"服务器详情",
];
const icons = [LayoutGrid, Activity, Bell, MonitorCog, Settings2];
const themes = ["浅色", "深色", "跟随系统"];
const backgrounds = ["默认", "动态背景", "图片"];
function Logo() {
	return (
		<svg width="38" height="38" viewBox="0 0 40 40" aria-label="Wushang">
			<defs>
				<linearGradient id="brand" x1="0" y1="0" x2=".8" y2="1">
					<stop stopColor="#52b4ff" />
					<stop offset="1" stopColor="#1455ef" />
				</linearGradient>
			</defs>
			<rect width="40" height="40" rx="12" fill="url(#brand)" />
			<path
				d="M7.4 13 13 27 20 13 26.8 27 32.6 13"
				fill="none"
				stroke="white"
				strokeWidth="4.1"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}
function usePref<T>(key: string, initial: T) {
	const [value, update] = useState<T>(() => {
		try {
			return (
				JSON.parse(localStorage.getItem(`ws-demo-${key}`) ?? "null") ?? initial
			);
		} catch {
			return initial;
		}
	});
	useEffect(() => {
		try {
			localStorage.setItem(
				`ws-demo-${key}`,
				JSON.stringify(
					key === "bg" && value === backgrounds[2] ? backgrounds[0] : value,
				),
			);
		} catch {
			/* private browsing */
		}
	}, [value, key]);
	return [value, update] as const;
}
function App() {
	const [page, setPage] = useState(0);
	const [admin, login] = useState(false);
	const [theme, setTheme] = usePref("theme", themes[2]);
	const [bg, setBg] = usePref("bg", backgrounds[0]);
	const [image, picture] = useState("");
	const [fields, setFields] = usePref("fields", displayFields);
	const [modal, setModal] = useState("");
	function show(name: string) {
		say("");
		setModal(name);
	}
	const [tab, choose] = useState(alertTabs[0]);
	const [machines, setMachines] = usePref("machines", initialMachines);
	const [selected, select] = useState(machines[0]);
	const [rules, setRules] = usePref("rules", initialRules);
	const [events, setEvents] = usePref("incidents", incidents);
	const [rule, focus] = useState(initialRules[0]);
	const [ids, pick] = useState<number[]>([]);
	const [time, tick] = useState(Date.now);
	const [notice, say] = useState("");
	const [expanded, expand] = useState(false);
	const toastTimer = useRef<number>(0);
	const [systemDark, dark] = useState(
		matchMedia("(prefers-color-scheme:dark)").matches,
	);
	const isDark = theme === themes[1] || (theme === themes[2] && systemDark);
	const active = events.filter((e) => !e.end);
	const frame = Math.floor(time / 3000);
	const live = machines.map((m) => {
		if (m.offline) return m;
		const variation = Math.sin(frame * 0.69 + m.id * 1.3);
		return {
			...m,
			up: m.up * (1 + variation * 0.13),
			down: m.down * (1 - variation * 0.14),
			cpu: m.cpu + Math.round(variation * 3),
		};
	});
	useEffect(() => {
		const timer = setInterval(() => tick(Date.now()), 1000);
		const media = matchMedia("(prefers-color-scheme:dark)");
		function update() {
			dark(media.matches);
		}
		media.addEventListener("change", update);
		const back = () => {
			const m = machines.find((x) => location.hash === `#server-${x.id}`);
			if (m) {
				select(m);
				setPage(5);
			} else setPage(0);
			window.scrollTo(0, 0);
		};
		if (location.hash) back();
		window.addEventListener("hashchange", back);
		return () => {
			clearInterval(timer);
			media.removeEventListener("change", update);
			window.removeEventListener("hashchange", back);
		};
	}, [machines]);
	useEffect(
		() => () => {
			if (image) URL.revokeObjectURL(image);
		},
		[image],
	);
	const close = () => show("");
	function toast(text: string) {
		say(text);
		clearTimeout(toastTimer.current);
		toastTimer.current = window.setTimeout(() => say(""), 2600);
	}
	function go(i: number) {
		if (i >= 2 && i <= 4 && !admin) {
			show("登录");
			return;
		}
		close();
		expand(false);
		setPage(i);
		window.scrollTo(0, 0);
		if (i !== 5 && location.hash)
			history.replaceState(null, "", location.pathname + location.search);
	}
	function open(m: Machine) {
		select(m);
		go(5);
		location.hash = `server-${m.id}`;
	}
	function edit(r?: Rule) {
		focus(r ?? freshRule());
		show(r && rules.some((x) => x.id === r.id) ? "编辑规则" : "新建规则");
	}
	function save(r: Rule) {
		setRules(
			rules.some((x) => x.id === r.id)
				? rules.map((x) => (x.id === r.id ? r : x))
				: [r, ...rules],
		);
	}
	function simulate(r: Rule) {
		const available = r.ids.filter(
			(id) => !active.some((e) => e.rid === r.id && e.mid === id),
		);
		if (!available.length) {
			toast("这些机器已在告警中，不重复发送");
			return;
		}
		focus(r);
		pick(available);
		show("模拟触发");
	}
	function fire() {
		const now = Date.now();
		setEvents([...ids.map((id) => incident(rule, id, now)), ...events]);
		if (rule.once) save({ ...rule, enabled: false });
		close();
		choose(alertTabs[0]);
		toast(
			ids.length +
				" 台机器分别发送通知" +
				(rule.once ? "，整条规则已停用" : ""),
		);
	}
	function update(e: Incident) {
		setEvents(
			events.map((item) =>
				item.rid === e.rid && item.mid === e.mid && item.start === e.start
					? e
					: item,
			),
		);
		if (e.end)
			toast(
				e.mute > e.end
					? "已恢复，静默期间未发送通知"
					: e.recovery
						? "已恢复，模拟发送恢复通知"
						: "已恢复",
			);
		else
			toast(
				e.mute > time
					? "静默期间将跳过恢复通知"
					: e.ack
						? "告警已确认"
						: "静默已取消",
			);
	}
	function add(form: HTMLFormElement) {
		const data = new FormData(form);
		const id = machines.length;
		const place = Number(data.get("place"));
		const name = String(data.get("name")).trim();
		if (!name || machines.some((m) => m.name === name)) {
			toast("请填写不重复的机器名称");
			return;
		}
		setMachines([
			...machines,
			{
				...initialMachines[place],
				place,
				id,
				name,
				offline: false,
				days: 1,
				up: 1.4,
				down: 2.7,
				cpu: 14,
				mem: 31,
				storage: 8,
				traffic: 0.01,
				latency: 48,
			},
		]);
		setRules(rules.map((r) => (r.future ? { ...r, ids: [...r.ids, id] } : r)));
		close();
		toast(
			"已添加模拟服务器，同步更新 " +
				rules.filter((r) => r.future).length +
				" 条规则",
		);
	}
	const nav = pages.slice(0, admin ? 5 : 2).map((label, i) => {
		const Icon = icons[i];
		return (
			<button
				key={label}
				aria-label={label}
				className={`navbtn ${i === (page === 5 ? 0 : page) ? "current" : ""}`}
				onClick={() => go(i)}
			>
				<Icon />
				<span>{label}</span>
			</button>
		);
	});
	const account = () => (admin ? show("管理员") : show("登录"));
	const appearance = () => show("外观设置");
	return (
		<div
			data-dark={isDark}
			className={
				"app " +
				(bg === backgrounds[1]
					? "animated"
					: bg === backgrounds[2] && image
						? "photo"
						: "")
			}
		>
			<div
				className="wall"
				style={{
					backgroundImage:
						bg === backgrounds[2] && image ? `url(${image})` : undefined,
				}}
			/>
			{admin && page === 3 ? (
				<Tasks
					m={selected}
					list={machines}
					select={select}
					back={() => go(0)}
					detail={() => open(selected)}
					dark={isDark}
					toggleTheme={() => setTheme(isDark ? themes[0] : themes[1])}
				/>
			) : (
				<>
					<aside className={expanded ? "expanded" : ""}>
						<button className="brand" onClick={() => go(0)}>
							<Logo />
							<strong>Wushang</strong>
						</button>
						<nav>{nav}</nav>
						<div className="spacer" />
						<button
							className="navbtn"
							onClick={appearance}
							aria-label="外观设置"
						>
							<Palette />
							<span>外观设置</span>
						</button>
						<button
							className="navbtn"
							onClick={() => expand(!expanded)}
							aria-label="固定侧栏"
						>
							<PanelLeft />
							<span>{expanded ? "收起侧栏" : "固定侧栏"}</span>
						</button>
					</aside>
					{expanded && <div className="veil" onClick={() => expand(false)} />}
					<main>
						<header className="top row">
							{page === 5 && (
								<button
									className="icon"
									aria-label="返回首页"
									onClick={() => go(0)}
								>
									<ArrowLeft />
								</button>
							)}
							<h1>{pages[page]}</h1>
							<div className="live">
								<i />
								模拟数据
								<span>
									{new Date(time).toLocaleTimeString("zh-CN", {
										hour12: false,
									})}
								</span>
							</div>
							<div className="spacer" />
							<button
								className="icon bell"
								aria-label={`当前告警 ${active.length}`}
								title={`当前告警 ${active.length}`}
								onClick={() => {
									choose(alertTabs[0]);
									admin ? go(2) : show("当前告警");
								}}
							>
								<Bell />
								{active.length > 0 && <sup>{active.length}</sup>}
							</button>
							<button
								className="icon"
								onClick={appearance}
								aria-label="主题与背景"
							>
								{isDark ? <Moon /> : <Sun />}
							</button>
							<button
								className={admin ? "account" : "primary account"}
								onClick={account}
							>
								<UserRound />
								{admin ? "admin" : "登录"}
							</button>
						</header>
						<div className="page" key={page}>
							{page === 0 && (
								<>
									<Overview list={live} />
									<Servers
										list={live}
										alertCenter={
											admin
												? () => {
														choose(alertTabs[0]);
														go(2);
													}
												: undefined
										}
										active={active.map((e) => e.mid)}
										fields={fields}
										open={open}
										customize={() => show("卡片显示设置")}
										add={admin ? () => show("添加服务器") : undefined}
									/>
								</>
							)}
							{page === 1 && <Services />}
							{admin && page === 2 && (
								<Alerts
									machines={machines}
									rules={rules}
									events={events}
									now={time}
									tab={tab}
									choose={choose}
									edit={edit}
									updateRule={save}
									simulate={simulate}
									change={update}
									remove={(r) => {
										focus(r);
										show("删除规则");
									}}
								/>
							)}

							{admin && page === 4 && <Management list={machines} />}
							{page === 5 && (
								<Detail
									m={live.find((m) => m.id === selected.id) ?? selected}
									tasks={admin ? () => go(3) : undefined}
									alert={
										admin ? () => edit(freshRule([selected.id])) : undefined
									}
								/>
							)}
						</div>
					</main>
					<div className="mobilebar">
						{nav.slice(0, 4)}
						<button className="navbtn" onClick={() => show("更多")}>
							<Menu />
							<span>更多</span>
						</button>
					</div>
				</>
			)}
			{modal && (
				<Modal
					key={modal}
					title={modal}
					close={close}
					wide={["新建规则", "编辑规则"].includes(modal)}
				>
					{modal === "登录" && (
						<div className="formbody center">
							<div className="tint blue">
								<ShieldCheck />
							</div>
							<h2>Wushang</h2>
							<p>
								使用演示管理员体验同一首页的管理功能。
								<br />
								所有操作仅影响本地模拟数据。
							</p>
							<button
								className="primary"
								onClick={() => {
									login(true);
									close();
									toast("已登录，管理功能已展开");
								}}
							>
								以管理员身份体验
							</button>
						</div>
					)}
					{modal === "管理员" && (
						<div className="formbody">
							<b>admin · 演示管理员</b>
							<button onClick={() => show("重置演示")}>重置演示数据</button>
							<button
								onClick={() => {
									login(false);
									go(0);
								}}
							>
								<LogOut />
								退出登录
							</button>
						</div>
					)}
					{modal === "重置演示" && (
						<div className="formbody">
							<p>清除本地演示机器、告警和规则的变更？</p>
							<button
								className="danger"
								onClick={() => {
									setRules(initialRules);
									setEvents(incidents);
									setMachines(initialMachines);
									select(initialMachines[0]);
									go(0);
									toast("已重置");
								}}
							>
								确认重置
							</button>
						</div>
					)}
					{modal === "更多" && (
						<div className="formbody">
							{admin && (
								<button onClick={() => go(4)}>
									<Settings2 />
									系统管理
								</button>
							)}
							<button onClick={appearance}>
								<Palette />
								外观设置
							</button>
							<button onClick={account}>
								<UserRound />
								{admin ? "管理员" : "登录"}
							</button>
						</div>
					)}
					{modal === "当前告警" && (
						<div className="formbody">
							<b>
								{active.length} 个异常 ·{" "}
								{new Set(active.map((e) => e.mid)).size} 台服务器
							</b>
							<small>登录后可查看详情和处理告警。</small>
							<button className="primary" onClick={account}>
								登录
							</button>
						</div>
					)}
					{modal === "外观设置" && (
						<div className="formbody">
							<b>主题</b>
							<Tabs items={themes} current={theme} choose={setTheme} />
							<b>背景</b>
							<Tabs items={backgrounds} current={bg} choose={setBg} />
							{bg === backgrounds[2] && (
								<label className="file">
									<ImagePlus />
									选择本地图片
									<input
										type="file"
										accept="image/*"
										onChange={(e) => {
											const file = e.target.files?.[0];
											if (file) picture(URL.createObjectURL(file));
										}}
									/>
									<small>仅本次浏览使用，不上传图片。</small>
								</label>
							)}
							<button className="primary" onClick={close}>
								完成
							</button>
						</div>
					)}
					{modal === "卡片显示设置" && (
						<>
							<div className="formbody">
								<div>
									{displayFields.map((f) => (
										<Toggle
											key={f}
											label={f}
											on={fields.includes(f)}
											change={() => setFields(flip(fields, f))}
										/>
									))}
								</div>
							</div>
							<footer>
								<button onClick={() => setFields(displayFields)}>
									恢复默认
								</button>
								<button className="primary" onClick={close}>
									完成
								</button>
							</footer>
						</>
					)}
					{modal === "添加服务器" && (
						<form
							onSubmit={(e) => {
								e.preventDefault();
								add(e.currentTarget);
							}}
						>
							<div className="formbody">
								<label>
									机器名称
									<input
										name="name"
										maxLength={30}
										placeholder="输入机器名称"
										required
									/>
								</label>
								<label>
									位置
									<select name="place">
										{locations.map((l, i) => (
											<option key={l.name} value={i}>
												{l.name}
											</option>
										))}
									</select>
								</label>
								<small>模拟添加设备，用于验证自动纳入告警规则。</small>
								<button className="primary">添加</button>
							</div>
						</form>
					)}
					{(modal === "新建规则" || modal === "编辑规则") && (
						<Editor
							initial={rule}
							machines={machines}
							close={close}
							save={(r) => {
								save(r);
								go(2);
								choose(alertTabs[1]);
								toast("已保存规则");
							}}
						/>
					)}
					{modal === "删除规则" && (
						<div className="formbody">
							<p>删除「{rule.name}」？历史记录将保留。</p>
							<button
								className="danger"
								onClick={() => {
									setRules(rules.filter((r) => r.id !== rule.id));
									close();
								}}
							>
								确认删除
							</button>
						</div>
					)}
					{modal === "模拟触发" && (
						<div className="formbody">
							<b>{rule.name}</b>
							<small>
								选择同一时刻满足条件的机器。正在告警的机器不会重复发送。
								{rule.once ? "本次触发后整条规则将停用。" : ""}
							</small>
							<div className="choices">
								{machines
									.filter(
										(m) =>
											rule.ids.includes(m.id) &&
											!active.some((e) => e.rid === rule.id && e.mid === m.id),
									)
									.map((m) => (
										<button key={m.id} onClick={() => pick(flip(ids, m.id))}>
											<Flag m={m} />
											{m.name}
											<CheckMark on={ids.includes(m.id)} />
										</button>
									))}
							</div>
							<button className="primary" disabled={!ids.length} onClick={fire}>
								触发 {ids.length} 台
							</button>
						</div>
					)}
					{notice && <div className="dialognote">{notice}</div>}
				</Modal>
			)}
			{notice && !modal && (
				<div role="status" className="toast">
					<Check />
					{notice}
				</div>
			)}
		</div>
	);
}
const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
