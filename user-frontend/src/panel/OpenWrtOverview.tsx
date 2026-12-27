import {
	Activity,
	Cable,
	Cpu,
	Database,
	EthernetPort,
	Globe,
	Info,
	type LucideIcon,
	MemoryStick,
	Router,
	Signal,
	Wifi,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import {
	bandLabel,
	clientDisplayName,
	connectionMedium,
	DASH,
	formatSignal,
	percentOf,
	signalQuality,
	sparkPath,
} from "./openwrt-format";
import type {
	OpenWrtDashboardData as Data,
	OpenWrtInterface,
	OpenWrtRadio as Radio,
} from "./openwrt-types";

export const pct = (v?: number | null) =>
	v == null ? DASH : Math.round(v) + "%";
const decimal = (n: number) => Number(n.toPrecision(3)).toString();
export function rate(bytes?: number | null) {
	if (bytes == null) return DASH;
	const bits = bytes * 8;
	const index = bits >= 1e9 ? 3 : bits >= 1e6 ? 2 : bits >= 1e3 ? 1 : 0;
	return (
		decimal(bits / 1000 ** index) +
		" " +
		["bit/s", "kbit/s", "Mbit/s", "Gbit/s"][index]
	);
}
export function size(bytes?: number | null) {
	if (bytes == null) return DASH;
	const index =
		bytes >= 2 ** 30 ? 3 : bytes >= 2 ** 20 ? 2 : bytes >= 1024 ? 1 : 0;
	return (
		decimal(bytes / 1024 ** index) + " " + ["B", "KiB", "MiB", "GiB"][index]
	);
}
export function elapsed(seconds?: number | null) {
	if (seconds == null) return DASH;
	const n = Math.max(0, Math.floor(seconds));
	return n >= 86400
		? Math.floor(n / 86400) + "d " + Math.floor((n % 86400) / 3600) + "h"
		: n >= 3600
			? Math.floor(n / 3600) + "h " + Math.floor((n % 3600) / 60) + "m"
			: n >= 60
				? Math.floor(n / 60) + "m"
				: n + "s";
}
function link(port?: OpenWrtInterface) {
	const speed = Number.parseFloat(port?.link ?? "");
	return speed > 0 ? rate(speed * 125000) : port?.link || DASH;
}
export function standard(r?: Radio) {
	const mode = r?.standard?.toLowerCase() || "";
	return mode.includes("be")
		? "Wi-Fi 7"
		: mode.includes("ax")
			? "Wi-Fi 6"
			: mode.includes("ac")
				? "Wi-Fi 5"
				: mode.includes("n")
					? "Wi-Fi 4"
					: r?.standard || DASH;
}
export function Band({ band }: { band: string }) {
	return (
		<b className="owrt-band" data-band={band}>
			{bandLabel(band)}
		</b>
	);
}
export function Meter({
	value,
	cache = 0,
}: {
	value: number | null;
	cache?: number;
}) {
	return (
		<div className="owrt-meter">
			<span style={{ width: pct(value ?? 0) }} />
			<span style={{ width: pct(Math.min(100 - (value ?? 0), cache)) }} />
		</div>
	);
}
export function Memory({ data }: { data: Data }) {
	const s = data.system;
	return (
		<Meter
			value={percentOf(s?.mem_used, s?.mem_total)}
			cache={percentOf(s?.mem_cache, s?.mem_total) ?? 0}
		/>
	);
}
export function Spark({
	values,
	cpu = false,
}: {
	values: number[];
	cpu?: boolean;
}) {
	if (!values.length) return null;
	return (
		<svg
			viewBox="0 0 250 28"
			preserveAspectRatio="none"
			role="img"
			aria-label={cpu ? "CPU 使用率趋势" : "上行链路趋势"}
			className={"owrt-spark" + (cpu ? " cpu" : "")}
		>
			<path
				d={sparkPath(values, 250, 26, Math.max(1, ...values))}
				vectorEffect="non-scaling-stroke"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.5"
			/>
		</svg>
	);
}
function Status({
	title,
	value,
	hint,
	icon: Icon,
	children,
}: {
	title: string;
	value: string;
	hint: string;
	icon: LucideIcon;
	children: ReactNode;
}) {
	return (
		<div className="owrt-card">
			<Icon size={14} />
			<b>{title}</b>
			<strong title={value}>{value}</strong>
			<span title={hint}>{hint}</span>
			{children}
		</div>
	);
}
export function StatusCards({ data, radios }: { data: Data; radios: Radio[] }) {
	const s = data.system;
	const disk =
		s?.mounts?.find((m) => m.mount === "/overlay") ??
		s?.mounts?.find((m) => m.mount === "/") ??
		s?.mounts?.[0];
	const wan = data.interfaces?.find((n) => n.kind === "wan");
	const up = radios.filter((r) => r.up);
	const signals = (data.clients ?? []).flatMap((c) =>
		c.online && c.signal != null ? [c.signal] : [],
	);
	const used = percentOf(s?.mem_used, s?.mem_total);
	const storage = percentOf(disk?.used, disk?.total);
	const samples = data.samples ?? [];
	return (
		<div className="owrt-cards">
			<Status
				icon={EthernetPort}
				title="上行链路"
				value={"↓ " + rate(data.rx_rate)}
				hint={
					"↑ " +
					rate(data.tx_rate) +
					(wan?.link ? " · " + link(wan) + " 链路" : "")
				}
			>
				<Spark values={samples.map((p) => p.rx_rate)} />
			</Status>
			<Status
				icon={Cpu}
				title="CPU"
				value={s ? pct(s.cpu ?? 0) : DASH}
				hint={[
					s ? "负载 " + (s.load1 ?? 0).toFixed(2) : DASH,
					s?.cpu_cores?.length ? s.cpu_cores.length + " 核" : "",
					s?.temperature != null ? Math.round(s.temperature) + " °C" : "",
				]
					.filter(Boolean)
					.join(" · ")}
			>
				<Spark cpu values={samples.flatMap((p) => p.cpu ?? [])} />
			</Status>
			<Status
				icon={MemoryStick}
				title="内存"
				value={used == null ? DASH : "可用 " + pct(100 - used)}
				hint={
					size(s?.mem_total ? s.mem_total - (s.mem_used ?? 0) : undefined) +
					" / " +
					size(s?.mem_total)
				}
			>
				<Memory data={data} />
			</Status>
			<Status
				icon={Wifi}
				title="Wi-Fi"
				value={up.length + " 个射频已上线"}
				hint={
					new Set(up.map((r) => r.ssid).filter(Boolean)).size +
					" 个 SSID · " +
					up.filter((r) => !r.clients).length +
					" 个空闲"
				}
			>
				<div className="owrt-util">
					{radios.slice(0, 3).map((r) => (
						<div key={r.name} data-band={r.band}>
							{bandLabel(r.band)} <b>{pct(r.airtime)}</b>
							<Meter value={r.airtime ?? null} />
						</div>
					))}
				</div>
			</Status>
			<Status
				icon={Signal}
				title="信号强度"
				value={formatSignal(signals.length ? Math.min(...signals) : undefined)}
				hint={
					signals.length ? signals.length + " 个客户端中最弱" : "暂无信号数据"
				}
			>
				<div className="owrt-signal-bar">
					{["good", "fair", "poor"].map((t) => (
						<span
							key={t}
							data-tone={t}
							style={{
								flexGrow: signals.filter((v) => signalQuality(v).tone === t)
									.length,
							}}
						/>
					))}
				</div>
			</Status>
			<Status
				icon={Database}
				title="存储"
				value={"已用 " + pct(storage)}
				hint={"空闲 " + size(disk?.free)}
			>
				<Meter value={storage} />
			</Status>
		</div>
	);
}

function Wire({ from, to, live }: { from: number; to: number; live: boolean }) {
	const d = "M0 " + from + " C55 " + from + " 45 " + to + " 100 " + to;
	return (
		<g>
			<path d={d} />
			{live && <path d={d} className="owrt-flow" />}
		</g>
	);
}

export function NetworkPath({
	data,
	name,
	radios,
	stale,
}: {
	data: Data;
	name: string;
	radios: Radio[];
	stale: boolean;
}) {
	const nodes = data.interfaces ?? [];
	const wan = nodes.find((n) => n.kind === "wan");
	const lan = nodes.find((n) => n.kind === "lan");
	const ports = nodes.filter((n) => n.kind === "port" && n.up);
	const clients = (data.clients ?? []).filter((c) => c.online);
	const branches = radios.map((r) => ({
		id: r.name,
		live: r.up && (r.rx_rate > 0 || r.tx_rate > 0),
		height: 88,
		label: (
			<>
				<span>
					<Band band={r.band} /> {standard(r)}
				</span>
				<strong>
					信道 {r.channel || DASH} · {r.width || DASH} MHz
				</strong>
				↓ {rate(r.rx_rate ?? 0)}
			</>
		),
		leaves: [
			{
				name: r.name,
				live: r.up,
				content: (
					<>
						<strong title={r.ssid || r.name}>{r.ssid || r.name}</strong>
						<span>
							{clients
								.filter((c) => c.radio === r.name)
								.slice(0, 8)
								.map((c) => (
									<i key={c.mac} data-tone={signalQuality(c.signal).tone} />
								))}{" "}
							{r.clients ?? 0} 个客户端
						</span>
					</>
				),
			},
		],
	}));
	if (ports.length) {
		const wired = clients.filter((c) => c.kind === "wired");
		const hasBridged = clients.some(
			(c) => c.kind === "wired" && connectionMedium(c).ambiguous,
		);
		branches.push({
			id: "wired",
			height: Math.max(88, ports.length * 72),
			live: ports.some((p) => p.tx_rate || p.rx_rate),
			label: (
				<>
					<span>{hasBridged ? "有线 / 桥接" : "有线"}</span>
					<strong>{wired.length} 台设备</strong>↓{" "}
					{rate(ports.reduce((v, p) => v + (p.tx_rate ?? 0), 0))}
				</>
			),
			leaves: ports.map((p) => {
				const c = wired.find((c) => c.mac === p.peer || c.port === p.name);
				return {
					name: p.name,
					live: !!(p.tx_rate || p.rx_rate),
					content: (
						<>
							<strong>
								{p.name}
								{(c || p.peer) &&
									` · ${c ? clientDisplayName(c) : p.peer}`}
							</strong>
							<span>{link(p)}</span>↓ {rate(p.tx_rate ?? 0)} ↑{" "}
							{rate(p.rx_rate ?? 0)}
						</>
					),
				};
			}),
		});
	}
	const height = branches.reduce((n, b) => n + b.height, 0) || 128;
	let y = 0;
	return (
		<section className="owrt-panel owrt-map">
			<header className="owrt-panel-head">
				<h2>
					<Activity />
					网络路径
				</h2>
			</header>
			<svg
				className="owrt-circuit"
				viewBox="0 0 1500 380"
				preserveAspectRatio="none"
				aria-hidden="true"
			>
				<path d="M165 57H302V78 M426 125V57H360 M445 90V110H480V73 M556 146H648 M640 132V93H729 M810 110H743V146 M1108 85H1176V57 M1243 125H1303V75H1430 M138 250H294V222 M383 278H466 M470 337H400 M609 295V317H630V298H686 M557 367H665 M953 285H1014V350H1043 M1170 250H1202V221H1277" />
			</svg>
			<div className="owrt-network">
				<div className="owrt-node origin">
					<Globe />
					<div>
						<span>互联网</span>
						<strong>{data.wan_ip || wan?.ipv4?.[0] || DASH}</strong>网关{" "}
						{data.gateway || DASH}
					</div>
				</div>
				<div className="owrt-wire">
					<svg
						viewBox="0 0 100 10"
						preserveAspectRatio="none"
						aria-hidden="true"
					>
						<Wire from={5} to={5} live={!stale && data.internet} />
					</svg>
					<strong>↓ {rate(data.rx_rate)}</strong>
					<span>
						↑ {rate(data.tx_rate)}
						<small>
							{wan?.name} {link(wan)}
						</small>
					</span>
				</div>
				<div className="owrt-node router">
					<Router />
					<div>
						<span>此接入点</span>
						<strong>{data.system?.model || name}</strong>
						{lan?.ipv4?.[0] || data.system?.hostname || name}
						<span>已运行 {elapsed(data.system?.uptime)}</span>
					</div>
				</div>
				{branches.length > 0 && (
					<svg
						className="owrt-trunk"
						viewBox={"0 0 100 " + height}
						preserveAspectRatio="none"
						aria-hidden="true"
					>
						{branches.map((b) => {
							const center = y + b.height / 2;
							y += b.height;
							return (
								<Wire
									key={b.id}
									from={height / 2}
									to={center}
									live={!stale && b.live}
								/>
							);
						})}
					</svg>
				)}
				<div className="owrt-tree">
					{branches.map((b) => (
						<div
							key={b.id}
							className="owrt-branch"
							style={{ minHeight: b.height }}
						>
							<div className="owrt-node">{b.label}</div>
							<svg
								viewBox={"0 0 100 " + b.height}
								preserveAspectRatio="none"
								aria-hidden="true"
							>
								{b.leaves.map((l, i) => (
									<Wire
										key={l.name}
										from={b.height / 2}
										to={((i + 0.5) * b.height) / b.leaves.length}
										live={!stale && b.live && l.live}
									/>
								))}
							</svg>
							<div className="owrt-leaves">
								{b.leaves.map((l) => (
									<div key={l.name} className="owrt-node">
										{l.content}
									</div>
								))}
							</div>
						</div>
					))}
					{!branches.length && (
						<span className="owrt-muted">
							<Cable size={16} /> 暂无下行设备
						</span>
					)}
				</div>
			</div>
		</section>
	);
}

// Retain the actual five-minute time axis, including gaps across reconnects.
function series(data: Data, radio?: Radio) {
	return (data.samples ?? []).flatMap((s) => {
		const point = radio ? s.radios?.find((r) => r.name === radio.name) : s;
		return point ? [{ at: s.at, down: point.rx_rate, up: point.tx_rate }] : [];
	});
}
function ceiling(peak: number) {
	const scale = 10 ** Math.floor(Math.log10(Math.max(1, 8 * peak)));
	return (([1, 2, 5, 10].find((n) => scale * n >= peak * 8) ?? 10) * scale) / 8;
}
function Plot({
	points,
	mode = "叠加",
	name,
}: {
	points: ReturnType<typeof series>;
	mode?: string;
	name: string;
}) {
	const last = points[points.length - 1];
	if (!last) return <div className="owrt-muted">暂无曲线数据</div>;
	const max = ceiling(Math.max(...points.map((p) => Math.max(p.down, p.up))));
	const height = mode === "叠加" ? 100 : 47;
	return (
		<div className="owrt-plot">
			<small>{rate(max)}</small>
			<svg
				viewBox="0 0 600 100"
				role="img"
				aria-label={name + " 上下行速率曲线"}
				preserveAspectRatio="none"
			>
				{(["down", "up"] as const).map((dir) => {
					const top =
						mode === "叠加"
							? max
							: ceiling(Math.max(...points.map((p) => p[dir])));
					function position(p: (typeof points)[number]) {
						const value = (p[dir] * height) / top;
						return dir === "down" || mode === "叠加"
							? height - value
							: mode === "镜像"
								? 53 + value
								: 100 - value;
					}
					const line = points
						.map((p, i) => {
							const x = 600 - 2 * (last.at - p.at);
							const y = position(p);
							return (
								(i && p.at - points[i - 1].at <= 20 ? "L" : "M") +
								x +
								" " +
								y.toFixed(2)
							);
						})
						.join(" ");
					return (
						<g key={dir} className={"owrt-line " + dir}>
							<path d={line} vectorEffect="non-scaling-stroke" />
							<path
								d={"M600 " + position(last) + "h.01"}
								vectorEffect="non-scaling-stroke"
								strokeWidth="7"
								strokeLinecap="round"
							/>
						</g>
					);
				})}
			</svg>
		</div>
	);
}
function Spectrum({ radio: r }: { radio: Radio }) {
	const [low, high, offset] =
		r.band === "2g"
			? [2400, 2495, 2407]
			: r.band === "5g"
				? [5150, 5895, 5000]
				: [5925, 7125, 5950];
	const frequency =
		r.band === "2g" && r.channel === 14 ? 2484 : offset + 5 * r.channel;
	const width = Math.min(100, (100 * (r.width || 0)) / (high - low));
	const left = Math.max(
		0,
		Math.min(100 - width, (100 * (frequency - low)) / (high - low) - width / 2),
	);
	return (
		<div className="owrt-spectrum">
			<div>
				<span style={{ left: left + "%", width: width + "%" }} />
			</div>
			{low}
			<span>{high} MHz</span>
		</div>
	);
}

export function Throughput({ data, radios }: { data: Data; radios: Radio[] }) {
	const [mode, setMode] = useState("叠加");
	const [source, setSource] = useState("all");
	const rows = [undefined, ...radios].filter(
		(r) => source === "all" || source === (r?.name ?? ""),
	);
	const wan = data.interfaces?.find((n) => n.kind === "wan");
	const total = radios.reduce(
		(n, r) => n + (r.tx_rate ?? 0) + (r.rx_rate ?? 0),
		0,
	);
	const samples = data.samples ?? [];
	const windowSeconds = samples.length
		? samples[samples.length - 1].at - samples[0].at
		: 0;
	return (
		<div className="owrt-charts">
			<section className="owrt-panel">
				<header className="owrt-panel-head">
					<h2>
						<Activity />
						吞吐量
					</h2>
					<span className="owrt-muted">
						·{" "}
						{windowSeconds >= 295
							? "最近 5 分钟"
							: "已采集 " + windowSeconds + " 秒数据"}
					</span>
					<div className="owrt-key">
						<span>下载</span>
						<span>上传</span>
					</div>
				</header>
				{rows.map((r) => {
					const points = series(data, r);
					const label = r
						? bandLabel(r.band) + " 射频"
						: "上行链路 " + (wan?.name || "");
					const item = r ?? data;
					return (
						<div className="owrt-track" key={r?.name ?? ""}>
							<div>
								<b>{label}</b>
								<strong>↓ {rate(item.rx_rate ?? 0)}</strong>
								<strong>↑ {rate(item.tx_rate ?? 0)}</strong>
								{points.length > 0 && (
									<small>
										峰值 ↓ {rate(Math.max(...points.map((p) => p.down)))}　↑{" "}
										{rate(Math.max(...points.map((p) => p.up)))}
									</small>
								)}
							</div>
							<Plot points={points} mode={mode} name={r?.name ?? "上行链路"} />
						</div>
					);
				})}
				<div className="owrt-filters">
					<select
						aria-label="吞吐量来源"
						value={source}
						onChange={(e) => setSource(e.target.value)}
					>
						<option value="all">全部链路</option>
						<option value="">上行链路</option>
						{radios.map((r) => (
							<option value={r.name} key={r.name}>
								{bandLabel(r.band)} · {r.name}
							</option>
						))}
					</select>
					{["叠加", "镜像", "分开显示"].map((m) => (
						<button
							key={m}
							type="button"
							data-current={mode === m}
							onClick={() => setMode(m)}
						>
							{m}
						</button>
					))}
				</div>
			</section>
			<div className="owrt-radios">
				{!radios.length && (
					<section className="owrt-panel">
						<h2>
							<Wifi />
							射频
						</h2>
						<p className="owrt-empty">该节点没有上报无线射频</p>
					</section>
				)}
				{radios.map((r) => {
					const fraction = percentOf(
						(r.rx_rate ?? 0) + (r.tx_rate ?? 0),
						total,
					);
					return (
						<section
							className="owrt-panel owrt-radio"
							key={r.name}
							data-band={r.band}
						>
							<header>
								<Band band={r.band} />
								<strong>{standard(r)}</strong>
								<span>
									<i className={"owrt-dot " + (r.up ? "online" : "offline")} />
									{r.up ? "已上线" : "已下线"}
								</span>
							</header>
							<h3>
								信道 {r.channel || DASH} <span>{r.width || DASH} MHz</span>
							</h3>
							{r.channel && r.width && ["2g", "5g", "6g"].includes(r.band) ? (
								<Spectrum radio={r} />
							) : null}
							<div className="owrt-radio-stats">
								<div>
									客户端<strong>{r.clients ?? 0}</strong>
								</div>
								<div>
									发射功率
									<strong>
										{r.tx_power != null ? r.tx_power + " dBm" : DASH}
									</strong>
								</div>
								<div>
									噪声<strong>{formatSignal(r.noise)}</strong>
								</div>
								<div>
									空口时间<strong>{pct(r.airtime)}</strong>
								</div>
							</div>
							<div className="owrt-radio-chart">
								<div>
									<b>↓ {rate(r.rx_rate ?? 0)}</b>
									<br />↑ {rate(r.tx_rate ?? 0)}
								</div>
								<Plot name={r.name} points={series(data, r)} />
							</div>
							<div className="owrt-info">
								<Info size={13} />
								{fraction != null && fraction > 50
									? "最繁忙射频 · 占 Wi-Fi 流量的 " + pct(fraction)
									: r.name + " · " + (r.ssid || DASH)}
							</div>
						</section>
					);
				})}
			</div>
		</div>
	);
}
