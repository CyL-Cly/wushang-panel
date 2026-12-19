// OpenWrt 仪表盘的纯函数：格式化、缺失值处理与 24 小时时钟的几何计算。
// 固件无法提供的指标一律显示为 "—"，不做任何推测。

import type { OpenWrtSegment, OpenWrtSegmentKind } from "./openwrt-types";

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
	if (to - from >= 0.9999) {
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
