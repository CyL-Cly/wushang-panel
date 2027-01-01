import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BellRing, Plus, SquarePen, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { alertRulesQuery } from "./alert-rules";
import { request } from "./api";
import { Modal, Tabs } from "./controls";
import {
	elapsed,
	freshRule,
	type Machine,
	metricKey,
	metricLabel,
	metrics,
	type Rule,
	stamp,
	summary,
} from "./data";
import { alertTabs, Editor, type Group } from "./Editor";
import { LegacyEditor } from "./LegacyEditor";

type Condition = {
	min?: number;
	max?: number;
	duration?: number;
	cycle_start?: string;
	cycle_interval?: number;
	cycle_unit?: string;
	type: string;
	operator?: string;
	threshold?: number;
	process?: string;
	cover: number;
	ignore?: Record<number, boolean>;
};
export type Saved = {
	trigger_mode?: number;
	id: number;
	name: string;
	match: string;
	hold_seconds: number;
	enable: boolean;
	notify_recovery: boolean;
	disable_after_trigger: boolean;
	notification_group_id: number;
	rules: Condition[];
};
type Incident = {
	id: number;
	name: string;
	server_name: string;
	created_at: string;
	resolved_at?: string;
	acknowledged: boolean;
	muted_until?: string;
	delivery: string;
	recovery: string;
};

function factor(label: string) {
	return metrics[label] === "GB"
		? 1024 ** 3
		: metrics[label] === "MB/s"
			? 1048576
			: 1;
}
export function decode(a: Saved, machines: Machine[]): Rule {
	const first = a.rules[0];
	const future = first.cover === 0;
	return {
		id: a.id,
		name: a.name,
		ids: machines
			.filter((m) => !!first.ignore?.[m.id] !== future)
			.map((m) => m.id),
		future,
		conditions: a.rules.map((c) => {
			const metric = metricLabel(c.type);
			return {
				metric,
				operator: c.operator === "lt" ? "小于" : "大于",
				threshold: String((c.threshold || 0) / factor(metric)),
				process: c.process || "",
			};
		}),
		all: a.match === "all",
		timed: !!a.hold_seconds,
		duration: String(a.hold_seconds || 1),
		unit: "秒",
		channels: [String(a.notification_group_id)],
		once: a.disable_after_trigger,
		recovery: a.notify_recovery,
		enabled: a.enable,
	};
}
export function encode(r: Rule, machines: Machine[]): Saved {
	const ids = r.future
		? machines.filter((m) => !r.ids.includes(m.id)).map((m) => m.id)
		: r.ids;
	const ignore = Object.fromEntries(ids.map((id) => [id, true]));
	return {
		id: r.id,
		name: r.name,
		match: r.all ? "all" : "any",
		hold_seconds: r.timed
			? Number(r.duration) *
				(r.unit === "秒" ? 1 : r.unit === "分钟" ? 60 : 3600)
			: 0,
		enable: r.enabled,
		disable_after_trigger: r.once,
		notify_recovery: r.recovery,
		notification_group_id: Number(r.channels[0]),
		rules: r.conditions.map((c) => ({
			type: metricKey(c.metric),
			operator: c.operator === "大于" ? "gt" : "lt",
			threshold: Number(c.threshold) * factor(c.metric),
			process: c.process,
			cover: r.future ? 0 : 1,
			ignore,
		})),
	};
}
const status: Record<string, string> = {
	off: "未开启",
	muted: "已静默",
	pending: "发送中",
	unknown: "发送状态未知",
	failed: "发送失败",
	sent: "已发送",
	closed: "规则或目标已移除",
};

const emptyHints: Record<string, string> = {
	当前异常: "暂无当前异常 · 受监控节点运行正常",
	告警规则: "暂无告警规则 · 点击「新建规则」配置",
	历史告警: "暂无历史告警记录",
	通知记录: "暂无通知记录",
};

function AlertEmptyState({ tab, loading }: { tab: string; loading: boolean }) {
	const [expanded, setExpanded] = useState(false);
	if (loading) {
		return (
			<div className="empty-strip alerts-empty-strip" role="status">
				<i className="empty-dot" aria-hidden="true" />
				<span className="empty-strip-msg">{`正在加载${tab}…`}</span>
			</div>
		);
	}
	return (
		<div className="alerts-empty-compact">
			<div className="empty-strip alerts-empty-strip" role="status">
				<i className="empty-dot" aria-hidden="true" />
				<span className="empty-strip-msg">
					{emptyHints[tab] ?? `暂无${tab}`}
				</span>
				<button
					type="button"
					className="link empty-strip-toggle"
					aria-expanded={expanded}
					onClick={() => setExpanded((v) => !v)}
				>
					{expanded ? "收起" : "展开视图"}
				</button>
			</div>
			{expanded && (
				<div className="panel alerts-empty-expanded">
					<p className="empty">{`暂无${tab}`}</p>
				</div>
			)}
		</div>
	);
}
export function Alerts({
	machines,
	now,
	target,
	onOpened,
}: {
	machines: Machine[];
	now: number;
	target?: number;
	onOpened?: () => void;
}) {
	const [tab, choose] = useState(alertTabs[0]);
	const [legacy, setLegacy] = useState<Saved>();
	const [draft, edit] = useState<Rule | undefined>(() =>
		target ? freshRule([target]) : undefined,
	);
	useEffect(() => {
		if (target) onOpened?.();
	}, [target, onOpened]);
	const cache = useQueryClient();
	const rules = useQuery({
		...alertRulesQuery,
		refetchInterval: 5000,
	});
	const groups = useQuery({
		queryKey: ["notifiers"],
		queryFn: () => request<Group[]>("v1/notification-group"),
	});
	const events = useQuery({
		queryKey: ["incidents"],
		queryFn: () => request<Incident[]>("v1/alert-events"),
		refetchInterval: 5000,
	});
	const action = useMutation({
		mutationFn: ({
			path,
			method,
			body,
		}: {
			path: string;
			method: string;
			body: unknown;
		}) => request(`v1/${path}`, method, body),
		onSuccess: () => {
			if (draft || legacy) choose(alertTabs[1]);
			edit(undefined);
			setLegacy(undefined);
			for (const key of ["rules", "incidents", "overview"])
				cache.invalidateQueries({ queryKey: [key] });
		},
	});
	function save(a: Saved) {
		action.mutate({
			path: a.id ? `alert-rule/${a.id}` : "alert-rule",
			method: a.id ? "PATCH" : "POST",
			body: a,
		});
	}
	const change = (id: number, body: unknown) =>
		action.mutate({ path: `alert-events/${id}`, method: "PATCH", body });
	const list = (events.data || []).filter(
		(e) => tab === alertTabs[3] || (tab === alertTabs[2]) === !!e.resolved_at,
	);
	const error = action.error || rules.error || events.error || groups.error;
	return (
		<>
			<div className="toolbar">
				<Tabs items={alertTabs} current={tab} choose={choose} />
				<button
					className="primary"
					onClick={() => {
						action.reset();
						edit(freshRule());
					}}
				>
					<Plus />
					新建规则
				</button>
			</div>
			{error && !draft && <p role="alert">{error.message}</p>}
			<div className="stack">
				{tab === alertTabs[1]
					? (rules.data || []).map((a) => {
							const r = a.match && a.rules?.length ? decode(a, machines) : null;
							const group = groups.data?.find(
								(g) => g.group.id === a.notification_group_id,
							);
							return (
								<article className="panel item" key={a.id}>
									<div className="row">
										<div className="tint blue">
											<BellRing />
										</div>
										<div className="grow">
											<h3>{a.name}</h3>
											<small>
												{r
													? r.ids.length +
														" 台机器" +
														(r.future ? " · 包含新增机器" : "")
													: "兼容规则"}{" "}
												· {group?.group.name || "通知组不可用"}
											</small>
										</div>
										<button
											type="button"
											className="switch"
											role="switch"
											aria-label={`启用${a.name}`}
											aria-checked={a.enable}
											disabled={action.isPending}
											onClick={() => save({ ...a, enable: !a.enable })}
										/>
									</div>
									<p>{r ? summary(r) : "沿用已有条件和通知策略"}</p>
									<div className="row wrap">
										<small className="grow">
											{!a.enable && "已停用 · "}
											{r && (r.once ? "首次告警后停用" : "每次异常通知一次")}
											{r?.recovery && " · 恢复通知"}
										</small>
										{!r && (
											<button
												onClick={() => {
													action.reset();
													setLegacy(a);
												}}
											>
												编辑兼容规则
											</button>
										)}
										{r && (
											<button
												onClick={() => {
													action.reset();
													edit(r);
												}}
											>
												<SquarePen />
												编辑
											</button>
										)}
										<button
											disabled={action.isPending}
											onClick={() => {
												if (confirm(`删除规则「${a.name}」？`))
													action.mutate({
														path: "batch-delete/alert-rule",
														method: "POST",
														body: [a.id],
													});
											}}
										>
											<Trash2 />
											删除
										</button>
									</div>
								</article>
							);
						})
					: list.map((e) => {
							const start = Date.parse(e.created_at),
								muted = Date.parse(e.muted_until || "") > now;
							return (
								<article className="panel item" key={e.id}>
									<div className="row">
										<BellRing className={e.resolved_at ? "teal" : "orange"} />
										<h3 className="grow">
											{e.server_name} · {e.name}
										</h3>
										<small>
											{e.resolved_at
												? e.recovery === "closed"
													? "已关闭"
													: "已恢复"
												: muted
													? "静默中"
													: e.acknowledged
														? "已确认"
														: "告警中"}
										</small>
									</div>
									<p>
										{stamp(start)} 触发 · 持续{" "}
										{elapsed(
											(e.resolved_at ? Date.parse(e.resolved_at) : now) - start,
										)}{" "}
										{e.resolved_at &&
											` · ${stamp(Date.parse(e.resolved_at))} 结束`}
									</p>
									{tab === alertTabs[3] ? (
										<small>
											告警通知 · {status[e.delivery]}{" "}
											{e.recovery && `　恢复通知 · ${status[e.recovery]}`}
										</small>
									) : (
										!e.resolved_at && (
											<div className="row wrap">
												<button
													disabled={e.acknowledged || action.isPending}
													onClick={() => change(e.id, { ack: true })}
												>
													{e.acknowledged ? "已确认" : "确认"}
												</button>
												<select
													aria-label="静默通知"
													value=""
													onChange={(ev) =>
														change(e.id, { minutes: Number(ev.target.value) })
													}
												>
													<option disabled value="">
														{muted
															? "静默至 " +
																stamp(Date.parse(e.muted_until || ""))
															: "临时静默"}
													</option>
													<option value="15">15 分钟</option>
													<option value="60">1 小时</option>
													<option value="1440">24 小时</option>
													{muted && <option value="0">取消静默</option>}
												</select>
											</div>
										)
									)}
								</article>
							);
						})}
				{!(tab === alertTabs[1] ? rules.data?.length : list.length) && (
					<AlertEmptyState
						key={tab}
						tab={tab}
						loading={rules.isLoading || events.isLoading}
					/>
				)}
			</div>
			{legacy && (
				<Modal wide title="编辑兼容规则" close={() => setLegacy(undefined)}>
					{error && <p role="alert">{error.message}</p>}
					<fieldset disabled={action.isPending}>
						<LegacyEditor
							initial={legacy}
							groups={groups.data || []}
							machines={machines}
							save={save}
						/>
					</fieldset>
				</Modal>
			)}
			{draft && (
				<Modal
					wide
					title={draft.id ? "编辑规则" : "新建规则"}
					close={() => edit(undefined)}
				>
					{error && <p role="alert">{error.message}</p>}
					<fieldset disabled={action.isPending}>
						<Editor
							initial={draft}
							machines={machines}
							groups={groups.data || []}
							save={(r) => save(encode(r, machines))}
							close={() => edit(undefined)}
						/>
					</fieldset>
				</Modal>
			)}
		</>
	);
}
