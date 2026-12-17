import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { request } from "./api";
import { Modal, Toggle } from "./controls";
import "./access-ips.css";

type Settings = {
	online: boolean;
	supported: boolean;
	setting: {
		enabled: boolean;
		offline: boolean;
		forced: boolean;
		effective_offline: boolean;
		processed: number;
		warning: string;
		database: string;
	};
};
type Result = {
	unique: number;
	visits: number;
	pending: number;
	total: number;
	rows: { ip: string; region: string; visits: number; last_seen: number }[];
};
const date = (ts: number) =>
	ts
		? new Date(ts * 1000).toLocaleString("zh-CN", { hour12: false })
		: "尚未处理";

export function AccessIPs({ id, close }: { id: number; close: () => void }) {
	const base = `v2/servers/${id}/access-ips`;
	const [ip, setIP] = useState("");
	const [region, setRegion] = useState("");
	const [page, setPage] = useState(1);
	const [order, setOrder] = useState("desc");
	const query = new URLSearchParams({ ip, region, page: String(page), order });
	const status = useQuery({
		queryKey: [base, "settings"],
		queryFn: () => request<Settings>(`${base}/settings`),
		refetchInterval: 5000,
		gcTime: 0,
	});
	const stats = useQuery({
		queryKey: [base, query.toString()],
		queryFn: () => request<Result>(`${base}?${query}`),
		refetchInterval: 15000,
		gcTime: 0,
	});
	const save = useMutation({
		mutationFn: (body: {
			enabled: boolean;
			offline: boolean;
			reset: boolean;
		}) => request<Settings>(`${base}/settings`, "PUT", body),
		onSuccess: async () => {
			await Promise.all([status.refetch(), stats.refetch()]);
		},
	});
	const data = stats.data;
	const s = status.data?.setting;
	function change(enabled: boolean, offline: boolean, reset = false) {
		if (save.isPending) return;
		if (
			enabled &&
			!offline &&
			(!s?.enabled || s.offline || reset) &&
			!window.confirm(
				"在线查询会将网站访客的公网 IP 发送给 AA1 查询归属地。确认开启在线查询？",
			)
		)
			return;
		save.mutate({ enabled, offline, reset });
	}
	return (
		<Modal title="访问 IP" close={close} wide>
			<div className="formbody access-ips">
				{(status.isError || stats.isError || save.isError) && (
					<p role="alert">操作失败，请检查登录状态、权限和连接。</p>
				)}
				{status.isPending && <p>正在读取设置…</p>}
				{s && (
					<>
						<fieldset disabled={save.isPending}>
							<Toggle
								label="统计网站访问 IP"
								on={s.enabled}
								change={(enabled) => change(enabled, s.offline)}
								hint="整机共享累计数据，每小时更新一次。"
							/>
							<div className="row wrap">
								<label>
									查询方式{" "}
									<select
										value={s.offline ? "offline" : "online"}
										onChange={(e) =>
											change(
												s.enabled,
												e.target.value === "offline",
												s.enabled && e.target.value === "online",
											)
										}
									>
										<option value="online">在线 API</option>
										<option value="offline">ip2region 离线库</option>
									</select>
								</label>
								{s.enabled && s.forced && !s.offline && (
									<button onClick={() => change(true, false, true)}>
										切回在线
									</button>
								)}
							</div>
						</fieldset>
						<div className="access-info">
							<p>
								{!status.data?.online
									? "Agent 离线，设置将在重连后应用"
									: !status.data.supported
										? "Agent 版本不支持访问统计"
										: !s.enabled
											? "已关闭，保留历史数据"
											: !s.database
												? "等待 Agent 确认"
												: s.effective_offline
													? "实际方式 · 离线查询"
													: "实际方式 · 在线查询"}
							</p>
							{s.enabled && s.forced && (
								<p>待查询公网 IP 超过 1000 个，已强制离线，需手动切回。</p>
							)}
							{s.enabled && !s.forced && !s.offline && s.effective_offline && (
								<p>其他已启用的面板选择了离线查询。</p>
							)}
							<small>
								上次处理 {date(s.processed)} · {s.database || "暂无状态"}
							</small>
							{s.enabled && s.warning && <p role="status">{s.warning}</p>}
						</div>
					</>
				)}
				{data && (
					<div className="access-counts">
						{[
							["独立 IP", data.unique],
							["访问次数", data.visits],
							["待查询", data.pending],
						].map(([label, n]) => (
							<div key={label}>
								<small>{label}</small>
								<b>{n.toLocaleString()}</b>
							</div>
						))}
					</div>
				)}
				<div className="row wrap">
					<input
						aria-label="搜索 IP"
						placeholder="搜索 IP"
						value={ip}
						onChange={(e) => {
							setIP(e.target.value);
							setPage(1);
						}}
					/>
					<input
						aria-label="筛选地区"
						placeholder="筛选地区"
						value={region}
						onChange={(e) => {
							setRegion(e.target.value);
							setPage(1);
						}}
					/>
				</div>
				<div className="access-table">
					<table>
						<thead>
							<tr>
								<th>IP 地址</th>
								<th>
									<button
										onClick={() => {
											setOrder(order === "asc" ? "desc" : "asc");
											setPage(1);
										}}
									>
										访问次数 {order === "asc" ? "↑" : "↓"}
									</button>
								</th>
								<th>地区</th>
								<th>最后访问</th>
							</tr>
						</thead>
						<tbody>
							{data?.rows.map((row) => (
								<tr key={row.ip}>
									<td>{row.ip}</td>
									<td>{row.visits.toLocaleString()}</td>
									<td>{row.region || "待查询"}</td>
									<td>{date(row.last_seen)}</td>
								</tr>
							))}
						</tbody>
					</table>
					{stats.isPending && <p>正在加载…</p>}
					{data && !data.rows.length && <p>暂无匹配的访问记录</p>}
				</div>
			</div>
			<footer>
				<small>
					共 {data?.total ?? 0} 条 · 第 {page} 页
				</small>
				<button disabled={page <= 1} onClick={() => setPage(page - 1)}>
					上一页
				</button>
				<button
					disabled={!data || page * 50 >= data.total}
					onClick={() => setPage(page + 1)}
				>
					下一页
				</button>
			</footer>
		</Modal>
	);
}
