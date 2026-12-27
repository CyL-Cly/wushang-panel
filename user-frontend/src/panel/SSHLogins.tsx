import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { request } from "./api";
import { Modal, Toggle } from "./controls";
import type { Group } from "./Editor";
import "./access-ips.css";

type Settings = { enabled: boolean; locations: string; group_id: number };
type Result = {
	setting: Settings & { scanned: number; warning: string };
	online: boolean;
	supported: boolean;
	v4: string;
	v6: string;
	more: boolean;
	rows: {
		id: number;
		at: number;
		ip: string;
		port: number;
		user: string;
		method: string;
		region: string;
		status: string;
		delivery: string;
	}[];
};
const labels: Record<string, string> = {
	pending: "待分析",
	unknown: "未知",
	local: "内网 / 本机",
	usual: "常用地",
	away: "异地",
	unconfigured: "未设常用地",
	queued: "待通知",
	sent: "已通知",
	retry: "通知失败，将重试",
	expired: "通知已过期",
	cancelled: "已取消通知",
};
const date = (at: number) =>
	new Date(at * 1000).toLocaleString("zh-CN", { hour12: false });

export function SSHLogins({ id, close }: { id: number; close: () => void }) {
	const base = `v2/servers/${id}/ssh-logins`;
	const [draft, setDraft] = useState<Settings>();
	const [page, setPage] = useState(1);
	const [away, setAway] = useState(false);
	const [expandEmpty, setExpandEmpty] = useState(false);
	const logins = useQuery({
		queryKey: [base, page, away],
		queryFn: () => request<Result>(`${base}?page=${page}&away=${away}`),
		refetchInterval: 5000,
		gcTime: 0,
	});
	const groups = useQuery({
		queryKey: ["ssh-notification-groups"],
		queryFn: () => request<Group[]>("v1/notification-group"),
		gcTime: 0,
	});
	const save = useMutation({
		mutationFn: (body: Settings) => request<void>(base, "PUT", body),
		onSuccess: async () => {
			await logins.refetch();
			setDraft(undefined);
		},
	});
	const data = logins.data;
	const s = draft ?? data?.setting;
	const choices = groups.data?.filter((g) => g.notifications?.length) ?? [];
	function change(patch: Partial<Settings>) {
		if (!s) return;
		save.reset();
		setDraft({
			enabled: s.enabled,
			locations: s.locations,
			group_id: s.group_id,
			...patch,
		});
	}
	return (
		<Modal title="SSH 登录" close={close} wide>
			<div className="formbody access-ips">
				{logins.isPending && <p>正在加载登录记录…</p>}
				{logins.isError && <p role="alert">读取失败，请检查权限和连接。</p>}
				{s && data && (
					<>
						<fieldset disabled={save.isPending}>
							<Toggle
								label="采集 SSH 成功登录"
								on={s.enabled}
								change={(enabled) => change({ enabled })}
								hint="从开启时开始记录，保留 30 天。登录 IP 只在面板本地查询。"
							/>
							<label>
								常用地
								<input
									style={{ width: "100%" }}
									value={s.locations.split("\n").join("，")}
									placeholder="例如 深圳、杭州、Singapore"
									onChange={(e) => change({ locations: e.target.value })}
								/>
							</label>
							<small>
								可填国家、省或城市，多个地点用逗号隔开。按归属地完整名称匹配，内网和未知地址不通知。
							</small>
							<div className="row wrap">
								<label>
									异地登录通知{" "}
									<select
										value={s.group_id}
										onChange={(e) =>
											change({ group_id: Number(e.target.value) })
										}
									>
										<option value={0}>不通知</option>
										{s.group_id > 0 &&
											!choices.some((g) => g.group.id === s.group_id) && (
												<option value={s.group_id} disabled>
													通知组不可用
												</option>
											)}
										{choices.map(({ group }) => (
											<option key={group.id} value={group.id}>
												{group.name}
											</option>
										))}
									</select>
								</label>
								<a href="/dashboard/notification-group" className="blue">
									管理通知组
								</a>
								<button
									className="primary"
									disabled={!draft}
									onClick={() => draft && save.mutate(draft)}
								>
									保存设置
								</button>
							</div>
							{groups.isError && <small>通知组加载失败，请稍后重试。</small>}
							{save.isError && <p role="alert">{save.error.message}</p>}
							{save.isSuccess && !draft && (
								<small role="status">设置已保存</small>
							)}
						</fieldset>
						<div className="access-info">
							<span>
								{!data.online
									? "Agent 离线，重连后应用设置"
									: !data.supported
										? "当前 Agent 不支持 SSH 采集，请升级"
										: !data.setting.enabled
											? "采集已关闭"
											: data.setting.scanned
												? `最近检查 ${date(data.setting.scanned)}`
												: "等待 Agent 上报"}
							</span>
							{data.setting.enabled && (
								<>
									<small>
										面板离线库 · IPv4 {data.v4} · IPv6 {data.v6}
									</small>
									{data.setting.warning && (
										<span role="alert">{data.setting.warning}</span>
									)}
								</>
							)}
						</div>
						<div className="row wrap">
							<strong>登录记录</strong>
							<label>
								<input
									type="checkbox"
									style={{ minWidth: 0, width: "auto" }}
									checked={away}
									onChange={(e) => {
										setAway(e.target.checked);
										setPage(1);
									}}
								/>{" "}
								只看异地
							</label>
						</div>
						{data.rows.length ? (
							<div className="access-table">
								<table>
									<thead>
										<tr>
											<th>登录时间</th>
											<th>用户 / 方式</th>
											<th>来源 IP</th>
											<th>归属地</th>
											<th>判定 / 通知</th>
										</tr>
									</thead>
									<tbody>
										{data.rows.map((r) => (
											<tr key={r.id}>
												<td>{date(r.at)}</td>
												<td>
													{r.user}
													<br />
													<small>{r.method}</small>
												</td>
												<td title={`来源端口 ${r.port}`}>{r.ip}</td>
												<td>{r.region || "—"}</td>
												<td>
													{r.status === "away" ? (
														<strong className="red">异地</strong>
													) : (
														labels[r.status]
													)}
													{r.delivery && (
														<>
															<br />
															<small>{labels[r.delivery]}</small>
														</>
													)}
												</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						) : (
							<div className="ssh-empty-compact">
								<div className="empty-strip" role="status">
									<i className="empty-dot" aria-hidden="true" />
									<span className="empty-strip-msg">
										{away
											? "暂无异地登录记录"
											: s.enabled
												? "暂无登录记录 · 开启采集后在此显示"
												: "暂无登录记录 · 采集未开启"}
									</span>
									<button
										type="button"
										className="link empty-strip-toggle"
										aria-expanded={expandEmpty}
										onClick={() => setExpandEmpty((v) => !v)}
									>
										{expandEmpty ? "收起" : "展开"}
									</button>
								</div>
								{expandEmpty && (
									<div className="access-table">
										<p>{away ? "暂无异地登录记录" : "暂无登录记录"}</p>
									</div>
								)}
							</div>
						)}
						{(page > 1 || data.more) && (
							<div className="row">
								<button disabled={page === 1} onClick={() => setPage(page - 1)}>
									上一页
								</button>
								第 {page} 页
								<button disabled={!data.more} onClick={() => setPage(page + 1)}>
									下一页
								</button>
							</div>
						)}
					</>
				)}
			</div>
		</Modal>
	);
}
