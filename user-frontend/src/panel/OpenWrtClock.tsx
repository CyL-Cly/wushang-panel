import {
	createContext,
	type ReactNode,
	useContext,
	useEffect,
	useMemo,
	useState,
} from "react";
import { clockArcPath, clockArcs, formatDuration } from "./openwrt-format";
import type { OpenWrtDay, OpenWrtSegment } from "./openwrt-types";

function shift(day: string, delta: number) {
	const date = new Date(day + "T00:00:00Z");
	date.setUTCDate(date.getUTCDate() + delta);
	return date.toISOString().slice(0, 10);
}

export function DayPicker({
	value,
	today,
	keep,
	onChange,
}: {
	value: string;
	today: string;
	keep: number;
	onChange: (date: string) => void;
}) {
	const first = shift(today, 1 - Math.max(1, keep));
	const day = value || today;
	function pick(next: string) {
		if (next >= first && next <= today) onChange(next === today ? "" : next);
	}
	return (
		<div className="owrt-filters owrt-date">
			<button
				type="button"
				disabled={day <= first}
				onClick={() => pick(shift(day, -1))}
				aria-label="前一天"
			>
				‹
			</button>
			<input
				aria-label="在线记录日期"
				type="date"
				min={first}
				max={today}
				value={day}
				onChange={(e) => pick(e.target.value)}
			/>
			<button
				type="button"
				disabled={day >= today}
				onClick={() => pick(shift(day, 1))}
				aria-label="后一天"
			>
				›
			</button>
			<button
				type="button"
				onClick={() => pick(today)}
				data-current={day === today}
			>
				今天
			</button>
		</div>
	);
}

const labels = { online: "在线", offline: "离线", unknown: "未知" };
function duration(seconds: number) {
	return [
		Math.floor(seconds / 3600),
		Math.floor(seconds / 60) % 60,
		seconds % 60,
	]
		.map((v) => String(v).padStart(2, "0"))
		.join(":");
}

const WallTime = createContext("00:00:00");

// Only the hands and time readout subscribe. A single clock drives every row,
// including archived devices. Polling timestamps never advance the history.
export function PanelClock({
	now,
	timezone,
	children,
}: {
	now?: number;
	timezone: string;
	children: ReactNode;
}) {
	const formatter = useMemo(
		() =>
			new Intl.DateTimeFormat("en-GB", {
				hourCycle: "h23",
				timeZone: timezone,
				hour: "2-digit",
				minute: "2-digit",
				second: "2-digit",
			}),
		[timezone],
	);
	const [instant, setInstant] = useState(
		() => now ?? Math.floor(Date.now() / 1000),
	);
	useEffect(() => {
		const offset = now === undefined ? 0 : now - Math.floor(Date.now() / 1000);
		let timer: number;
		function tick() {
			const ms = Date.now();
			setInstant(Math.floor(ms / 1000) + offset);
			timer = window.setTimeout(tick, 1000 - (ms % 1000));
		}
		tick();
		return () => window.clearTimeout(timer);
	}, [now]);
	return (
		<WallTime.Provider value={formatter.format(instant * 1000)}>
			{children}
		</WallTime.Provider>
	);
}

function Hands({ small }: { small: boolean }) {
	const time = useContext(WallTime);
	const [h, m, s] = time.split(":").map(Number);
	const minute = m + s / 60;
	return (
		<g strokeLinecap="round" className="owrt-hands">
			<title>{time}</title>
			<path
				d="M110 116V76"
				stroke="var(--ink)"
				strokeWidth={small ? 9 : 5}
				transform={"rotate(" + ((h % 12) * 30 + minute / 2) + " 110 110)"}
			/>
			<path
				d="M110 117V59"
				stroke="var(--ink)"
				strokeWidth={small ? 6 : 3.4}
				transform={"rotate(" + minute * 6 + " 110 110)"}
			/>
			<path
				d="M110 122V47"
				stroke="var(--accent)"
				strokeWidth={small ? 3.5 : 1.6}
				transform={"rotate(" + s * 6 + " 110 110)"}
			/>
			<circle cx="110" cy="110" r={small ? 6 : 4} fill="var(--accent)" />
		</g>
	);
}
function Readout() {
	return <time>{useContext(WallTime)}</time>;
}

function Dial({ small }: { small: boolean }) {
	return (
		<>
			<circle cx="110" cy="110" r="71" fill="var(--dim)" />
			<circle
				cx="110"
				cy="110"
				r="65"
				fill="none"
				stroke="var(--mute)"
				pathLength="60"
				strokeDasharray=".12 .88"
				strokeWidth="3"
			/>
			{Array.from({ length: 12 }, (_, i) => {
				const a = (i * Math.PI) / 6;
				return (
					<g key={i}>
						<path
							d="M110 42V49"
							stroke="var(--sub)"
							strokeWidth={small ? 4 : 2}
							transform={"rotate(" + i * 30 + " 110 110)"}
						/>
						{(!small || i % 3 === 0) && (
							<text
								x={110 + Math.sin(a) * 50}
								y={110 - Math.cos(a) * 50}
								textAnchor="middle"
								dominantBaseline="central"
								fill="var(--ink)"
								fontSize={small ? 22 : 12}
								fontWeight="600"
							>
								{i || 12}
							</text>
						)}
					</g>
				);
			})}
			<Hands small={small} />
		</>
	);
}
export function MissingDayClock() {
	return (
		<div className="owrt-clock owrt-mini">
			<svg
				role="img"
				aria-label="当前时间，暂无时段数据"
				viewBox="13 13 194 194"
			>
				<circle cx="110" cy="110" r="84" className="owrt-ring-bg" />
				<Dial small />
			</svg>
		</div>
	);
}

export function OnlineClock({
	day,
	timezone,
	small = false,
}: {
	day: OpenWrtDay;
	timezone: string;
	small?: boolean;
}) {
	const [active, highlight] = useState<number>();
	const segments = day.segments ?? [];
	const arcs = segments.flatMap((segment) =>
		clockArcs([segment], day.day_start, day.day_end).map((arc) => ({
			...arc,
			segment,
		})),
	);
	const online = segments.filter((s) => s.kind === "online");
	const formatter = new Intl.DateTimeFormat("zh-CN", {
		hour12: false,
		timeZone: timezone,
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
	});
	const time = (t: number) =>
		t === day.day_end ? "24:00:00" : formatter.format(t * 1000);
	function describe(s: OpenWrtSegment) {
		return (
			labels[s.kind] +
			" " +
			time(s.start) +
			" – " +
			time(s.end) +
			" · " +
			duration(s.end - s.start)
		);
	}
	return (
		<div className={small ? "owrt-clock owrt-mini" : "owrt-clock"}>
			<svg
				viewBox={small ? "13 13 194 194" : "0 0 220 220"}
				role="img"
				aria-label={small ? "当日在线时段" : "24 小时在线时钟"}
			>
				<circle cx="110" cy="110" r="84" className="owrt-ring-bg" />
				{arcs.map((arc, i) => (
					<path
						key={arc.from}
						d={clockArcPath(arc.from, arc.to, 110, 110, 84)}
						className={"owrt-ring " + arc.kind}
						onPointerEnter={() => highlight(i)}
						onClick={() => highlight(i)}
					>
						<title>{describe(arc.segment)}</title>
					</path>
				))}
				{!small &&
					[0, 6, 12, 18].map((hour) => {
						const a = (hour * Math.PI) / 12 - Math.PI / 2;
						return (
							<text
								key={hour}
								x={110 + 101 * Math.cos(a)}
								y={110 + 101 * Math.sin(a)}
								className="owrt-ring-label"
								textAnchor="middle"
								dominantBaseline="middle"
							>
								{String(hour).padStart(2, "0")}
							</text>
						);
					})}
				<Dial small={small} />
			</svg>
			{!small && (
				<>
					<div className="owrt-time">
						<Readout /> · {timezone}
					</div>
					<div className="owrt-muted">
						{day.date} · 外圈 24 小时 · 累计在线{" "}
						{duration(day.summary.online_seconds)}
					</div>
					<ul className="owrt-legend">
						<li>
							<i className="owrt-dot online" /> 在线{" "}
							{formatDuration(day.summary.online_seconds)}
						</li>
						<li>
							<i className="owrt-dot offline" /> 离线{" "}
							{formatDuration(day.summary.offline_seconds)}
						</li>
						<li
							title={
								day.summary.unknown_seconds > 0
									? "未知时段包含采集缺口（路由器/agent 未上报），不代表设备离线"
									: undefined
							}
						>
							<i className="owrt-dot unknown" /> 未知{" "}
							{formatDuration(day.summary.unknown_seconds)}
						</li>
					</ul>
					<div className="owrt-muted" aria-live="polite">
						{active !== undefined && arcs[active]
							? describe(arcs[active].segment)
							: "点击圆弧查看起止时间"}
					</div>
					<section className="owrt-periods">
						<strong>在线时段 · {online.length} 段</strong>
						<span>
							最长{" "}
							{duration(
								online.reduce((max, s) => Math.max(max, s.end - s.start), 0),
							)}
						</span>
						{online.map((s) => (
							<div key={s.start}>
								<span>
									{time(s.start)} – {time(s.end)}
								</span>
								<b>{duration(s.end - s.start)}</b>
							</div>
						))}
						{!online.length && <div>当天暂无在线记录</div>}
					</section>
				</>
			)}
		</div>
	);
}
