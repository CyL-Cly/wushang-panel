import { Plus, Search, Trash2 } from "lucide-react";
import { useState } from "react";
import { CheckMark, flip, Tabs, Toggle } from "./controls";
import { Flag } from "./dashboard";
import { freshCondition, type Machine, metrics, type Rule } from "./data";
export function Editor({
	initial,
	groups,
	machines,
	save,
	close,
}: {
	initial: Rule;
	groups: Group[];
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
		if (
			r.timed &&
			Number(r.duration) *
				(r.unit === "小时" ? 3600 : r.unit === "分钟" ? 60 : 1) >
				604800
		)
			return setError("持续时间最多为 7 天");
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
							{r.ids.length && r.ids.length === machines.length
								? "清空"
								: "全选"}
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
												min="0"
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
										maxLength={256}
										value={c.process}
										onChange={(e) => update({ process: e.target.value })}
									/>
								) : (
									<span className="process muted">满足状态时</span>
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
						disabled={r.conditions.length >= 32}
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
					{r.conditions.some((c) => c.metric === "进程异常退出") && (
						<small>
							首次检测到进程后，当所有同名进程消失时触发。无法区分正常关闭和崩溃。
						</small>
					)}
					{r.conditions.some((c) =>
						["网络延迟", "丢包率"].includes(c.metric),
					) && (
						<small>
							按最近 5 分钟内最多 20 次 TCP 或 ICMP 探测统计。无样本时暂停判断。
						</small>
					)}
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
					<b>通知组</b>
					<select
						aria-label="通知组"
						required
						value={r.channels[0] || ""}
						onChange={(e) => patch({ channels: [e.target.value] })}
					>
						<option value="">请选择通知组</option>
						{groups.map((g) => (
							<option
								key={g.group.id}
								value={g.group.id}
								disabled={!g.notifications?.length}
							>
								{g.group.name} · {g.notifications?.length || 0} 个渠道
							</option>
						))}
					</select>
					<a href="/dashboard/notification-group" className="blue">
						管理通知组
					</a>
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

export type Group = {
	group: { id: number; name: string };
	notifications: number[];
};
