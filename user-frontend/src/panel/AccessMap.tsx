import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Globe2, Maximize2, RefreshCw } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
	colors,
	type Flow,
	heat,
	label,
	type NodeLocation,
	plot,
	provinces,
	world,
} from "./access-geo";
import { request } from "./api";
import { Modal } from "./controls";
import "./access-map.css";

type Props = { list: NodeLocation[]; privileged: boolean };
const empty: Flow[] = [];
const format = (n: number) => n.toLocaleString("zh-CN");

function AccessMap({ list, privileged }: Props) {
	const queryClient = useQueryClient();
	const [detail, setDetail] = useState(false);
	const [large, expand] = useState(false);
	const [hint, hover] = useState("");
	const [refreshing, setRefreshing] = useState(false);
	const [notice, setNotice] = useState("");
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
	const content = (
		<div className="flow-content">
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
				{privileged && (
					<button
						type="button"
						className="flow-refresh"
						aria-label="刷新 GeoIP 数据库"
						title="刷新 GeoIP 数据库"
						disabled={refreshing}
						onClick={refreshGeoIP}
					>
						<RefreshCw size={14} className={refreshing ? "flow-spin" : undefined} />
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
			<svg
				viewBox="0 0 800 400"
				className="flow-chart"
				aria-label={detail ? "中国省级地图" : "世界地图"}
				onPointerLeave={() => hover("")}
			>
				<g className="flow-land">
					{(detail ? provinces : world).map(({ code, d }, index) => {
						const drill = !detail && code === "CN";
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
								onClick={drill ? () => change(true) : undefined}
								data-region={code}
								className={drill ? "flow-china" : undefined}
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
							<circle r={detail && !isExternal ? 7 : 8} className="flow-pulse" />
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
						{(privileged
							? [...counts]
							: [...map.targets]
									.filter(([code]) => map.pins.has(code))
									.map(([code, t]): [string, number] => [
										code,
										t.servers.length,
									])
						)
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
						"颜色表示已定位的累计访问次数，流线指向服务器，不代表实时请求。"}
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
