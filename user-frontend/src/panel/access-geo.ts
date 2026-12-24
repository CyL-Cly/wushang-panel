import { centers as coordinates, world } from "virtual:world-map";

import china from "./china-paths.json";

export { world };

type Point = [number, number];
type Area = { code: string; d: string; point: Point };
const names = new Intl.DisplayNames(["zh-CN"], { type: "region" });
export function label(code: string) {
	return /^[A-Z]{2}$/.test(code) ? names.of(code) || code : code;
}
export const provinces: Area[] = china.map(({ name, d, point }) => ({
	code: name,
	d,
	point: [point[0], point[1]],
}));
const centers = new Map(coordinates);
const provincial = new Map(provinces.map((f) => [f.code, f.point]));
const shapes = new Set(world.map((f) => f.code));

export type NodeLocation = {
	id: number;
	place?: string;
	province?: string;
	name: string;
};
export type Flow = {
	server_id: number;
	country: string;
	province?: string;
	visits: number;
};
export const colors = ["#a8eade", "#60d9c0", "#22bdaa", "#098b85", "#03635e"];
export function heat(count: number, peak: number) {
	if (!count) return undefined;
	const level = Math.round(
		(Math.log1p(count) / Math.log1p(peak)) * (colors.length - 1),
	);
	return colors[level];
}
// A province is only meaningful while the node is still in China: a stale
// province from a previous IP must never pin an overseas node to a Chinese
// province after its country changed.
function resolveChinaProvince(node: NodeLocation): string | undefined {
	const place = node.place?.toUpperCase();
	if (place === "CN") {
		return node.province && provincial.has(node.province)
			? node.province
			: undefined;
	}
	switch (place) {
		case "HK":
			return "香港";
		case "MO":
			return "澳门";
		case "TW":
			return "台湾";
		default:
			return undefined;
	}
}
function arc([x, y]: Point, [u, v]: Point) {
	const length = Math.hypot(x - u, y - v);
	if (length < 10)
		return `M${x} ${y} C${x - 55} ${y - 44} ${u + 55} ${v - 44} ${u} ${v}`;
	const cy = Math.max(3, (y + v) / 2 - Math.min(145, length * 0.38));
	return `M${x} ${y} Q${(x + u) / 2 + (v - y) * 0.23} ${cy} ${u} ${v}`;
}
export function plot(nodes: NodeLocation[], flows: Flow[], detail: boolean) {
	const counts = new Map<string, number>();
	const locations = new Map<number, string>();
	const targets = new Map<string, { servers: string[]; visits: number }>();
	const routes = new Map<
		string,
		{ from: string; to: string; visits: number }
	>();
	for (const node of nodes) {
		const code = detail
			? resolveChinaProvince(node) || node.place?.toUpperCase()
			: node.place?.toUpperCase();
		if (!code) continue;
		if (detail ? !provincial.has(code) && !centers.has(code) : !centers.has(code))
			continue;
		locations.set(node.id, code);
		const dest = targets.get(code) ?? { servers: [], visits: 0 };
		dest.servers.push(node.name);
		targets.set(code, dest);
	}
	let total = 0;
	for (const row of flows) {
		const from = detail
			? row.country === "CN"
				? row.province
				: undefined
			: row.country;
		if (!from) continue;
		total += row.visits;
		counts.set(from, (counts.get(from) ?? 0) + row.visits);
		const to = locations.get(row.server_id);
		if (!to) continue;
		const target = targets.get(to);
		if (target) target.visits += row.visits;
		const key = `${from}:${to}`;
		const line = routes.get(key) ?? { from, to, visits: 0 };
		line.visits += row.visits;
		routes.set(key, line);
	}
	const points = detail ? provincial : centers;
	const pins = new Map<string, Point>();
	const externalPins = new Set<string>();
	const ranked = [...targets.entries()].sort(
		(a, b) => b[1].visits - a[1].visits,
	);
	if (detail) {
		const external: Array<[string, { servers: string[]; visits: number }]> = [];
		for (const entry of ranked) {
			const [key, t] = entry;
			const p = provincial.get(key);
			if (p) {
				pins.set(key, p);
			} else if (t.visits > 0) {
				external.push(entry);
			}
		}
		const shownExternal = external.slice(0, 6);
		shownExternal.forEach(([iso], i) => {
			pins.set(iso, [610, 200 + (i - (shownExternal.length - 1) / 2) * 48]);
			externalPins.add(iso);
		});
	} else {
		for (const [iso] of ranked) {
			const p = centers.get(iso);
			if (p) pins.set(iso, p);
		}
	}
	const lines = [...routes.values()]
		.sort((a, b) => b.visits - a.visits)
		.flatMap((route) => {
			const a = points.get(route.from),
				b = pins.get(route.to);
			return a && b ? [{ ...route, d: arc(a, b) }] : [];
		})
		.slice(0, 32);
	const origins = [...counts.keys()].flatMap((code) => {
		const point = points.get(code);
		return point ? [{ code, point, tiny: !detail && !shapes.has(code) }] : [];
	});
	return {
		counts,
		total,
		peak: Math.max(1, ...counts.values()),
		targets,
		pins,
		externalPins,
		lines,
		origins,
	};
}
