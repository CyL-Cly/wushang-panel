import { AU, BR, DE, GB, HK, JP, SG, US } from "country-flag-icons/react/3x2";

export const locations = [
	{ name: "新加坡", flag: SG, lon: 103, lat: 1, group: "亚太" },
	{ name: "东京", flag: JP, lon: 140, lat: 36, group: "亚太" },
	{ name: "法兰克福", flag: DE, lon: 9, lat: 50, group: "欧洲" },
	{ name: "洛杉矶", flag: US, lon: -118, lat: 34, group: "美洲" },
	{ name: "香港", flag: HK, lon: 114, lat: 22, group: "亚太" },
	{ name: "伦敦", flag: GB, lon: -0.1, lat: 51, group: "欧洲" },
	{ name: "悉尼", flag: AU, lon: 151, lat: -34, group: "大洋洲" },
	{ name: "圣保罗", flag: BR, lon: -46, lat: -23, group: "美洲" },
];
export const machines = locations.map((place, id) => ({
	id,
	place: id,
	name: `${place.name} 0${id + 1}`,
	os: ["Ubuntu 24.04", "Debian 12", "Windows Server 2022", "Rocky Linux 9"][
		id % 4
	],
	chip: [
		"AMD EPYC 7B13",
		"Intel Xeon 8370C",
		"AMD EPYC 7763",
		"Intel Xeon 8358",
	][id % 4],
	cores: [8, 4, 16, 8][id % 4],
	ram: [16, 8, 32, 16][id % 4],
	disk: [256, 128, 512, 256][id % 4],
	cpu: [32, 18, 52, 27, 91, 23, 40, 0][id],
	mem: [58, 42, 67, 35, 72, 51, 38, 0][id],
	storage: [46, 28, 38, 49, 45, 52, 31, 0][id],
	up: [12.6, 8.4, 23.5, 5.6, 17.8, 9.4, 6.9, 0][id],
	down: [36.8, 16.2, 58.3, 9.6, 28.4, 23.8, 11.2, 0][id],
	days: [128, 65, 203, 27, 87, 92, 104, 0][id],
	latency: [28, 52, 164, 150, 21, 176, 121, 0][id],
	offline: id === 7,
	traffic: [1.28, 0.94, 2.35, 1.12, 3.28, 2.07, 1.56, 0.85][id],
}));
export type Machine = (typeof machines)[number];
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
export const metrics: Record<string, string> = {
	"CPU 使用率": "%",
	内存使用率: "%",
	"Swap 使用率": "%",
	磁盘使用率: "%",
	磁盘剩余空间: "GB",
	上行速度: "MB/s",
	下行速度: "MB/s",
	今日流量: "GB",
	本月流量: "GB",
	系统负载: "",
	"TCP 连接数": "个",
	"UDP 连接数": "个",
	"CPU 温度": "°C",
	"GPU 温度": "°C",
	"GPU 使用率": "%",
	显存使用率: "%",
	网络延迟: "ms",
	丢包率: "%",
	服务器离线: "事件",
	服务器上线: "事件",
	进程异常退出: "事件",
};
export const freshCondition = () => ({
	metric: "CPU 使用率",
	operator: "大于",
	threshold: "90",
	process: "",
});
export function freshRule(ids: number[] = []) {
	return {
		id: Date.now(),
		name: "",
		ids,
		future: false,
		conditions: [freshCondition()],
		all: false,
		timed: false,
		duration: "3",
		unit: "分钟",
		channels: ["Telegram"],
		once: false,
		recovery: true,
		enabled: true,
	};
}
export type Rule = ReturnType<typeof freshRule>;
export const rules: Rule[] = [
	{ ...freshRule([0, 1, 2, 4]), id: 1, name: "CPU 使用率过高", timed: true },
	{
		...freshRule(machines.map((m) => m.id)),
		id: 2,
		name: "服务器离线",
		conditions: [{ ...freshCondition(), metric: "服务器离线" }],
		future: true,
		channels: ["邮件", "Telegram"],
	},
	{
		...freshRule([0, 3]),
		id: 3,
		name: "磁盘空间不足",
		conditions: [
			{
				...freshCondition(),
				metric: "磁盘剩余空间",
				operator: "小于",
				threshold: "10",
			},
		],
		once: true,
		enabled: false,
	},
];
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
export function incident(r: Rule, mid: number, start: number, end = 0) {
	return {
		rid: r.id,
		mid,
		start,
		end,
		name: r.name,
		channels: r.channels,
		recovery: r.recovery,
		ack: false,
		mute: 0,
		description: summary(r),
	};
}
export type Incident = ReturnType<typeof incident>;
const now = Date.now();
export const incidents = [
	incident(rules[0], 4, now - 12 * 60000),
	incident(rules[1], 7, now - 53 * 60000),
	incident(rules[2], 3, now - 9200000, now - 8400000),
];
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
