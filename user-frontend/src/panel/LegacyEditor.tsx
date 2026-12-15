import { useState } from "react";
import type { Saved } from "./Alerts";
import { CheckMark, Toggle } from "./controls";
import type { Machine } from "./data";
import type { Group } from "./Editor";

// Keep the original per-condition scopes and rolling transfer windows intact.
export function LegacyEditor({
	initial,
	groups,
	machines,
	save,
}: {
	initial: Saved;
	groups: Group[];
	machines: Machine[];
	save: (rule: Saved) => void;
}) {
	const [a, set] = useState(initial);
	return (
		<form
			onSubmit={(e) => {
				e.preventDefault();
				save(a);
			}}
		>
			<div className="formbody">
				<label>
					规则名称
					<input
						required
						value={a.name}
						onChange={(e) => set({ ...a, name: e.target.value })}
					/>
				</label>
				<small>
					保留原规则的采样窗口和触发策略。流量、速率按字节计算，使用率按百分比计算。
				</small>
				{a.rules.map((c, i) => {
					const patch = (p: Partial<typeof c>) =>
						set({
							...a,
							rules: a.rules.map((x, j) => (i === j ? { ...x, ...p } : x)),
						});
					const cycle = c.type.endsWith("_cycle");
					return (
						<div key={i} className="block">
							<b>{c.type}</b>
							{c.type !== "offline" && (
								<div className="row">
									{(["min", "max"] as const).map((key) => (
										<label key={key}>
											{key === "min" ? "小于" : "大于"}
											<input
												type="number"
												min={0}
												step="any"
												placeholder="不限制"
												value={c[key] ?? ""}
												onChange={(e) =>
													patch({
														[key]: e.target.value
															? Number(e.target.value)
															: undefined,
													})
												}
											/>
										</label>
									))}
								</div>
							)}
							{cycle ? (
								<div className="row">
									<label>
										周期起点
										<input
											required
											value={c.cycle_start || ""}
											onChange={(e) => patch({ cycle_start: e.target.value })}
										/>
									</label>
									<label>
										周期数
										<input
											type="number"
											min={1}
											required
											value={c.cycle_interval}
											onChange={(e) =>
												patch({ cycle_interval: Number(e.target.value) })
											}
										/>
									</label>
									<select
										aria-label="周期单位"
										value={c.cycle_unit || "day"}
										onChange={(e) => patch({ cycle_unit: e.target.value })}
									>
										{["hour", "day", "week", "month", "year"].map((u) => (
											<option key={u}>{u}</option>
										))}
									</select>
								</div>
							) : (
								<label>
									连续采样次数（每次 3 秒）
									<input
										type="number"
										min={3}
										required
										value={c.duration}
										onChange={(e) =>
											patch({ duration: Number(e.target.value) })
										}
									/>
								</label>
							)}
							<div className="choices">
								{machines.map((m) => {
									const selected = !!c.ignore?.[m.id] === (c.cover === 1);
									return (
										<button
											type="button"
											key={m.id}
											onClick={() =>
												patch({
													ignore: { ...c.ignore, [m.id]: !c.ignore?.[m.id] },
												})
											}
										>
											<CheckMark on={selected} />
											{m.name}
										</button>
									);
								})}
							</div>
							<Toggle
								label="自动包含未来新增的机器"
								on={c.cover === 0}
								change={(future) =>
									patch({
										cover: future ? 0 : 1,
										ignore: Object.fromEntries(
											machines.map((m) => [m.id, !c.ignore?.[m.id]]),
										),
									})
								}
							/>
						</div>
					);
				})}
				<label>
					通知组
					<select
						value={a.notification_group_id}
						onChange={(e) =>
							set({ ...a, notification_group_id: Number(e.target.value) })
						}
					>
						<option value="0">无</option>
						{groups.map((g) => (
							<option key={g.group.id} value={g.group.id}>
								{g.group.name}
							</option>
						))}
					</select>
				</label>
				<Toggle
					label="每次异常只发送一次"
					on={a.trigger_mode === 1}
					change={(once) => set({ ...a, trigger_mode: once ? 1 : 0 })}
				/>
			</div>
			<footer>
				<button className="primary" type="submit">
					保存兼容规则
				</button>
			</footer>
		</form>
	);
}
