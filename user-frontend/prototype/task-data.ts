import type { Machine } from "./data";

export const sections = [
	"进程",
	"性能",
	"服务",
	"启动",
	"连接",
	"历史",
	"组件",
	"设置",
	"关于",
];
export const colors = [
	"var(--cpu)",
	"var(--ram)",
	"var(--disk)",
	"var(--net)",
	"var(--gpu)",
	"var(--battery)",
];
export const windows = (m: Machine) => m.os.includes("Windows");
export const units = ["%", "GB", "MB/s", "MB/s", "%", "%"];
export const names = ["CPU", "内存", "磁盘", "网络", "GPU", "电池"];
export const clock = (ts: number) =>
	new Date(ts * 1000).toLocaleTimeString("zh-CN", { hour12: false });
export const number = (n: number) => n.toFixed(1).replace(/\.0$/, "");
export function reading(m: Machine, index: number, time: number) {
	const t = time + index * 241 + m.id * 509;
	const wave =
		0.34 * Math.sin(t * 0.22) +
		0.32 * Math.sin(t * 0.57) +
		0.21 * Math.sin(t * 1.47) +
		0.13 * Math.cos(t * 2.4);
	const spike = Math.abs(Math.sin(t * 0.157)) ** 50;
	const values = [
		m.cpu + wave * 11 + spike * 19,
		((m.mem + wave * 1.7) * m.ram) / 100,
		1.5 + wave * 1.6 + spike * 13,
		(m.down + m.up) * (1 + wave * 0.55),
		16 + wave * 12 + spike * 21,
		99,
	];
	return Math.max(0, Math.min(values[index], limits(m)[index]));
}
export const limits = (m: Machine) => [
	100,
	m.ram,
	20,
	Math.ceil(((m.down + m.up) * 1.6) / 10) * 10 || 10,
	100,
	100,
];
type Device = {
	label: string;
	model: string;
	metric: number;
	summary: string;
	stats: Record<string, string | number>;
	info: Record<string, string | number>;
};
export function devices(m: Machine, t: number): Device[] {
	const win = windows(m);
	const [cpu, ram, disk, net, gpu] = names.map((_, i) => reading(m, i, t));
	const ghz = `${number(2 + cpu * 0.018)} GHz`;
	const usage = `${number(ram)} / ${m.ram} GB`;
	const rx = (net * m.down) / (m.up + m.down || 1);
	const transfers = `收 ${number(rx)} / 发 ${number(net - rx)} MB/s`;
	return [
		{
			label: "CPU",
			metric: 0,
			model: m.chip,
			summary: `${number(cpu)}% · ${ghz}`,
			stats: {
				利用率: `${number(cpu)} %`,
				速度: ghz,
				功耗: `${number(12 + cpu * 0.65)} W`,
				进程: processes(m, t).reduce((n, x) => n + x.count, 0),
				线程: "5,198",
				句柄: "152,202",
				正常运行时间: `${m.days} 天 01:14:51`,
			},
			info: {
				基准速度: "3.80 GHz",
				插槽: 1,
				内核: m.cores,
				逻辑处理器: m.cores * 2,
				虚拟化: "已启用",
				"L1 缓存": "512 KB",
				"L2 缓存": "8 MB",
				"L3 缓存": "32 MB",
			},
		},
		{
			label: "内存",
			metric: 1,
			model: `DDR4 · ${m.ram} GB`,
			summary: `${usage} (${m.mem}%)`,
			stats: {
				使用中: `${number(ram)} GB`,
				可用: `${number(m.ram - ram)} GB`,
				已缓存: "2.3 GB",
				使用率: `${m.mem}%`,
			},
			info: {
				速度: "3200 MT/s",
				已用插槽: "2 / 4",
				类型: "ECC",
				硬件保留: "256 MB",
			},
		},
		...[0, 1].map((i) => ({
			label: `磁盘 ${i}${win ? (i ? " (C: D:)" : " (E:)") : i ? " (vdb)" : " (vda)"}`,
			metric: 2,
			model: i ? "NVMe · Data" : "NVMe · System",
			summary: `SSD  ${number(disk * (i ? 0.32 : 0.68))} MB/s · ${31 + i} °C`,
			stats: {
				读取: `${number(disk * (i ? 0.2 : 0.43))} MB/s`,
				写入: `${number(disk * (i ? 0.12 : 0.25))} MB/s`,
				响应时间: "0.4 ms",
			},
			info: {
				类型: "固态硬盘",
				容量: `${m.disk / 2} GB`,
				系统盘: i ? "否" : "是",
				温度: `${31 + i} °C`,
			},
		})),
		...[0, 1].map((i) => ({
			label: i ? "wg0-client" : win ? "以太网 3" : "eth0",
			metric: 3,
			model: i ? "WireGuard" : "VirtIO Ethernet Adapter",
			summary: i ? "收 0 / 发 0 MB/s" : transfers,
			stats: {
				发送: `${number(i ? 0 : net - rx)} MB/s`,
				接收: `${number(i ? 0 : rx)} MB/s`,
				延迟: `${m.latency} ms`,
			},
			info: {
				类型: i ? "虚拟网络" : "以太网",
				链路速度: "1 Gbps",
				IPv4: i ? "10.10.0.1" : `192.0.2.${12 + m.id}`,
			},
		})),
		{
			label: "GPU 0",
			metric: 4,
			model: "NVIDIA L4",
			summary: `${number(gpu)}% · 44 °C · 14 W`,
			stats: {
				利用率: `${number(gpu)}%`,
				温度: "44 °C",
				显存: "4.8 GB",
				功耗: "14 W",
			},
			info: { 专用显存: "24 GB", 总线: "PCI Express 4.0", 驱动版本: "560.35" },
		},
		{
			label: "电池",
			metric: 5,
			model: "UPS",
			summary: "99% 已接通电源",
			stats: { 电量: "99%", 预计续航: "3 小时 26 分钟" },
			info: { 状态: "已接通电源", 电压: "24 V" },
		},
	];
}

const linuxPrograms = [
	"nginx",
	"postgres",
	"wushang-agent",
	"node",
	"redis-server",
	"dockerd",
	"containerd",
	"prometheus",
	"systemd",
	"sshd",
	"grafana-server",
	"caddy",
	"systemd-journald",
	"cron",
	"dbus-daemon",
	"rsyslogd",
	"systemd-resolved",
	"NetworkManager",
	"chronyd",
	"containerd-shim",
	"irqbalance",
	"auditd",
	"polkitd",
	"systemd-logind",
	"bash",
	"agetty",
];
const winPrograms = [
	"Wushang Agent",
	"桌面窗口管理器",
	"WebView2",
	"Windows 资源管理器",
	"系统服务",
	"System",
	"搜索索引器",
	"Node.js",
	"Microsoft Edge",
	"Windows 终端",
	"客户端服务器运行时",
	"设置",
	"任务管理器",
	"内存压缩",
	"输入体验",
	"打印后台处理程序",
	"服务控制管理器",
	"桌面服务",
	"安全中心",
	"工作站服务",
	"系统事件代理",
	"窗口会话管理器",
	"网络服务",
	"命令提示符",
];
const executables = [
	"wushang-agent",
	"dwm",
	"msedgewebview2",
	"explorer",
	"svchost",
	"System",
	"SearchIndexer",
	"node",
	"msedge",
	"WindowsTerminal",
	"csrss",
	"SystemSettings",
	"Taskmgr",
	"Memory Compression",
	"TextInputHost",
	"spoolsv",
	"services",
	"rdpclip",
	"SecurityHealthService",
	"svchost",
	"RuntimeBroker",
	"smss",
	"svchost",
	"cmd",
];
export function processCPU(m: Machine, id: number, t: number) {
	return reading(m, 0, t) / (id + 2) ** 1.32 / 1.64;
}
export function processes(m: Machine, t: number) {
	const win = windows(m);
	return (win ? winPrograms : linuxPrograms).map((name, i) => {
		const file = win ? `${executables[i]}.exe` : name;
		const path = win
			? `C:\\${i ? "Windows\\System32" : "Program Files\\Wushang"}\\${file}`
			: `/usr/${i % 2 ? "bin" : "sbin"}/${file}`;
		const count =
			([0, 1, 3, 9].includes(i) && !win) || ([2, 4, 8].includes(i) && win)
				? [4, 5, 6, 3][i % 4]
				: 1;
		const cpu = +processCPU(m, i, t).toFixed(1);
		const ram = +(
			m.ram * (i < 5 ? [38, 48, 14, 29, 12][i] : 6.2 / (i - 4) + 0.8)
		).toFixed(1);
		return {
			id: i,
			name,
			file,
			path,
			count,
			cpu,
			ram,
			pid: 314 + i * 184 + m.id,
			read: i % 3 ? 0 : Math.ceil(264 / (i + 1)),
			write: i % 4 ? 0 : Math.ceil(345 / (i + 1)),
			io: i % 5 ? Math.round(126 / (i + 1)) : 3256 / (i + 1),
			publisher: name.toLowerCase().includes("wushang")
				? "Wushang"
				: win
					? "Microsoft Corporation"
					: `${name} contributors`,
		};
	});
}
export type Program = ReturnType<typeof processes>[number];
export const rate = (value: number) =>
	value >= 1024
		? `${number(value / 1024)} MB/s`
		: value
			? `${Math.round(value)} KB/s`
			: "0";
export function startup(m: Machine) {
	const win = windows(m);
	const items = win
		? [
				"Wushang Agent",
				"AMD Software",
				"Microsoft Edge",
				"OneDrive",
				"Docker Desktop",
				"Terminal",
				"Remote Desktop",
				"PowerToys",
				"Windows Security",
				"Teams",
				"Update Helper",
				"Audio Manager",
				"Graphics Control",
				"Sync Client",
				"Clipboard",
				"LocalSend",
				"Backup Service",
				"Launcher",
			]
		: [
				"wushang-agent",
				"nginx",
				"postgresql",
				"redis-server",
				"docker",
				"containerd",
				"prometheus",
				"grafana-server",
				"caddy",
				"cron",
				"sshd",
				"rsyslog",
				"NetworkManager",
				"chronyd",
				"auditd",
				"polkit",
				"dbus",
				"backup.timer",
			];
	return items.map((name, i) => ({
		name,
		author:
			i === 0
				? "Wushang"
				: win
					? [
							"Microsoft Corporation",
							"Advanced Micro Devices",
							"Microsoft Corporation",
							"Microsoft Corporation",
							"Docker Inc.",
							"—",
						][i % 6]
					: `${name} contributors`,
		location: win
			? [
					"注册表（当前用户）",
					"任务计划（所有用户）",
					"应用包（当前用户）",
					"启动文件夹",
				][i % 4]
			: "systemd （系统）",
		command: win
			? `C:\\Program Files\\${name}\\${name.toLowerCase().split(" ").join("-")}.exe --startup`
			: `/usr/${i % 2 ? "sbin" : "bin"}/${name}`,
		enabled: i % 4 !== 1,
		missing: i === 17,
	}));
}
