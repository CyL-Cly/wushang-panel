import { ChevronLeft, ChevronRight } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import type { Machine } from "./data";
import "./server-grid.css";

// A multiple of 2, 3 and 4 keeps complete rows across desktop breakpoints.
const pageSize = 24;

export type PlatformKind = "Linux" | "Windows" | "OpenWrt";

const platformOrder: PlatformKind[] = ["Linux", "Windows", "OpenWrt"];
export const platforms = platformOrder;

export function detectPlatform(
	os?: string | null,
	platformHint?: string | null,
): PlatformKind | null {
	const text = `${platformHint ?? ""} ${os ?? ""}`.toLowerCase();
	if (/openwrt|immortalwrt|istoreos|\blede\b/.test(text)) return "OpenWrt";
	if (/windows|microsoft\s+win/.test(text)) return "Windows";
	if (
		/linux|ubuntu|debian|centos|rhel|red\s*hat|rocky|almalinux|alpine|\barch\b|archlinux|manjaro|fedora|opensuse|\bsuse\b|sles|kali|linuxmint|\bmint\b|deepin|\buos\b|gentoo|nixos|\bvoid\b|slackware|raspbian|amzn|amazon\s+linux|mariner|pop!_os|pop_os|zorin|endeavour|openeuler|anolis|kylin|euleros|tencentos|tlinux/.test(
			text,
		)
	)
		return "Linux";
	return null;
}

export function parseLastActive(value: unknown): number | null {
	let ts: number;
	if (value instanceof Date) {
		ts = value.getTime();
	} else if (typeof value === "number") {
		if (!Number.isFinite(value)) return null;
		ts = value > 0 && value < 1e11 ? value * 1000 : value;
	} else if (typeof value === "string") {
		const text = value.trim();
		if (!text) return null;
		if (/^\d+(\.\d+)?$/.test(text)) {
			const n = Number(text);
			ts = n > 0 && n < 1e11 ? n * 1000 : n;
		} else {
			ts = Date.parse(text);
		}
	} else {
		return null;
	}
	return Number.isFinite(ts) && ts > 0 ? ts : null;
}

export function formatOfflineDuration(
	lastActive: unknown,
	now: number = Date.now(),
): string {
	const ts = parseLastActive(lastActive);
	if (ts === null || !Number.isFinite(now)) return "";
	const minutes = Math.floor(Math.max(0, now - ts) / 60000);
	if (minutes < 1) return "刚刚离线";
	if (minutes < 60) return `已离线 ${minutes}分钟`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `已离线 ${hours}小时`;
	return `已离线 ${Math.floor(hours / 24)}天`;
}

export type SortKey = "default" | "cpu" | "mem" | "net" | "name";
export const sortOptions: { value: SortKey; label: string }[] = [
	{ value: "default", label: "默认排序" },
	{ value: "cpu", label: "CPU 占用" },
	{ value: "mem", label: "内存占用" },
	{ value: "net", label: "实时网速" },
	{ value: "name", label: "名称排序" },
];
export const sortStorageKey = "wushang-server-sort";

export function normalizeSortKey(value: unknown): SortKey {
	const candidate =
		typeof value === "string" && value
			? (() => {
					try {
						return JSON.parse(value);
					} catch {
						return value;
					}
				})()
			: value;
	return sortOptions.some((o) => o.value === candidate)
		? (candidate as SortKey)
		: "default";
}

export function loadSortKey(): SortKey {
	try {
		if (typeof localStorage === "undefined") return "default";
		return normalizeSortKey(localStorage.getItem(sortStorageKey));
	} catch {
		return "default";
	}
}

export function saveSortKey(sort: SortKey) {
	try {
		if (typeof localStorage !== "undefined")
			localStorage.setItem(sortStorageKey, JSON.stringify(sort));
	} catch {
		/* storage disabled or full */
	}
}

const metricOrLow = (value: unknown) =>
	typeof value === "number" && Number.isFinite(value) ? value : -1;

export function sortMachines(list: Machine[], sort: SortKey): Machine[] {
	const copy = list.slice();
	if (sort === "default") return copy;
	if (sort === "name") {
		copy.sort((a, b) =>
			String(a.name ?? "").localeCompare(String(b.name ?? ""), undefined, {
				numeric: true,
				sensitivity: "base",
			}),
		);
		return copy;
	}
	const score = (m: Machine): number => {
		if (m.offline) return -1;
		if (sort === "cpu") return metricOrLow(m.cpu);
		if (sort === "mem") return metricOrLow(m.mem);
		return Math.max(0, metricOrLow(m.up)) + Math.max(0, metricOrLow(m.down));
	};
	copy.sort((a, b) => score(b) - score(a));
	return copy;
}

export function ServerGrid({
	list,
	initialPage = 1,
	filterKey,
	children,
}: {
	list: Machine[];
	filterKey: string;
	initialPage?: number;
	children: (server: Machine, page: number) => ReactNode;
}) {
	const [position, setPosition] = useState({ filterKey, page: initialPage });
	const grid = useRef<HTMLDivElement>(null);
	const pages = Math.ceil(list.length / pageSize);
	// Keep mounted charts when the search narrows. Reset the page on filter changes.
	const current =
		position.filterKey === filterKey
			? Math.min(position.page, Math.max(1, pages))
			: 1;
	if (position.filterKey !== filterKey || position.page !== current)
		setPosition({ filterKey, page: current });
	const start = (current - 1) * pageSize;
	function change(next: number) {
		setPosition({ filterKey, page: next });
		grid.current?.focus({ preventScroll: true });
		grid.current?.scrollIntoView({ block: "start" });
	}
	if (!list.length) return null;
	return (
		<div ref={grid} className="server-grid" tabIndex={-1}>
			<section className="cards">
				{list.slice(start, start + pageSize).map((m) => children(m, current))}
			</section>
			{pages > 1 && (
				<div className="server-pager">
					<span aria-live="polite">
						{start + 1}–{Math.min(start + pageSize, list.length)} /{" "}
						{list.length} 台
					</span>
					<button
						className="icon"
						aria-label="上一页"
						disabled={current === 1}
						onClick={() => change(current - 1)}
					>
						<ChevronLeft />
					</button>
					<select
						aria-label="服务器页码"
						value={current}
						onChange={(e) => change(Number(e.target.value))}
					>
						{Array.from({ length: pages }, (_, i) => (
							<option key={i + 1} value={i + 1}>
								第 {i + 1} 页
							</option>
						))}
					</select>
					<button
						className="icon"
						aria-label="下一页"
						disabled={current === pages}
						onClick={() => change(current + 1)}
					>
						<ChevronRight />
					</button>
				</div>
			)}
		</div>
	);
}
export function LoadingServers() {
	return (
		<div className="pending-servers" role="status">
			<span>正在连接服务器…</span>
			<div className="cards" aria-hidden="true">
				{[1, 2, 3, 4].map((id) => (
					<div className="panel" key={id} />
				))}
			</div>
		</div>
	);
}
