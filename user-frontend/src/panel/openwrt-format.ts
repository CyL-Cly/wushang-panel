// OpenWrt 仪表盘的纯函数：格式化、缺失值处理与 24 小时时钟的几何计算。
// 固件无法提供的指标一律显示为 "—"，不做任何推测。

import type {
	OpenWrtClient,
	OpenWrtDashboardData,
	OpenWrtSegment,
	OpenWrtSegmentKind,
} from "./openwrt-types";

export const DASH = "—";

export function isMissing(value: unknown): boolean {
	return value === undefined || value === null || Number.isNaN(value);
}

const RATE_UNITS = ["B/s", "KB/s", "MB/s", "GB/s", "TB/s"];
const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB", "PB"];

function scaled(value: number, units: string[]): string {
	let size = Math.abs(value);
	let unit = 0;
	while (size >= 1024 && unit < units.length - 1) {
		size /= 1024;
		unit += 1;
	}
	const digits = size >= 100 || unit === 0 ? 0 : 1;
	return `${value < 0 ? "-" : ""}${size.toFixed(digits)} ${units[unit]}`;
}

export function formatRate(bytesPerSecond?: number | null): string {
	if (isMissing(bytesPerSecond)) return DASH;
	return scaled(Number(bytesPerSecond), RATE_UNITS);
}

export function formatBytes(bytes?: number | null): string {
	if (isMissing(bytes)) return DASH;
	return scaled(Number(bytes), BYTE_UNITS);
}

export function formatDuration(seconds?: number | null): string {
	if (isMissing(seconds)) return DASH;
	const total = Math.max(0, Math.floor(Number(seconds)));
	if (total < 60) return `${total} 秒`;
	const days = Math.floor(total / 86400);
	const hours = Math.floor((total % 86400) / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	if (days > 0) return `${days} 天 ${hours} 小时`;
	if (hours > 0) return `${hours} 小时 ${minutes} 分`;
	return `${minutes} 分`;
}

export function formatUptime(seconds?: number | null): string {
	if (isMissing(seconds)) return DASH;
	const total = Math.max(0, Math.floor(Number(seconds)));
	const days = Math.floor(total / 86400);
	const hours = Math.floor((total % 86400) / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	if (days > 0) return `${days} 天 ${hours} 小时`;
	return `${hours} 小时 ${minutes} 分`;
}

export function formatSignal(dbm?: number | null): string {
	if (isMissing(dbm)) return DASH;
	return `${Math.round(Number(dbm))} dBm`;
}

export function formatLinkRate(bitsPerSecond?: number | null): string {
	if (isMissing(bitsPerSecond)) return DASH;
	const mbps = Number(bitsPerSecond) / 1_000_000;
	return `${mbps >= 100 ? Math.round(mbps) : mbps.toFixed(1)} Mbit/s`;
}

export function percentOf(
	used?: number | null,
	total?: number | null,
): number | null {
	if (isMissing(used) || isMissing(total) || Number(total) <= 0) return null;
	return Math.max(0, Math.min(100, (Number(used) / Number(total)) * 100));
}

export function formatPercent(value?: number | null): string {
	if (isMissing(value)) return DASH;
	return `${Number(value).toFixed(1)}%`;
}

export type SignalTone = "good" | "fair" | "poor" | "none";

// 信号强度对应的体验档位；没有信号数据时不给出结论。
export function signalQuality(dbm?: number | null): {
	label: string;
	tone: SignalTone;
} {
	if (isMissing(dbm)) return { label: DASH, tone: "none" };
	const value = Number(dbm);
	if (value >= -55) return { label: "优秀", tone: "good" };
	if (value >= -67) return { label: "良好", tone: "fair" };
	return { label: "较弱", tone: "poor" };
}

export function bandLabel(band?: string | null): string {
	switch (band) {
		case "2g":
			return "2.4 GHz";
		case "5g":
			return "5 GHz";
		case "6g":
			return "6 GHz";
		default:
			return band || DASH;
	}
}

export function formatClockTime(
	unixSeconds: number,
	timeZone?: string,
): string {
	return new Date(unixSeconds * 1000).toLocaleTimeString("zh-CN", {
		hour: "2-digit",
		minute: "2-digit",
		hour12: false,
		timeZone,
	});
}

export function formatDateTime(unixSeconds: number, timeZone?: string): string {
	if (!unixSeconds) return DASH;
	return new Date(unixSeconds * 1000).toLocaleString("zh-CN", {
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hour12: false,
		timeZone,
	});
}

export interface ClockArc {
	from: number;
	to: number;
	kind: OpenWrtSegmentKind;
}

// 把一段时间轴裁剪并归一化到 [0,1]，0 点在正上方，顺时针推进。
export function clockArcs(
	segments: OpenWrtSegment[],
	dayStart: number,
	dayEnd: number,
): ClockArc[] {
	const span = dayEnd - dayStart;
	if (span <= 0) return [];
	const arcs: ClockArc[] = [];
	for (const segment of segments) {
		const start = Math.max(segment.start, dayStart);
		const end = Math.min(segment.end, dayEnd);
		if (end <= start) continue;
		arcs.push({
			from: (start - dayStart) / span,
			to: (end - dayStart) / span,
			kind: segment.kind,
		});
	}
	return arcs;
}

// 生成圆环上的一段弧；from/to 为 0..1 的归一化角度。
export function clockArcPath(
	from: number,
	to: number,
	cx: number,
	cy: number,
	radius: number,
): string {
	const start = from * Math.PI * 2 - Math.PI / 2;
	const end = to * Math.PI * 2 - Math.PI / 2;
	// 整圈无法用单段弧表示，拆成两段。
	if (to - from >= 1) {
		const middle = start + Math.PI;
		return [
			`M ${cx + radius * Math.cos(start)} ${cy + radius * Math.sin(start)}`,
			`A ${radius} ${radius} 0 1 1 ${cx + radius * Math.cos(middle)} ${cy + radius * Math.sin(middle)}`,
			`A ${radius} ${radius} 0 1 1 ${cx + radius * Math.cos(start)} ${cy + radius * Math.sin(start)}`,
		].join(" ");
	}
	const largeArc = to - from > 0.5 ? 1 : 0;
	return [
		`M ${cx + radius * Math.cos(start)} ${cy + radius * Math.sin(start)}`,
		`A ${radius} ${radius} 0 ${largeArc} 1 ${cx + radius * Math.cos(end)} ${cy + radius * Math.sin(end)}`,
	].join(" ");
}

// 实时曲线的折线路径；空数据返回空串。
export function sparkPath(
	values: number[],
	width: number,
	height: number,
	max: number,
): string {
	if (values.length === 0) return "";
	const top = max > 0 ? max : 1;
	const step = values.length > 1 ? width / (values.length - 1) : width;
	return values
		.map((value, index) => {
			const x = values.length > 1 ? index * step : width;
			const y = height - Math.min(1, Math.max(0, value / top)) * height;
			return `${index === 0 ? "M" : "L"} ${x.toFixed(2)} ${y.toFixed(2)}`;
		})
		.join(" ");
}

export function sparkArea(
	values: number[],
	width: number,
	height: number,
	max: number,
): string {
	const line = sparkPath(values, width, height, max);
	if (!line) return "";
	return `${line} L ${width} ${height} L 0 ${height} Z`;
}

function finite(value?: number | null): value is number {
	return value !== null && value !== undefined && Number.isFinite(value);
}

const clamp = (value: number, min: number, max: number) =>
	Math.min(max, Math.max(min, value));

export function shortMacSuffix(mac?: string | null): string {
	const clean = (mac ?? "").trim().toLowerCase();
	if (!clean) return "";
	const parts = clean.split(/[:-]/).filter(Boolean);
	if (parts.length >= 3) return parts.slice(-3).join(":");
	return clean.length > 8 ? clean.slice(-8) : clean;
}

export function isUnnamedClient(client: Pick<OpenWrtClient, "name">): boolean {
	return !(client.name ?? "").trim();
}

// 无名客户端用 MAC 后三段生成稳定短标签，避免满屏长 MAC 或空白。
export function clientDisplayName(
	client: Pick<OpenWrtClient, "name" | "mac">,
): string {
	const name = (client.name ?? "").trim();
	if (name) return name;
	const suffix = shortMacSuffix(client.mac);
	return suffix ? `未命名 · ${suffix}` : "未命名设备";
}

export type QualityGrade = "excellent" | "good" | "fair" | "poor";

export interface WifiQualityScore {
	score: number | null;
	label: string;
	grade: QualityGrade | "none";
	tone: SignalTone;
	source: "reported" | "estimated" | "none";
	snr: number | null;
	detail: string;
}

export function qualityScoreLabel(score: number): {
	label: string;
	grade: QualityGrade;
	tone: SignalTone;
} {
	if (score >= 80) return { label: "优秀", grade: "excellent", tone: "good" };
	if (score >= 60) return { label: "良好", grade: "good", tone: "fair" };
	if (score >= 40) return { label: "一般", grade: "fair", tone: "fair" };
	return { label: "较差", grade: "poor", tone: "poor" };
}

// 累计重传计数分段映射到 0..100：1 千以内轻微扣分，1 万对应及格线 50 分，50 万归零。
function retryHealthScore(retries: number): number {
	const r = Math.max(0, retries);
	if (r <= 100) return 100;
	if (r <= 1_000) return 100 - ((r - 100) / 900) * 15;
	if (r <= 10_000) return 85 - ((r - 1_000) / 9_000) * 35;
	return clamp(50 * (1 - (r - 10_000) / 490_000), 0, 50);
}

// 54 Mbit/s 是无线低速异常线：以下线性映射到 0..50，54..300 Mbit/s 映射到 50..100。
function linkRateScore(linkRate: number): number {
	const mbps = Math.max(0, linkRate / 1_000_000);
	if (mbps < 54) return (mbps / 54) * 50;
	return 50 + clamp((mbps - 54) / (300 - 54), 0, 1) * 50;
}

// 质量分优先使用上报值；上报缺失时按 SNR（45%）+ 链路速率（35%）+ 重传健康（20%）
// 对可用维度归一化加权，并对极低链路速率/极高重传做瓶颈封顶。有线无信号不评分。
export function wifiQualityScore(client: OpenWrtClient): WifiQualityScore {
	const hasSignal = finite(client.signal);
	const hasNoise = finite(client.noise);
	const hasLink = finite(client.link_rate) && Number(client.link_rate) > 0;
	const hasRetries = finite(client.retries);
	const snr = hasSignal ? Number(client.signal) - (hasNoise ? Number(client.noise) : -95) : null;
	const metricsText = [
		snr != null ? `SNR ${Math.round(snr)} dB` : "",
		hasLink ? `链路 ${formatLinkRate(client.link_rate)}` : "",
		hasRetries ? `重传 ${Number(client.retries).toLocaleString("en-US")} 次` : "",
	]
		.filter(Boolean)
		.join(" · ");

	if (finite(client.quality)) {
		const score = Math.round(clamp(Number(client.quality), 0, 100));
		const band = qualityScoreLabel(score);
		return {
			score,
			...band,
			source: "reported",
			snr,
			detail: `设备上报质量分 ${score}/100${metricsText ? `（${metricsText}）` : ""}`,
		};
	}

	const wifiLike =
		client.kind === "wifi" ||
		hasSignal ||
		!!client.band ||
		!!client.radio;
	if (!wifiLike || (!hasSignal && !hasLink && !hasRetries)) {
		return {
			score: null,
			label: DASH,
			grade: "none",
			tone: "none",
			source: "none",
			snr,
			detail: "无 Wi-Fi 信号/链路指标，不估算质量分",
		};
	}

	const parts: { weight: number; value: number }[] = [];
	if (snr != null) {
		// SNR 0 dB 记 0 分，40 dB 及以上记满分；缺噪声时按 -95 dBm 底噪估算。
		parts.push({ weight: 0.45, value: (clamp(snr, 0, 40) / 40) * 100 });
	}
	if (hasLink) {
		parts.push({ weight: 0.35, value: linkRateScore(Number(client.link_rate)) });
	}
	if (hasRetries) {
		parts.push({ weight: 0.2, value: retryHealthScore(Number(client.retries)) });
	}
	const weightSum = parts.reduce((sum, p) => sum + p.weight, 0);
	let score = Math.round(
		parts.reduce((sum, p) => sum + p.weight * p.value, 0) / (weightSum || 1),
	);
	score = clamp(score, 0, 100);

	let bottleneck = "";
	if (hasLink && Number(client.link_rate) < 20_000_000) {
		score = Math.min(score, 39);
		bottleneck = "；受 20 Mbit/s 以下极低链路速率限制";
	} else if (hasRetries && Number(client.retries) >= 250_000) {
		score = Math.min(score, 39);
		bottleneck = "；受严重重传限制";
	} else if (hasLink && Number(client.link_rate) < 54_000_000) {
		score = Math.min(score, 59);
		bottleneck = "；受 54 Mbit/s 以下低链路速率限制";
	}

	const band = qualityScoreLabel(score);
	const noiseNote =
		hasSignal && !hasNoise ? "，底噪缺失按 -95 dBm 估算" : "";
	return {
		score,
		...band,
		source: "estimated",
		snr,
		detail: `本地估算质量分 ${score}/100${metricsText ? `（${metricsText}${noiseNote}）` : ""}${bottleneck}`,
	};
}

export const clientQualityScore = wifiQualityScore;

export type AnomalyKey = "low_link" | "high_retry" | "weak_signal";

export interface ClientAnomaly {
	key: AnomalyKey;
	label: string;
	hint: string;
}

// 真实无线异常：低协商速率、高重传与弱信号；阈值与实网问题样本对齐。
export function clientAnomalies(client: OpenWrtClient): ClientAnomaly[] {
	const out: ClientAnomaly[] = [];
	const wifiLike =
		client.kind === "wifi" ||
		finite(client.signal) ||
		!!client.band ||
		!!client.radio;
	if (
		wifiLike &&
		finite(client.link_rate) &&
		client.link_rate > 0 &&
		client.link_rate < 54_000_000
	) {
		out.push({
			key: "low_link",
			label: "链路速率低",
			hint: `协商链路速率仅 ${formatLinkRate(client.link_rate)}（低于 54 Mbit/s），可能受干扰或远距离降速影响`,
		});
	}
	const retryRatio = finite(client.retry_ratio) ? Number(client.retry_ratio) : null;
	const retryRate = finite(client.retry_rate) ? Number(client.retry_rate) : null;
	if (
		(finite(client.retries) && client.retries >= 10_000) ||
		(retryRatio !== null && retryRatio >= 0.1) ||
		(retryRate !== null && retryRate >= 50)
	) {
		const reason = finite(client.retries)
			? `累计重传 ${Number(client.retries).toLocaleString("en-US")} 次`
			: retryRatio !== null
				? `重传占比 ${(retryRatio * 100).toFixed(1)}%`
				: `重传速率 ${retryRate}/s`;
		out.push({
			key: "high_retry",
			label: "重传高",
			hint: `${reason}，无线重传偏高，建议检查干扰、距离或加密兼容性`,
		});
	}
	if (finite(client.signal) && client.signal <= -70) {
		out.push({
			key: "weak_signal",
			label: "信号弱",
			hint: `信号强度 ${formatSignal(client.signal)}（≤ -70 dBm），信号偏弱`,
		});
	}
	return out;
}

export function isBridgeAmbiguousWired(client: OpenWrtClient): boolean {
	if (client.kind !== "wired") return false;
	if (client.radio || client.band || finite(client.signal)) return false;
	const port = (client.port ?? "").trim();
	return !port || port.startsWith("br-");
}

export const BRIDGED_WIRED_HINT =
	"仅通过桥接转发表看到该设备可能位于 AP 下方";

export function connectionMedium(client: OpenWrtClient): {
	label: string;
	ambiguous: boolean;
	hint: string;
} {
	if (isBridgeAmbiguousWired(client)) {
		return { label: "有线 / 桥接", ambiguous: true, hint: BRIDGED_WIRED_HINT };
	}
	if (client.kind === "wired") {
		return {
			label: "有线",
			ambiguous: false,
			hint: client.port ? `直连有线端口 ${client.port}` : "有线接入",
		};
	}
	return {
		label: "Wi-Fi",
		ambiguous: false,
		hint: client.ssid ? `无线 SSID ${client.ssid}` : "无线接入",
	};
}

export type DeviceCategoryKey =
	| "smart_home"
	| "speaker"
	| "phone"
	| "tablet"
	| "laptop";

export const DEVICE_CATEGORIES: { key: DeviceCategoryKey; label: string }[] = [
	{ key: "smart_home", label: "智能家居" },
	{ key: "speaker", label: "智能音箱" },
	{ key: "phone", label: "手机" },
	{ key: "tablet", label: "平板电脑" },
	{ key: "laptop", label: "笔记本" },
];

const CATEGORY_LABELS = Object.fromEntries(
	DEVICE_CATEGORIES.map((c) => [c.key, c.label]),
) as Record<DeviceCategoryKey, string>;

// 按主机名关键字识别 IoT / 移动终端类别；平板优先于手机品牌关键字判断。
export function deviceCategory(
	client: Pick<OpenWrtClient, "name">,
): { key: DeviceCategoryKey; label: string } | null {
	const name = (client.name ?? "").trim().toLowerCase();
	if (!name) return null;
	let key: DeviceCategoryKey | null = null;
	if (/(?:^|[^a-z])pad(?:[^a-z]|$)|ipad/.test(name)) {
		key = "tablet";
	} else if (/soundbox|speaker|xiaoai/.test(name)) {
		key = "speaker";
	} else if (
		/yeelink|midea|yunmi|miio|lamp|bulb|purifier|_ac_|smart.?plug|curtain/.test(
			name,
		)
	) {
		key = "smart_home";
	} else if (/laptop|notebook|macbook|thinkpad/.test(name)) {
		key = "laptop";
	} else if (/iphone|redmi|oppo|vivo|xiaomi/.test(name)) {
		key = "phone";
	}
	return key ? { key, label: CATEGORY_LABELS[key] } : null;
}

export type ClientQuickFilter =
	| "all"
	| "online"
	| "offline"
	| "anomaly"
	| "weak_signal"
	| "unnamed";

export function matchesClientQuickFilter(
	client: OpenWrtClient,
	filter: ClientQuickFilter,
): boolean {
	switch (filter) {
		case "online":
			return !!client.online;
		case "offline":
			return !client.online;
		case "anomaly":
			return clientAnomalies(client).length > 0;
		case "weak_signal":
			return finite(client.signal) && client.signal <= -70;
		case "unnamed":
			return isUnnamedClient(client);
		default:
			return true;
	}
}

export type ClientSortKey =
	| "default"
	| "signal"
	| "retries"
	| "traffic"
	| "total"
	| "duration"
	| "seen"
	| "name";

const onlineRank = (c: OpenWrtClient) => (c.online ? 1 : 0);
const trafficOf = (c: OpenWrtClient) => (c.rx_rate ?? 0) + (c.tx_rate ?? 0);
const totalOf = (c: OpenWrtClient) => (c.rx_total ?? 0) + (c.tx_total ?? 0);
const durationOf = (c: OpenWrtClient) =>
	c.day?.summary?.online_seconds ?? c.today_online_seconds ?? 0;

export function sortOpenWrtClients(
	clients: OpenWrtClient[],
	sort: ClientSortKey,
): OpenWrtClient[] {
	return [...clients].sort((a, b) => {
		const byOnline = onlineRank(b) - onlineRank(a);
		if (byOnline && sort !== "total" && sort !== "seen") return byOnline;
		switch (sort) {
			case "signal": {
				const diff =
					(a.signal ?? -999) !== (b.signal ?? -999)
						? (b.signal ?? -999) - (a.signal ?? -999)
						: 0;
				if (diff) return diff;
				break;
			}
			case "retries": {
				const diff = (b.retries ?? -1) - (a.retries ?? -1);
				if (diff) return diff;
				break;
			}
			case "traffic": {
				const diff = trafficOf(b) - trafficOf(a);
				if (diff) return diff;
				break;
			}
			case "total": {
				const diff = totalOf(b) - totalOf(a);
				if (diff) return diff;
				return byOnline || a.mac.localeCompare(b.mac);
			}
			case "duration": {
				const diff = durationOf(b) - durationOf(a);
				if (diff) return diff;
				break;
			}
			case "seen":
				return b.last_seen - a.last_seen || byOnline;
			case "name":
				return (
					clientDisplayName(a).localeCompare(
						clientDisplayName(b),
						"zh-CN",
					) || a.mac.localeCompare(b.mac)
				);
			default: {
				const diff = trafficOf(b) - trafficOf(a);
				if (diff) return diff;
				break;
			}
		}
		return byOnline || a.mac.localeCompare(b.mac);
	});
}

export interface CollectionGap {
	start: number;
	end: number;
	seconds: number;
}

// 优先使用接口下发的 gaps；后端尚未下发时从各客户端当日 unknown 段合并出真实采集空洞。
export function collectionGaps(
	data: Pick<OpenWrtDashboardData, "gaps" | "clients">,
): CollectionGap[] {
	if (Array.isArray(data.gaps) && data.gaps.length > 0) {
		const seen = new Set<string>();
		const out: CollectionGap[] = [];
		for (const raw of data.gaps) {
			const start = Number(raw.started_at ?? raw.start ?? 0);
			const endRaw = Number(raw.ended_at ?? raw.end ?? 0);
			const end =
				endRaw > 0
					? endRaw
					: raw.duration != null
						? start + Number(raw.duration)
						: 0;
			if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)
				continue;
			const key = `${start}:${end}`;
			if (seen.has(key)) continue;
			seen.add(key);
			out.push({ start, end, seconds: end - start });
		}
		return out.sort((a, b) => b.start - a.start);
	}

	const intervals: { start: number; end: number }[] = [];
	for (const client of data.clients ?? []) {
		for (const seg of client.day?.segments ?? []) {
			if (seg.kind !== "unknown" || seg.end <= seg.start) continue;
			intervals.push({ start: seg.start, end: seg.end });
		}
	}
	intervals.sort((a, b) => a.start - b.start);
	const merged: { start: number; end: number }[] = [];
	for (const item of intervals) {
		const last = merged[merged.length - 1];
		if (last && item.start <= last.end) {
			last.end = Math.max(last.end, item.end);
		} else {
			merged.push({ ...item });
		}
	}
	return merged
		.map((g) => ({ ...g, seconds: g.end - g.start }))
		.sort((a, b) => b.start - a.start);
}
