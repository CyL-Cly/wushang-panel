import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { MetricDataPoint } from "@/types/nezha-api";

export type ScaleMode = "number" | "percent" | "bytes" | "ratio";

export interface TrendSeries {
	name: string;
	points: MetricDataPoint[];
}

export interface ZoomWindow {
	start: number;
	end: number;
}

export interface TrendChartProps {
	points: MetricDataPoint[];
	/** 多序列叠加；为空时退化为单序列（points）。 */
	series?: TrendSeries[];
	end: number;
	span: number;
	rangeLabel: string;
	format: (value: number) => string;
	formatTooltip?: (value: number) => string;
	scaleMode: ScaleMode;
	total?: number;
	empty: string;
	/** 显示最低/最高/平均/最新摘要胶囊；多序列时默认开启。 */
	showSummary?: boolean;
}

export interface TrendSummary {
	min: number | null;
	max: number | null;
	avg: number | null;
	latest: number | null;
	latestTs: number | null;
	count: number;
}

const SERIES_COLORS = [
	"var(--blue)",
	"var(--orange)",
	"var(--purple)",
	"var(--teal)",
	"var(--green)",
];

const NICE_STEPS = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
const DEFAULT_WIDTH = 640;
const DEFAULT_HEIGHT = 240;
const Y_MAX_DEBOUNCE_MS = 180;
const MIN_PINCH_DIST = 12;
const TOUCH_LOCK_PX = 6;
const MIN_SPAN_FLOOR_MS = 60_000;

const pad2 = (n: number) => (n < 10 ? `0${n}` : String(n));
const clamp = (v: number, lo: number, hi: number) =>
	Math.max(lo, Math.min(hi, v));

const formatTime = (t: number) =>
	t > 0 ? new Date(t).toLocaleString("zh-CN", { hour12: false }) : "—";

function roundClean(value: number): number {
	return Number(value.toPrecision(12));
}

export function niceCeil(raw: number, steps = 4): number {
	if (!Number.isFinite(raw) || raw <= 0) return 1;
	const safeSteps = Math.max(1, steps);
	const rawStep = raw / safeSteps;
	const mag = 10 ** Math.floor(Math.log10(rawStep));
	const norm = rawStep / mag;
	const mult = NICE_STEPS.find((m) => m >= norm - 1e-12) ?? 10;
	return roundClean(mult * mag * safeSteps);
}

export function computeYMax(
	rawMax: number,
	scaleMode: ScaleMode,
	total?: number,
): number {
	if (!Number.isFinite(rawMax) || rawMax <= 0) {
		if (scaleMode === "bytes" && total && total > 0) {
			return computeYMax(total, "bytes");
		}
		return 1;
	}
	if (scaleMode === "ratio" && total && total > 0) {
		const pct = (rawMax / total) * 100;
		const nicePct = niceCeil(pct, 4);
		const clampedPct = pct <= 100 ? Math.min(nicePct, 100) : nicePct;
		return roundClean((clampedPct / 100) * total);
	}
	if (scaleMode === "percent") {
		const nice = niceCeil(rawMax, 4);
		return rawMax <= 100 ? Math.min(nice, 100) : nice;
	}
	if (scaleMode === "bytes") {
		let unit = 1;
		for (let k = 0; k < 5 && rawMax / unit >= 1024; k++) {
			unit *= 1024;
		}
		return roundClean(niceCeil(rawMax / unit, 4) * unit);
	}
	return niceCeil(rawMax, 4);
}

export function visibleYPeak(
	segments: MetricDataPoint[][],
	viewStart: number,
	viewEnd: number,
	fallback: number,
): number {
	let max = 0;
	let foundAny = false;
	const include = (v: number) => {
		if (!Number.isFinite(v)) return;
		foundAny = true;
		if (v > max) max = v;
	};
	for (const seg of segments) {
		for (let i = 0; i < seg.length; i++) {
			const p = seg[i];
			if (p.ts >= viewStart && p.ts <= viewEnd) {
				include(p.value);
			}
			if (i > 0) {
				const a = seg[i - 1];
				const b = p;
				const dt = b.ts - a.ts;
				if (dt > 0) {
					if (a.ts < viewStart && b.ts > viewStart) {
						include(a.value + ((viewStart - a.ts) / dt) * (b.value - a.value));
					}
					if (a.ts < viewEnd && b.ts > viewEnd) {
						include(a.value + ((viewEnd - a.ts) / dt) * (b.value - a.value));
					}
				}
			}
		}
	}
	if (max > 0) return max;
	return foundAny ? 0 : fallback;
}

export function estimateMinSpan(
	rows: MetricDataPoint[],
	fullSpan: number,
	gapMs: number,
): number {
	if (rows.length < 2) return fullSpan;
	const deltas: number[] = [];
	for (let i = 1; i < rows.length; i++) {
		const dt = rows[i].ts - rows[i - 1].ts;
		if (dt > 0 && dt <= gapMs) deltas.push(dt);
	}
	if (!deltas.length) {
		return Math.min(fullSpan, Math.max(MIN_SPAN_FLOOR_MS, fullSpan / 20));
	}
	deltas.sort((a, b) => a - b);
	const mid = Math.floor(deltas.length / 2);
	const median =
		deltas.length % 2 === 1 ? deltas[mid] : (deltas[mid - 1] + deltas[mid]) / 2;
	return Math.min(fullSpan, Math.max(median * 4, MIN_SPAN_FLOOR_MS));
}

/** 汇总当前可见（启用）序列在指定时间窗内的极值、均值与最新值，忽略无效/稀疏点。 */
export function computeTrendSummary(
	seriesPoints: MetricDataPoint[][],
	viewStart = Number.NEGATIVE_INFINITY,
	viewEnd = Number.POSITIVE_INFINITY,
): TrendSummary {
	let min = Number.POSITIVE_INFINITY;
	let max = Number.NEGATIVE_INFINITY;
	let sum = 0;
	let count = 0;
	let latest: number | null = null;
	let latestTs: number | null = null;
	for (const rows of seriesPoints) {
		for (const p of rows) {
			if (!p || !Number.isFinite(p.ts) || !Number.isFinite(p.value)) continue;
			if (p.ts < viewStart || p.ts > viewEnd) continue;
			if (p.value < min) min = p.value;
			if (p.value > max) max = p.value;
			sum += p.value;
			count++;
			if (latestTs === null || p.ts > latestTs) {
				latestTs = p.ts;
				latest = p.value;
			} else if (p.ts === latestTs && latest !== null && p.value > latest) {
				latest = p.value;
			}
		}
	}
	if (!count) {
		return {
			min: null,
			max: null,
			avg: null,
			latest: null,
			latestTs: null,
			count: 0,
		};
	}
	return {
		min,
		max,
		avg: sum / count,
		latest,
		latestTs,
		count,
	};
}

export function clampWindow(
	start: number,
	end: number,
	fullStart: number,
	fullEnd: number,
	minSpan: number,
): ZoomWindow | null {
	const fullSpan = fullEnd - fullStart;
	if (fullSpan <= 0 || minSpan >= fullSpan) return null;
	const width = clamp(end - start, minSpan, fullSpan);
	if (width >= fullSpan * 0.995) return null;
	let s = start;
	let e = s + width;
	if (s < fullStart) {
		s = fullStart;
		e = fullStart + width;
	}
	if (e > fullEnd) {
		e = fullEnd;
		s = fullEnd - width;
	}
	return { start: s, end: e };
}

export function formatAxisTime(ts: number, visibleSpan: number): string {
	const d = new Date(ts);
	if (Number.isNaN(d.getTime())) return "—";
	const hhmm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
	if (visibleSpan <= 10 * 60_000) {
		return `${hhmm}:${pad2(d.getSeconds())}`;
	}
	if (visibleSpan <= 36 * 3_600_000) {
		return hhmm;
	}
	const md = `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}`;
	if (visibleSpan <= 10 * 86_400_000) {
		return `${md} ${hhmm}`;
	}
	return md;
}

type TouchGesture =
	| {
			type: "pinch";
			dist: number;
			midX: number;
			startView: ZoomWindow;
	  }
	| {
			type: "single";
			mode: "undecided" | "pan" | "scrub" | "scroll";
			startX: number;
			startY: number;
			startView: ZoomWindow;
	  };

interface DragState {
	pointerId: number;
	startX: number;
	startView: ZoomWindow;
}

interface InteractionState {
	rows: MetricDataPoint[];
	segments: MetricDataPoint[][];
	fullStart: number;
	fullEnd: number;
	minSpan: number;
	viewStart: number;
	viewEnd: number;
	zoom: ZoomWindow | null;
	padLeft: number;
	plotW: number;
	boxWidth: number;
	applyZoom: (next: ZoomWindow | null) => void;
	updateHoverAtX: (xPx: number) => void;
	clearHover: () => void;
}

function findNearestByTs(
	rows: MetricDataPoint[],
	targetTs: number,
): MetricDataPoint | null {
	if (!rows.length) return null;
	let lo = 0;
	let hi = rows.length - 1;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (rows[mid].ts < targetTs) lo = mid + 1;
		else hi = mid;
	}
	if (lo > 0) {
		const prev = rows[lo - 1];
		const curr = rows[lo];
		return Math.abs(prev.ts - targetTs) <= Math.abs(curr.ts - targetTs)
			? prev
			: curr;
	}
	return rows[lo];
}

export function TrendChart({
	points,
	series,
	end,
	span,
	rangeLabel,
	format,
	formatTooltip,
	scaleMode,
	total,
	empty,
	showSummary,
}: TrendChartProps) {
	const tooltipFormat = formatTooltip ?? format;
	const id = useId();
	const gradId = `${id}-grad`;
	const clipId = `${id}-clip`;
	const boxRef = useRef<HTMLDivElement>(null);
	const tipRef = useRef<HTMLOutputElement>(null);
	const yMaxTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const dragRef = useRef<DragState | null>(null);
	const touchRef = useRef<TouchGesture | null>(null);

	const [boxSize, setBoxSize] = useState({
		width: DEFAULT_WIDTH,
		height: DEFAULT_HEIGHT,
	});
	const [zoom, setZoom] = useState<ZoomWindow | null>(null);
	const [committedYMax, setCommittedYMax] = useState<number | null>(null);
	const [hoveredTs, setHoveredTs] = useState<number | null>(null);
	const [dragging, setDragging] = useState(false);
	const [hiddenNames, setHiddenNames] = useState<string[]>([]);
	const [tipWidth, setTipWidth] = useState(0);

	const fullStart = end - span;
	const fullEnd = end;
	const gapMs = Math.max(120_000, span / 50);

	const tracks = useMemo(() => {
		const inputs: TrendSeries[] = series?.length
			? series
			: [{ name: "", points }];
		return inputs.map((input, index) => {
			const filtered = input.points
				.filter(
					(p) =>
						Number.isFinite(p.ts) &&
						Number.isFinite(p.value) &&
						p.ts >= fullStart &&
						p.ts <= fullEnd,
				)
				.sort((a, b) => a.ts - b.ts);
			const segs: MetricDataPoint[][] = [];
			for (let i = 0; i < filtered.length; i++) {
				if (!i || filtered[i].ts - filtered[i - 1].ts > gapMs) {
					segs.push([]);
				}
				segs[segs.length - 1].push(filtered[i]);
			}
			return {
				name: input.name,
				color: SERIES_COLORS[index % SERIES_COLORS.length],
				rows: filtered,
				segments: segs,
			};
		});
	}, [points, series, fullStart, fullEnd, gapMs]);

	const hiddenSet = useMemo(() => new Set(hiddenNames), [hiddenNames]);
	const activeTracks = useMemo(() => {
		const visible = tracks.filter((t) => !hiddenSet.has(t.name));
		return visible.length ? visible : tracks;
	}, [tracks, hiddenSet]);
	const activeNameSet = useMemo(
		() => new Set(activeTracks.map((t) => t.name)),
		[activeTracks],
	);

	const { rows, segments, fullPeak, fullYMax, minSpan } = useMemo(() => {
		const merged = activeTracks
			.flatMap((t) => t.rows)
			.sort((a, b) => a.ts - b.ts);
		const peak = merged.reduce((v, p) => Math.max(v, p.value), 0);
		return {
			rows: merged,
			segments: activeTracks.flatMap((t) => t.segments),
			fullPeak: peak,
			fullYMax: computeYMax(peak, scaleMode, total),
			minSpan: estimateMinSpan(merged, span, gapMs),
		};
	}, [activeTracks, scaleMode, total, span, gapMs]);

	const isMulti = tracks.length > 1;

	const hasRows = rows.length > 0;
	const segmentsRef = useRef(segments);
	const fullPeakRef = useRef(fullPeak);
	const scaleModeRef = useRef(scaleMode);
	const totalRef = useRef(total);
	const zoomRef = useRef(zoom);

	segmentsRef.current = segments;
	fullPeakRef.current = fullPeak;
	scaleModeRef.current = scaleMode;
	totalRef.current = total;
	zoomRef.current = zoom;

	const scheduleVisibleYMax = (nextZoom: ZoomWindow | null) => {
		if (yMaxTimerRef.current !== null) {
			clearTimeout(yMaxTimerRef.current);
			yMaxTimerRef.current = null;
		}
		yMaxTimerRef.current = setTimeout(() => {
			yMaxTimerRef.current = null;
			if (!nextZoom) {
				setCommittedYMax(null);
				return;
			}
			const peak = visibleYPeak(
				segmentsRef.current,
				nextZoom.start,
				nextZoom.end,
				fullPeakRef.current,
			);
			setCommittedYMax(
				computeYMax(peak, scaleModeRef.current, totalRef.current),
			);
		}, Y_MAX_DEBOUNCE_MS);
	};

	const applyZoom = (next: ZoomWindow | null) => {
		zoomRef.current = next;
		setZoom(next);
		scheduleVisibleYMax(next);
	};

	const resetZoom = () => {
		if (yMaxTimerRef.current !== null) {
			clearTimeout(yMaxTimerRef.current);
			yMaxTimerRef.current = null;
		}
		zoomRef.current = null;
		setZoom(null);
		setCommittedYMax(null);
	};

	useEffect(() => {
		return () => {
			if (yMaxTimerRef.current !== null) {
				clearTimeout(yMaxTimerRef.current);
				yMaxTimerRef.current = null;
			}
		};
	}, []);

	// Sync visible Y max when polled data refreshes while zoomed in
	useEffect(() => {
		const current = zoomRef.current;
		if (!current || yMaxTimerRef.current !== null) return;
		const clamped = clampWindow(
			current.start,
			current.end,
			fullStart,
			fullEnd,
			minSpan,
		);
		if (!clamped) {
			zoomRef.current = null;
			setZoom(null);
			setCommittedYMax(null);
			return;
		}
		if (clamped.start !== current.start || clamped.end !== current.end) {
			zoomRef.current = clamped;
			setZoom(clamped);
		}
		const peak = visibleYPeak(segments, clamped.start, clamped.end, fullPeak);
		setCommittedYMax(computeYMax(peak, scaleMode, total));
	}, [segments, fullPeak, scaleMode, total, fullStart, fullEnd, minSpan]);

	const viewStart = zoom
		? clamp(zoom.start, fullStart, Math.max(fullStart, fullEnd - minSpan))
		: fullStart;
	const viewEnd = zoom
		? clamp(zoom.end, Math.min(fullEnd, viewStart + minSpan), fullEnd)
		: fullEnd;
	const viewSpan = Math.max(1, viewEnd - viewStart);
	const isZoomed = zoom !== null;

	const toggleSeries = (name: string) => {
		setHiddenNames((prev) => {
			if (prev.includes(name)) return prev.filter((n) => n !== name);
			if (activeNameSet.size <= 1 && activeNameSet.has(name)) return prev;
			return [...prev, name];
		});
	};
	const isolateSeries = (name: string) => {
		setHiddenNames((prev) => {
			const others = tracks.map((t) => t.name).filter((n) => n !== name);
			const alreadySolo =
				others.length > 0 &&
				!prev.includes(name) &&
				others.every((n) => prev.includes(n));
			return alreadySolo ? [] : others;
		});
	};

	const summaryStats = useMemo(
		() =>
			computeTrendSummary(
				activeTracks.map((t) => t.rows),
				viewStart,
				viewEnd,
			),
		[activeTracks, viewStart, viewEnd],
	);

	const yMax = Math.max(Number.EPSILON, committedYMax ?? fullYMax);
	const yTicks = [0, 0.25, 0.5, 0.75, 1].map((r) => ({
		value: r * yMax,
		label: format(r * yMax),
	}));
	const maxLabelLen = yTicks.reduce(
		(acc, t) => Math.max(acc, t.label.length),
		0,
	);
	const padTop = 14;
	const padRight = 14;
	const padBottom = 26;
	const padLeft = clamp(maxLabelLen * 7 + 14, 46, 92);
	const plotW = Math.max(1, boxSize.width - padLeft - padRight);
	const plotH = Math.max(1, boxSize.height - padTop - padBottom);
	const bottomY = padTop + plotH;

	const xOf = (ts: number) => padLeft + ((ts - viewStart) / viewSpan) * plotW;
	const yOf = (val: number) =>
		bottomY - (clamp(val, 0, yMax * 1.02) / yMax) * plotH;

	const visibleRows = useMemo(
		() =>
			isZoomed
				? rows.filter((p) => p.ts >= viewStart && p.ts <= viewEnd)
				: rows,
		[rows, isZoomed, viewStart, viewEnd],
	);
	const visiblePeak = useMemo(
		() =>
			isZoomed
				? Math.max(0, visibleYPeak(segments, viewStart, viewEnd, 0))
				: fullPeak,
		[isZoomed, segments, viewStart, viewEnd, fullPeak],
	);

	const updateHoverAtX = (xPx: number) => {
		const targetTs =
			viewStart + clamp((xPx - padLeft) / plotW, 0, 1) * viewSpan;
		const hit = findNearestByTs(visibleRows, targetTs);
		setHoveredTs(hit ? hit.ts : null);
	};

	const clearHover = () => setHoveredTs(null);

	const stateRef = useRef<InteractionState>({
		rows,
		segments,
		fullStart,
		fullEnd,
		minSpan,
		viewStart,
		viewEnd,
		zoom,
		padLeft,
		plotW,
		boxWidth: boxSize.width,
		applyZoom,
		updateHoverAtX,
		clearHover,
	});
	stateRef.current = {
		rows,
		segments,
		fullStart,
		fullEnd,
		minSpan,
		viewStart,
		viewEnd,
		zoom,
		padLeft,
		plotW,
		boxWidth: boxSize.width,
		applyZoom,
		updateHoverAtX,
		clearHover,
	};

	useEffect(() => {
		const el = boxRef.current;
		if (!el || !hasRows) return;

		const updateSize = (w: number, h: number) => {
			if (w > 0 && h > 0) {
				setBoxSize((prev) =>
					prev.width === Math.round(w) && prev.height === Math.round(h)
						? prev
						: { width: Math.round(w), height: Math.round(h) },
				);
			}
		};

		const initialRect = el.getBoundingClientRect();
		updateSize(initialRect.width, initialRect.height);

		let observer: ResizeObserver | null = null;
		if (typeof ResizeObserver !== "undefined") {
			observer = new ResizeObserver((entries) => {
				const entry = entries[0];
				if (entry) {
					updateSize(entry.contentRect.width, entry.contentRect.height);
				}
			});
			observer.observe(el);
		}

		const rectLeft = () => el.getBoundingClientRect().left;

		const onWheel = (e: WheelEvent) => {
			const s = stateRef.current;
			if (!s.rows.length) return;
			const curSpan = Math.max(1, s.viewEnd - s.viewStart);

			if (!e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY) && s.zoom) {
				e.preventDefault();
				const dt = (e.deltaX / s.plotW) * curSpan;
				const next = clampWindow(
					s.viewStart + dt,
					s.viewEnd + dt,
					s.fullStart,
					s.fullEnd,
					s.minSpan,
				);
				s.applyZoom(next);
				return;
			}

			if (e.deltaY === 0 && !e.ctrlKey) return;
			e.preventDefault();
			const rect = el.getBoundingClientRect();
			const xPx = e.clientX - rect.left;
			const anchor = clamp((xPx - s.padLeft) / s.plotW, 0, 1);
			const delta = clamp(e.deltaY, -240, 240);
			const factor = Math.exp(delta * 0.0022);
			const anchorTs = s.viewStart + anchor * curSpan;
			const nextSpan = curSpan * factor;
			const next = clampWindow(
				anchorTs - anchor * nextSpan,
				anchorTs + (1 - anchor) * nextSpan,
				s.fullStart,
				s.fullEnd,
				s.minSpan,
			);
			s.applyZoom(next);
		};

		const touchDistance = (t0: Touch, t1: Touch) =>
			Math.max(
				MIN_PINCH_DIST,
				Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY),
			);

		const onTouchStart = (e: TouchEvent) => {
			const s = stateRef.current;
			if (!s.rows.length) return;
			if (e.touches.length === 2) {
				e.preventDefault();
				const [t0, t1] = [e.touches[0], e.touches[1]];
				touchRef.current = {
					type: "pinch",
					dist: touchDistance(t0, t1),
					midX: (t0.clientX + t1.clientX) / 2,
					startView: { start: s.viewStart, end: s.viewEnd },
				};
				s.clearHover();
				return;
			}
			if (e.touches.length === 1) {
				const t = e.touches[0];
				touchRef.current = {
					type: "single",
					mode: "undecided",
					startX: t.clientX,
					startY: t.clientY,
					startView: { start: s.viewStart, end: s.viewEnd },
				};
				s.updateHoverAtX(t.clientX - rectLeft());
			}
		};

		const onTouchMove = (e: TouchEvent) => {
			const s = stateRef.current;
			if (!s.rows.length) return;
			if (e.touches.length === 2) {
				e.preventDefault();
				const [t0, t1] = [e.touches[0], e.touches[1]];
				const curDist = touchDistance(t0, t1);
				const curMidX = (t0.clientX + t1.clientX) / 2;
				let gesture = touchRef.current;
				if (gesture?.type !== "pinch") {
					gesture = {
						type: "pinch",
						dist: curDist,
						midX: curMidX,
						startView: { start: s.viewStart, end: s.viewEnd },
					};
					touchRef.current = gesture;
					return;
				}
				const left = rectLeft();
				const origSpan = Math.max(
					1,
					gesture.startView.end - gesture.startView.start,
				);
				const anchor0 = clamp(
					(gesture.midX - left - s.padLeft) / s.plotW,
					0,
					1,
				);
				const anchor1 = clamp((curMidX - left - s.padLeft) / s.plotW, 0, 1);
				const anchorTs = gesture.startView.start + anchor0 * origSpan;
				const nextSpan = origSpan * (gesture.dist / curDist);
				const nextStart = anchorTs - anchor1 * nextSpan;
				const next = clampWindow(
					nextStart,
					nextStart + nextSpan,
					s.fullStart,
					s.fullEnd,
					s.minSpan,
				);
				s.clearHover();
				s.applyZoom(next);
				return;
			}
			if (e.touches.length === 1) {
				const t = e.touches[0];
				const gesture = touchRef.current;
				if (!gesture || gesture.type === "pinch") {
					touchRef.current = {
						type: "single",
						mode: "undecided",
						startX: t.clientX,
						startY: t.clientY,
						startView: { start: s.viewStart, end: s.viewEnd },
					};
					return;
				}
				const dx = t.clientX - gesture.startX;
				const dy = t.clientY - gesture.startY;
				if (gesture.mode === "undecided") {
					if (Math.hypot(dx, dy) < TOUCH_LOCK_PX) return;
					if (s.zoom && Math.abs(dx) > Math.abs(dy)) {
						gesture.mode = "pan";
					} else if (Math.abs(dx) > Math.abs(dy) * 1.25) {
						gesture.mode = "scrub";
					} else {
						gesture.mode = "scroll";
					}
				}
				if (gesture.mode === "pan") {
					e.preventDefault();
					const origSpan = Math.max(
						1,
						gesture.startView.end - gesture.startView.start,
					);
					const dt = -(dx / s.plotW) * origSpan;
					const next = clampWindow(
						gesture.startView.start + dt,
						gesture.startView.end + dt,
						s.fullStart,
						s.fullEnd,
						s.minSpan,
					);
					s.clearHover();
					s.applyZoom(next);
				} else if (gesture.mode === "scrub") {
					e.preventDefault();
					s.updateHoverAtX(t.clientX - rectLeft());
				}
			}
		};

		const onTouchEnd = () => {
			touchRef.current = null;
		};

		el.addEventListener("wheel", onWheel, { passive: false });
		el.addEventListener("touchstart", onTouchStart, { passive: false });
		el.addEventListener("touchmove", onTouchMove, { passive: false });
		el.addEventListener("touchend", onTouchEnd);
		el.addEventListener("touchcancel", onTouchEnd);

		return () => {
			observer?.disconnect();
			el.removeEventListener("wheel", onWheel);
			el.removeEventListener("touchstart", onTouchStart);
			el.removeEventListener("touchmove", onTouchMove);
			el.removeEventListener("touchend", onTouchEnd);
			el.removeEventListener("touchcancel", onTouchEnd);
		};
	}, [hasRows]);

	useEffect(() => {
		const el = tipRef.current;
		if (!el) return;
		const w = el.offsetWidth;
		if (w > 0) {
			setTipWidth((prev) => (Math.abs(prev - w) > 1 ? w : prev));
		}
	});

	if (!hasRows) {
		return (
			<div className="detail-trend">
				<div className="wave trend-empty">{empty}</div>
				<div className="detail-trend-foot">
					<small>{rangeLabel}前</small>
					<small>现在</small>
				</div>
			</div>
		);
	}

	const xTickCount = boxSize.width < 420 ? 3 : 4;
	const xTicks = Array.from({ length: xTickCount + 1 }, (_, i) => {
		const ratio = i / xTickCount;
		const ts = viewStart + ratio * viewSpan;
		return {
			x: padLeft + ratio * plotW,
			label: formatAxisTime(ts, viewSpan),
			anchor:
				i === 0
					? ("start" as const)
					: i === xTickCount
						? ("end" as const)
						: ("middle" as const),
		};
	});

	const visibleTracks = activeTracks.map((track) => {
		const trackSegments = track.segments.filter(
			(seg) =>
				seg.length > 0 &&
				seg[seg.length - 1].ts >= viewStart &&
				seg[0].ts <= viewEnd,
		);
		const trackRows = isZoomed
			? track.rows.filter((p) => p.ts >= viewStart && p.ts <= viewEnd)
			: track.rows;
		return {
			name: track.name,
			color: track.color,
			rows: trackRows,
			segments: trackSegments,
			showAllDots:
				trackSegments.length === 1 &&
				trackRows.length <= 24 &&
				trackRows.length > 1,
			showEndpointDots: trackSegments.length > 1,
		};
	});

	const hoveredPoint =
		hoveredTs === null
			? null
			: (visibleRows.find((p) => p.ts === hoveredTs) ?? null);
	const hoveredX = hoveredPoint ? xOf(hoveredPoint.ts) : 0;
	const hoveredY = hoveredPoint ? yOf(hoveredPoint.value) : 0;
	const hoveredTracks = hoveredPoint
		? visibleTracks
				.map((track) => {
					const candidate =
						track.rows.find((p) => p.ts === hoveredPoint.ts) ??
						findNearestByTs(track.rows, hoveredPoint.ts);
					const tolerance = Math.max(60_000, gapMs);
					return {
						name: track.name,
						color: isMulti ? track.color : "currentColor",
						point:
							candidate &&
							Math.abs(candidate.ts - hoveredPoint.ts) <= tolerance
								? candidate
								: null,
					};
				})
				.filter((entry) => entry.point !== null)
		: [];
	const tipLabel = hoveredPoint ? tooltipFormat(hoveredPoint.value) : "";
	const tipWidthChars = isMulti
		? hoveredTracks.reduce(
				(acc, entry) =>
					Math.max(
						acc,
						`${entry.name} ${tooltipFormat(entry.point ? entry.point.value : Number.NaN)}`
							.length,
					),
				19,
			)
		: tipLabel.length;
	const tipHalf = Math.min(
		boxSize.width / 2,
		Math.max(86, Math.ceil(Math.max(19, tipWidthChars) * 3.8) + 18),
	);
	const effectiveHalf = tipWidth > 0 ? tipWidth / 2 : tipHalf;
	const minTipX = Math.min(boxSize.width / 2, effectiveHalf + 6);
	const maxTipX = Math.max(boxSize.width / 2, boxSize.width - effectiveHalf - 6);
	const tipLeftPct =
		(clamp(hoveredX, minTipX, maxTipX) / Math.max(1, boxSize.width)) * 100;

	const legendTracks = tracks.map((track) => {
		let latest: number | null = null;
		for (let i = track.rows.length - 1; i >= 0; i--) {
			const p = track.rows[i];
			if (p.ts < viewStart) break;
			if (p.ts <= viewEnd) {
				latest = p.value;
				break;
			}
		}
		return {
			name: track.name,
			color: track.color,
			active: activeNameSet.has(track.name),
			latest,
		};
	});

	return (
		<div className="detail-trend">
			{(showSummary ?? isMulti) && (
				<section className="trend-summary" aria-label="曲线统计摘要">
					{(
						[
							["最低", summaryStats.min],
							["最高", summaryStats.max],
							["平均", summaryStats.avg],
							["最新", summaryStats.latest],
						] as const
					).map(([label, value]) => (
						<div className="trend-summary-pill" key={label}>
							<small className="pill-label">{label}</small>
							<b className="pill-value">{value === null ? "—" : format(value)}</b>
						</div>
					))}
				</section>
			)}
			<div
				ref={boxRef}
				className="detail-trend-canvas"
				data-zoomed={isZoomed ? "true" : "false"}
				data-dragging={dragging ? "true" : "false"}
				onPointerDown={(e) => {
					if (e.pointerType === "touch" || e.button !== 0 || !isZoomed) return;
					dragRef.current = {
						pointerId: e.pointerId,
						startX: e.clientX,
						startView: { start: viewStart, end: viewEnd },
					};
					e.currentTarget.setPointerCapture?.(e.pointerId);
					setDragging(true);
					setHoveredTs(null);
				}}
				onPointerMove={(e) => {
					if (e.pointerType === "touch") return;
					const drag = dragRef.current;
					if (drag && drag.pointerId === e.pointerId) {
						const dx = e.clientX - drag.startX;
						const origSpan = Math.max(
							1,
							drag.startView.end - drag.startView.start,
						);
						const dt = -(dx / plotW) * origSpan;
						const next = clampWindow(
							drag.startView.start + dt,
							drag.startView.end + dt,
							fullStart,
							fullEnd,
							minSpan,
						);
						applyZoom(next);
						return;
					}
					const rect = e.currentTarget.getBoundingClientRect();
					updateHoverAtX(e.clientX - rect.left);
				}}
				onPointerUp={(e) => {
					if (dragRef.current?.pointerId === e.pointerId) {
						dragRef.current = null;
						setDragging(false);
					}
				}}
				onPointerCancel={(e) => {
					if (dragRef.current?.pointerId === e.pointerId) {
						dragRef.current = null;
						setDragging(false);
					}
				}}
				onPointerLeave={() => {
					if (!dragRef.current) clearHover();
				}}
				onDoubleClick={() => {
					if (isZoomed) resetZoom();
				}}
			>
				<svg
					viewBox={`0 0 ${boxSize.width} ${boxSize.height}`}
					className="detail-trend-svg"
					role="img"
					aria-label={`历史趋势，共 ${visibleRows.length} 个样本，峰值 ${tooltipFormat(visiblePeak)}${
						isMulti ? `，${visibleTracks.length} 条曲线` : ""
					}`}
					data-zoomed={isZoomed ? "true" : "false"}
					data-y-max={String(yMax)}
					data-view-start={String(Math.round(viewStart))}
					data-view-end={String(Math.round(viewEnd))}
				>
					<defs>
						<linearGradient id={gradId} x1="0" x2="0" y1="0" y2="1">
							<stop stopColor="currentColor" stopOpacity=".24" />
							<stop offset="1" stopColor="currentColor" stopOpacity=".01" />
						</linearGradient>
						<clipPath id={clipId}>
							<rect
								x={padLeft}
								y={padTop - 4}
								width={plotW}
								height={plotH + 6}
							/>
						</clipPath>
					</defs>

					{yTicks.map((t) => {
						const y = yOf(t.value);
						return (
							<g key={t.value}>
								<line
									x1={padLeft}
									y1={y}
									x2={padLeft + plotW}
									y2={y}
									className="trend-grid"
								/>
								<text
									x={padLeft - 8}
									y={y + 4}
									textAnchor="end"
									className="trend-axis-label"
								>
									{t.label}
								</text>
							</g>
						);
					})}

					{xTicks.map((t, i) => (
						<text
							key={i}
							x={t.x}
							y={boxSize.height - 6}
							textAnchor={t.anchor}
							className="trend-axis-label"
						>
							{t.label}
						</text>
					))}

					<g clipPath={`url(#${clipId})`}>
						{visibleTracks.map((track) => {
							const color = isMulti ? track.color : "currentColor";
							return track.segments.map((seg) => {
								const pts = seg.map((p) => [xOf(p.ts), yOf(p.value)] as const);
								let line = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
								for (let i = 1; i < pts.length; i++) {
									const [x, y] = pts[i];
									const [px, py] = pts[i - 1];
									const mid = (px + x) / 2;
									line += ` C${mid.toFixed(1)},${py.toFixed(1)} ${mid.toFixed(1)},${y.toFixed(1)} ${x.toFixed(1)},${y.toFixed(1)}`;
								}
								const firstX = pts[0][0];
								const lastX = pts[pts.length - 1][0];
								const single = pts.length === 1;
								return (
									<g key={`${track.name}:${seg[0].ts}`}>
										{!single && !isMulti && (
											<path
												d={`${line} L${lastX.toFixed(1)},${bottomY.toFixed(1)} L${firstX.toFixed(1)},${bottomY.toFixed(1)}Z`}
												fill={`url(#${gradId})`}
											/>
										)}
										{!single && (
											<path
												d={line}
												fill="none"
												stroke={color}
												strokeWidth={2}
												strokeLinecap="round"
												strokeLinejoin="round"
											/>
										)}
										{single && (
											<circle cx={firstX} cy={pts[0][1]} r={3.5} fill={color} />
										)}
										{track.showEndpointDots && !single && (
											<>
												<circle cx={firstX} cy={pts[0][1]} r={3} fill={color} />
												<circle
													cx={lastX}
													cy={pts[pts.length - 1][1]}
													r={3}
													fill={color}
												/>
											</>
										)}
										{track.showAllDots &&
											pts.map(([px, py], i) => (
												<circle
													key={seg[i].ts}
													cx={px}
													cy={py}
													r={2.5}
													fill={color}
												/>
											))}
									</g>
								);
							});
						})}

						{hoveredPoint && (
							<>
								<line
									x1={hoveredX}
									y1={padTop}
									x2={hoveredX}
									y2={bottomY}
									stroke="currentColor"
									opacity=".55"
									strokeDasharray="3 3"
								/>
								{isMulti
									? hoveredTracks.map((entry) => (
											<circle
												key={entry.name}
												cx={hoveredX}
												cy={yOf(entry.point ? entry.point.value : 0)}
												r={4.5}
												className="trend-point-active"
												style={{ color: entry.color }}
											/>
										))
									: hoveredTracks[0]?.point && (
											<circle
												cx={hoveredX}
												cy={hoveredY}
												r={4.5}
												className="trend-point-active"
											/>
										)}
							</>
						)}
					</g>
				</svg>
				{hoveredPoint && (
					<output
						ref={tipRef}
						style={{ left: `${tipLeftPct.toFixed(2)}%` }}
					>
						{formatTime(hoveredPoint.ts)}
						<br />
						{isMulti ? (
							hoveredTracks.map((entry) => (
								<span className="trend-tip-row" key={entry.name}>
									<i style={{ color: entry.color }} />
									<span className="trend-tip-name">{entry.name}</span>
									<b>
										{tooltipFormat(
											entry.point ? entry.point.value : Number.NaN,
										)}
									</b>
								</span>
							))
						) : (
							<b>{tipLabel}</b>
						)}
					</output>
				)}
			</div>
			{isMulti && (
				<div className="detail-trend-legend">
					{legendTracks.map((track) => (
						<button
							key={track.name}
							type="button"
							className="legend-btn"
							data-active={track.active ? "true" : "false"}
							aria-pressed={track.active}
							aria-label={track.name}
							title={`${track.name}：点击显示/隐藏，双击单独查看`}
							onClick={() => toggleSeries(track.name)}
							onDoubleClick={() => isolateSeries(track.name)}
						>
							<i
								className="legend-swatch"
								style={{ color: track.color }}
							/>
							<span className="legend-text">{track.name}</span>
							<b className="legend-latest">
								{track.latest === null ? "—" : format(track.latest)}
							</b>
						</button>
					))}
					{hiddenNames.length > 0 && (
						<button
							type="button"
							className="link legend-reset"
							onClick={() => setHiddenNames([])}
						>
							显示全部
						</button>
					)}
				</div>
			)}
			<div className="detail-trend-foot">
				{isZoomed ? (
					<>
						<small>{formatAxisTime(viewStart, viewSpan)}</small>
						<button
							type="button"
							className="link trend-reset"
							onClick={resetZoom}
						>
							重置缩放
						</button>
						<small>{formatAxisTime(viewEnd, viewSpan)}</small>
					</>
				) : (
					<>
						<small>{rangeLabel}前</small>
						<small className="trend-hint">滚轮或双指缩放</small>
						<small>现在</small>
					</>
				)}
			</div>
		</div>
	);
}
