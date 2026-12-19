import { useState } from "react";
import {
	clockArcPath,
	clockArcs,
	formatClockTime,
	formatDuration,
} from "./openwrt-format";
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

export function OnlineClock({
	day,
	timezone,
	now,
	small = false,
}: {
	day: OpenWrtDay;
	timezone: string;
	now: number;
	small?: boolean;
}) {
	const [active, highlight] = useState<number>();
	const segments = day.segments ?? [];
	const arcs = clockArcs(segments, day.day_start, day.day_end);
	const online = segments.filter((s) => s.kind === "online");
	const current = now >= day.day_start && now < day.day_end;
	const angle = (360 * (now - day.day_start)) / (day.day_end - day.day_start);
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
				viewBox="0 0 220 220"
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
						<title>{describe(segments[i])}</title>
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
				{current && (
					<g transform={"rotate(" + angle + " 110 110)"}>
						<path
							d="M110 47V14"
							stroke="var(--blue)"
							strokeWidth={small ? 6 : 3}
						/>
						<circle cx="110" cy="26" r="5" fill="var(--blue)" />
					</g>
				)}
				<text
					x="110"
					y={small ? 120 : 108}
					className="owrt-ring-center"
					textAnchor="middle"
				>
					{small
						? duration(day.summary.online_seconds).slice(0, 5)
						: duration(day.summary.online_seconds)}
				</text>
				{!small && (
					<text x="110" y="130" className="owrt-ring-sub" textAnchor="middle">
						{current ? formatClockTime(now, timezone) : day.date}
					</text>
				)}
			</svg>
			{!small && (
				<>
					<ul className="owrt-legend">
						<li>
							<i className="owrt-dot online" /> 在线{" "}
							{formatDuration(day.summary.online_seconds)}
						</li>
						<li>
							<i className="owrt-dot offline" /> 离线{" "}
							{formatDuration(day.summary.offline_seconds)}
						</li>
						<li>
							<i className="owrt-dot unknown" /> 未知{" "}
							{formatDuration(day.summary.unknown_seconds)}
						</li>
					</ul>
					<div className="owrt-muted" aria-live="polite">
						{active !== undefined && segments[active]
							? describe(segments[active])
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
