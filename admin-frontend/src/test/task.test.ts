import { expect, test } from "vitest"

import { type Trace, arrange, chartScales, chartY, field, format, observe } from "../lib/task"

const row = (pid: number, ppid: number) => ({
    key: String(pid),
    labels: { name: "app" },
    metrics: { pid, ppid, cpu: 3, started: 50 },
})
test("tree handles cycles and application groups are collapsible", () => {
    const rows = [row(2, 3), row(3, 2), row(4, 2)]
    expect(arrange(rows, "tree", new Set())).toHaveLength(3)
    expect(arrange(rows, "groups", new Set())[0].row.metrics?.cpu).toBe(9)
    expect(arrange(rows, "groups", new Set(["app"]))).toHaveLength(4)
    expect(format("cpu", 0)).not.toEqual(format("cpu"))
})
test("groups sort by total usage and I/O preserves zero vs missing samples", () => {
    const app = (key: string, name: string, read: number) => ({
        key,
        labels: { name },
        metrics: { read, write: 0 },
    })
    const rows = [app("1", "single", 900), app("2", "multi", 512), app("3", "multi", 512)]
    const list = arrange(
        rows,
        "groups",
        new Set(),
        (a, b) => Number(field(b, "io")) - Number(field(a, "io")),
    )
    expect(list[0].members).toHaveLength(2)
    expect(format("io", field(list[0].row, "io"))).toBe("1.0 KB/s")
    expect(field(app("4", "idle", 0), "io")).toBe(0)
    expect(field(row(5, 1), "io")).toBeUndefined()
})

test("observation is bounded, decimated by time and scoped to one instance", () => {
    const history = new Map<string, Trace>()
    for (let at = 0; at <= 2000000; at += 2000)
        observe(history, { revision: 1, at, rows: { "2": row(2, 1) } }, "a")
    expect(history.get("a:2")!.samples.length).toBeLessThanOrEqual(422)
    observe(history, { revision: 2, at: 2000000, rows: { "2": row(2, 1) } }, "b")
    expect(history.size).toBe(2)
    observe(history, { revision: 3, at: 4000000, rows: {} }, "b")
    expect(history.size).toBe(0)
})

test("observation keeps available samples when started is unavailable", () => {
    const history = new Map<string, Trace>()
    observe(
        history,
        {
            revision: 1,
            at: 1000,
            rows: {
                instance: {
                    key: "instance",
                    labels: { name: "app" },
                    metrics: { pid: 7, cpu: 2, memory: 128 },
                },
            },
        },
        "a",
    )
    expect(history.get("a:instance")?.samples).toHaveLength(1)
    expect(history.get("a:instance")?.samples[0]).toMatchObject({
        ts: 1000,
        cpu: 2,
        memory: 128,
    })
})

test("shared chart scales preserve same-unit ratios while independent scales remain available", () => {
    const lines = [
        { k: "used", points: [{ ts: 0, value: 50 }] },
        { k: "total", points: [{ ts: 0, value: 100 }] },
    ]
    const independent = chartScales(lines)
    expect(independent.get("used")).toEqual({ min: 0, max: 50 })
    expect(independent.get("total")).toEqual({ min: 0, max: 100 })

    const shared = chartScales(lines, true)
    expect(shared.get("used")).toEqual({ min: 0, max: 100 })
    expect(shared.get("total")).toEqual({ min: 0, max: 100 })
    expect(chartY(50, shared.get("used")!)).toBe(101)
    expect(chartY(100, shared.get("total")!)).toBe(4)
    expect(chartY(50, independent.get("used")!)).toBe(4)
})

test("negative chart values use a zero baseline and stay inside the SVG plot", () => {
    const values = [-10, -20, -5]
    const scale = chartScales([
        { k: "temperature", points: values.map((value, ts) => ({ ts, value })) },
    ]).get("temperature")!
    expect(scale).toEqual({ min: -20, max: 0 })
    expect(chartY(0, scale)).toBe(4)
    for (const value of values) {
        expect(chartY(value, scale)).toBeGreaterThanOrEqual(4)
        expect(chartY(value, scale)).toBeLessThanOrEqual(198)
    }
})
