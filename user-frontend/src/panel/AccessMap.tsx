import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Globe2, Maximize2, RefreshCw, Search, X } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { AccessIPs, fetchAccessRegionPages } from "./AccessIPs";
import {
	type AccessRow,
	aggregateISPStats,
	aggregateRegionBuckets,
	colors,
	countryEnglishName,
	type Flow,
	heat,
	label,
	mergeFlowsByOrigin,
	type NodeLocation,
	normalizeProvinceCode,
	normalizeProvinceFull,
	plot,
	provinces,
	type RegionKind,
	summarizeAccessKinds,
	world,
} from "./access-geo";
import { request } from "./api";
import { Modal } from "./controls";
import "./access-map.css";

type Props = { list: NodeLocation[]; privileged: boolean };
type SummaryResult = {
	unique: number;
	visits: number;
	pending: number;
	total: number;
	rows: AccessRow[];
};
type OriginSelection = {
	key: string;
	country: string;
	province?: string;
	label: string;
};
type DrillRequest = {
	serverId: number;
	initialRegion?: string;
	initialBucket?: string;
	initialKind?: RegionKind | "pending" | "all";
	initialISP?: string;
	initialCountry?: string;
	initialProvince?: string;
	servers: { id: number; name: string }[];
};

const empty: Flow[] = [];
const format = (n: number) => n.toLocaleString("zh-CN");
const provinceCodes = new Set(provinces.map((p) => p.code));

function AccessMap({ list, privileged }: Props) {
	const queryClient = useQueryClient();
	const [detail, setDetail] = useState(false);
	const [large, expand] = useState(false);
	const [hint, hover] = useState("");
	const [refreshing, setRefreshing] = useState(false);
	const [notice, setNotice] = useState("");
	const [activeOrigin, setActiveOrigin] = useState<OriginSelection | null>(
		null,
	);
	const [activeISP, setActiveISP] = useState("");
	const [activeKind, setActiveKind] = useState<string>("");
	const [drill, setDrill] = useState<DrillRequest | null>(null);
	const noticeTimer = useRef<number | undefined>(undefined);
	useEffect(() => {
		return () => {
			if (noticeTimer.current !== undefined) {
				window.clearTimeout(noticeTimer.current);
			}
		};
	}, []);
	function showNotice(text: string) {
		if (noticeTimer.current !== undefined) {
			window.clearTimeout(noticeTimer.current);
		}
		setNotice(text);
		noticeTimer.current = window.setTimeout(() => {
			setNotice("");
			noticeTimer.current = undefined;
		}, 4000);
	}
	async function refreshGeoIP() {
		if (refreshing) return;
		if (noticeTimer.current !== undefined) {
			window.clearTimeout(noticeTimer.current);
			noticeTimer.current = undefined;
		}
		setRefreshing(true);
		setNotice("正在刷新 GeoIP 数据库…");
		try {
			const res = await request<{
				status?: { state?: string };
				updated_servers?: number;
			}>("v1/geoip/refresh", "POST");
			await queryClient.invalidateQueries({ queryKey: ["access-map"] });
			const updated = res?.updated_servers ?? 0;
			showNotice(
				updated > 0
					? `GeoIP 已更新（更新 ${updated} 台服务器）`
					: "GeoIP 数据库已刷新",
			);
		} catch (err) {
			const message = err instanceof Error ? err.message : "未知错误";
			showNotice(`GeoIP 刷新失败：${message}`);
		} finally {
			setRefreshing(false);
		}
	}
	const { data, isError, isLoading } = useQuery({
		queryKey: ["access-map", privileged],
		queryFn: () => request<Flow[]>("v2/access-map"),
		enabled: privileged,
		retry: false,
		staleTime: 60000,
		refetchInterval: 120000,
		gcTime: 0,
	});
	const flows = privileged && Array.isArray(data) ? data : empty;
	const map = useMemo(() => plot(list, flows, detail), [list, flows, detail]);
	const { counts, peak, total, lines, pins, origins } = map;
	const originRanking = useMemo(
		() => mergeFlowsByOrigin(flows, detail),
		[flows, detail],
	);
	const nodeRanking = useMemo(() => {
		return [...map.targets]
			.filter(([code]) => map.pins.has(code))
			.map(([code, t]): [string, number] => [code, t.servers.length])
			.sort((a, b) => b[1] - a[1]);
	}, [map]);

	const insightServerIds = useMemo(() => {
		const ids = new Set<number>();
		for (const f of flows) ids.add(f.server_id);
		for (const n of list) ids.add(n.id);
		return [...ids].slice(0, 30);
	}, [flows, list]);

	const insights = useQuery({
		queryKey: ["access-map-insights", insightServerIds.join(",")],
		enabled: privileged && large,
		staleTime: 60000,
		gcTime: 0,
		retry: false,
		refetchOnWindowFocus: false,
		queryFn: async () => {
			const collected: { sid: number; row: AccessRow }[] = [];
			let pending = 0;
			for (let i = 0; i < insightServerIds.length; i += 3) {
				const batch = insightServerIds.slice(i, i + 3);
				const results = await Promise.all(
					batch.map(async (sid) => {
						const base = `v2/servers/${sid}/access-ips`;
						const first = await request<SummaryResult>(
							`${base}?page=1&order=desc`,
						);
						const [priv, fail] = await Promise.all([
							fetchAccessRegionPages(base, { region: "内网" }, 12),
							fetchAccessRegionPages(base, { region: "未知区域" }, 12),
						]);
						return { sid, first, priv, fail };
					}),
				);
				for (const r of results) {
					pending += r.first.pending ?? 0;
					for (const row of [
						...(Array.isArray(r.first.rows) ? r.first.rows : []),
						...r.priv,
						...r.fail,
					]) {
						collected.push({ sid: r.sid, row });
					}
				}
			}
			const dedup = new Map<string, AccessRow>();
			for (const { sid, row } of collected) {
				const key = `${sid}:${row.ip}`;
				const prev = dedup.get(key);
				if (!prev || (row.last_seen ?? 0) >= (prev.last_seen ?? 0)) {
					dedup.set(key, row);
				}
			}
			return { rows: [...dedup.values()], pending };
		},
	});

	const insightSummary = useMemo(
		() => summarizeAccessKinds(insights.data?.rows ?? []),
		[insights.data?.rows],
	);
	const ispStats = useMemo(
		() => aggregateISPStats(insights.data?.rows ?? []),
		[insights.data?.rows],
	);
	const regionBuckets = useMemo(
		() => aggregateRegionBuckets(insights.data?.rows ?? []),
		[insights.data?.rows],
	);

	function serverChoicesFor(origin: OriginSelection | undefined) {
		const byId = new Map<number, number>();
		if (origin) {
			for (const f of flows) {
				const country = f.country?.toUpperCase() ?? "";
				const matches = origin.province
					? country === "CN" &&
						normalizeProvinceCode(f.province) === origin.province
					: country === origin.country;
				if (matches)
					byId.set(f.server_id, (byId.get(f.server_id) ?? 0) + f.visits);
			}
		}
		const sorted = [...byId.entries()].sort((a, b) => b[1] - a[1]);
		const ids = sorted.length
			? sorted.map(([id]) => id)
			: insightServerIds.length
				? insightServerIds
				: list.map((n) => n.id);
		return ids.map((id) => ({
			id,
			name: list.find((n) => n.id === id)?.name ?? `服务器 #${id}`,
		}));
	}

	function openDrillFromOrigin(origin: OriginSelection) {
		setActiveOrigin(origin);
		const servers = serverChoicesFor(origin);
		const serverId = servers[0]?.id ?? list[0]?.id ?? 1;
		if (origin.province) {
			setDrill({
				serverId,
				servers,
				initialCountry: "CN",
				initialProvince: origin.province,
				initialRegion:
					normalizeProvinceFull(origin.province) || origin.province,
			});
		} else {
			setDrill({
				serverId,
				servers,
				initialCountry: origin.country,
				initialRegion:
					origin.country === "CN" ? "中国" : countryEnglishName(origin.country),
			});
		}
	}

	function selectPath(code: string) {
		if (!detail && code === "CN") {
			change(true);
			return;
		}
		if (detail && provinceCodes.has(code)) {
			openDrillFromOrigin({
				key: `p:${code}`,
				country: "CN",
				province: code,
				label: code,
			});
			return;
		}
		if (!detail && code) {
			openDrillFromOrigin({
				key: `c:${code}`,
				country: code,
				label: label(code),
			});
		}
	}

	function isPathSelected(code: string) {
		if (!activeOrigin) return false;
		if (activeOrigin.province) return activeOrigin.province === code;
		return !detail && activeOrigin.country === code;
	}

	function change(value: boolean) {
		hover("");
		setDetail(value);
	}
	function toggle(value: boolean) {
		hover("");
		expand(value);
	}
	function describe(code: string) {
		return (
			label(code) + (privileged ? ` · ${format(counts.get(code) ?? 0)} 次` : "")
		);
	}
	const status = !privileged
		? "服务器分布"
		: isLoading
			? "正在读取…"
			: isError
				? "统计暂不可用"
				: total
					? `累计 ${format(total)} 次`
					: detail
						? "暂无省级访问数据"
						: "暂无已定位访问";
	const title = privileged ? "服务器 web 访问量汇总图" : "服务器地图";
	const maxBucketVisits = regionBuckets[0]?.visits || 1;

	const mapBody = (
		<>
			<svg
				viewBox="0 0 800 400"
				className="flow-chart"
				aria-label={detail ? "中国省级地图" : "世界地图"}
				onPointerLeave={() => hover("")}
			>
				<g className="flow-land">
					{(detail ? provinces : world).map(({ code, d }, index) => {
						const drillChina = !detail && code === "CN";
						const clickable =
							drillChina ||
							(detail && provinceCodes.has(code)) ||
							(!detail && Boolean(code) && code !== "CN");
						const selected = code ? isPathSelected(code) : false;
						return (
							<path
								key={code + index}
								d={d}
								fill={
									code
										? heat(counts.get(code) ?? 0, peak) || "var(--land)"
										: "none"
								}
								onPointerEnter={() => hover(code ? describe(code) : "")}
								onPointerDown={() => hover(code ? describe(code) : "")}
								onClick={clickable ? () => selectPath(code) : undefined}
								onKeyDown={
									clickable
										? (e) => {
												if (e.key === "Enter" || e.key === " ") {
													e.preventDefault();
													selectPath(code);
												}
											}
										: undefined
								}
								role={clickable ? "button" : undefined}
								tabIndex={clickable ? 0 : undefined}
								data-selected={selected ? "true" : undefined}
								aria-label={
									clickable
										? drillChina
											? "查看中国省级地图"
											: `${label(code)}访问来源明细`
										: undefined
								}
								data-region={code}
								className={
									[
										drillChina ? "flow-china" : "",
										clickable ? "flow-clickable" : "",
										selected ? "flow-selected" : "",
									]
										.filter(Boolean)
										.join(" ") || undefined
								}
							>
								{code && <title>{describe(code)}</title>}
							</path>
						);
					})}
				</g>
				<g className="flow-paths">
					{lines.map(({ from, to, d }, i) => (
						<g key={`${from}:${to}`}>
							<path d={d} className="flow-arc" />
							<path
								d={d}
								pathLength="100"
								className="flow-beam"
								style={{
									animationDelay: `${-i * 0.47}s`,
									animationDuration: `${2.2 + (i % 5) * 0.36}s`,
								}}
							/>
						</g>
					))}
				</g>
				{origins.map(({ code, point: [x, y], tiny }) => (
					<circle
						key={code}
						cx={x}
						cy={y}
						r={tiny ? 5 : 2.6}
						fill={tiny ? heat(counts.get(code) ?? 0, peak) : "#f2fffd"}
						pointerEvents={tiny ? "auto" : "none"}
						onPointerEnter={() => hover(describe(code))}
					/>
				))}
				{[...pins].map(([iso, [x, y]]) => {
					const target = map.targets.get(iso);
					if (!target) return null;
					const isExternal = detail && map.externalPins.has(iso);
					const tip =
						label(iso) +
						" · " +
						target.servers.slice(0, 2).join("、") +
						(target.servers.length > 2
							? ` 等 ${target.servers.length} 台`
							: "") +
						(privileged ? ` · ${format(target.visits)} 次` : "");
					return (
						<g
							key={iso}
							transform={`translate(${x} ${y})`}
							className="flow-pin"
							data-pin={iso}
							data-external={isExternal ? "true" : undefined}
							onPointerEnter={() => hover(tip)}
							onPointerDown={() => hover(tip)}
							onClick={!detail && iso === "CN" ? () => change(true) : undefined}
						>
							<title>{tip}</title>
							<circle r="14" fill="transparent" />
							<circle
								r={detail && !isExternal ? 7 : 8}
								className="flow-pulse"
							/>
							<circle
								r={detail && !isExternal ? 4.5 : 5.5}
								fill="#ffcb66"
								stroke="#fff9db"
								strokeWidth="2"
							/>
							{isExternal && (
								<text x="16" y="6" className="flow-ext-label">
									{label(iso)}
								</text>
							)}
						</g>
					);
				})}
				{detail && (
					<g className="flow-ranking">
						<text x="25" y="62">
							{privileged ? "访问来源" : "服务器地区"}
						</text>
						{(privileged ? [...counts] : nodeRanking)
							.sort((a, b) => b[1] - a[1])
							.slice(0, 5)
							.map(([name, n], i) => (
								<g key={name} transform={`translate(25,${110 + i * 49})`}>
									<text>{label(name)}</text>
									<text className="flow-number" y="22">
										{format(n)}
										{privileged ? " 次" : " 台"}
									</text>
								</g>
							))}
					</g>
				)}
			</svg>
			{activeOrigin && !large && (
				<div className="flow-inline-filter">
					<button
						type="button"
						aria-pressed="true"
						title="打开该地区的访问 IP 明细"
						onClick={() => openDrillFromOrigin(activeOrigin)}
					>
						{activeOrigin.label}
					</button>
					<button
						type="button"
						className="flow-inline-clear"
						aria-label="清除地图地区筛选"
						onClick={() => {
							setActiveOrigin(null);
							setActiveISP("");
							setActiveKind("");
						}}
					>
						<X size={12} />
					</button>
				</div>
			)}
		</>
	);

	const insightsPanel = (
		<section className="flow-insights" aria-label="访问来源分析面板">
			{!privileged ? (
				<div className="flow-insight-block">
					<div className="flow-insight-head">
						<strong>服务器地区</strong>
						<small>共 {list.length} 台</small>
					</div>
					<div className="flow-rank-list">
						{nodeRanking.slice(0, 8).map(([code, n], i) => (
							<div key={code} className="flow-rank-static">
								<span>
									{i + 1}. {label(code)}
								</span>
								<b>{n} 台</b>
							</div>
						))}
					</div>
				</div>
			) : (
				<>
					{activeOrigin && (
						<section className="flow-active-chips" aria-label="当前地图筛选">
							<button
								type="button"
								className="flow-filter-chip"
								aria-pressed="true"
								onClick={() => openDrillFromOrigin(activeOrigin)}
							>
								地区：{activeOrigin.label}
							</button>
							<button
								type="button"
								className="flow-chip-reset"
								aria-label="重置地图筛选"
								onClick={() => {
									setActiveOrigin(null);
									setActiveISP("");
									setActiveKind("");
								}}
							>
								<X size={12} />
								重置
							</button>
						</section>
					)}

					<div className="flow-insight-block">
						<div className="flow-insight-head">
							<strong>非地理流量摘要</strong>
							<small>
								{insights.isFetching ? "汇总中…" : "点击筛选对应 IP"}
							</small>
						</div>
						<div className="flow-summary-chips">
							<button
								type="button"
								className="flow-summary-chip kind-private"
								aria-pressed={activeKind === "private"}
								onClick={() => {
									setActiveKind("private");
									const servers = serverChoicesFor(undefined);
									setDrill({
										serverId: servers[0]?.id ?? 1,
										servers,
										initialKind: "private",
										initialRegion: "内网",
									});
								}}
							>
								<span>内网 / 本机</span>
								<b>{format(insightSummary.private.visits)} 次</b>
								<small>{insightSummary.private.ips.toLocaleString()} IP</small>
							</button>
							<button
								type="button"
								className="flow-summary-chip kind-failed"
								aria-pressed={activeKind === "failed"}
								onClick={() => {
									setActiveKind("failed");
									const servers = serverChoicesFor(undefined);
									setDrill({
										serverId: servers[0]?.id ?? 1,
										servers,
										initialKind: "failed",
										initialRegion: "未知区域",
									});
								}}
							>
								<span>查询失败</span>
								<b>{format(insightSummary.failed.visits)} 次</b>
								<small>{insightSummary.failed.ips.toLocaleString()} IP</small>
							</button>
							<button
								type="button"
								className="flow-summary-chip kind-pending"
								aria-pressed={activeKind === "pending"}
								onClick={() => {
									setActiveKind("pending");
									const servers = serverChoicesFor(undefined);
									setDrill({
										serverId: servers[0]?.id ?? 1,
										servers,
										initialKind: "pending",
									});
								}}
							>
								<span>待查询</span>
								<b>{format(insights.data?.pending ?? 0)} 个</b>
							</button>
						</div>
					</div>

					<div className="flow-insight-block">
						<div className="flow-insight-head">
							<strong>
								{detail ? "省份排名（跨服务器合并）" : "国家 / 地区排名"}
							</strong>
							<small>点击联动 IP 明细</small>
						</div>
						{originRanking.length ? (
							<div className="flow-rank-list">
								{originRanking.slice(0, 10).map((item, i) => {
									const itemKey = item.province
										? `p:${item.province}`
										: `c:${item.code}`;
									const selected = activeOrigin?.key === itemKey;
									return (
										<button
											type="button"
											key={itemKey}
											className="flow-rank-row"
											aria-pressed={selected}
											onClick={() =>
												openDrillFromOrigin({
													key: itemKey,
													country: item.country,
													...(item.province ? { province: item.province } : {}),
													label: item.label,
												})
											}
										>
											<span className="flow-rank-no">{i + 1}</span>
											<span className="flow-rank-body">
												<span>{item.label}</span>
												<span className="flow-rank-bar" aria-hidden="true">
													<i
														style={{
															width: `${Math.max(3, (item.visits / (originRanking[0]?.visits || 1)) * 100)}%`,
														}}
													/>
												</span>
											</span>
											<span className="flow-rank-num">
												<b>{format(item.visits)}</b>
												<small>
													{item.ips ? `${format(item.ips)} IP` : "次"}
												</small>
											</span>
										</button>
									);
								})}
							</div>
						) : (
							<p className="flow-empty-note">暂无已定位来源排名</p>
						)}
					</div>

					<div className="flow-insight-block">
						<div className="flow-insight-head">
							<strong>ISP / 运营商</strong>
							<small>点击筛选运营商</small>
						</div>
						{ispStats.length ? (
							<div className="flow-isp-list">
								{ispStats.slice(0, 8).map((s) => (
									<button
										type="button"
										key={s.isp}
										className="flow-isp-pill"
										aria-pressed={activeISP === s.isp}
										onClick={() => {
											if (activeISP === s.isp) {
												setActiveISP("");
												return;
											}
											setActiveISP(s.isp);
											const servers = serverChoicesFor(undefined);
											setDrill({
												serverId: servers[0]?.id ?? 1,
												servers,
												initialISP: s.isp,
											});
										}}
									>
										<span className="flow-isp-label">
											<b>{s.isp}</b>
											<small>{(s.share * 100).toFixed(1)}%</small>
										</span>
										<span className="flow-isp-bar" aria-hidden="true">
											<i
												style={{
													width: `${Math.max(4, (s.share / (ispStats[0]?.share || 1)) * 100)}%`,
												}}
											/>
										</span>
										<small className="flow-isp-visits">
											{format(s.visits)} 次
										</small>
									</button>
								))}
							</div>
						) : (
							<p className="flow-empty-note">
								{insights.isFetching ? "正在读取运营商分布…" : "暂无运营商样本"}
							</p>
						)}
					</div>

					<div className="flow-insight-block">
						<div className="flow-insight-head">
							<strong>地区分桶（规范化合并）</strong>
							<small>同名地区已合并</small>
						</div>
						{regionBuckets.length ? (
							<div className="flow-bucket-list">
								{regionBuckets.slice(0, 8).map((b) => (
									<button
										type="button"
										key={b.key}
										className="flow-bucket-row"
										aria-pressed={drill?.initialBucket === b.key}
										title={`${b.key} · ${format(b.visits)} 次 · ${b.ips} 个 IP`}
										onClick={() => {
											const servers = serverChoicesFor(
												b.provinceCode
													? {
															key: `p:${b.provinceCode}`,
															country: "CN",
															province: b.provinceCode,
															label: b.provinceCode,
														}
													: undefined,
											);
											setDrill({
												serverId: servers[0]?.id ?? 1,
												servers,
												initialBucket: b.key,
											});
										}}
									>
										<span className="flow-bucket-text">
											<span className="flow-bucket-title">{b.label}</span>
											<span className="flow-bucket-bar" aria-hidden="true">
												<i
													style={{
														width: `${Math.max(3, (b.visits / maxBucketVisits) * 100)}%`,
													}}
												/>
											</span>
										</span>
										<span className="flow-bucket-num">
											<b>{format(b.visits)}</b>
											<small>
												{b.ips.toLocaleString()} IP · {b.isp}
											</small>
										</span>
									</button>
								))}
							</div>
						) : (
							<p className="flow-empty-note">
								{insights.isFetching ? "正在合并地区分桶…" : "暂无地区分桶数据"}
							</p>
						)}
					</div>
				</>
			)}
		</section>
	);

	const content = (
		<div className={`flow-content${large ? " is-expanded" : ""}`}>
			<div className="flow-head">
				<h3>
					<Globe2 />
					{title}
				</h3>
				<div className="flow-tabs">
					{["世界", "中国"].map((item, i) => (
						<button
							type="button"
							key={item}
							aria-pressed={detail === !!i}
							onClick={() => change(!!i)}
						>
							{item}
						</button>
					))}
				</div>
				{privileged && !large && (
					<button
						type="button"
						className="flow-analytics-btn"
						aria-label="来源分析"
						title="查看合并排名、运营商与 IP 分析"
						onClick={() => toggle(true)}
					>
						<Search size={13} />
						<span>分析</span>
					</button>
				)}
				{privileged && (
					<button
						type="button"
						className="flow-refresh"
						aria-label="刷新 GeoIP 数据库"
						title="刷新 GeoIP 数据库"
						disabled={refreshing}
						onClick={refreshGeoIP}
					>
						<RefreshCw
							size={14}
							className={refreshing ? "flow-spin" : undefined}
						/>
					</button>
				)}
				{!large && (
					<button
						type="button"
						className="flow-expand"
						aria-label="放大地图"
						onClick={() => toggle(true)}
					>
						<Maximize2 size={15} />
					</button>
				)}
			</div>
			{large ? (
				<div className="flow-expanded-layout">
					<div className="flow-map-pane">{mapBody}</div>
					{insightsPanel}
				</div>
			) : (
				mapBody
			)}
			<div className="flow-foot">
				<span title={hint || notice || status}>{hint || notice || status}</span>
				{!hint && !notice && (
					<>
						<span className="flow-key" title="服务器按国家或地区示意">
							<i />
							服务器
						</span>
						{privileged && (
							<span
								className="flow-scale"
								role="img"
								aria-label="访问量从低到高"
							>
								低
								{colors.map((color) => (
									<b key={color} style={{ background: color }} />
								))}
								高
							</span>
						)}
					</>
				)}
			</div>
			{large && (
				<p className="flow-note">
					服务器位置按国家或地区示意。
					{privileged &&
						"颜色表示已定位的累计访问次数，流线指向服务器，不代表实时请求。点击省份或国家可联动筛选访问 IP。"}
					{detail &&
						privileged &&
						"仅统计可定位到省级的访问，国内及港澳台服务器按省份标示在地图上，境外服务器有国内访问时显示在右侧。"}
					{!detail && "点击中国查看省级地图。"}
				</p>
			)}
		</div>
	);

	return (
		<article className="panel access-map">
			{large ? (
				<Modal title={title} close={() => toggle(false)} wide>
					{content}
				</Modal>
			) : (
				content
			)}
			{drill && (
				<AccessIPs
					key={`${drill.serverId}:${drill.initialRegion ?? ""}:${drill.initialBucket ?? ""}:${drill.initialKind ?? ""}:${drill.initialISP ?? ""}`}
					id={drill.serverId}
					close={() => setDrill(null)}
					initialRegion={drill.initialRegion}
					initialBucket={drill.initialBucket}
					initialKind={drill.initialKind}
					initialISP={drill.initialISP}
					initialCountry={drill.initialCountry}
					initialProvince={drill.initialProvince}
					servers={drill.servers}
				/>
			)}
		</article>
	);
}
// The panel clock and live samples change every second. Redraw only for location changes.
export default memo(
	AccessMap,
	(a, b) =>
		a.privileged === b.privileged &&
		a.list.length === b.list.length &&
		a.list.every(
			(s, i) =>
				s.id === b.list[i].id &&
				s.place === b.list[i].place &&
				s.province === b.list[i].province &&
				s.name === b.list[i].name,
		),
);
