import {
	BellRing,
	CheckCheck,
	CheckCircle2,
	Clock3,
	Mail,
	Play,
	Plus,
	Search,
	Send,
	SquarePen,
	Trash2,
} from "lucide-react";
import { useState } from "react";
import { CheckMark, flip, Tabs, Toggle } from "../src/panel/controls";
import { Flag } from "./dashboard";
import {
	elapsed,
	freshCondition,
	type Incident,
	type Machine,
	metrics,
	type Rule,
	stamp,
	summary,
} from "./data";

export function Editor({
	initial,
	machines,
	save,
	close,
}: {
	initial: Rule;
	machines: Machine[];
	save: (r: Rule) => void;
	close: () => void;
}) {
	const [r, set] = useState(initial);
	const [q, search] = useState("");
	const [error, setError] = useState("");
	const patch = (p: Partial<Rule>) => {
		set({ ...r, ...p });
		setError("");
	};
	function submit() {
		if (!r.name.trim()) return setError("请填写规则名称");
		if (!r.ids.length && !r.future) return setError("请选择至少一台服务器");
		if (!r.channels.length) return setError("请选择通知渠道");
		if (
			r.conditions.some((c) => c.metric === "进程异常退出" && !c.process.trim())
		)
			return setError("请填写进程名称");
		save({ ...r, name: r.name.trim() });
	}
	return (
		<form
			onSubmit={(e) => {
				e.preventDefault();
				submit();
			}}
		>
			<div className="formbody">
				<label>
					规则名称
					<input
						required
						placeholder="例如，生产节点资源过载"
						maxLength={48}
						value={r.name}
						onChange={(e) => patch({ name: e.target.value })}
					/>
				</label>
				<div>
					<div className="row">
						<b>监控对象</b>
						<small className="blue">已选 {r.ids.length} 台</small>
						<button
							type="button"
							className="link"
							onClick={() =>
								patch({
									ids:
										r.ids.length === machines.length
											? []
											: machines.map((m) => m.id),
								})
							}
						>
							{r.ids.length === machines.length ? "清空" : "全选"}
						</button>
					</div>
					<div className="search">
						<Search size={16} />
						<input
							placeholder="搜索机器名称"
							value={q}
							onChange={(e) => search(e.target.value)}
						/>
					</div>
					<div className="choices">
						{machines
							.filter((m) =>
								m.name.toLowerCase().includes(q.trim().toLowerCase()),
							)
							.map((m) => (
								<button
									key={m.id}
									type="button"
									aria-pressed={r.ids.includes(m.id)}
									onClick={() => patch({ ids: flip(r.ids, m.id) })}
								>
									<Flag m={m} />
									{m.name}
									<CheckMark on={r.ids.includes(m.id)} />
								</button>
							))}
						{!machines.some((m) =>
							m.name.toLowerCase().includes(q.trim().toLowerCase()),
						) && <small>未找到机器</small>}
					</div>
					<Toggle
						label="自动包含未来新增的机器"
						on={r.future}
						change={(future) => patch({ future })}
					/>
				</div>
				<div className="block">
					<div className="row wrap">
						<b>触发条件</b>
						<Tabs
							items={["满足任一", "满足全部"]}
							current={r.all ? "满足全部" : "满足任一"}
							choose={(item) => patch({ all: item === "满足全部" })}
						/>
					</div>
					{r.conditions.map((c, i) => {
						const update = (p: Partial<typeof c>) =>
							patch({
								conditions: r.conditions.map((item, j) =>
									i === j ? { ...item, ...p } : item,
								),
							});
						const unit = metrics[c.metric];
						return (
							<div key={i} className="condition">
								<select
									aria-label="指标"
									value={c.metric}
									onChange={(e) =>
										update({
											...freshCondition(),
											metric: e.target.value,
											threshold: "",
										})
									}
								>
									{Object.keys(metrics).map((m) => (
										<option key={m}>{m}</option>
									))}
								</select>
								{unit !== "事件" ? (
									<>
										<select
											aria-label="比较"
											value={c.operator}
											onChange={(e) => update({ operator: e.target.value })}
										>
											<option>大于</option>
											<option>小于</option>
										</select>
										<div className="number">
											<input
												aria-label="阈值"
												required
												type="number"
												min={unit === "°C" ? undefined : 0}
												max={unit === "%" ? 100 : undefined}
												step="any"
												value={c.threshold}
												onChange={(e) => update({ threshold: e.target.value })}
											/>
											<small>{unit}</small>
										</div>
									</>
								) : c.metric === "进程异常退出" ? (
									<input
										className="process"
										required
										placeholder="进程名，例如 nginx"
										value={c.process}
										onChange={(e) => update({ process: e.target.value })}
									/>
								) : (
									<span className="process muted">状态变更时</span>
								)}
								<button
									type="button"
									className="icon plain"
									aria-label="删除条件"
									disabled={r.conditions.length === 1}
									onClick={() =>
										patch({
											conditions: r.conditions.filter((_, j) => j !== i),
										})
									}
								>
									<Trash2 size={16} />
								</button>
							</div>
						);
					})}
					<button
						type="button"
						className="link"
						onClick={() =>
							patch({ conditions: [...r.conditions, freshCondition()] })
						}
					>
						<Plus size={15} />
						添加条件
					</button>
					<div className="row wrap">
						<b>触发时机</b>
						<Tabs
							items={["立即", "持续时间"]}
							current={r.timed ? "持续时间" : "立即"}
							choose={(item) => patch({ timed: item === "持续时间" })}
						/>
					</div>
					{r.timed && (
						<div className="row">
							<input
								type="number"
								aria-label="持续时长"
								min="1"
								required
								value={r.duration}
								onChange={(e) => patch({ duration: e.target.value })}
							/>
							<select
								aria-label="时间单位"
								value={r.unit}
								onChange={(e) => patch({ unit: e.target.value })}
							>
								<option>秒</option>
								<option>分钟</option>
								<option>小时</option>
							</select>
						</div>
					)}
				</div>
				<div>
					<b>通知渠道</b>
					<div className="choices">
						{["Telegram", "邮件", "Webhook"].map((ch) => (
							<button
								type="button"
								key={ch}
								onClick={() => patch({ channels: flip(r.channels, ch) })}
								aria-pressed={r.channels.includes(ch)}
							>
								{ch}
								<CheckMark on={r.channels.includes(ch)} />
							</button>
						))}
					</div>
					<small>每台机器单独通知，同一异常不重复发送。</small>
				</div>
				<div>
					<Toggle
						label="首次告警后停用整条规则"
						hint="再次监控需要手动启用"
						on={r.once}
						change={(once) => patch({ once })}
					/>
					<Toggle
						label="恢复正常立即通知"
						hint={
							r.once
								? "规则停用后，已触发的机器仍发送一次恢复通知。"
								: undefined
						}
						on={r.recovery}
						change={(recovery) => patch({ recovery })}
					/>
					<Toggle
						label="启用规则"
						on={r.enabled}
						change={(enabled) => patch({ enabled })}
					/>
				</div>
			</div>
			<footer>
				{error && <span role="alert">{error}</span>}
				<button type="button" onClick={close}>
					取消
				</button>
				<button className="primary" type="submit">
					保存规则
				</button>
			</footer>
		</form>
	);
}

export const alertTabs = ["当前异常", "告警规则", "历史告警", "通知记录"];
export function Alerts({
	machines,
	rules,
	events,
	now,
	tab,
	choose,
	edit,
	updateRule,
	simulate,
	change,
	remove,
}: {
	machines: Machine[];
	rules: Rule[];
	events: Incident[];
	now: number;
	tab: string;
	choose: (tab: string) => void;
	edit: (r?: Rule) => void;
	updateRule: (r: Rule) => void;
	simulate: (r: Rule) => void;
	change: (e: Incident) => void;
	remove: (r: Rule) => void;
}) {
	const machine = (id: number) =>
		machines.find((m) => m.id === id) ?? machines[0];
	const isHistory = tab === alertTabs[2];
	const items = events.filter((e) => !!e.end === isHistory);
	const notices = events
		.flatMap((e) =>
			e.channels.flatMap((ch) =>
				[
					e.start,
					...(e.end && e.recovery && e.mute <= e.end ? [e.end] : []),
				].map((time) => ({ e, time, ch })),
			),
		)
		.sort((a, b) => b.time - a.time);
	return (
		<>
			<div className="toolbar">
				<Tabs items={alertTabs} current={tab} choose={choose} />
				<button className="primary" onClick={() => edit()}>
					<Plus />
					新建规则
				</button>
			</div>
			<div className="stack">
				{tab === alertTabs[1] ? (
					rules.map((r) => (
						<article className="panel item" key={r.id}>
							<div className="row">
								<div className="tint blue">
									<BellRing />
								</div>
								<div className="grow">
									<h3>{r.name}</h3>
									<small>
										{r.ids.length} 台机器 {r.future ? "· 包含新增机器 " : ""} ·{" "}
										{r.channels.join("、")}
									</small>
								</div>
								<button
									className="switch"
									role="switch"
									aria-label={`启用${r.name}`}
									aria-checked={r.enabled}
									onClick={() => updateRule({ ...r, enabled: !r.enabled })}
								/>
							</div>
							<p>{summary(r)}</p>
							<div className="row wrap">
								<small className="grow">
									{!r.enabled ? "已停用 · " : ""}
									{r.once ? "首次告警后停用" : "每次异常通知一次"}
									{r.recovery ? " · 恢复通知" : ""}
								</small>
								<button
									disabled={!r.enabled || !r.ids.length}
									onClick={() => simulate(r)}
								>
									<Play />
									模拟触发
								</button>
								<button onClick={() => edit(r)}>
									<SquarePen />
									编辑
								</button>
								<button
									className="icon"
									aria-label="删除规则"
									onClick={() => remove(r)}
								>
									<Trash2 />
								</button>
							</div>
						</article>
					))
				) : tab === alertTabs[3] ? (
					<article className="panel list">
						{notices.map(({ e, time, ch }) => (
							<div
								className="row wrap"
								key={[e.mid, e.rid, time, ch].join("-")}
							>
								{ch === "邮件" ? <Mail /> : <Send />}
								<div className="grow">
									<b>
										{machine(e.mid).name} · {e.name}
									</b>
									<small>
										{stamp(time)} · {ch}
									</small>
								</div>
								<span className={time === e.start ? "orange" : "teal"}>
									{time === e.start ? "异常" : "恢复"}
								</span>
								<small>模拟发送成功</small>
							</div>
						))}
					</article>
				) : (
					items.map((e) => (
						<article
							className="panel item"
							key={[e.rid, e.mid, e.start].join("-")}
						>
							<div className="row wrap">
								<Flag m={machine(e.mid)} />
								<h3>
									{machine(e.mid).name} · {e.name}
								</h3>
								<span className={`badge ${isHistory ? "teal" : "orange"}`}>
									{isHistory
										? "已恢复"
										: e.mute > now
											? `静默至 ${stamp(e.mute)}`
											: e.ack
												? "已确认"
												: "待处理"}
								</span>
							</div>
							<p>{e.description}</p>
							<div className="row wrap">
								<small className="grow">
									{stamp(e.start)} 触发 · 持续{" "}
									{elapsed((e.end || now) - e.start)}
								</small>
								{isHistory ? (
									<small>{stamp(e.end)} 恢复</small>
								) : (
									<>
										<button
											disabled={e.ack}
											onClick={() => change({ ...e, ack: true })}
										>
											<CheckCheck />
											{e.ack ? "已确认" : "确认"}
										</button>
										<label className="mute">
											<Clock3 />
											<select
												value={e.mute > now ? "muted" : ""}
												aria-label="临时静默"
												onChange={(ev) =>
													change({
														...e,
														mute: +ev.target.value
															? now + Number(ev.target.value) * 60000
															: 0,
													})
												}
											>
												<option value="" disabled>
													临时静默
												</option>
												{e.mute > now && (
													<option value="muted" disabled>
														已静默
													</option>
												)}
												<option value="15">15 分钟</option>
												<option value="60">1 小时</option>
												<option value="480">8 小时</option>
												<option value="0">取消静默</option>
											</select>
										</label>
										<button onClick={() => change({ ...e, end: Date.now() })}>
											<CheckCircle2 />
											模拟恢复
										</button>
									</>
								)}
							</div>
						</article>
					))
				)}
				{!(
					tab === alertTabs[1] ? rules : tab === alertTabs[3] ? notices : items
				).length && <div className="panel empty">暂无{tab}</div>}
			</div>
		</>
	);
}
