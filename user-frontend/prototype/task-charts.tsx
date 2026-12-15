import { type CSSProperties, useId, useState } from "react";
import { Tabs } from "../src/panel/controls";
import type { Machine } from "./data";
import {
	clock,
	colors,
	devices,
	limits,
	names,
	number,
	type Program,
	processCPU,
	reading,
	units,
} from "./task-data";

export function Trace({
	values,
	max,
	shade,
	second,
	step = false,
}: {
	values: number[];
	max: number;
	shade: string;
	second?: number[];
	step?: boolean;
}) {
	const id = useId();
	const line = (data: number[]) =>
		data
			.map((v, i) => {
				const x = +((i * 600) / (values.length - 1)).toFixed(2),
					y = +(100 - (v / max) * 100).toFixed(2);
				return !i ? `M0 ${y}` : step ? `H${x}V${y}` : `L${x} ${y}`;
			})
			.join("");
	const d = line(values);
	return (
		<svg
			className="trace"
			viewBox="0 0 600 100"
			aria-hidden="true"
			preserveAspectRatio="none"
			style={{ color: shade }}
		>
			<defs>
				<linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
					<stop stopColor="currentColor" stopOpacity=".22" />
					<stop offset="1" stopColor="currentColor" stopOpacity=".008" />
				</linearGradient>
			</defs>
			<path d={`${d}V100H0Z`} fill={`url(#${id})`} />
			<path
				d={d}
				fill="none"
				stroke="currentColor"
				strokeWidth="1.65"
				vectorEffect="non-scaling-stroke"
			/>
			{second && (
				<path
					d={line(second)}
					fill="none"
					stroke="currentColor"
					strokeDasharray="5 4"
					strokeWidth="1.5"
					vectorEffect="non-scaling-stroke"
				/>
			)}
		</svg>
	);
}
type Scope = { m: Machine; t: number };
function series({ m, t }: Scope, i: number, n = 61, duration = 60) {
	return Array.from({ length: n }, (_, j) =>
		reading(m, i, t - duration * (1 - j / (n - 1))),
	);
}
export function Strip({
	scope,
	open,
}: {
	scope: Scope;
	open: (i: number) => void;
}) {
	const { m, t } = scope;
	const details = devices(m, t);
	return (
		<div className="tm-strip tm-box">
			{names.slice(0, 5).map((name, i) => {
				const samples = series(scope, i);
				const label = [
					`${details[0].stats.速度} · ${details[0].stats.功耗}`,
					`${m.mem}%`,
					`活动 ${Math.round(reading(m, 2, t) * 4)}%`,
					details[4].summary,
					"44 °C · 14 W",
				][i];
				return (
					<button key={name} onClick={() => open([0, 1, 2, 4, 6][i])}>
						<span>
							<i style={{ color: colors[i] }} />
							{name}
						</span>
						<small>
							{limits(m)[i]} {units[i]}
						</small>
						<strong>
							{number(reading(m, i, t))}
							<em>{i === 1 ? ` / ${m.ram} GB` : units[i]}</em>
						</strong>
						<span>{label}</span>
						<Trace values={samples} max={limits(m)[i]} shade={colors[i]} />
					</button>
				);
			})}
		</div>
	);
}

export function Performance({
	scope,
	index,
	select,
}: {
	scope: Scope;
	index: number;
	select: (i: number) => void;
}) {
	const { m, t } = scope;
	const [mode, setMode] = useState("概览");
	const items = devices(m, t);
	const device = items[index],
		k = device.metric;
	const max = limits(m)[k];
	const samples = (id: number) =>
		series(scope, items[id].metric).map(
			(v) => v * [1, 1, 0.68, 0.32, 1, 0, 1, 1][id],
		);
	const values = samples(index);
	const [hover, inspect] = useState<number>();
	return (
		<div className="tm-perf">
			<div className="tm-devices">
				{items.map((d, i) => (
					<button
						key={d.label}
						aria-pressed={index === i}
						onClick={() => select(i)}
						style={{ "--tone": colors[d.metric] } as CSSProperties}
					>
						<span>
							{d.label}
							<small>{d.summary}</small>
						</span>
						<div>
							<Trace
								values={samples(i)}
								max={limits(m)[d.metric]}
								shade={colors[d.metric]}
							/>
						</div>
					</button>
				))}
			</div>
			<section
				className="tm-box tm-device"
				style={{ "--tone": colors[k] } as CSSProperties}
			>
				<div className="tm-line">
					<h2>{device.label}</h2>
					<Tabs items={["概览", "详情"]} current={mode} choose={setMode} />
					<span className="tm-model">{device.model}</span>
				</div>
				<div className="tm-axis">
					<span>
						{
							[
								"利用率 %",
								"使用量",
								"读写速率",
								"吞吐量",
								"利用率 %",
								"剩余电量",
							][k]
						}
					</span>
					<span>
						{max} {units[k]}
					</span>
				</div>
				{mode === "详情" && index === 0 ? (
					<div className="tm-cores">
						{Array.from({ length: m.cores }, (_, i) => (
							<div className="tm-grid" key={i}>
								<small>核心 {i + 1}</small>
								<Trace
									values={series({ m, t: t + i * 32 }, 0)}
									max={100}
									shade={colors[0]}
								/>
							</div>
						))}
					</div>
				) : (
					<div
						className="tm-grid tm-mainplot"
						onPointerMove={(e) => {
							const rect = e.currentTarget.getBoundingClientRect();
							inspect(
								Math.max(
									0,
									Math.min(
										60,
										Math.round(((e.clientX - rect.left) / rect.width) * 60),
									),
								),
							);
						}}
						onPointerLeave={() => inspect(undefined)}
					>
						<Trace
							values={values}
							max={max}
							shade={colors[k]}
							second={
								k === 0
									? values.map((v, i) => v * (0.32 + 0.06 * Math.sin(i)))
									: undefined
							}
						/>
						{hover !== undefined && (
							<div
								className="tm-cursor"
								style={{ left: `${(hover / 60) * 100}%` }}
							>
								<span style={{ right: hover > 42 ? 5 : undefined }}>
									{clock(t - 60 + hover)} · {number(values[hover])} {units[k]}
								</span>
							</div>
						)}
					</div>
				)}
				<div className="tm-axis">
					<span>60 秒</span>
					<span>0</span>
				</div>
				<div className="tm-legend">
					<span />
					总计{" "}
					{k === 0 && mode === "概览" && (
						<>
							<span />
							内核时间
						</>
					)}
				</div>
				<div className="tm-facts">
					<div>
						{Object.entries(device.stats).map(([label, val]) => (
							<div key={label}>
								<small>{label}</small>
								<strong>{val}</strong>
							</div>
						))}
					</div>
					<dl>
						{Object.entries(device.info).map(([label, val]) => (
							<div key={label}>
								<dt>{label}</dt>
								<dd>{val}</dd>
							</div>
						))}
						{mode === "详情" && (
							<>
								<div>
									<dt>计算机</dt>
									<dd>{m.name}</dd>
								</div>
								<div>
									<dt>操作系统</dt>
									<dd>{m.os}</dd>
								</div>
							</>
						)}
					</dl>
				</div>
			</section>
		</div>
	);
}

const spans = [300, 900, 3600, 21600];
export function HistoryPlot({
	duration,
	range,
	offset,
	move,
	scope,
	metric,
	choose,
	focus,
}: {
	scope: Scope;
	metric: number;
	choose: (i: number) => void;
	focus?: Program;
	duration: number;
	range: (v: number) => void;
	offset: number;
	move: (v: number) => void;
}) {
	const { m, t } = scope;

	const [track, compare] = useState(true);
	const [hover, inspect] = useState<number>();
	const end = t - offset;

	const maximum = limits(m)[metric];
	const read = (at: number) =>
		focus ? processCPU(m, focus.id, at) : reading(m, metric, at);
	const data = Array.from({ length: 181 }, (_, i) =>
		read(end - duration + (i * duration) / 180),
	);
	const max =
		Math.min(
			maximum,
			Math.ceil((Math.max(...data) * 1.15) / (focus ? 1 : 5)) * (focus ? 1 : 5),
		) || 1;
	const temperature = (at: number) =>
		38 + reading(m, 0, at - 4) * 0.32 + Math.sin(at * 0.045) * 3;
	const atIndex = (i: number) => end - duration + (i * duration) / 180;
	return (
		<>
			<div className="tm-metrics">
				{(focus ? ["CPU"] : names).map((name, i) => (
					<button
						key={name}
						aria-pressed={metric === i}
						onClick={() => choose(i)}
					>
						<i style={{ color: colors[i] }} />
						{name}{" "}
						<b>
							{number(focus ? read(end) : reading(m, i, end))} {units[i]}
						</b>
					</button>
				))}
			</div>
			<div className="tm-box tm-timeline">
				<div className="tm-line">
					<i style={{ color: colors[metric] }} />
					{focus?.name} {names[metric]} · {number(data[180])} {units[metric]}
					<button className="tm-track" onClick={() => compare(!track)}>
						{track ? "CPU 温度 · 右轴 ×" : "＋ CPU 温度"}
					</button>
				</div>
				<div
					className="tm-historyplot"
					onPointerLeave={() => inspect(undefined)}
					onPointerMove={(e) => {
						const rect = e.currentTarget.getBoundingClientRect();
						inspect(
							Math.max(
								0,
								Math.min(
									180,
									Math.round(((e.clientX - rect.left) / rect.width) * 180),
								),
							),
						);
					}}
				>
					{Array.from({ length: 5 }, (_, i) => (
						<div className="tm-level" key={i} style={{ bottom: `${i * 25}%` }}>
							<small>
								{number((max * i) / 4)}
								{units[metric]}
							</small>
							{track && <small>{30 + 12.5 * i}°C</small>}
						</div>
					))}
					<Trace values={data} max={max} shade={colors[metric]} step />
					{track && (
						<Trace
							values={data.map((_, i) => temperature(atIndex(i)) - 30)}
							max={50}
							shade="var(--heat)"
						/>
					)}
					{hover !== undefined && (
						<div
							className="tm-cursor"
							style={{ left: `${(hover / 180) * 100}%` }}
						>
							<span style={{ right: hover > 100 ? 4 : undefined }}>
								{clock(atIndex(hover))} · {number(data[hover])} {units[metric]}{" "}
								{track && ` / ${number(temperature(atIndex(hover)))} °C`}
							</span>
						</div>
					)}
				</div>
				<div className="tm-times">
					{Array.from({ length: 7 }, (_, i) => (
						<small key={i}>{clock(atIndex(i * 30))}</small>
					))}
				</div>
				<div className="tm-line tm-range">
					<select
						aria-label="历史时间范围"
						value={duration}
						onChange={(e) => {
							range(+e.target.value);
							move(0);
						}}
					>
						{spans.map((v, i) => (
							<option key={v} value={v}>
								{["5 分钟", "15 分钟", "1 小时", "6 小时"][i]}
							</option>
						))}
					</select>
					<div>
						<Trace
							values={Array.from({ length: 120 }, (_, i) =>
								read(t - duration * 4 * (1 - i / 119)),
							)}
							shade={colors[metric]}
							max={max}
						/>
						<input
							type="range"
							aria-label="回看历史"
							min="0"
							max={duration * 3}
							value={duration * 3 - offset}
							onChange={(e) => move(duration * 3 - Number(e.target.value))}
						/>
					</div>
					<button onClick={() => move(0)}>
						{offset ? "回到现在" : "现在"}
					</button>
				</div>
			</div>
		</>
	);
}
