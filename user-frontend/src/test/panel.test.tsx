import { describe, expect, it } from "vitest";
import { decode, encode } from "@/panel/Alerts";
import { freshRule, machine, metrics } from "@/panel/data";
import type { NezhaServer } from "@/types/nezha-api";

const list = [3, 7, 9].map((id) =>
	machine({ id, name: String(id) } as NezhaServer, true, []),
);
describe("Visual alert editor", () => {
	it("preserves thresholds and selections when editing rules", () => {
		const r = {
			...freshRule([3, 9]),
			name: "组内规则",
			channels: ["2"],
			once: true,
			all: true,
			timed: true,
			unit: "秒",
			duration: "45",
			conditions: Object.keys(metrics).map((metric) => ({
				metric,
				operator: "小于",
				threshold: metric === "内存使用率" ? "0" : "3.5",
				process: "worker",
			})),
		};
		const record = encode(r, list);
		expect(
			record.rules.find((c) => c.type === "net_out_speed")?.threshold,
		).toBe(3.5 * 1024 ** 2);
		expect(record.rules.find((c) => c.type === "disk_free")?.threshold).toBe(
			3.5 * 1024 ** 3,
		);
		expect(record.rules.find((c) => c.type === "memory")?.threshold).toBe(0);
		expect(record.rules[0].ignore).toEqual({ "3": true, "9": true });
		expect(decode(record, list)).toEqual(r);
	});
	it("excludes unselected machines while including future machines", () => {
		const r = {
			...freshRule([3]),
			future: true,
			channels: ["42"],
			timed: true,
			duration: "2",
		};
		const record = encode(r, list.slice(0, 2));
		expect(record.rules[0].ignore).toEqual({ "7": true });
		expect(record.hold_seconds).toBe(120);
		expect(decode(record, list).ids).toEqual([3, 9]);
	});
	it("trusts the server-decided status and hides speeds when offline", () => {
		const offline = machine(
			{
				last_active: new Date().toISOString(),
				state: { net_out_speed: 256 },
			} as NezhaServer,
			false,
			[],
		);
		expect(offline.offline).toBe(true);
		expect(offline.up).toBe(0);
		expect(offline.loss).toBe("—");
		expect(offline.latency).toBe("—");

		const online = machine(
			{ state: { net_out_speed: 256 } } as NezhaServer,
			true,
			[],
		);
		expect(online.offline).toBe(false);
		expect(online.up).toBeCloseTo(256 / 1048576);
	});
});
