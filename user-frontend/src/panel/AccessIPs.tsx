import { useMutation, useQuery } from "@tanstack/react-query";
import { RotateCcw, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
	ACCESS_SORT_OPTIONS,
	type AccessRow,
	type AccessSortKey,
	aggregateISPStats,
	aggregateRegionBuckets,
	enrichAccessRow,
	label,
	matchesAccessText,
	type RegionKind,
	sortEnrichedRows,
	summarizeAccessKinds,
} from "./access-geo";
import { request } from "./api";
import { Modal, Toggle } from "./controls";
import "./access-ips.css";

type Settings = {
	online: boolean;
	supported: boolean;
	setting: {
		enabled: boolean;
		offline: boolean;
		forced: boolean;
		effective_offline: boolean;
		processed: number;
		warning: string;
		database: string;
	};
};
type Result = {
	unique: number;
	visits: number;
	pending: number;
	total: number;
	rows: AccessRow[];
};
type KindFilter = "all" | RegionKind | "pending";

const PAGE_SIZE = 50;
const AUTO_POOL_PAGES = 20;
const date = (ts: number) =>
	ts
		? new Date(ts * 1000).toLocaleString("zh-CN", { hour12: false })
		: "尚未处理";
const format = (n: number) => n.toLocaleString("zh-CN");

function isIPQuery(value: string): boolean {
	const t = value.trim();
	if (!t || !/^[0-9a-fA-F.:]+$/.test(t)) return false;
	return /[.:]/.test(t) || /^\d+$/.test(t);
}

function mergeRowsByIP(...groups: (readonly AccessRow[] | undefined)[]) {
	const map = new Map<string, AccessRow>();
	for (const group of groups) {
		if (!group) continue;
		for (const row of group) {
			const prev = map.get(row.ip);
			if (!prev || (row.last_seen ?? 0) >= (prev.last_seen ?? 0)) {
				map.set(row.ip, row);
			}
		}
	}
	return [...map.values()];
}

export async function fetchAccessRegionPool(
	base: string,
	params: Record<string, string>,
	maxPages: number,
): Promise<{ rows: AccessRow[]; total: number }> {
	const firstQuery = new URLSearchParams({
		...params,
		page: "1",
		order: "desc",
	});
	const first = await request<Result>(`${base}?${firstQuery}`);
	const total = first?.total ?? 0;
	const pages = Math.min(Math.ceil(total / PAGE_SIZE), maxPages);
	if (pages <= 1) return { rows: first?.rows ?? [], total };
	const pageNums = Array.from({ length: pages - 1 }, (_, i) => i + 2);
	const collected: AccessRow[][] = [first.rows ?? []];
	for (let i = 0; i < pageNums.length; i += 4) {
		const batch = pageNums.slice(i, i + 4);
		const results = await Promise.all(
			batch.map((p) =>
				request<Result>(
					`${base}?${new URLSearchParams({
						...params,
						page: String(p),
						order: "desc",
					})}`,
				),
			),
		);
		for (const r of results) collected.push(r.rows ?? []);
	}
	return { rows: collected.flat(), total };
}

export async function fetchAccessRegionPages(
	base: string,
	params: Record<string, string>,
	maxPages: number,
): Promise<AccessRow[]> {
	return (await fetchAccessRegionPool(base, params, maxPages)).rows;
}

export function AccessIPs({
	id,
	close,
	initialRegion = "",
	initialKind = "all",
	initialISP = "",
	initialBucket,
	initialCountry,
	initialProvince,
	servers,
}: {
	id: number;
	close: () => void;
	initialRegion?: string;
	initialKind?: KindFilter;
	initialBucket?: string;
	initialISP?: string;
	initialCountry?: string;
	initialProvince?: string;
	servers?: { id: number; name: string }[];
}) {
	const [activeId, setActiveId] = useState(id);
	useEffect(() => {
		setActiveId(id);
	}, [id]);
	const base = `v2/servers/${activeId}/access-ips`;
	const [ip, setIP] = useState("");
	const [region, setRegion] = useState(
		() =>
			initialRegion ||
			(initialKind === "private"
				? "内网"
				: initialKind === "failed"
					? "未知区域"
					: ""),
	);
	const [kindFilter, setKindFilter] = useState<KindFilter>(initialKind);
	const [ispFilter, setISPFilter] = useState(initialISP);
	const [activeBucket, setActiveBucket] = useState<string | null>(
		initialBucket ?? null,
	);
	const [countryFilter, setCountryFilter] = useState<string | undefined>(
		initialCountry,
	);
	const [provinceFilter, setProvinceFilter] = useState<string | undefined>(
		initialProvince,
	);
	const [sortBy, setSortBy] = useState<AccessSortKey>("visits");
	const [page, setPage] = useState(1);
	const [order, setOrder] = useState("desc");
	const [showAllBuckets, setShowAllBuckets] = useState(false);
	const [loadAllRequested, setLoadAllRequested] = useState(false);
	const [showAllISP, setShowAllISP] = useState(false);
	const [panelsOpen, setPanelsOpen] = useState(true);
	const isDrillInitial = Boolean(
		initialRegion ||
			initialBucket ||
			initialProvince ||
			initialKind !== "all" ||
			initialISP,
	);
	const [settingsOpen, setSettingsOpen] = useState(!isDrillInitial);

	const ipParam = isIPQuery(ip) ? ip.trim() : "";
	const query = new URLSearchParams({
		ip: ipParam,
		region,
		page: String(page),
		order,
	});
	const status = useQuery({
		queryKey: [base, "settings"],
		queryFn: () => request<Settings>(`${base}/settings`),
		refetchInterval: 5000,
		gcTime: 0,
	});
	const stats = useQuery({
		queryKey: [base, query.toString()],
		queryFn: () => request<Result>(`${base}?${query}`),
		refetchInterval: 15000,
		gcTime: 0,
	});
	const save = useMutation({
		mutationFn: (body: {
			enabled: boolean;
			offline: boolean;
			reset: boolean;
		}) => request<Settings>(`${base}/settings`, "PUT", body),
		onSuccess: async () => {
			await Promise.all([status.refetch(), stats.refetch()]);
		},
	});

	const clientMode =
		kindFilter !== "all" ||
		Boolean(ispFilter) ||
		Boolean(activeBucket) ||
		Boolean(countryFilter) ||
		Boolean(provinceFilter) ||
		(ip.trim() !== "" && !ipParam) ||
		sortBy !== "visits";
	const wantPool = clientMode || loadAllRequested;
	const poolPages = loadAllRequested ? 500 : AUTO_POOL_PAGES;

	// Complete private & failed sets are small in practice and give exact chip totals.
	const nonGeo = useQuery({
		queryKey: [base, "non-geo-rows"],
		queryFn: async () => {
			const [priv, fail] = await Promise.all([
				fetchAccessRegionPages(base, { region: "内网" }, 12),
				fetchAccessRegionPages(base, { region: "未知区域" }, 12),
			]);
			return mergeRowsByIP(priv, fail);
		},
		enabled: Boolean(stats.data),
		retry: false,
		staleTime: 60000,
		gcTime: 0,
		refetchOnWindowFocus: false,
	});

	const poolQuery = useQuery({
		queryKey: [
			base,
			"filtered-pool",
			ipParam,
			activeBucket ?? region,
			poolPages,
		],
		queryFn: () =>
			fetchAccessRegionPool(
				base,
				{
					ip: ipParam,
					region: activeBucket ?? region,
				},
				poolPages,
			),
		enabled: wantPool && Boolean(stats.data),
		retry: false,
		staleTime: 60000,
		gcTime: 0,
		refetchOnWindowFocus: false,
	});

	const geoPool = useMemo(
		() =>
			wantPool
				? mergeRowsByIP(poolQuery.data?.rows, stats.data?.rows)
				: (stats.data?.rows ?? []),
		[wantPool, poolQuery.data, stats.data?.rows],
	);
	const pool = useMemo(
		() => mergeRowsByIP(geoPool, nonGeo.data),
		[geoPool, nonGeo.data],
	);
	const summary = useMemo(() => summarizeAccessKinds(geoPool), [geoPool]);
	const nonGeoSummary = useMemo(
		() => summarizeAccessKinds(nonGeo.data ?? []),
		[nonGeo.data],
	);
	const data = stats.data;
	const s = status.data?.setting;

	const facetedPool = useMemo(
		() =>
			pool.filter((row) => {
				const e = enrichAccessRow(row);
				if (kindFilter === "pending" && !e.pending) return false;
				if (
					kindFilter !== "all" &&
					kindFilter !== "pending" &&
					(e.pending || e.kind !== kindFilter)
				) {
					return false;
				}
				if (ispFilter && e.isp !== ispFilter) return false;
				if (countryFilter) {
					if (
						countryFilter === "CN"
							? e.kind !== "cn"
							: e.info.countryCode !== countryFilter
					) {
						return false;
					}
				}
				if (provinceFilter && e.info.provinceCode !== provinceFilter)
					return false;
				return true;
			}),
		[pool, kindFilter, ispFilter, countryFilter, provinceFilter],
	);

	const ispStats = useMemo(() => {
		const nonGeoKind =
			kindFilter === "private" ||
			kindFilter === "failed" ||
			kindFilter === "pending";
		return aggregateISPStats(nonGeoKind ? geoPool : facetedPool);
	}, [facetedPool, geoPool, kindFilter]);
	const buckets = useMemo(
		() =>
			aggregateRegionBuckets(facetedPool, {
				includeNonGeo:
					kindFilter === "private" ||
					kindFilter === "failed" ||
					kindFilter === "pending",
			}),
		[facetedPool, kindFilter],
	);
	const filteredClientRows = useMemo(() => {
		if (!clientMode) return [];
		const enriched = facetedPool
			.map(enrichAccessRow)
			.filter(
				(e) =>
					(!activeBucket || e.region === activeBucket) &&
					matchesAccessText(e, ip),
			);
		if (sortBy === "visits" && order === "asc") {
			return [...enriched].sort((a, b) => a.visits - b.visits);
		}
		return sortEnrichedRows(enriched, sortBy);
	}, [clientMode, facetedPool, activeBucket, ip, sortBy, order]);

	const tableRows = clientMode
		? filteredClientRows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
		: (data?.rows ?? []).map(enrichAccessRow);
	const effectiveTotal = clientMode
		? filteredClientRows.length
		: (data?.total ?? 0);

	const hasFilters = Boolean(
		ip ||
			region ||
			kindFilter !== "all" ||
			ispFilter ||
			activeBucket ||
			countryFilter ||
			provinceFilter ||
			sortBy !== "visits" ||
			order !== "desc",
	);
	const loadedFullPoolRows = poolQuery.data?.rows.length ?? 0;
	const poolIncomplete =
		wantPool &&
		!loadAllRequested &&
		!poolQuery.isFetching &&
		Boolean(
			poolQuery.data &&
				loadedFullPoolRows > 0 &&
				poolQuery.data.total > poolPages * PAGE_SIZE,
		);

	function resetFilters() {
		setIP("");
		setRegion("");
		setKindFilter("all");
		setISPFilter("");
		setActiveBucket(null);
		setCountryFilter(undefined);
		setProvinceFilter(undefined);
		setSortBy("visits");
		setOrder("desc");
		setPage(1);
		setLoadAllRequested(false);
	}
	function changeKind(kind: KindFilter) {
		const next = kindFilter === kind ? "all" : kind;
		setKindFilter(next);
		setActiveBucket(null);
		if (next === "private" || next === "failed" || next === "pending") {
			setProvinceFilter(undefined);
			setCountryFilter(undefined);
			setRegion("");
			setIP("");
		}
		setPage(1);
	}
	function toggleISP(name: string) {
		setISPFilter((prev) => (prev === name ? "" : name));
		if (
			kindFilter === "private" ||
			kindFilter === "failed" ||
			kindFilter === "pending"
		) {
			setKindFilter("all");
		}
		setPage(1);
	}
	function selectBucket(key: string) {
		setActiveBucket((prev) => (prev === key ? null : key));
		setPage(1);
	}
	function chooseSort(key: AccessSortKey) {
		setSortBy(key);
		if (key === "visits") setOrder("desc");
		setPage(1);
	}

	const tableLoading =
		stats.isPending ||
		(clientMode &&
			!poolQuery.data &&
			(poolQuery.isFetching || poolQuery.isPending));
	const maxBucketVisits = buckets[0]?.visits || 1;
	const shownBuckets = showAllBuckets
		? buckets.slice(0, 30)
		: buckets.slice(0, 10);
	const maxISPShare = ispStats[0]?.share || 1;

	function change(enabled: boolean, offline: boolean, reset = false) {
		if (save.isPending) return;
		if (
			enabled &&
			!offline &&
			(!s?.enabled || s.offline || reset) &&
			!window.confirm(
				"在线查询会将网站访客的公网 IP 发送给 AA1 查询归属地。确认开启在线查询？",
			)
		)
			return;
		save.mutate({ enabled, offline, reset });
	}

	return (
		<Modal title="访问 IP" close={close} wide>
			<div className="formbody access-ips access-ips-panel">
				{(status.isError || stats.isError || save.isError) && (
					<p role="alert">操作失败，请检查登录状态、权限和连接。</p>
				)}
				{status.isPending && <p>正在读取设置…</p>}
				{hasFilters && (
					<section className="access-active-bar" aria-label="当前筛选条件">
						{kindFilter !== "all" && (
							<button
								type="button"
								className="access-active-chip"
								aria-label={`清除分类筛选 ${kindFilter}`}
								onClick={() => {
									setKindFilter("all");
									setPage(1);
								}}
							>
								分类：
								{kindFilter === "private"
									? "内网 / 本机"
									: kindFilter === "failed"
										? "查询失败"
										: kindFilter === "cn"
											? "境内"
											: kindFilter === "foreign"
												? "境外"
												: "待查询"}
								<X size={12} />
							</button>
						)}
						{countryFilter && (
							<button
								type="button"
								className="access-active-chip"
								aria-label={`清除国家筛选 ${label(countryFilter)}`}
								onClick={() => {
									setCountryFilter(undefined);
									if (!provinceFilter) setRegion("");
									setPage(1);
								}}
							>
								国家/地区：{label(countryFilter)}
								<X size={12} />
							</button>
						)}
						{provinceFilter && (
							<button
								type="button"
								className="access-active-chip"
								aria-label={`清除省份筛选 ${provinceFilter}`}
								onClick={() => {
									setProvinceFilter(undefined);
									setRegion("");
									setPage(1);
								}}
							>
								省份：{provinceFilter}
								<X size={12} />
							</button>
						)}
						{activeBucket && (
							<button
								type="button"
								className="access-active-chip"
								aria-label="清除地区分桶筛选"
								onClick={() => {
									setActiveBucket(null);
									setPage(1);
								}}
							>
								归属地：{activeBucket}
								<X size={12} />
							</button>
						)}
						{region && !provinceFilter && !countryFilter && !activeBucket && (
							<button
								type="button"
								className="access-active-chip"
								aria-label={`清除地区筛选 ${region}`}
								onClick={() => {
									setRegion("");
									setPage(1);
								}}
							>
								地区：{region}
								<X size={12} />
							</button>
						)}
						{ispFilter && (
							<button
								type="button"
								className="access-active-chip"
								aria-label={`清除运营商筛选 ${ispFilter}`}
								onClick={() => {
									setISPFilter("");
									setPage(1);
								}}
							>
								运营商：{ispFilter}
								<X size={12} />
							</button>
						)}
						{ip && (
							<button
								type="button"
								className="access-active-chip"
								aria-label={`清除搜索 ${ip}`}
								onClick={() => {
									setIP("");
									setPage(1);
								}}
							>
								搜索：{ip}
								<X size={12} />
							</button>
						)}
						<button
							type="button"
							className="access-reset-btn"
							aria-label="重置筛选"
							onClick={resetFilters}
						>
							<RotateCcw size={12} />
							一键重置
						</button>
					</section>
				)}
				{data && (
					<div className="access-counts">
						{[
							["独立 IP", data.unique],
							["访问次数", data.visits],
							["待查询", data.pending],
						].map(([label, n]) => (
							<div key={label}>
								<small>{label}</small>
								<b>{(n as number).toLocaleString()}</b>
							</div>
						))}
					</div>
				)}
				{data && (
					<div className="access-summary-panel">
						<div className="access-kind-chips">
							{(
								[
									["cn", "境内", summary.cn],
									["foreign", "境外", summary.foreign],
									["private", "内网 / 本机", nonGeoSummary.private],
									["failed", "查询失败", nonGeoSummary.failed],
								] as const
							).map(([key, text, stat]) => (
								<button
									type="button"
									key={key}
									className={`access-kind-chip kind-${key}`}
									aria-pressed={kindFilter === key}
									title={`${text}：${stat.ips.toLocaleString()} 个 IP，${stat.visits.toLocaleString()} 次访问（点击筛选）`}
									onClick={() => changeKind(key)}
								>
									<span>{text}</span>
									<b>{format(stat.visits)} 次</b>
									<small>{stat.ips.toLocaleString()} IP</small>
								</button>
							))}
							<button
								type="button"
								className="access-kind-chip kind-pending"
								aria-pressed={kindFilter === "pending"}
								title={`待查询：${data.pending.toLocaleString()} 个待定位 IP`}
								onClick={() => changeKind("pending")}
							>
								<span>待查询</span>
								<b>{format(data.pending)} 个</b>
							</button>
						</div>
					</div>
				)}

				<div className="access-toolbar">
					{servers && servers.length > 1 && (
						<select
							aria-label="切换服务器"
							value={activeId}
							onChange={(e) => {
								setActiveId(Number(e.target.value));
								setPage(1);
							}}
						>
							{servers.map((srv) => (
								<option key={srv.id} value={srv.id}>
									{srv.name}
								</option>
							))}
						</select>
					)}
					<input
						aria-label="搜索 IP"
						placeholder="搜索 IP / 地区 / 运营商"
						value={ip}
						onChange={(e) => {
							setIP(e.target.value);
							setPage(1);
						}}
					/>
					<input
						aria-label="筛选地区"
						placeholder="筛选地区"
						value={region}
						onChange={(e) => {
							setRegion(e.target.value);
							setActiveBucket(null);
							setPage(1);
						}}
					/>
				</div>
				<div className="access-sortbar">
					<div className="access-sort-group">
						{ACCESS_SORT_OPTIONS.map((opt) => (
							<button
								type="button"
								key={opt.key}
								aria-pressed={sortBy === opt.key}
								onClick={() => chooseSort(opt.key)}
							>
								{opt.label}
							</button>
						))}
					</div>
					{(wantPool || poolIncomplete) && (
						<div className="access-pool-state">
							{poolQuery.isFetching ? (
								<small role="status">
									正在汇总{activeBucket || region ? "匹配" : "全部"}
									记录…（已加载 {geoPool.length.toLocaleString()} 条）
								</small>
							) : poolIncomplete && data ? (
								<button
									type="button"
									className="access-load-all"
									onClick={() => setLoadAllRequested(true)}
								>
									加载全部 {format(poolQuery.data?.total ?? data.total)}{" "}
									条匹配记录以精确汇总
								</button>
							) : (
								<small>已汇总 {geoPool.length.toLocaleString()} 条记录</small>
							)}
						</div>
					)}
				</div>

				<div className="access-table">
					<table>
						<thead>
							<tr>
								<th>IP 地址</th>
								<th>
									<button
										type="button"
										onClick={() => {
											setOrder(order === "asc" ? "desc" : "asc");
											setSortBy("visits");
											setPage(1);
										}}
									>
										访问次数 {order === "asc" ? "↑" : "↓"}
									</button>
								</th>
								<th>地区</th>
								<th className="access-ips-time">最后访问</th>
							</tr>
						</thead>
						<tbody>
							{tableRows.map((e) => (
								<tr key={e.ip}>
									<td>{e.ip}</td>
									<td>{e.visits.toLocaleString()}</td>
									<td>
										<span
											className="access-region-cell"
											title={e.rawRegion || "待查询"}
										>
											{e.pending ? "待查询" : e.region}
										</span>
										{!e.pending &&
											e.kind !== "private" &&
											e.kind !== "failed" && (
												<small className="access-isp-tag">{e.isp}</small>
											)}
									</td>
									<td className="access-ips-time">{date(e.lastSeen)}</td>
								</tr>
							))}
						</tbody>
					</table>
					{tableLoading && <p>正在加载…</p>}
					{data && !tableRows.length && !tableLoading && (
						<p>
							{clientMode && poolQuery.isFetching
								? "正在汇总匹配记录…"
								: "暂无匹配的访问记录"}
						</p>
					)}
				</div>

				{data && (
					<section className="access-analytics" aria-label="运营商与归属地排行">
						<div className="access-subhead">
							<strong>运营商与归属地分析</strong>
							<button
								type="button"
								className="access-more-btn"
								aria-expanded={panelsOpen}
								onClick={() => setPanelsOpen((v) => !v)}
							>
								{panelsOpen ? "收起分析" : "展开分析"}
							</button>
						</div>
						{panelsOpen && (
							<>
								{ispStats.length > 0 && (
									<div className="access-isp-block">
										<div className="access-subhead">
											<strong>ISP / 运营商</strong>
											<small>
												点击运营商筛选上方 IP 明细
												{wantPool
													? `（已汇总 ${geoPool.length.toLocaleString()} 条）`
													: ""}
											</small>
										</div>
										<div className="access-isp-pills">
											{ispStats.slice(0, showAllISP ? 12 : 6).map((item) => (
												<button
													type="button"
													key={item.isp}
													className="access-isp-pill"
													aria-pressed={ispFilter === item.isp}
													onClick={() => toggleISP(item.isp)}
												>
													<span className="access-isp-top">
														<b>{item.isp}</b>
														<small>{(item.share * 100).toFixed(1)}%</small>
													</span>
													<span className="access-isp-track" aria-hidden="true">
														<i
															style={{
																width: `${Math.max(4, (item.share / maxISPShare) * 100)}%`,
															}}
														/>
													</span>
													<small className="access-isp-visits">
														{format(item.visits)} 次
													</small>
												</button>
											))}
										</div>
										{ispStats.length > 6 && (
											<button
												type="button"
												className="access-more-btn"
												aria-expanded={showAllISP}
												onClick={() => setShowAllISP((v) => !v)}
											>
												{showAllISP
													? "收起运营商"
													: `更多运营商（${ispStats.length} 个）`}
											</button>
										)}
									</div>
								)}

								{buckets.length > 0 && (
									<div className="access-bucket-block">
										<div className="access-subhead">
											<strong>归属地排名（已合并同名地区）</strong>
											<small>
												{wantPool
													? `统计自 ${facetedPool.length.toLocaleString()} 条已加载记录`
													: "基于当前已加载页面记录"}
											</small>
										</div>
										<div className="access-bucket-list">
											{shownBuckets.map((b, i) => (
												<button
													type="button"
													key={b.key}
													className="access-bucket-row"
													aria-pressed={activeBucket === b.key}
													title={`${b.key} · ${format(b.visits)} 次 · ${b.ips} 个 IP（点击筛选）`}
													onClick={() => selectBucket(b.key)}
												>
													<span className="access-bucket-rank">{i + 1}</span>
													<span className="access-bucket-main">
														<span className="access-bucket-label">
															{b.label}
														</span>
														<span
															className="access-bucket-bar"
															aria-hidden="true"
														>
															<i
																style={{
																	width: `${Math.max(2, (b.visits / maxBucketVisits) * 100)}%`,
																}}
															/>
														</span>
													</span>
													<span className="access-bucket-meta">
														<b>{format(b.visits)}</b>
														<small>
															{b.ips.toLocaleString()} IP · {b.isp}
														</small>
													</span>
												</button>
											))}
										</div>
										{buckets.length > 10 && (
											<button
												type="button"
												className="access-more-btn"
												aria-expanded={showAllBuckets}
												onClick={() => setShowAllBuckets((v) => !v)}
											>
												{showAllBuckets
													? "收起排名"
													: `查看更多（共 ${buckets.length} 个地区）`}
											</button>
										)}
									</div>
								)}
							</>
						)}
					</section>
				)}

				<details
					className="access-settings-fold"
					open={settingsOpen}
					onToggle={(e) => setSettingsOpen(e.currentTarget.open)}
				>
					<summary>
						查询设置与状态
						{s
							? ` · ${s.enabled ? (s.offline ? "离线查询" : "在线查询") : "已关闭"}`
							: ""}
					</summary>
					<div className="access-settings-body">
						{s && (
							<>
								<fieldset disabled={save.isPending}>
									<Toggle
										label="统计网站访问 IP"
										on={s.enabled}
										change={(enabled) => change(enabled, s.offline)}
										hint="整机共享累计数据，每小时更新一次。"
									/>
									<div className="row wrap">
										<label>
											查询方式{" "}
											<select
												value={s.offline ? "offline" : "online"}
												onChange={(e) =>
													change(
														s.enabled,
														e.target.value === "offline",
														s.enabled && e.target.value === "online",
													)
												}
											>
												<option value="online">在线 API</option>
												<option value="offline">ip2region 离线库</option>
											</select>
										</label>
										{s.enabled && s.forced && !s.offline && (
											<button onClick={() => change(true, false, true)}>
												切回在线
											</button>
										)}
									</div>
								</fieldset>
								<div className="access-info">
									<p>
										{!status.data?.online
											? "Agent 离线，设置将在重连后应用"
											: !status.data.supported
												? "Agent 版本不支持访问统计"
												: !s.enabled
													? "已关闭，保留历史数据"
													: !s.database
														? "等待 Agent 确认"
														: s.effective_offline
															? "实际方式 · 离线查询"
															: "实际方式 · 在线查询"}
									</p>
									{s.enabled && s.forced && (
										<p>待查询公网 IP 超过 1000 个，已强制离线，需手动切回。</p>
									)}
									{s.enabled &&
										!s.forced &&
										!s.offline &&
										s.effective_offline && (
											<p>其他已启用的面板选择了离线查询。</p>
										)}
									<small>
										上次处理 {date(s.processed)} · {s.database || "暂无状态"}
									</small>
									{s.enabled && s.warning && <p role="status">{s.warning}</p>}
								</div>
							</>
						)}
					</div>
				</details>
			</div>
			<footer>
				<small>
					{tableLoading
						? "正在加载…"
						: `共 ${effectiveTotal.toLocaleString()} 条 · 第 ${page} 页`}
					{!tableLoading && clientMode ? "（筛选后）" : ""}
				</small>
				<button
					type="button"
					disabled={page <= 1}
					onClick={() => setPage(page - 1)}
				>
					上一页
				</button>
				<button
					type="button"
					disabled={!data || page * PAGE_SIZE >= effectiveTotal}
					onClick={() => setPage(page + 1)}
				>
					下一页
				</button>
			</footer>
		</Modal>
	);
}
