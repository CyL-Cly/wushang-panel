import { ChevronLeft, ChevronRight } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import type { Machine } from "./data";
import "./server-grid.css";

// A multiple of 2, 3 and 4 keeps complete rows across desktop breakpoints.
const pageSize = 24;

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
