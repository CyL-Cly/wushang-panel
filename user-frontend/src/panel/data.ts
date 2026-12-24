export const displayFields = [
	"操作系统",
	"运行时间",
	"硬件规格",
	"CPU",
	"内存",
	"磁盘",
	"实时速率",
	"趋势图",
	"负载与连接数",
	"延迟与丢包",
	"累计流量",
	"价格与到期日",
];
const options: Record<string, [string, string]> = {
	"CPU 使用率": ["cpu", "%"],
	内存使用率: ["memory", "%"],
	"Swap 使用率": ["swap", "%"],
	磁盘使用率: ["disk", "%"],
	磁盘剩余空间: ["disk_free", "GB"],
	上行速度: ["net_out_speed", "MB/s"],
	下行速度: ["net_in_speed", "MB/s"],
	今日流量: ["day", "GB"],
	本月流量: ["month", "GB"],
	系统负载: ["load1", ""],
	"TCP 连接数": ["tcp_conn_count", "个"],
	"UDP 连接数": ["udp_conn_count", "个"],
	"CPU 温度": ["cpu_temp", "°C"],
	"GPU 温度": ["gpu_temp", "°C"],
	"GPU 使用率": ["gpu_max", "%"],
	显存使用率: ["gpu_memory", "%"],
	网络延迟: ["latency", "ms"],
	丢包率: ["loss", "%"],
	服务器离线: ["offline", "事件"],
	服务器上线: ["online", "事件"],
	进程异常退出: ["process_exit", "事件"],
};
export const metrics: Record<string, string> = Object.fromEntries(
	Object.entries(options).map(([label, [, unit]]) => [label, unit]),
);
export function metricKey(label: string) {
	return options[label][0];
}
export function metricLabel(key: string) {
	return Object.keys(options).find((label) => metricKey(label) === key) ?? key;
}
export const freshCondition = () => ({
	metric: "CPU 使用率",
	operator: "大于",
	threshold: "90",
	process: "",
});
export function freshRule(ids: number[] = []) {
	return {
		id: 0,
		name: "",
		ids,
		future: false,
		conditions: [freshCondition()],
		all: false,
		timed: false,
		duration: "3",
		unit: "分钟",
		channels: [] as string[],
		once: false,
		recovery: true,
		enabled: true,
	};
}
export type Rule = ReturnType<typeof freshRule>;
export function summary(rule: Rule) {
	return (
		rule.conditions
			.map(
				(c) =>
					c.metric +
					(metrics[c.metric] === "事件"
						? c.process
							? ` · ${c.process}`
							: ""
						: " " +
							(c.operator === "大于" ? ">" : "<") +
							" " +
							c.threshold +
							" " +
							metrics[c.metric]),
			)
			.join(rule.all ? " 且 " : " 或 ") +
		" · " +
		(rule.timed ? `持续 ${rule.duration} ${rule.unit}` : "立即")
	);
}
export function elapsed(ms: number) {
	const minutes = Math.floor(ms / 60000);
	return minutes >= 60
		? `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`
		: minutes > 0
			? `${minutes} 分钟`
			: `${Math.max(0, Math.floor(ms / 1000))} 秒`;
}
export const stamp = (ms: number) =>
	new Date(ms).toLocaleString("zh-CN", {
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
		hour12: false,
	});

import { parsePublicNote } from "@/lib/utils";
import type { NezhaServer, ServerGroup } from "@/types/nezha-api";
export type Stats = {
	alerts: number;
	day: number | null;
	month: number | null;
	latency: number | null;
	loss: number | null;
};
const GB = 1024 ** 3;
function percent(used: number, total: number) {
	return total ? Math.round((1000 * (used || 0)) / total) / 10 : 0;
}
export function machine(
	s: NezhaServer,
	online: boolean,
	groups: ServerGroup[],
	stats?: Stats,
	sample: number = Date.now(),
) {
	const h = s.host,
		v = s.state;
	// 在线状态完全由服务端判定（agent 会话），前端不再比较时间戳。
	const offline = !online;
	const gb = (n?: number | null) => Number(((n || 0) / GB).toFixed(2));
	return {
		id: s.id,
		name: s.name,
		place: s.country_code?.toLowerCase(),
		province: s.province || undefined,
		offline,
		groups: groups
			.filter((g) => g.servers?.includes(s.id))
			.map((g) => g.group.name),
		os: [h?.platform, h?.platform_version].filter(Boolean).join(" ") || "—",
		chip: h?.cpu?.join(" · ") || h?.arch || "—",
		ram: gb(h?.mem_total),
		disk: gb(h?.disk_total),
		sample,
		uptime:
			v?.uptime >= 86400
				? `${Math.floor(v.uptime / 86400)} 天`
				: elapsed((v?.uptime || 0) * 1000),
		cpu: Math.round((v?.cpu || 0) * 10) / 10,
		mem: percent(v?.mem_used, h?.mem_total),
		storage: percent(v?.disk_used, h?.disk_total),
		up: offline ? 0 : (v?.net_out_speed || 0) / 1048576,
		down: offline ? 0 : (v?.net_in_speed || 0) / 1048576,
		load: h?.platform?.toLowerCase().includes("windows")
			? "—"
			: (v?.load_1 || 0).toFixed(2),
		connections: (v?.tcp_conn_count || 0) + (v?.udp_conn_count || 0),
		latency: stats?.latency?.toFixed(1) ?? "—",
		loss: stats?.loss?.toFixed(1) ?? "—",
		traffic: stats?.month == null ? NaN : stats.month / GB,
		day: stats?.day == null ? NaN : stats.day / GB,
		billing: parsePublicNote(s.public_note)?.billingDataMod,
		alerts: stats?.alerts ?? 0,
	};
}
export type Machine = ReturnType<typeof machine>;
