import { useEffect, useState } from "react";
import { getCsrfToken } from "@/lib/nezha-api";
import { Modal } from "./controls";
import {
	clientDisplayName,
	connectionMedium,
	isUnnamedClient,
} from "./openwrt-format";
import type { OpenWrtClient, OpenWrtDashboardData } from "./openwrt-types";
import "./openwrt-wake.css";

type Target = { id: number; name: string; mac: string };
type Inventory = { items: Target[]; connected: boolean; supported: boolean };
type Operation = { id: string; status: string };
const errors: Record<number, string> = {
	400: "请检查 MAC 地址和备注名称",
	403: "需要管理员权限，请检查登录状态和 HTTPS",
	404: "节点或快捷设备已不存在，请刷新页面",
	409: "MAC 地址重复或设备已更改，请刷新后重试",
	422: "请先升级 OpenWrt Agent",
	429: "操作过于频繁，请稍后再试",
	503: "路由器已离线",
};
async function api<T>(url: string, method = "GET", body?: unknown): Promise<T> {
	const response = await fetch(url, {
		signal: AbortSignal.timeout(10000),
		method,
		cache: "no-store",
		headers:
			method === "GET"
				? {}
				: {
						"Content-Type": "application/json",
						"X-CSRF-Token": getCsrfToken(),
					},
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	if (!response.ok)
		throw new Error(errors[response.status] || "操作失败，请稍后再试");
	return response.status === 204 ? (undefined as T) : response.json();
}
function message(error: unknown) {
	return error instanceof Error ? error.message : "请检查网络连接";
}

export function useWakeTargets(serverId: number) {
	const serverBase = `/api/v2/servers/${serverId}`;
	const base = `${serverBase}/openwrt/wol`;
	const [list, setList] = useState<Inventory>();
	const [error, setError] = useState("");
	const [draft, setDraft] = useState<Target>();
	const [version, refresh] = useState(0);
	useEffect(() => {
		let alive = true;
		let timer: number;
		async function load() {
			try {
				const result = await api<Inventory>(`${base}?refresh=${version}`);
				if (alive) {
					setList(result);
					setError("");
				}
			} catch (e) {
				if (alive) setError(message(e));
			}
			if (alive) timer = window.setTimeout(load, 5000);
		}
		load();
		return () => {
			alive = false;
			window.clearTimeout(timer);
		};
	}, [base, version]);
	const items = list?.items ?? [];
	function addButton(client: OpenWrtClient, close?: () => void) {
		const saved = items.some((t) => t.mac === client.mac);
		return (
			<button
				type="button"
				className="owrt-link"
				disabled={saved || !list}
				onClick={() => {
					close?.();
					setDraft({
						id: 0,
						name: isUnnamedClient(client)
							? clientDisplayName(client)
							: client.name,
						mac: client.mac,
					});
				}}
			>
				{saved ? "已加入" : "加入快捷开机"}
			</button>
		);
	}
	return {
		serverBase,
		base,
		list,
		items,
		error,
		draft,
		setDraft,
		addButton,
		reload: () => refresh((v) => v + 1),
	};
}
type Wake = ReturnType<typeof useWakeTargets>;

function WakeGuide() {
	return (
		<ol className="wol-guide">
			<li>
				<strong>接好网线并保留供电</strong> 将电脑或 NAS 接到路由器主
				LAN。优先选择有线网卡的 MAC，普通 Wi-Fi
				网卡可能无法唤醒。无需开放公网端口。
			</li>
			<li>
				<strong>检查主板设置</strong> 进入 BIOS / UEFI 的电源管理，启用 Wake on
				LAN 或 Power On By PCI-E。若关机后网卡断电，检查 ErP 节能设置。
			</li>
			<li>
				<strong>设置目标设备</strong>
				<p>
					Windows　设备管理器 → 网络适配器 → 有线网卡属性 → 高级 → 启用 Wake on
					Magic
					Packet。在电源管理中允许设备唤醒计算机，勾选仅允许魔术包唤醒。快速启动可能影响关机唤醒。
				</p>
				<p>
					Linux　用 <code>ip link</code> 查网卡名。以 eth0 为例，用{" "}
					<code>sudo ethtool eth0</code> 检查 Supports Wake-on 是否包含 g，用{" "}
					<code>sudo ethtool -s eth0 wol g</code> 启用。重启后请复查。
				</p>
				<p>NAS　在系统电源或网络设置里为对应网口开启网络唤醒。</p>
			</li>
			<li>
				<strong>先用睡眠模式测试</strong> 添加设备，让它睡眠后点击远程开机。若
				90 秒内未确认上线，检查有线 MAC、网线、主 LAN
				和网卡供电。完全关机后能否唤醒取决于主板、网卡和驱动支持。
			</li>
		</ol>
	);
}

function Editor({ wake, clients }: { wake: Wake; clients: OpenWrtClient[] }) {
	const { draft, setDraft, base, reload, items } = wake;
	const [search, find] = useState("");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	if (!draft) return null;
	const choices = clients
		.filter((c) =>
			[c.name, c.mac, c.ip, c.connection]
				.join(" ")
				.toLowerCase()
				.includes(search.trim().toLowerCase()),
		)
		.sort((a, b) => Number(b.kind === "wired") - Number(a.kind === "wired"));
	const close = () => {
		if (!busy) setDraft(undefined);
	};
	async function save(target: Target, remove = false) {
		setBusy(true);
		setError("");
		try {
			await api(
				base + (target.id ? `/${target.id}` : ""),
				remove ? "DELETE" : target.id ? "PUT" : "POST",
				remove
					? undefined
					: { mac: target.mac.trim(), name: target.name.trim() },
			);
			reload();
			setDraft(undefined);
		} catch (e) {
			setError(message(e));
		} finally {
			setBusy(false);
		}
	}
	return (
		<Modal title={draft.id ? "编辑快捷设备" : "添加快捷设备"} close={close}>
			<form
				className="formbody wol-editor"
				onSubmit={(e) => {
					e.preventDefault();
					save(draft);
				}}
			>
				{!draft.id && (
					<>
						<input
							type="search"
							aria-label="搜索局域网设备"
							placeholder="搜索名称、MAC 或 IP，包括历史设备"
							value={search}
							onChange={(e) => find(e.target.value)}
						/>
						<div className="wol-choices">
							{choices.map((c) => {
								const added = items.some((t) => t.mac === c.mac);
								const medium = connectionMedium(c);
								return (
									<button
										key={c.mac}
										disabled={added}
										type="button"
										aria-pressed={draft.mac === c.mac}
										title={medium.ambiguous ? medium.hint : undefined}
										onClick={() =>
											setDraft({
												...draft,
												mac: c.mac,
												name: isUnnamedClient(c)
													? clientDisplayName(c)
													: c.name,
											})
										}
									>
										<strong>{clientDisplayName(c)}</strong>
										<span>
											{added
												? "已加入"
												: medium.ambiguous
													? medium.label
													: c.connection ||
														(c.kind === "wired" ? "有线" : "无线")}
										</span>
										<small>
											{c.mac} · {c.ip || "未知 IP"}
										</small>
									</button>
								);
							})}
							{!choices.length && (
								<p className="owrt-muted">未找到设备，可在下方手动填写 MAC。</p>
							)}
						</div>
					</>
				)}
				<label>
					MAC 地址
					<input
						required
						maxLength={17}
						placeholder="AA:BB:CC:DD:EE:FF"
						value={draft.mac}
						onChange={(e) => setDraft({ ...draft, mac: e.target.value })}
					/>
				</label>
				<label>
					备注名称
					<input
						maxLength={64}
						placeholder="例如书房电脑"
						value={draft.name}
						onChange={(e) => setDraft({ ...draft, name: e.target.value })}
					/>
				</label>
				{error && <p role="alert">{error}</p>}
				<div className="wol-actions">
					{!!draft.id && (
						<button
							type="button"
							disabled={busy}
							onClick={() => {
								if (window.confirm("从快捷开机中移除此设备？"))
									save(draft, true);
							}}
						>
							移除
						</button>
					)}
					<button type="button" onClick={close}>
						取消
					</button>
					<button className="primary" type="submit" disabled={busy}>
						保存
					</button>
				</div>
			</form>
		</Modal>
	);
}

const feedback: Record<string, string> = {
	pending: "正在发送…",
	sent: "魔术包已发送，等待上线…",
	verified: "已检测到设备在线",
	unconfirmed: "已发送，90 秒内未收到匹配的 ARP 应答",
	unknown: "操作结果未知，请检查设备状态",
	failed: "发送失败，请检查路由器网络和权限",
	lan_unavailable: "主 LAN 不可用，请检查路由器接口",
	busy: "操作频繁，请稍后再试",
	denied: "请求未通过校验",
	unsupported: "请先升级 OpenWrt Agent",
};
function WakeRow({
	wake,
	target,
	client,
	live,
}: {
	wake: Wake;
	target: Target;
	client?: OpenWrtClient;
	live: boolean;
}) {
	const [op, setOp] = useState<Operation>();

	useEffect(() => {
		if (!op || op.status === "sent" || op.status === "pending") return;

		const timer = window.setTimeout(() => {
			setOp(undefined);
		}, 20000);
		return () => window.clearTimeout(timer);
	}, [op]);
	const [error, setError] = useState("");
	const [cool, setCool] = useState(false);
	const waiting = op?.status === "pending" || op?.status === "sent";
	const connected = wake.list?.connected && !wake.error;
	const ready = connected && wake.list?.supported;
	const known = connected && live && client;
	const online =
		(connected && live && op?.status === "verified") ||
		(known && client.online);
	useEffect(() => {
		if (!cool) return;
		const timer = window.setTimeout(() => setCool(false), 10000);
		return () => window.clearTimeout(timer);
	}, [cool]);
	const id = op?.id;
	useEffect(() => {
		if (!id || !waiting) return;
		let alive = true;
		const deadline = Date.now() + 115000;
		let timer: number;
		async function check() {
			let result: Operation | undefined;
			try {
				result = await api<Operation>(`${wake.serverBase}/operations/${id}`);
			} catch {
				/* A dropped reply need not cancel a running check. */
			}
			if (!alive) return;
			if (result) setOp(result);
			if (result && result.status !== "pending" && result.status !== "sent")
				return;
			if (Date.now() >= deadline) {
				setOp({ id: id ?? "", status: "unknown" });
				return;
			}
			timer = window.setTimeout(check, 2500);
		}
		timer = window.setTimeout(check, 750);
		return () => {
			alive = false;
			window.clearTimeout(timer);
		};
	}, [id, waiting, wake.serverBase]);
	async function send() {
		setError("");
		setOp({ id: "", status: "pending" });
		try {
			const result = await api<Operation>(
				`${wake.base}/${target.id}/wake`,
				"POST",
				{ id: crypto.randomUUID(), mac: target.mac },
			);
			setOp(result);
			setCool(true);
		} catch (e) {
			setError(message(e));
			setOp(undefined);
		}
	}
	return (
		<li>
			<div className="wol-id">
				<strong>
					{target.name ||
						(client ? clientDisplayName(client) : "未命名设备")}
				</strong>
				<span className="owrt-muted">
					{target.mac} · {client?.ip || "未知 IP"}
				</span>
			</div>
			<div className="wol-state" role="status">
				<span data-status={online ? "online" : known ? "offline" : "unknown"}>
					{online ? "在线" : known ? "离线" : "状态未知"}
				</span>
				{(error || op) && (
					<small>
						{error || feedback[op?.status ?? ""] || feedback.unknown}
					</small>
				)}
			</div>
			<div className="wol-actions">
				<button
					type="button"
					className={online ? "" : "primary"}
					disabled={!ready || waiting || cool}
					onClick={send}
				>
					{waiting ? "检测中…" : online ? "重新唤醒" : "远程开机"}
				</button>
				<button type="button" onClick={() => wake.setDraft(target)}>
					编辑
				</button>
			</div>
		</li>
	);
}

export function OpenWrtWake({
	wake,
	data,
	stale,
}: {
	wake: Wake;
	data: OpenWrtDashboardData;
	stale: boolean;
}) {
	const [guide, show] = useState<boolean>();
	const open = guide ?? (!!wake.list && !wake.items.length);
	const clients = data.clients ?? [];
	const warning =
		wake.error ||
		(wake.list && !wake.list.connected
			? "路由器已离线，暂时无法唤醒"
			: wake.list && !wake.list.supported
				? "此节点需要升级 OpenWrt Agent 才能远程开机"
				: "");
	return (
		<section className="owrt-panel wol">
			<header className="owrt-panel-head">
				<h2>快捷远程开机</h2>
				<div className="wol-actions">
					<button
						type="button"
						aria-expanded={open}
						onClick={() => show(!open)}
					>
						{open ? "收起教程" : "配置教程"}
					</button>
					<button
						type="button"
						disabled={!wake.list}
						onClick={() => wake.setDraft({ id: 0, name: "", mac: "" })}
					>
						＋ 添加设备
					</button>
				</div>
			</header>
			{warning && (
				<p className="owrt-banner" role="status">
					{warning}
				</p>
			)}
			{open && <WakeGuide />}
			{wake.items.length > 0 && (
				<ul>
					{wake.items.map((t) => (
						<WakeRow
							key={`${t.id}-${t.mac}`}
							wake={wake}
							target={t}
							client={clients.find((c) => c.mac === t.mac)}
							live={!stale && data.available && data.live && data.complete}
						/>
					))}
				</ul>
			)}
			<p className="owrt-muted">
				主 LAN · 在线只表示局域网可达，可能受缓存影响。发送后最多核验 90 秒。
			</p>
			{wake.draft && <Editor wake={wake} clients={clients} />}
		</section>
	);
}
