import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	clampWindow,
	computeYMax,
	estimateMinSpan,
	formatAxisTime,
	niceCeil,
	TrendChart,
	visibleYPeak,
} from "@/panel/TrendChart";
import type { MetricDataPoint } from "@/types/nezha-api";

const END = Date.UTC(2026, 11, 20, 12, 0, 0);
const HOUR = 3_600_000;

function makeRect(width = 640, height = 240): DOMRect {
	return {
		x: 0,
		y: 0,
		left: 0,
		top: 0,
		right: width,
		bottom: height,
		width,
		height,
		toJSON: () => ({}),
	} as DOMRect;
}

function makeSpikeDataset(): MetricDataPoint[] {
	// 61 points over 1 hour: 90% spike in the first half, ~10% in the second half.
	const start = END - HOUR;
	const pts: MetricDataPoint[] = [];
	for (let i = 0; i <= 60; i++) {
		const ts = start + i * 60_000;
		const value = i <= 25 ? (i === 10 ? 90 : 50) : i % 2 === 0 ? 10 : 8;
		pts.push({ ts, value });
	}
	return pts;
}

function dispatchTouchEvent(
	target: Element,
	type: "touchstart" | "touchmove" | "touchend" | "touchcancel",
	touches: Array<{ clientX: number; clientY: number }>,
): Event {
	const ev = new Event(type, { bubbles: true, cancelable: true });
	Object.defineProperty(ev, "touches", { value: touches });
	Object.defineProperty(ev, "changedTouches", { value: touches });
	act(() => {
		target.dispatchEvent(ev);
	});
	return ev;
}

function mockCanvasRect(container: HTMLElement, width = 640, height = 240) {
	const canvas = container.querySelector(".detail-trend-canvas") as HTMLElement;
	vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(
		makeRect(width, height),
	);
	return canvas;
}

function renderTrend(
	overrides: Partial<React.ComponentProps<typeof TrendChart>> = {},
) {
	const result = render(
		<TrendChart
			points={makeSpikeDataset()}
			end={END}
			span={HOUR}
			rangeLabel="1 小时"
			format={(v) => `${+v.toFixed(1)}%`}
			scaleMode="percent"
			empty="该时段暂无采样"
			{...overrides}
		/>,
	);
	return result;
}

afterEach(() => {
	vi.useRealTimers();
});

describe("TrendChart helpers", () => {
	it("computes nice ceilings cleanly", () => {
		expect(niceCeil(0)).toBe(1);
		expect(niceCeil(Number.NaN)).toBe(1);
		expect(niceCeil(10)).toBe(10);
		expect(niceCeil(11)).toBe(12);
		expect(niceCeil(88)).toBe(100);
		expect(niceCeil(0.27)).toBeCloseTo(0.32, 6);
	});

	it("computes Y max across all scale modes", () => {
		expect(computeYMax(0, "number")).toBe(1);
		expect(computeYMax(92, "percent")).toBe(100);
		expect(computeYMax(120, "percent")).toBe(120);
		expect(computeYMax(512, "ratio", 1024)).toBe(614.4);
		expect(computeYMax(990, "ratio", 1024)).toBe(1024);
		expect(computeYMax(1500, "bytes")).toBeCloseTo(1.6 * 1024, 6);
		expect(computeYMax(2 * 1024 ** 2, "bytes")).toBe(2 * 1024 ** 2);
		expect(computeYMax(0, "bytes", 1024 ** 3)).toBe(1024 ** 3);
		expect(computeYMax(18, "number")).toBe(20);
	});

	it("calculates visibleYPeak with linear boundary interpolation", () => {
		const segs: MetricDataPoint[][] = [
			[
				{ ts: 0, value: 0 },
				{ ts: 100, value: 100 },
				{ ts: 200, value: 20 },
			],
		];
		expect(visibleYPeak(segs, 25, 75, 999)).toBeCloseTo(75, 6);
		expect(visibleYPeak(segs, 100, 150, 999)).toBe(100);
		expect(visibleYPeak(segs, 300, 400, 42)).toBe(42);
		expect(visibleYPeak([[{ ts: 50, value: 0 }]], 0, 100, 42)).toBe(0);
	});

	it("estimates min span and clamps zoom windows", () => {
		expect(estimateMinSpan([{ ts: 0, value: 1 }], HOUR, 120_000)).toBe(HOUR);
		const dense = [
			{ ts: 0, value: 1 },
			{ ts: 30_000, value: 2 },
			{ ts: 60_000, value: 3 },
		];
		expect(estimateMinSpan(dense, HOUR, 120_000)).toBe(120_000);
		const sparse = [
			{ ts: 0, value: 1 },
			{ ts: 500_000, value: 2 },
		];
		expect(estimateMinSpan(sparse, HOUR, 120_000)).toBe(180_000);

		expect(clampWindow(0, 1000, 0, 1000, 1000)).toBeNull();
		expect(clampWindow(0, 996, 0, 1000, 100)).toBeNull();
		expect(clampWindow(-200, 100, 0, 1000, 100)).toEqual({
			start: 0,
			end: 300,
		});
		expect(clampWindow(900, 1300, 0, 1000, 100)).toEqual({
			start: 600,
			end: 1000,
		});
	});

	it("formats axis time according to visible span", () => {
		expect(formatAxisTime(Number.NaN, 60_000)).toBe("—");
		expect(formatAxisTime(END, 5 * 60_000)).toMatch(/^\d{2}:\d{2}:\d{2}$/);
		expect(formatAxisTime(END, 2 * HOUR)).toMatch(/^\d{2}:\d{2}$/);
		expect(formatAxisTime(END, 5 * 24 * HOUR)).toMatch(
			/^\d{2}\/\d{2} \d{2}:\d{2}$/,
		);
		expect(formatAxisTime(END, 20 * 24 * HOUR)).toMatch(/^\d{2}\/\d{2}$/);
	});
});

describe("TrendChart interactions", () => {
	it("renders empty state when no samples fall inside the window", () => {
		renderTrend({ points: [{ ts: END - 10 * HOUR, value: 50 }] });
		expect(screen.getByText("该时段暂无采样")).toBeVisible();
		expect(screen.getByText("1 小时前")).toBeVisible();
		expect(screen.getByText("现在")).toBeVisible();
	});

	it("renders gap-split segments and endpoint markers", () => {
		const pts: MetricDataPoint[] = [
			{ ts: END - 50 * 60_000, value: 20 },
			{ ts: END - 49 * 60_000, value: 30 },
			{ ts: END - 10 * 60_000, value: 40 },
		];
		const { container } = renderTrend({ points: pts });
		expect(screen.getByRole("img", { name: /共 3 个样本/ })).toBeVisible();
		expect(container.querySelectorAll("circle").length).toBeGreaterThanOrEqual(
			3,
		);
	});

	it("zooms with mouse wheel and auto-adjusts Y height after debounce", () => {
		vi.useFakeTimers();
		const { container } = renderTrend();
		const canvas = mockCanvasRect(container);
		const svg = screen.getByRole("img");

		expect(svg).toHaveAttribute("data-zoomed", "false");
		expect(Number(svg.getAttribute("data-y-max"))).toBe(100);

		// Zoom in multiple steps anchored on the right (low-value) half.
		for (let i = 0; i < 6; i++) {
			const wheel = new WheelEvent("wheel", {
				deltaY: -180,
				clientX: 560,
				clientY: 120,
				bubbles: true,
				cancelable: true,
			});
			act(() => {
				canvas.dispatchEvent(wheel);
			});
			expect(wheel.defaultPrevented).toBe(true);
		}

		expect(svg).toHaveAttribute("data-zoomed", "true");
		// During wheel zoom, Y max must remain at 100 until the debounce fires.
		expect(Number(svg.getAttribute("data-y-max"))).toBe(100);
		expect(screen.getByRole("button", { name: "重置缩放" })).toBeVisible();

		act(() => {
			vi.advanceTimersByTime(180);
		});
		expect(Number(svg.getAttribute("data-y-max"))).toBeLessThanOrEqual(20);

		// Zooming back out restores full window.
		for (let i = 0; i < 8; i++) {
			act(() => {
				canvas.dispatchEvent(
					new WheelEvent("wheel", {
						deltaY: 220,
						clientX: 320,
						clientY: 120,
						bubbles: true,
						cancelable: true,
					}),
				);
			});
		}
		act(() => {
			vi.advanceTimersByTime(180);
		});
		expect(svg).toHaveAttribute("data-zoomed", "false");
		expect(Number(svg.getAttribute("data-y-max"))).toBe(100);
	});

	it("resets zoom on reset button click and double click", () => {
		vi.useFakeTimers();
		const { container } = renderTrend();
		const canvas = mockCanvasRect(container);
		const svg = screen.getByRole("img");

		for (let i = 0; i < 4; i++) {
			act(() => {
				canvas.dispatchEvent(
					new WheelEvent("wheel", {
						deltaY: -200,
						clientX: 540,
						bubbles: true,
						cancelable: true,
					}),
				);
			});
		}
		act(() => {
			vi.advanceTimersByTime(180);
		});
		expect(svg).toHaveAttribute("data-zoomed", "true");

		fireEvent.click(screen.getByRole("button", { name: "重置缩放" }));
		expect(svg).toHaveAttribute("data-zoomed", "false");
		expect(Number(svg.getAttribute("data-y-max"))).toBe(100);

		for (let i = 0; i < 4; i++) {
			act(() => {
				canvas.dispatchEvent(
					new WheelEvent("wheel", {
						deltaY: -200,
						clientX: 540,
						bubbles: true,
						cancelable: true,
					}),
				);
			});
		}
		fireEvent.doubleClick(canvas);
		expect(svg).toHaveAttribute("data-zoomed", "false");
	});

	it("pans horizontally with mouse drag and trackpad deltaX while zoomed", () => {
		vi.useFakeTimers();
		const { container } = renderTrend();
		const canvas = mockCanvasRect(container);
		const svg = screen.getByRole("img");

		// Zoom in to a ~25 minute window anchored on the right (low-value) half.
		for (let i = 0; i < 2; i++) {
			act(() => {
				canvas.dispatchEvent(
					new WheelEvent("wheel", {
						deltaY: -200,
						clientX: 580,
						bubbles: true,
						cancelable: true,
					}),
				);
			});
		}
		act(() => {
			vi.advanceTimersByTime(180);
		});
		const startBefore = Number(svg.getAttribute("data-view-start"));
		expect(Number(svg.getAttribute("data-y-max"))).toBeLessThanOrEqual(20);

		// Drag right to pan backward toward the spike region.
		fireEvent.pointerDown(canvas, {
			button: 0,
			pointerId: 1,
			pointerType: "mouse",
			clientX: 120,
		});
		expect(canvas).toHaveAttribute("data-dragging", "true");
		fireEvent.pointerMove(canvas, {
			pointerId: 1,
			pointerType: "mouse",
			clientX: 600,
		});
		fireEvent.pointerUp(canvas, {
			pointerId: 1,
			pointerType: "mouse",
			clientX: 600,
		});
		expect(canvas).toHaveAttribute("data-dragging", "false");
		const startAfterDrag = Number(svg.getAttribute("data-view-start"));
		expect(startAfterDrag).toBeLessThan(startBefore);

		// Horizontal trackpad scroll pans further.
		const wheelX = new WheelEvent("wheel", {
			deltaX: -180,
			deltaY: 0,
			bubbles: true,
			cancelable: true,
		});
		act(() => {
			canvas.dispatchEvent(wheelX);
		});
		expect(wheelX.defaultPrevented).toBe(true);

		act(() => {
			vi.advanceTimersByTime(180);
		});
		expect(Number(svg.getAttribute("data-y-max"))).toBeGreaterThanOrEqual(50);
	});

	it("supports two-finger pinch zoom and single-finger pan/scroll on touch", () => {
		vi.useFakeTimers();
		const { container } = renderTrend();
		const canvas = mockCanvasRect(container);
		const svg = screen.getByRole("img");

		// Two-finger pinch apart on the right (low-value) region.
		const startPinch = dispatchTouchEvent(canvas, "touchstart", [
			{ clientX: 500, clientY: 120 },
			{ clientX: 540, clientY: 120 },
		]);
		expect(startPinch.defaultPrevented).toBe(true);

		const movePinch = dispatchTouchEvent(canvas, "touchmove", [
			{ clientX: 380, clientY: 120 },
			{ clientX: 620, clientY: 120 },
		]);
		expect(movePinch.defaultPrevented).toBe(true);
		dispatchTouchEvent(canvas, "touchend", []);

		expect(svg).toHaveAttribute("data-zoomed", "true");
		const viewStartAfterPinch = Number(svg.getAttribute("data-view-start"));

		act(() => {
			vi.advanceTimersByTime(180);
		});
		expect(Number(svg.getAttribute("data-y-max"))).toBeLessThanOrEqual(20);

		// Single-finger horizontal drag pans while zoomed.
		dispatchTouchEvent(canvas, "touchstart", [{ clientX: 300, clientY: 120 }]);
		const panMove = dispatchTouchEvent(canvas, "touchmove", [
			{ clientX: 380, clientY: 122 },
		]);
		expect(panMove.defaultPrevented).toBe(true);
		dispatchTouchEvent(canvas, "touchend", []);
		expect(Number(svg.getAttribute("data-view-start"))).toBeLessThan(
			viewStartAfterPinch,
		);

		// Single-finger vertical drag lets page scroll normally.
		dispatchTouchEvent(canvas, "touchstart", [{ clientX: 300, clientY: 100 }]);
		const scrollMove = dispatchTouchEvent(canvas, "touchmove", [
			{ clientX: 301, clientY: 140 },
		]);
		expect(scrollMove.defaultPrevented).toBe(false);
		dispatchTouchEvent(canvas, "touchend", []);
	});

	it("shows and hides hover tooltip with mouse pointer", () => {
		const { container } = renderTrend();
		const canvas = mockCanvasRect(container);

		expect(container.querySelector("output")).toBeNull();
		fireEvent.pointerMove(canvas, {
			pointerType: "mouse",
			clientX: 320,
			clientY: 100,
		});
		const tip = container.querySelector("output");
		expect(tip).not.toBeNull();
		expect(tip?.textContent).toMatch(/%/);

		fireEvent.pointerLeave(canvas);
		expect(container.querySelector("output")).toBeNull();
	});

	it("uses formatTooltip for aria-label and hover tooltip while keeping format for Y-axis ticks", () => {
		const pts: MetricDataPoint[] = [
			{ ts: END - 30 * 60_000, value: 256 * 1024 ** 2 },
			{ ts: END - 10 * 60_000, value: 512 * 1024 ** 2 },
		];
		const formatAxis = (v: number) => `${Math.round(v / 1024 ** 2)} MB`;
		const formatTip = (v: number) =>
			`${Math.round(v / 1024 ** 2)} MB / 1 GB (${Math.round((v / 1024 ** 3) * 100)}%)`;
		const { container } = renderTrend({
			points: pts,
			scaleMode: "bytes",
			total: 1024 ** 3,
			format: formatAxis,
			formatTooltip: formatTip,
		});
		const svg = screen.getByRole("img");
		expect(svg).toHaveAttribute(
			"aria-label",
			expect.stringContaining("512 MB / 1 GB (50%)"),
		);
		const yLabels = Array.from(
			container.querySelectorAll(".trend-axis-label"),
		).map((el) => el.textContent);
		expect(yLabels.some((l) => l?.endsWith("MB"))).toBe(true);
		expect(yLabels.some((l) => l?.includes("/ 1 GB"))).toBe(false);

		const canvas = mockCanvasRect(container);
		fireEvent.pointerMove(canvas, {
			pointerType: "mouse",
			clientX: 500,
			clientY: 120,
		});
		const tip = container.querySelector("output");
		expect(tip?.textContent).toContain("512 MB / 1 GB (50%)");
	});

	it("allows single-finger horizontal scrub tooltip when unzoomed", () => {
		const { container } = renderTrend();
		const canvas = mockCanvasRect(container);

		dispatchTouchEvent(canvas, "touchstart", [{ clientX: 300, clientY: 120 }]);
		const scrubMove = dispatchTouchEvent(canvas, "touchmove", [
			{ clientX: 360, clientY: 122 },
		]);
		expect(scrubMove.defaultPrevented).toBe(true);
		expect(container.querySelector("output")).not.toBeNull();
		dispatchTouchEvent(canvas, "touchend", []);
	});

	it("overlays multiple series with a legend and per-series tooltip", () => {
		const start = END - HOUR;
		const series = [
			{
				name: "cpu_thermal",
				points: [
					{ ts: start + 60_000, value: 61 },
					{ ts: start + 120_000, value: 62 },
				],
			},
			{
				name: "mt7915_phy0",
				points: [
					{ ts: start + 60_000, value: 55 },
					{ ts: start + 120_000, value: 56 },
				],
			},
		];
		const { container } = renderTrend({ points: [], series });
		const svg = screen.getByRole("img");
		expect(svg).toHaveAttribute(
			"aria-label",
			expect.stringContaining("2 条曲线"),
		);

		const legend = container.querySelector(".detail-trend-legend");
		expect(legend?.textContent).toContain("cpu_thermal");
		expect(legend?.textContent).toContain("mt7915_phy0");
		// 每条序列一条折线
		expect(container.querySelectorAll('path[fill="none"]')).toHaveLength(2);

		const canvas = mockCanvasRect(container);
		fireEvent.pointerMove(canvas, {
			pointerType: "mouse",
			clientX: 120,
			clientY: 100,
		});
		const tip = container.querySelector("output");
		expect(tip?.textContent).toContain("cpu_thermal");
		expect(tip?.textContent).toContain("mt7915_phy0");
		expect(tip?.textContent).toMatch(/6[12]/);
		expect(tip?.textContent).toMatch(/5[56]/);
	});

	it("keeps Y max synced when polled data updates while zoomed", () => {
		vi.useFakeTimers();
		const pts = makeSpikeDataset();
		const { container, rerender } = renderTrend({ points: pts });
		const canvas = mockCanvasRect(container);
		const svg = screen.getByRole("img");

		for (let i = 0; i < 6; i++) {
			act(() => {
				canvas.dispatchEvent(
					new WheelEvent("wheel", {
						deltaY: -200,
						clientX: 580,
						bubbles: true,
						cancelable: true,
					}),
				);
			});
		}
		act(() => {
			vi.advanceTimersByTime(180);
		});
		expect(Number(svg.getAttribute("data-y-max"))).toBeLessThanOrEqual(20);

		const nextPts = pts.map((p) =>
			p.ts >= END - 15 * 60_000 ? { ...p, value: 78 } : p,
		);
		rerender(
			<TrendChart
				points={nextPts}
				end={END}
				span={HOUR}
				rangeLabel="1 小时"
				format={(v) => `${+v.toFixed(1)}%`}
				scaleMode="percent"
				empty="该时段暂无采样"
			/>,
		);
		expect(Number(svg.getAttribute("data-y-max"))).toBeGreaterThanOrEqual(78);
	});
});
