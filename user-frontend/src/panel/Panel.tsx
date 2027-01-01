import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
	Activity,
	ArrowLeft,
	Bell,
	ImagePlus,
	LayoutGrid,
	LogOut,
	Menu,
	MonitorCog,
	Moon,
	Palette,
	PanelLeft,
	Settings2,
	Sun,
	UserRound,
} from "lucide-react";
import {
	lazy,
	Suspense,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { getCycleTransferItems } from "@/components/CycleTransferStats";
import { useTheme } from "@/hooks/use-theme";
import { useWebSocketContext } from "@/hooks/use-websocket-context";
import {
	fetchLoginUser,
	fetchServerGroup,
	fetchService,
} from "@/lib/nezha-api";
import { checkMyWeb } from "../../../frontend-shared/myweb";
import { alertRulesQuery } from "./alert-rules";
import { request } from "./api";
import { flip, Modal, Tabs, Toggle } from "./controls";
import { Flag, Overview, type ServerListView, Servers } from "./dashboard";
import { displayFields, machine, type Stats } from "./data";
import extra from "./panel.css?inline";
import styles from "./style.css?inline";

const ServiceTracker = lazy(async () => ({
	default: (await import("@/components/ServiceTracker")).ServiceTracker,
}));
const Alerts = lazy(async () => ({
	default: (await import("./Alerts")).Alerts,
}));
const Detail = lazy(async () => ({
	default: (await import("./Detail")).Detail,
}));
const OpenWrtDashboard = lazy(async () => ({
	default: (await import("./OpenWrtDashboard")).OpenWrtDashboard,
}));

const pages = [
	"监控概览",
	"服务监控",
	"告警中心",
	"任务管理器",
	"系统管理",
	"服务器详情",
];
const icons = [LayoutGrid, Activity, Bell, MonitorCog, Settings2];
const themes = ["浅色", "深色", "跟随系统"];
const backgrounds = ["默认", "动态背景", "图片"];
function usePref<T>(key: string, initial: T) {
	const [value, update] = useState<T>(() => {
		try {
			return (
				JSON.parse(localStorage.getItem(`wushang-${key}`) ?? "null") ?? initial
			);
		} catch {
			return initial;
		}
	});
	useEffect(() => {
		try {
			localStorage.setItem(
				`wushang-${key}`,
				JSON.stringify(
					key === "bg" && value === backgrounds[2] ? backgrounds[0] : value,
				),
			);
		} catch {
			/* private browsing */
		}
	}, [value, key]);
	return [value, update] as const;
}

const keys = ["", "services", "alerts", "tasks", "manage"];
const links = [
	["服务器与配对", "servers"],
	["服务监控", "service"],
	["通知渠道", "notification"],
	["通知组", "notification-group"],
	["动态域名解析", "ddns"],
	["服务器分组", "server-group"],
	["个人资料", "profile"],
	["系统设置", "settings"],
	["在线用户", "settings/online-user"],
	["防火墙", "settings/waf"],
];
const modes = ["light", "dark", "system"] as const;
export default function Panel({
	backendError,
	title,
	background,
}: {
	backendError: Error | null;
	title: string;
	background?: string;
}) {
	const { lastData, connected, reconnect } = useWebSocketContext();
	const queries = useQueryClient();
	const {
		data: profile,
		isError,
		isPending,
	} = useQuery({
		queryKey: ["login-user"],
		queryFn: fetchLoginUser,
		retry: false,

		refetchInterval: 60000,
	});
	const user = isError ? undefined : profile?.data;
	const admin = !!user?.id;
	useEffect(() => {
		if (isPending || admin) return;
		return checkMyWeb((result) => {
			if (result !== "authenticated") return;
			void queries.invalidateQueries({ queryKey: ["login-user"] });
			void queries.invalidateQueries({ queryKey: ["server-group"] });
			reconnect();
		});
	}, [isPending, admin, queries, reconnect]);
	const privileged = admin && user.role === 0;
	const { data: groups } = useQuery({
		queryKey: ["server-group"],
		queryFn: fetchServerGroup,
	});
	const { data: overview, error } = useQuery({
		queryKey: ["overview", user?.id],
		queryFn: () => request<Record<number, Stats>>("v1/overview"),
		refetchInterval: 5000,
		retry: false,
	});
	const { data: serviceData } = useQuery({
		queryKey: ["service"],
		queryFn: fetchService,
		refetchInterval: 60000,
		retry: false,
	});
	const hasServiceContent =
		Object.keys(serviceData?.data?.services ?? {}).length > 0 ||
		getCycleTransferItems(
			serviceData?.data?.cycle_transfer_stats,
			lastData?.servers,
		).length > 0;
	const [clock, setClock] = useState(Date.now);
	useEffect(() => {
		const timer = setInterval(() => setClock(Date.now()), 1000);
		return () => clearInterval(timer);
	}, []);
	// 仅用于页头时钟与告警耗时展示：帧内 now 来自服务端，用它校准偏移，
	// 让时钟在断流期间继续走时。在线状态不依赖它，由服务端直接下发。
	const skew = useRef(0);
	useEffect(() => {
		if (lastData?.now) skew.current = lastData.now - Date.now();
	}, [lastData]);
	const time = lastData?.now ? clock + skew.current : clock;
	const machines = (lastData?.servers || []).map((s) =>
		machine(
			s,
			s.online === true,
			groups?.data || [],
			overview?.[s.id],
			lastData?.now ?? time,
		),
	);
	const active = machines.filter((m) => m.alerts);
	const count = active.reduce((total, m) => total + m.alerts, 0);
	const route = useLocation();
	const navigate = useNavigate();
	const hash = route.hash.slice(1);
	const selected = route.pathname.match(/^\/server\/(\d+)\/?$/)?.[1];
	const server = lastData?.servers.find((s) => s.id === Number(selected));
	const current = machines.find((m) => m.id === Number(selected));
	const [alertTarget, setAlertTarget] = useState<number>();
	// OpenWrt 节点默认进入网络仪表盘，可切回原有监控详情；切换服务器时自动复位。
	const [viewState, setViewState] = useState({ id: 0, name: "仪表盘" });
	const currentId = current?.id ?? 0;
	// Host data is memory-only. After a Dashboard restart an offline router
	// can still have a persisted inventory and clocks.
	const { data: archivedRouter } = useQuery({
		queryKey: ["openwrt-archive", currentId],
		enabled: privileged && currentId > 0 && !server?.host?.platform,
		retry: false,
		queryFn: async ({ signal }) => {
			const response = await fetch(
				`/api/v2/servers/${currentId}/openwrt/dashboard`,
				{ signal },
			);
			return response.ok && (await response.json()).available === true;
		},
	});
	const openwrt =
		privileged &&
		(server?.host?.platform
			? server.host.platform.toLowerCase() === "openwrt"
			: archivedRouter === true);
	const view = viewState.id === currentId ? viewState.name : "仪表盘";
	const setView = (name: string) => setViewState({ id: currentId, name });
	const index = keys.indexOf(hash);
	const page = selected
		? 5
		: index < 0 || (!admin && index >= 2) || (!privileged && index === 3)
			? 0
			: index;
	// The alert center shares this cache and refreshes it more frequently.
	const rules = useQuery({
		...alertRulesQuery,
		enabled: admin && page !== 2 && count === 0,
		refetchInterval: 60000,
		retry: false,
		select: (items) => items.length,
	});
	const showAlerts =
		count > 0 ||
		(admin && (page === 2 || !!error || rules.isError || !!rules.data));
	const { theme: mode, setTheme: changeTheme } = useTheme();
	const theme = themes[modes.indexOf(mode)];
	const setTheme = (name: string) => changeTheme(modes[themes.indexOf(name)]);
	const [systemDark, dark] = useState(
		matchMedia("(prefers-color-scheme:dark)").matches,
	);
	const isDark = mode === "dark" || (mode === "system" && systemDark);
	const [expanded, expand] = useState(false);
	const [modal, show] = useState("");
	const close = () => show("");
	const [overviewPosition, setOverviewPosition] = useState<
		ServerListView & { scrollY: number }
	>();
	const previousPage = useRef(page);
	// 等列表按原来的筛选和页码挂载后再滚动，避免被较短的详情页截断。
	useLayoutEffect(() => {
		const from = previousPage.current;
		previousPage.current = page;
		if (from === page) return;
		if (page === 5 || (page === 0 && from === 5)) {
			window.scrollTo({
				top: page === 0 ? (overviewPosition?.scrollY ?? 0) : 0,
				left: 0,
				behavior: "instant",
			});
		} else {
			setOverviewPosition(undefined);
		}
	}, [page, overviewPosition]);
	useEffect(() => {
		document.title = `${title} · ${pages[page]}`;
	}, [title, page]);
	useEffect(() => {
		const media = matchMedia("(prefers-color-scheme:dark)");
		const update = () => dark(media.matches);
		media.addEventListener("change", update);
		return () => media.removeEventListener("change", update);
	}, []);
	function go(i: number, target?: number) {
		close();
		expand(false);
		setAlertTarget(target);
		navigate(keys[i] ? `/#${keys[i]}` : "/");
		if (page !== 5 || i !== 0) window.scrollTo(0, 0);
	}
	const account = () =>
		admin ? show("我的账户") : location.assign("/dashboard/login");
	async function logout() {
		try {
			await request("v2/logout", "POST");
			location.assign("/");
		} catch {
			window.alert("退出失败，请重试");
		}
	}
	const [bg, setBg] = usePref("bg", backgrounds[0]);
	const [image, picture] = useState("");
	const wall =
		bg === backgrounds[2]
			? image
			: bg === backgrounds[0]
				? background
				: undefined;
	const [fields, setFields] = usePref("fields", displayFields);
	useEffect(
		() => () => {
			if (image) URL.revokeObjectURL(image);
		},
		[image],
	);
	const nav = pages
		.slice(0, admin ? 5 : 2)
		.map((_, i) => i)
		.filter((i) => {
			if (i === 1) return hasServiceContent || page === 1;
			if (i === 2) return showAlerts;
			if (i === 3 && !privileged) return false;
			return true;
		})
		.map((i) => {
			const label = pages[i];
			const Icon = icons[i];
			return (
				<button
					key={label}
					aria-label={label}
					className={`navbtn ${i === (page === 5 ? 0 : page) ? "current" : ""}`}
					onClick={() => go(i)}
				>
					<Icon />
					<span>{label}</span>
				</button>
			);
		});
	const appearance = () => show("外观设置");
	return (
		<div
			data-dark={isDark}
			className={`app ${bg === backgrounds[1] ? "animated" : wall ? "photo" : ""}`}
		>
			<div
				className="wall"
				style={{
					backgroundImage: wall ? `url(${JSON.stringify(wall)})` : undefined,
				}}
			/>
			<style>{styles + extra}</style>
			<aside className={expanded ? "expanded" : ""}>
				<button className="brand" onClick={() => go(0)}>
					<img src="/logo.svg" alt="Wushang" width="38" height="38" />
					<strong>{title}</strong>
				</button>
				<nav>{nav}</nav>
				<div className="spacer" />
				<button className="navbtn" onClick={appearance} aria-label="外观设置">
					<Palette />
					<span>外观设置</span>
				</button>
				<button
					className="navbtn"
					onClick={() => expand(!expanded)}
					aria-label="固定侧栏"
				>
					<PanelLeft />
					<span>{expanded ? "收起侧栏" : "固定侧栏"}</span>
				</button>
			</aside>
			{expanded && <div className="veil" onClick={() => expand(false)} />}
			<main>
				<header className="top row">
					{page === 5 && (
						<button
							className="icon"
							aria-label="返回首页"
							onClick={() => go(0)}
						>
							<ArrowLeft />
						</button>
					)}
					{page === 5 && openwrt && current && view === "仪表盘" ? (
						<Tabs
							items={["仪表盘", "监控详情"]}
							current={view}
							choose={setView}
						/>
					) : (
						<h1>{pages[page]}</h1>
					)}
					<div className="live" data-connected={connected}>
						<i />
						{connected ? "实时监控" : "正在连接"}
						<span>
							{new Date(time).toLocaleTimeString("zh-CN", {
								hour12: false,
							})}
						</span>
					</div>
					<div className="spacer" />
					{page === 5 && openwrt && view === "仪表盘" && (
						<div id="owrt-toolbar" />
					)}
					{showAlerts && (
						<button
							className="icon bell"
							aria-label={`当前告警 ${count}`}
							title={`当前告警 ${count}`}
							onClick={() => {
								admin ? go(2) : show("当前告警");
							}}
						>
							<Bell />
							<sup data-empty={count === 0}>{count}</sup>
						</button>
					)}
					<button className="icon" onClick={appearance} aria-label="主题与背景">
						{isDark ? <Moon /> : <Sun />}
					</button>
					<button
						className={admin ? "account" : "primary account"}
						onClick={account}
					>
						<UserRound />
						{admin ? user.username : "登录"}
					</button>
				</header>
				<Suspense
					key={page}
					fallback={
						<p className="panel item" role="status">
							正在加载…
						</p>
					}
				>
					<div className="page">
						{page === 0 && (
							<>
								{backendError && <p role="alert">{backendError.message}</p>}
								{error && (
									<p role="alert">统计暂不可用，请检查连接和登录状态。</p>
								)}
								<Servers
									overview={
										<Overview list={machines} privileged={privileged} />
									}
									loading={!lastData}
									list={machines}
									alertCenter={admin && showAlerts ? () => go(2) : undefined}
									active={active.map((e) => e.id)}
									fields={fields}
									initialView={overviewPosition}
									open={(m, listView) => {
										setOverviewPosition({
											...listView,
											scrollY: window.scrollY,
										});
										navigate(`/server/${m.id}`);
									}}
									customize={() => show("卡片显示设置")}
									add={
										privileged
											? () => location.assign("/dashboard/servers#pair")
											: undefined
									}
								/>
							</>
						)}

						{page === 1 && (
							<ServiceTracker
								serverList={lastData?.servers || []}
								manageHref={privileged ? "/dashboard/service" : undefined}
							/>
						)}
						{page === 2 && admin && (
							<Alerts
								machines={machines}
								now={time}
								target={alertTarget}
								onOpened={() => setAlertTarget(undefined)}
							/>
						)}
						{page === 5 &&
							(server && current ? (
								<>
									{openwrt && view !== "仪表盘" && (
										<Tabs
											items={["仪表盘", "监控详情"]}
											current={view}
											choose={setView}
										/>
									)}
									{openwrt && view === "仪表盘" ? (
										<OpenWrtDashboard
											key={current.id}
											serverId={current.id}
											name={current.name}
										/>
									) : (
										<Detail
											key={current.id}
											m={current}
											server={server}
											admin={admin}
											openwrt={openwrt}
											tasks={
												privileged
													? () =>
															location.assign(
																`/dashboard/server/${current.id}/task-manager`,
															)
													: undefined
											}
											alert={admin ? () => go(2, current.id) : undefined}
										/>
									)}
								</>
							) : (
								<p className="panel item">
									{lastData
										? "找不到这台服务器，或当前账号无权查看。"
										: "正在连接服务器…"}
								</p>
							))}
						{page === 3 && privileged && (
							<div className="stack">
								{machines.map((m) => (
									<a
										key={m.id}
										className="panel item row"
										href={`/dashboard/server/${m.id}/task-manager`}
									>
										<Flag m={m} />
										<strong className="grow">{m.name}</strong>
										<small>{m.offline ? "离线" : m.os}</small>
										<MonitorCog />
									</a>
								))}
								{!machines.length && (
									<p className="empty">暂无已连接的服务器</p>
								)}
							</div>
						)}
						{page === 4 && admin && (
							<div className="cards">
								{!showAlerts && (
									<a className="panel item row" href="/#alerts">
										<Bell size={18} className="blue" />
										{pages[2]}
									</a>
								)}
								{links
									.slice(0, privileged ? links.length : 7)
									.map(([label, path]) => (
										<a
											className="panel item row"
											href={`/dashboard/${path}`}
											key={path}
										>
											<Settings2 size={18} className="blue" />
											{label}
										</a>
									))}
							</div>
						)}
					</div>
				</Suspense>
			</main>
			<div className="mobilebar">
				{nav.slice(0, 4)}
				<button className="navbtn" onClick={() => show("更多")}>
					<Menu />
					<span>更多</span>
				</button>
			</div>
			{modal && (
				<Modal title={modal} close={close}>
					{modal === "更多" && (
						<div className="formbody">
							{admin && <button onClick={() => go(4)}>系统管理</button>}
							<button onClick={appearance}>外观设置</button>
							<button onClick={account}>
								{admin ? user.username : "登录"}
							</button>
						</div>
					)}
					{modal === "我的账户" && (
						<div className="formbody">
							<a href="/dashboard/profile">{user?.username} · 个人资料</a>
							<button onClick={logout}>
								<LogOut size={16} />
								退出登录
							</button>
						</div>
					)}
					{modal === "当前告警" && (
						<div className="formbody">
							<b>
								{count} 个异常 · {new Set(active.map((e) => e.id)).size}{" "}
								台服务器
							</b>
							<small>登录后可查看详情和处理告警。</small>
							<button className="primary" onClick={account}>
								登录
							</button>
						</div>
					)}
					{modal === "外观设置" && (
						<div className="formbody">
							<b>主题</b>
							<Tabs items={themes} current={theme} choose={setTheme} />
							<b>背景</b>
							<Tabs items={backgrounds} current={bg} choose={setBg} />
							{bg === backgrounds[2] && (
								<label className="file">
									<ImagePlus />
									选择本地图片
									<input
										type="file"
										accept="image/*"
										onChange={(e) => {
											const file = e.target.files?.[0];
											if (file) picture(URL.createObjectURL(file));
										}}
									/>
									<small>仅本次浏览使用，不上传图片。</small>
								</label>
							)}
							<button className="primary" onClick={close}>
								完成
							</button>
						</div>
					)}
					{modal === "卡片显示设置" && (
						<>
							<div className="formbody">
								<div>
									{displayFields.map((f) => (
										<Toggle
											key={f}
											label={f}
											on={fields.includes(f)}
											change={() => setFields(flip(fields, f))}
										/>
									))}
								</div>
							</div>
							<footer>
								<button onClick={() => setFields(displayFields)}>
									恢复默认
								</button>
								<button className="primary" onClick={close}>
									完成
								</button>
							</footer>
						</>
					)}
				</Modal>
			)}
		</div>
	);
}
