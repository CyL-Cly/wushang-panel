import {
	Activity,
	BellPlus,
	CheckCircle2,
	Eye,
	EyeOff,
	Globe,
	Layers,
	MonitorCog,
	Send,
	Settings2,
	Shield,
	Users,
} from "lucide-react";
import { useState } from "react";
import { flip, Tabs, Toggle } from "./controls";
import { Card, Flag, Status, Wave } from "./dashboard";
import { displayFields, locations, type Machine } from "./data";

export function Detail({
	m,
	tasks,
	alert,
}: {
	m: Machine;
	tasks?: () => void;
	alert?: () => void;
}) {
	const [time, set] = useState("1 小时");
	const [metric, pick] = useState("CPU");
	const times = ["1 小时", "24 小时", "7 天", "30 天"];
	const current = [
		`${m.cpu}%`,
		`${m.mem}%`,
		`${m.storage}%`,
		`${m.down} MB/s`,
		`${m.latency} ms`,
	][["CPU", "内存", "磁盘", "下行", "延迟"].indexOf(metric)];
	return (
		<>
			<div className="toolbar">
				<div className="row">
					<Flag m={m} />
					<b>{m.name}</b>
					<Status m={m} />
				</div>
				{tasks && (
					<div className="row">
						<button onClick={alert}>
							<BellPlus />
							新建告警
						</button>
						<button className="primary" onClick={tasks}>
							<MonitorCog />
							任务管理器
						</button>
					</div>
				)}
			</div>
			<div className="details">
				<article className="panel graph">
					<div className="row wrap">
						<h3>历史趋势</h3>
						<Tabs items={times} current={time} choose={set} />
					</div>
					<Tabs
						items={["CPU", "内存", "磁盘", "下行", "延迟"]}
						current={metric}
						choose={pick}
					/>
					<h1>{m.offline ? "—" : current}</h1>
					<Wave
						seed={
							times.indexOf(time) * 2 +
							metric.length +
							m.id +
							metric.charCodeAt(0)
						}
					/>
					<div className="row">
						<small>{time}前</small>
						<small>现在</small>
					</div>
				</article>
				<div className="snapshot">
					<Card m={m} fields={displayFields} alert={false} />
				</div>
			</div>
			<article className="panel item">
				<h3>设备信息</h3>
				<div className="specs">
					{["操作系统", "处理器", "核心数", "内存", "磁盘", "位置"].map(
						(v, i) => (
							<div key={v}>
								<small>{v}</small>
								{
									[
										m.os,
										m.chip,
										m.cores,
										`${m.ram} GB`,
										`${m.disk} GB`,
										locations[m.place].name,
									][i]
								}
							</div>
						),
					)}
				</div>
			</article>
		</>
	);
}
export function Tasks({
	m,
	list,
	select,
}: {
	m: Machine;
	list: Machine[];
	select: (m: Machine) => void;
}) {
	const [tab, set] = useState("进程");
	const [watch, change] = useState<string[]>([]);
	const programs = m.os.includes("Windows")
		? ["System", "explorer.exe", "svchost.exe", "wushang.exe"]
		: ["nginx", "postgres", "containerd", "wushang-agent", "sshd", "systemd"];
	return (
		<>
			<div className="toolbar">
				<select
					aria-label="选择机器"
					value={m.id}
					onChange={(e) =>
						select(list.find((x) => x.id === +e.target.value) ?? m)
					}
				>
					{list.map((x) => (
						<option key={x.id} value={x.id}>
							{x.name}
						</option>
					))}
				</select>
				<Tabs
					items={["进程", "性能", "服务", "启动项", "网络", "观察"]}
					current={tab}
					choose={set}
				/>
			</div>
			{m.offline ? (
				<div className="panel empty">服务器离线</div>
			) : tab === "性能" ? (
				<div className="cards">
					{["CPU", "内存", "磁盘"].map((v, i) => (
						<article className="panel graph" key={v}>
							<h3>
								{v} · {[m.cpu, m.mem, m.storage][i]}%
							</h3>
							<Wave color={["blue", "purple", "teal"][i]} seed={i + m.id} />
						</article>
					))}
				</div>
			) : (
				<div className="panel list">
					{programs.map((p, i) => {
						const key = m.id + p;
						const seen = watch.includes(key);
						if (tab === "观察" && !seen) return null;
						const process = tab === "进程" || tab === "观察";
						return (
							<div className="row wrap" key={p}>
								<Activity className="blue" />
								<div className="grow">
									<b>{p}</b>
									<small>PID {310 + i * 138 + m.id}</small>
								</div>
								{process ? (
									<>
										<span>CPU {(m.cpu / (i + 2)).toFixed(1)}%</span>
										<small>{((m.mem * 26) / (i + 1)).toFixed(1)} MB</small>
										<button onClick={() => change(flip(watch, key))}>
											{seen ? <EyeOff /> : <Eye />}
											{seen ? "取消观察" : "观察"}
										</button>
									</>
								) : tab === "网络" ? (
									<span>
										TCP · {8000 + i} · {i + 3} 个连接
									</span>
								) : (
									<span className="teal">
										{tab === "服务" ? "运行中" : "已启用"}
									</span>
								)}
							</div>
						);
					})}
					{tab === "观察" &&
						!programs.some((p) => watch.includes(m.id + p)) && (
							<p className="empty">在进程列表选择要观察的进程</p>
						)}
				</div>
			)}
		</>
	);
}

export function Services() {
	const [item, set] = useState(0);
	return (
		<div className="details">
			<article className="panel list">
				{["主站 HTTPS", "东京 TCP", "新加坡 ICMP"].map((name, i) => (
					<button
						className="row plain"
						key={name}
						onClick={() => set(i)}
						aria-pressed={item === i}
					>
						<CheckCircle2 className="teal" />
						<b className="grow">{name}</b>
						{[35, 52, 28][i]} ms
					</button>
				))}
			</article>
			<article className="panel graph">
				<h3>近 24 小时延迟 · {["HTTPS", "TCP", "ICMP"][item]}</h3>
				<h1>{[35, 52, 28][item]} ms</h1>
				<Wave seed={item + 7} />
			</article>
		</div>
	);
}
export function Management({ list }: { list: Machine[] }) {
	const [current, set] = useState(0);
	const [states, toggle] = useState<string[]>([]);
	const items = [
		{
			label: "设备与分组",
			icon: Layers,
			entries: list.map((m) => `${m.name} · ${locations[m.place].group}`),
		},
		{ label: "通知渠道", icon: Send, entries: ["Telegram", "邮件", "Webhook"] },
		{
			label: "动态域名解析",
			icon: Globe,
			entries: ["sg.example.com", "jp.example.com"],
		},
		{ label: "安全防护", icon: Shield, entries: ["登录保护", "访问限制"] },
		{ label: "在线用户", icon: Users, entries: ["admin · 本机"] },
		{
			label: "站点设置",
			icon: Settings2,
			entries: ["公开监控首页", "展示服务状态"],
		},
	];
	return (
		<div className="details">
			<article className="panel list">
				{items.map(({ label, icon: Icon }, i) => (
					<button
						key={label}
						className="plain row"
						aria-pressed={i === current}
						onClick={() => set(i)}
					>
						<Icon />
						{label}
					</button>
				))}
			</article>
			<article className="panel item">
				<h3>{items[current].label}</h3>
				<p>管理界面预览，开关仅在本页演示。</p>
				{items[current].entries.map((v) =>
					current === 4 ? (
						<b key={v}>{v}</b>
					) : (
						<Toggle
							key={v}
							label={v}
							hint={current === 0 ? "在公开首页显示" : undefined}
							on={!states.includes(v)}
							change={() => toggle(flip(states, v))}
						/>
					),
				)}
			</article>
		</div>
	);
}
