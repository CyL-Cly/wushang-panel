import { describe, expect, it } from "vitest";

import {
	bandLabel,
	clockArcPath,
	clockArcs,
	DASH,
	formatBytes,
	formatClockTime,
	formatDuration,
	formatLinkRate,
	formatPercent,
	formatRate,
	formatSignal,
	percentOf,
	signalQuality,
	sparkArea,
	sparkPath,
} from "@/panel/openwrt-format";

describe("OpenWrt 指标格式化", () => {
	it("把固件未提供的指标显示为破折号", () => {
		expect(formatRate(undefined)).toBe(DASH);
		expect(formatRate(null)).toBe(DASH);
		expect(formatBytes(undefined)).toBe(DASH);
		expect(formatSignal(undefined)).toBe(DASH);
		expect(formatLinkRate(undefined)).toBe(DASH);
		expect(formatPercent(undefined)).toBe(DASH);
		expect(formatDuration(undefined)).toBe(DASH);
		expect(signalQuality(undefined).label).toBe(DASH);
		expect(percentOf(undefined, 100)).toBeNull();
		expect(percentOf(1, 0)).toBeNull();
	});

	it("按二进制单位格式化速率与容量", () => {
		expect(formatRate(0)).toBe("0 B/s");
		expect(formatRate(512)).toBe("512 B/s");
		expect(formatRate(1024 * 1024 * 12.5)).toBe("12.5 MB/s");
		expect(formatBytes(1024 ** 3 * 2)).toBe("2.0 GB");
	});

	it("格式化时长与信号", () => {
		expect(formatDuration(45)).toBe("45 秒");
		expect(formatDuration(3600 + 12 * 60)).toBe("1 小时 12 分");
		expect(formatDuration(86400 * 2 + 3600 * 3)).toBe("2 天 3 小时");
		expect(formatSignal(-52.4)).toBe("-52 dBm");
		expect(formatLinkRate(866_700_000)).toBe("867 Mbit/s");
	});

	it("按信号强度给出体验档位", () => {
		expect(signalQuality(-50)).toEqual({ label: "优秀", tone: "good" });
		expect(signalQuality(-60)).toEqual({ label: "良好", tone: "fair" });
		expect(signalQuality(-75)).toEqual({ label: "较弱", tone: "poor" });
	});

	it("识别频段", () => {
		expect(bandLabel("2g")).toBe("2.4 GHz");
		expect(bandLabel("5g")).toBe("5 GHz");
		expect(bandLabel("6g")).toBe("6 GHz");
		expect(bandLabel("")).toBe(DASH);
	});
});

describe("OpenWrt 在线时钟", () => {
	const dayStart = 0;
	const dayEnd = 86400;

	it("把时间段裁剪并归一化到一天之内", () => {
		const arcs = clockArcs(
			[
				{ start: -100, end: 21600, kind: "online" },
				{ start: 21600, end: 43200, kind: "unknown" },
				{ start: 86400, end: 90000, kind: "online" },
			],
			dayStart,
			dayEnd,
		);
		expect(arcs).toEqual([
			{ from: 0, to: 0.25, kind: "online" },
			{ from: 0.25, to: 0.5, kind: "unknown" },
		]);
	});

	it("窗口非法或没有交集时不产生弧段", () => {
		expect(clockArcs([], dayStart, dayEnd)).toEqual([]);
		expect(
			clockArcs([{ start: 10, end: 20, kind: "online" }], 100, 100),
		).toEqual([]);
		expect(
			clockArcs([{ start: 10, end: 20, kind: "online" }], 100, 200),
		).toEqual([]);
	});

	it("整圈与半圈都能生成路径", () => {
		expect(clockArcPath(0, 1, 100, 100, 80)).toContain("A 80 80");
		expect(clockArcPath(0, 0.5, 100, 100, 80)).toContain("A 80 80");
		// 0 点在正上方：起点坐标应在圆心正上方。
		expect(clockArcPath(0, 0.25, 100, 100, 80).startsWith("M 100")).toBe(true);
	});
});

describe("OpenWrt 实时曲线", () => {
	it("没有数据时不画线", () => {
		expect(sparkPath([], 100, 40, 10)).toBe("");
		expect(sparkArea([], 100, 40, 10)).toBe("");
	});

	it("按最大值缩放并从左下角开始", () => {
		const path = sparkPath([0, 10], 100, 40, 10);
		expect(path.startsWith("M 0.00 40.00")).toBe(true);
		expect(path).toContain("L 100.00 0.00");
		expect(sparkArea([0, 10], 100, 40, 10).endsWith("Z")).toBe(true);
	});

	it("超出最大值的数据被截断在顶部", () => {
		expect(sparkPath([0, 999], 100, 40, 10)).toContain("L 100.00 0.00");
	});
});

describe("时间显示", () => {
	it("按面板时区渲染时刻", () => {
		expect(formatClockTime(0, "UTC")).toBe("00:00");
		expect(formatClockTime(3600 * 8, "Asia/Shanghai")).toBe("16:00");
	});
});
