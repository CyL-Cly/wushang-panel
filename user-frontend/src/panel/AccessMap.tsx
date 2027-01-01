import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Globe2, Maximize2, RefreshCw, Search, X } from "lucide-react";
import {
	memo,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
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
const provinceCodes = new Set(provinces.map((p) => p.code));

function subscribeVisibility(notify: () => void) {
	document.addEventListener("visibilitychange", notify);
	return () => document.removeEventListener("visibilitychange", notify);
}

const isVisible = () => !document.hidden;

function AccessMap({ list, privileged }: Props) {
	const { t, i18n } = useTranslation("translation", { keyPrefix: "accessMap" });
	const english = i18n.resolvedLanguage !== "zh-CN";
	const format = useMemo(
		() => new Intl.NumberFormat(english ? "en-US" : "zh-CN").format,
		[english],
	);
	function regionLabel(code: string) {
		if (!english) return label(code);
		return provinceCodes.has(code)
			? t(`provinceNames.${code}`, { defaultValue: code })
			: countryEnglishName(code);
	}
	const visible = useSyncExternalStore(subscribeVisibility, isVisible);
	const queryClient = useQueryClient();
	const [detail, setDetail] = useState(false);
	const [nodeId, setNodeId] = useState<number | undefined>();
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
		setNotice(t("refreshing"));
		try {
			const res = await request<{
				status?: { state?: string };
				updated_servers?: number;
			}>("v1/geoip/refresh", "POST");
			await queryClient.invalidateQueries({ queryKey: ["access-map"] });
			const updated = res?.updated_servers ?? 0;
			showNotice(updated > 0 ? t("updated", { updated }) : t("refreshed"));
		} catch (err) {
			showNotice(
				t("refreshFailed", {
					message: err instanceof Error ? err.message : t("unknownError"),
				}),
			);
		} finally {
			setRefreshing(false);
		}
	}
	const { data, isError, isPending, isFetching, refetch } = useQuery({
		queryKey: ["access-map", privileged],
		queryFn: () => request<Flow[]>("v2/access-map"),
		enabled: privileged && visible,
		retry: false,
		staleTime: 60000,
		refetchInterval: 120000,
		refetchIntervalInBackground: false,
		refetchOnWindowFocus: false,
		gcTime: 0,
	});
	// Both views and every node share one response and the browser's HTTP cache.
	const allFlows = useMemo(
		() =>
			privileged && Array.isArray(data)
				? data.filter((row) => row.visits > 0)
				: empty,
		[privileged, data],
	);
	const nodeOptions = useMemo(() => {
		const names = new Map(list.map((node) => [node.id, node.name]));
		for (const { server_id } of allFlows) {
			if (!names.has(server_id)) names.set(server_id, `#${server_id}`);
		}
		return names;
	}, [list, allFlows]);
	const selectedId =
		privileged && nodeId !== undefined && nodeOptions.has(nodeId)
			? nodeId
			: undefined;
	const flows = useMemo(
		() =>
			selectedId === undefined
				? allFlows
				: allFlows.filter((f) => f.server_id === selectedId),
		[allFlows, selectedId],
	);
	const map = useMemo(() => {
		const nodes =
			selectedId === undefined
				? list
				: list.filter((node) => node.id === selectedId);
		return plot(nodes, flows, detail);
	}, [list, flows, detail, selectedId]);
	const { counts, peak, total, uniqueIPs, lines, pins, origins } = map;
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
		if (selectedId !== undefined) return [selectedId];
		// Prefer active nodes within the existing cap and keep the key stable across polls.
		const ids = [...nodeOptions.keys()].sort((a, b) => a - b);
		if (ids.length <= 30) return ids;
		const active = new Set(flows.map((flow) => flow.server_id));
		return ids
			.filter((id) => active.has(id))
			.concat(ids.filter((id) => !active.has(id)))
			.slice(0, 30);
	}, [selectedId, nodeOptions, flows]);

	const insights = useQuery({
		queryKey: ["access-map-insights", insightServerIds.join(",")],
		enabled: privileged && visible && large && insightServerIds.length > 0,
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
			name: nodeOptions.get(id) ?? `#${id}`,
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
				label: regionLabel(code),
			});
			return;
		}
		if (!detail && code) {
			openDrillFromOrigin({
				key: `c:${code}`,
				country: code,
				label: regionLabel(code),
			});
		}
	}

	function isPathSelected(code: string) {
		if (!activeOrigin) return false;
		if (activeOrigin.province) return activeOrigin.province === code;
		return !detail && activeOrigin.country === code;
	}

	function resetSelection() {
		hover("");
		setActiveOrigin(null);
		setActiveISP("");
		setActiveKind("");
	}
	function change(value: boolean) {
		if (value === detail) return;
		resetSelection();
		setDetail(value);
	}
	function selectNode(id?: number) {
		resetSelection();
		setNodeId(id);
	}
	function toggle(value: boolean) {
		hover("");
		expand(value);
	}
	function describe(code: string) {
		return (
			regionLabel(code) +
			(privileged
				? ` · ${t("visitCount", { visits: format(counts.get(code) ?? 0) })}`
				: "")
		);
	}
	const loading = privileged && isPending;
	const failed = privileged && isError && data === undefined;
	const title = privileged ? t("title") : t("servers");
	const maxBucketVisits = regionBuckets[0]?.visits || 1;
	const top = originRanking[0];
	const ipHint = uniqueIPs === null ? t("ipsUnavailable") : t("ipsByNode");
	const retry = (
		<button
			type="button"
			className="flow-retry"
			disabled={!visible || isFetching}
			onClick={() => void refetch({ cancelRefetch: false })}
		>
			<RefreshCw size={13} aria-hidden="true" />
			{t("retry")}
		</button>
	);

	const hasMap = !privileged || (!loading && !failed && total > 0);
	const areas = !hasMap ? [] : detail ? provinces : world;
	const mapBody = (
		<>
			<svg
				viewBox="0 0 800 400"
				className="flow-chart"
				aria-label={detail ? t("chinaMap") : t("worldMap")}
				onPointerLeave={() => hover("")}
			>
				<g className="flow-land">
					{areas.map(({ code, d }, index) => {
						const drillChina = !detail && code === "CN";
						const clickable =
							drillChina ||
							(privileged &&
								(detail ? provinceCodes.has(code) : Boolean(code)));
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
											? t("openChina")
											: t("openRegion", { region: regionLabel(code) })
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
						regionLabel(iso) +
						" · " +
						target.servers.slice(0, 2).join("、") +
						(target.servers.length > 2
							? t("serverCount", { count: target.servers.length })
							: "") +
						(privileged
							? ` · ${t("visitCount", { visits: format(target.visits) })}`
							: "");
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
									{regionLabel(iso)}
								</text>
							)}
						</g>
					);
				})}
				{detail && (
					<g className="flow-ranking">
						<text x="25" y="62">
							{privileged ? t("sources") : t("serverRegions")}
						</text>
						{(privileged ? [...counts] : nodeRanking)
							.sort((a, b) => b[1] - a[1])
							.slice(0, 5)
							.map(([name, n], i) => (
								<g key={name} transform={`translate(25,${110 + i * 49})`}>
									<text>{regionLabel(name)}</text>
									<text className="flow-number" y="22">
										{privileged
											? t("visitCount", { visits: format(n) })
											: t("nodeCount", { nodes: format(n) })}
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
						title={t("openRegion", { region: activeOrigin.label })}
						onClick={() => openDrillFromOrigin(activeOrigin)}
					>
						{activeOrigin.label}
					</button>
					<button
						type="button"
						className="flow-inline-clear"
						aria-label={t("clearRegion")}
						onClick={resetSelection}
					>
						<X size={12} />
					</button>
				</div>
			)}
		</>
	);

	const mapPane = (
		<div className="flow-map-pane" aria-busy={loading}>
			{loading ? (
				<div className="flow-state flow-loading" role="status">
					<Globe2 className="flow-loading-icon" size={34} aria-hidden="true" />
					{t("loading")}
				</div>
			) : failed ? (
				<div className="flow-state" role="alert">
					{t("failed")}
					{retry}
				</div>
			) : privileged && !total ? (
				<div className="flow-state" role="status">
					{detail ? t("emptyChina") : t("emptyWorld")}
					{detail ? (
						<button
							type="button"
							className="flow-retry"
							onClick={() => change(false)}
						>
							{t("showWorld")}
						</button>
					) : (
						selectedId !== undefined && (
							<button
								type="button"
								className="flow-retry"
								onClick={() => selectNode()}
							>
								{t("showAll")}
							</button>
						)
					)}
				</div>
			) : (
				mapBody
			)}
		</div>
	);

	const insightsPanel = (
		<section className="flow-insights" aria-label={t("analysisPanel")}>
			{!privileged ? (
				<div className="flow-insight-block">
					<div className="flow-insight-head">
						<strong>{t("serverRegions")}</strong>
						<small>{t("nodeCount", { nodes: format(list.length) })}</small>
					</div>
					<div className="flow-rank-list">
						{nodeRanking.slice(0, 8).map(([code, n], i) => (
							<div key={code} className="flow-rank-static">
								<span>
									{i + 1}. {regionLabel(code)}
								</span>
								<b>{t("nodeCount", { nodes: format(n) })}</b>
							</div>
						))}
					</div>
				</div>
			) : (
				<>
					{insights.isError && (
						<div role="alert" className="flow-warning">
							{t("analysisFailed")}
							<button
								type="button"
								className="flow-retry"
								disabled={!visible || insights.isFetching}
								onClick={() => void insights.refetch({ cancelRefetch: false })}
							>
								{t("retry")}
							</button>
						</div>
					)}
					{activeOrigin && (
						<section className="flow-active-chips" aria-label={t("filters")}>
							<button
								type="button"
								className="flow-filter-chip"
								aria-pressed="true"
								onClick={() => openDrillFromOrigin(activeOrigin)}
							>
								{t("region", { region: activeOrigin.label })}
							</button>
							<button
								type="button"
								className="flow-chip-reset"
								aria-label={t("resetFilters")}
								onClick={resetSelection}
							>
								<X size={12} />
								{t("reset")}
							</button>
						</section>
					)}

					<div className="flow-insight-block">
						<div className="flow-insight-head">
							<strong>{t("unlocated")}</strong>
							<small>
								{insights.isFetching ? t("analyzing") : t("filterIps")}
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
								<span>{t("private")}</span>
								<b>
									{t("visitCount", {
										visits: format(insightSummary.private.visits),
									})}
								</b>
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
								<span>{t("lookupFailed")}</span>
								<b>
									{t("visitCount", {
										visits: format(insightSummary.failed.visits),
									})}
								</b>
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
								<span>{t("pending")}</span>
								<b>
									{t("pendingCount", {
										ips: format(insights.data?.pending ?? 0),
									})}
								</b>
							</button>
						</div>
					</div>

					<div className="flow-insight-block">
						<div className="flow-insight-head">
							<strong>
								{detail ? t("provinceRanking") : t("countryRanking")}
							</strong>
							<small>{t("showIps")}</small>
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
													label: regionLabel(item.code),
												})
											}
										>
											<span className="flow-rank-no">{i + 1}</span>
											<span className="flow-rank-body">
												<span>{regionLabel(item.code)}</span>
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
													{item.ips ? `${format(item.ips)} IP` : t("unit")}
												</small>
											</span>
										</button>
									);
								})}
							</div>
						) : (
							<p className="flow-empty-note">{t("noRanking")}</p>
						)}
					</div>

					<div className="flow-insight-block">
						<div className="flow-insight-head">
							<strong>{t("providers")}</strong>
							<small>{t("filterProvider")}</small>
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
											{t("visitCount", { visits: format(s.visits) })}
										</small>
									</button>
								))}
							</div>
						) : (
							<p className="flow-empty-note">
								{insights.isFetching ? t("analyzing") : t("noProviders")}
							</p>
						)}
					</div>

					<div className="flow-insight-block">
						<div className="flow-insight-head">
							<strong>{t("buckets")}</strong>
							<small>{t("mergedRegions")}</small>
						</div>
						{regionBuckets.length ? (
							<div className="flow-bucket-list">
								{regionBuckets.slice(0, 8).map((b) => (
									<button
										type="button"
										key={b.key}
										className="flow-bucket-row"
										aria-pressed={drill?.initialBucket === b.key}
										title={`${b.key} · ${t("visitCount", { visits: format(b.visits) })} · ${b.ips} IP`}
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
								{insights.isFetching ? t("analyzing") : t("noBuckets")}
							</p>
						)}
					</div>
				</>
			)}
		</section>
	);

	const nodeFilter = privileged && nodeOptions.size > 0 && (
		<select
			className="flow-node"
			aria-label={t("filter")}
			value={selectedId ?? ""}
			title={selectedId === undefined ? t("all") : nodeOptions.get(selectedId)}
			onChange={(event) =>
				selectNode(event.target.value ? Number(event.target.value) : undefined)
			}
		>
			<option value="">{t("all")}</option>
			{[...nodeOptions].map(([id, name]) => (
				<option key={id} value={id}>
					{name}
				</option>
			))}
		</select>
	);

	const content = (
		<div className={`flow-content${large ? " is-expanded" : ""}`}>
			<div className="flow-head">
				<h3>
					<Globe2 />
					{title}
				</h3>
				<fieldset className="flow-tabs" aria-label={t("view")}>
					{[t("world"), t("china")].map((item, i) => (
						<button
							type="button"
							key={item}
							aria-pressed={detail === !!i}
							onClick={() => change(!!i)}
						>
							{item}
						</button>
					))}
				</fieldset>
				{large && nodeFilter}
				{privileged && !large && (
					<button
						type="button"
						className="flow-analytics-btn"
						aria-label={t("analysis")}
						title={t("analysis")}
						onClick={() => toggle(true)}
					>
						<Search size={13} />
						<span>{t("analyze")}</span>
					</button>
				)}
				{privileged && (
					<button
						type="button"
						className="flow-refresh"
						aria-label={t("refresh")}
						title={t("refresh")}
						disabled={refreshing || !visible}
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
						aria-label={t("expand")}
						title={t("expand")}
						onClick={() => toggle(true)}
					>
						<Maximize2 size={15} />
					</button>
				)}
			</div>
			{privileged && !failed && (
				<dl
					className="flow-metrics"
					aria-label={t("summary")}
					aria-busy={loading}
				>
					<div>
						<dt>{t("visits")}</dt>
						<dd>{!loading && format(total)}</dd>
					</div>
					<div title={ipHint}>
						<dt>{t("ips")}</dt>
						<dd aria-description={ipHint}>
							{!loading && (uniqueIPs === null ? "—" : format(uniqueIPs))}
						</dd>
					</div>
					<div>
						<dt>{detail ? t("provinces") : t("countries")}</dt>
						<dd>{!loading && format(originRanking.length)}</dd>
					</div>
					<div>
						<dt>{t("top")}</dt>
						<dd
							title={
								top &&
								`${regionLabel(top.code)} · ${t("visitCount", { visits: format(top.visits) })}`
							}
						>
							{!loading && (top ? regionLabel(top.code) : "—")}
						</dd>
					</div>
				</dl>
			)}
			{large ? (
				<div className="flow-expanded-layout">
					{mapPane}
					{insightsPanel}
				</div>
			) : (
				mapPane
			)}
			<div className="flow-foot">
				{!large && nodeFilter}
				{privileged && isError && !failed ? (
					<span role="alert" className="flow-warning">
						{t("stale")}
						{retry}
					</span>
				) : hint || notice ? (
					<span className="flow-message" title={hint || notice}>
						{hint || notice}
					</span>
				) : (
					hasMap && (
						<>
							<span className="flow-key" title={t("locationNote")}>
								<i />
								{t("server")}
							</span>
							{privileged && (
								<span className="flow-scale" role="img" aria-label={t("scale")}>
									{t("low")}
									{colors.map((color) => (
										<b key={color} style={{ background: color }} />
									))}
									{t("high")}
								</span>
							)}
						</>
					)
				)}
			</div>
			{large && (
				<p className="flow-note">
					{t("locationNote")} {privileged && t("mapNote")}{" "}
					{detail && privileged && t("provinceNote")}{" "}
					{!detail && t("worldNote")}{" "}
					{privileged && selectedId === undefined && t("ipsByNode")}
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
