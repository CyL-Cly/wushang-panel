import { v2 } from "@/api/v2"
import {
    type Point,
    type Row,
    type Table,
    chartScales,
    chartY,
    field,
    format,
    palette,
    titles,
    values,
} from "@/lib/task"
import { useEffect, useState } from "react"

type Line = { k: string; points: Point[]; name?: string; color?: string; gap?: number }
export function Chart({
    lines,
    small = false,
    ceiling,
    sharedScale = false,
    seconds,
    end,
}: {
    lines: Line[]
    small?: boolean
    ceiling?: number
    sharedScale?: boolean
    seconds: number
    end: number
}) {
    const [x, hover] = useState<number>(),
        from = end - seconds * 1000
    const series = lines.map((l) => ({
        ...l,
        points: l.points.filter((p) => p.ts >= from && p.ts <= end),
    }))
    const scales = chartScales(series, sharedScale)
    const at = from + (x ?? 1) * seconds * 1000
    return (
        <div
            className={small ? "tm-mini" : "tm-chart"}
            onMouseMove={
                small
                    ? undefined
                    : (e) => {
                          const box = e.currentTarget.getBoundingClientRect()
                          hover((e.clientX - box.left) / box.width)
                      }
            }
            onMouseLeave={() => hover(undefined)}
        >
            <svg viewBox="0 0 1000 200" preserveAspectRatio="none">
                {series.map(({ k, points, color }, i) => {
                    const scale = ceiling ? { min: 0, max: ceiling } : scales.get(k)!,
                        gap = lines[i].gap ?? 16000
                    return (
                        <path
                            key={i}
                            d={points
                                .map(
                                    ({ ts, value }, j) =>
                                        `${!j || ts - points[j - 1].ts > gap ? "M" : "L"}${((ts - from) / seconds).toFixed(2)},${chartY(value, scale).toFixed(2)}h0.5`,
                                )
                                .join(" ")}
                            stroke={color ?? palette[i % 7]}
                            fill="none"
                            vectorEffect="non-scaling-stroke"
                            strokeWidth="1.7"
                        />
                    )
                })}
                {x !== undefined && (
                    <line
                        x1={x * 1000}
                        x2={x * 1000}
                        y1="0"
                        y2="200"
                        stroke="currentColor"
                        vectorEffect="non-scaling-stroke"
                    />
                )}
            </svg>
            {!small && (
                <>
                    <div
                        className="tm-key"
                        style={{ [x !== undefined && x > 0.5 ? "right" : "left"]: 12 }}
                    >
                        {x !== undefined && new Date(at).toLocaleString()}
                        {series.map(({ k, points, name, color }, i) => {
                            const point =
                                x === undefined
                                    ? points.at(-1)
                                    : points.reduce<Point | undefined>(
                                          (p, v) =>
                                              !p || Math.abs(p.ts - at) > Math.abs(v.ts - at)
                                                  ? v
                                                  : p,
                                          undefined,
                                      )
                            return (
                                <span key={i} style={{ color: color ?? palette[i % 7] }}>
                                    {name ?? titles[k] ?? k}　{format(k, point?.value)}
                                </span>
                            )
                        })}
                    </div>
                    <div className="tm-axis">
                        <span>{new Date(from).toLocaleString()}</span>
                        <span>{new Date(end).toLocaleString()}</span>
                    </div>
                </>
            )}
        </div>
    )
}
export type HistoryPoint = { ts: number; devices: Record<string, Record<string, number>> }
export function series(history: HistoryPoint[], key: string, k: string) {
    return history.flatMap((p) =>
        p.devices[key]?.[k] === undefined ? [] : [{ ts: p.ts, value: p.devices[key][k] }],
    )
}
function scope(key: string) {
    return key.split(":")[0]
}
const charts: Record<string, string[]> = {
    cpu: ["cpu", "kernel"],
    memory: ["memory", "cached"],
    net: ["rx", "tx"],
    disk: ["read", "write"],
    volume: ["used", "total"],
    gpu: ["gpu"],
    battery: ["battery"],
    sensor: ["temperature"],
}
const colors: Record<string, string> = {
    cpu: palette[0],
    memory: palette[1],
    disk: palette[2],
    volume: palette[2],
    net: palette[3],
    gpu: palette[4],
    battery: palette[5],
    sensor: palette[6],
}
const resources = [
    ["cpu", "CPU", "cpu"],
    ["memory", "内存", "memory"],
    ["disk", "磁盘", "io"],
    ["net", "网络", "io"],
    ["gpu", "GPU", "gpu"],
] as const

export function ResourceStrip({
    history,
    table,
    end,
    select,
}: {
    history: HistoryPoint[]
    table?: Table
    end: number
    select: (key: string) => void
}) {
    const devices = values(table)
    const recent = history.slice(-62)
    return (
        <div className="tm-strip">
            {resources.map(([kind, name, metric]) => {
                const device = devices.find((r) => scope(r.key) === kind)
                const key = metric === "io" ? "summary:" + kind : (device?.key ?? kind)
                const m = metric === "io" ? recent.at(-1)?.devices[key] : device?.metrics
                const points = series(recent, key, metric)
                const peak = Math.max(1, ...points.map((p) => p.value))
                const ceiling =
                    kind === "memory"
                        ? m?.total
                        : metric === "io"
                          ? 2 ** Math.ceil(Math.log2(peak))
                          : 100
                const value = m?.[metric]
                const [number, unit] = format(metric, value)
                    .replace(/\.0(?=%| )/, "")
                    .replace("%", " %")
                    .split(" ")
                let sub = ""
                if (m) {
                    if (kind === "cpu")
                        sub = [format("mhz", m.mhz), m.cores && m.cores + " 核"]
                            .filter((v) => v && v !== "—")
                            .join("　")
                    if (kind === "memory" && m.total && value !== undefined)
                        sub = Math.round((100 * value) / m.total) + "%"
                    if (kind === "disk" && m.busy !== undefined)
                        sub = "活动 " + format("busy", m.busy)
                    if (kind === "net")
                        sub = "收 " + format("rx", m.rx) + " / 发 " + format("tx", m.tx)
                    if (kind === "gpu")
                        sub =
                            ["temperature", "power"]
                                .filter((k) => m[k] !== undefined)
                                .map((k) => format(k, m[k]))
                                .join("　") ||
                            device?.labels?.name ||
                            ""
                }
                return (
                    <button
                        key={kind}
                        disabled={!device}
                        onClick={() => device && select(device.key)}
                        title={device?.labels?.name ?? "暂无设备数据"}
                    >
                        <span className="tm-scale">
                            {m && ceiling
                                ? format(metric === "io" ? "io" : metric, ceiling).replace(
                                      /\.0(?=%| )/,
                                      "",
                                  )
                                : ""}
                        </span>
                        <span className="tm-kind">
                            <i style={{ background: colors[kind] }} />
                            {name}
                            <i style={{ color: colors[kind] }} />
                        </span>
                        <strong>
                            {number}
                            <span>
                                {kind === "memory" && m?.total
                                    ? (unit === format("total", m.total).split(" ")[1]
                                          ? ""
                                          : unit) +
                                      " / " +
                                      format("total", m.total)
                                    : unit}
                            </span>
                        </strong>
                        <small>{sub || (!m && (table ? "暂无数据" : "等待采样"))}</small>
                        <Chart
                            small
                            seconds={60}
                            end={end}
                            ceiling={ceiling}
                            lines={[{ k: metric, color: colors[kind], points }]}
                        />
                    </button>
                )
            })}
        </div>
    )
}
export function Devices({
    history,
    table,
    select,
    selected,
    end,
    base,
}: {
    base: string
    history: HistoryPoint[]
    table?: Table
    select: (k: string) => void
    selected: string
    end: number
}) {
    const [duration, dur] = useState(60),
        [cores, toggle] = useState(false)
    const all = values(table).sort(
        (a, b) =>
            Object.keys(charts).indexOf(scope(a.key)) - Object.keys(charts).indexOf(scope(b.key)),
    )
    const r = table?.rows[selected] ?? all[0]
    const [backfill, fill] = useState<Record<string, Point[]>>({})
    const device = r?.key
    useEffect(() => {
        let active = true
        fill({})
        if (!device || duration <= 60 || (device !== "cpu" && device !== "memory")) return
        const k = device
        v2<{ success: boolean; data: { data_points: Point[] } }>(
            `${base}history?metric=${k}&period=1d`,
        )
            .then((res) => {
                if (active && res.success) fill({ [k]: res.data.data_points ?? [] })
            })
            .catch(() => {
                if (active) fill({})
            })
        return () => {
            active = false
        }
    }, [device, base, duration])
    const detailLines = (row: Row) =>
        lines(row).map((l) => {
            if (!backfill[l.k]) return l
            const start = l.points.at(0)?.ts ?? end
            return {
                ...l,
                gap: 45000,
                points: [...backfill[l.k].filter((p) => p.ts < start), ...l.points],
            }
        })
    const lines = (row: Row) =>
        (charts[scope(row.key)] ?? [])
            .map((k, i) => ({
                k,
                color: i ? palette[1] : colors[scope(row.key)],
                points: series(history, row.key, k),
            }))
            .filter((l) => l.points.length)
    const list = (
        <div className="tm-devices">
            {all.map((v) => {
                const kind = scope(v.key),
                    k = charts[kind]?.[0],
                    color = colors[kind],
                    display = v.key === "cpu" ? "CPU" : v.key === "memory" ? "内存" : v.labels?.name
                return (
                    <button key={v.key} data-on={v.key === r.key} onClick={() => select(v.key)}>
                        <span style={{ color }}>●</span> {display}
                        <strong>{format(k, field(v, k))}</strong>
                        <small>
                            {v.metrics?.total
                                ? "/ " + format("total", v.metrics.total)
                                : charts[kind]?.[1]
                                  ? format(charts[kind][1], field(v, charts[kind][1]))
                                  : v.labels?.status}
                        </small>
                        <Chart
                            small
                            end={end}
                            seconds={60}
                            lines={[{ k, color, points: series(history, v.key, k) }]}
                        />
                    </button>
                )
            })}
        </div>
    )
    if (!r) return <p>等待硬件采样…</p>
    const keys = Object.keys(r.metrics ?? {}),
        coreKeys = keys
            .filter((k) => k.startsWith("core "))
            .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    return (
        <div className="tm-performance">
            {list}
            <section>
                <header>
                    <h2>{r.labels?.name}</h2>
                    <select value={duration} onChange={(e) => dur(+e.target.value)}>
                        {[60, 300, 900, 3600].map((d) => (
                            <option value={d} key={d}>
                                {d / 60} 分钟
                            </option>
                        ))}
                    </select>
                    {!!coreKeys.length && (
                        <button onClick={() => toggle(!cores)}>{cores ? "总体" : "每核心"}</button>
                    )}
                </header>
                {cores && coreKeys.length ? (
                    <div className="tm-cores">
                        {coreKeys.map((k) => (
                            <div key={k}>
                                {k} · {format(k, field(r, k))}
                                <Chart
                                    small
                                    seconds={duration}
                                    end={end}
                                    lines={[{ k, points: series(history, r.key, k) }]}
                                />
                            </div>
                        ))}
                    </div>
                ) : (
                    <Chart sharedScale end={end} seconds={duration} lines={detailLines(r)} />
                )}
                {r.metrics?.total !== undefined && (
                    <progress value={r.metrics.memory ?? r.metrics.used} max={r.metrics.total} />
                )}
                <div className="tm-facts">
                    {[...Object.keys(r.labels ?? {}), ...keys]
                        .filter((k) => k !== "name" && !coreKeys.includes(k))
                        .map((k) => (
                            <div key={k}>
                                {titles[k] ?? k}
                                <strong>{format(k, field(r, k))}</strong>
                            </div>
                        ))}
                </div>
            </section>
        </div>
    )
}
export function SystemChart({
    base,
    paused,
    hidden,
}: {
    base: string
    paused: boolean
    hidden: boolean
}) {
    const [range, set] = useState(3600),
        [first, a] = useState("cpu"),
        [second, b] = useState(""),
        [data, update] = useState<Line[]>([]),
        [error, fail] = useState(""),
        [right, slide] = useState(0),
        [end, now] = useState(Date.now())
    const [custom, choose] = useState(false),
        [start, from] = useState(""),
        [finish, to] = useState("")
    const leftTime = Date.parse(start),
        rightTime = Date.parse(finish)
    const valid =
        Number.isFinite(leftTime) &&
        rightTime > leftTime &&
        rightTime <= Date.now() &&
        leftTime >= Date.now() - 2592000000
    const period = custom
        ? !valid || Date.now() - leftTime > 604800000
            ? "30d"
            : Date.now() - leftTime > 86400000
              ? "7d"
              : "1d"
        : range > 604800
          ? "30d"
          : range > 86400
            ? "7d"
            : "1d"
    useEffect(() => {
        let dead = false
        const fetchData = async () => {
            try {
                const lines = await Promise.all(
                    [first, second].filter(Boolean).map(async (k) => {
                        const res = await v2<{ success: boolean; data: { data_points: Point[] } }>(
                            `${base}history?metric=${k}&period=${period}`,
                        )
                        if (!res.success) throw Error("历史查询失败")
                        return {
                            k,
                            points: res.data.data_points ?? [],
                            gap: period === "1d" ? 45000 : period === "7d" ? 2700000 : 10800000,
                        }
                    }),
                )
                if (!dead) {
                    update(lines)
                    now(Date.now())
                    fail("")
                }
            } catch (e) {
                if (!dead) fail(String(e))
            }
        }
        if (!hidden) void fetchData()
        const timer = paused ? 0 : window.setInterval(fetchData, hidden ? 120000 : 30000)
        return () => {
            dead = true
            clearInterval(timer)
        }
    }, [first, second, base, period, paused, hidden])
    const choices = [
        "cpu",
        "memory",
        "disk",
        "read",
        "write",
        "net_in_speed",
        "net_out_speed",
        "net_in_transfer",
        "net_out_transfer",
        "load1",
        "process_count",
        "tcp_conn",
        "udp_conn",
        "uptime",
        "swap",
        "gpu",
        "temperature",
    ].map((k) => (
        <option value={k} key={k}>
            {titles[k]}
        </option>
    ))
    return (
        <section className="tm-system">
            <header>
                <select value={first} onChange={(e) => a(e.target.value)}>
                    {choices}
                </select>
                <select value={second} onChange={(e) => b(e.target.value)}>
                    <option value="">＋ 对比指标</option>
                    {choices}
                </select>
                <select
                    value={custom ? 0 : range}
                    onChange={(e) => {
                        choose(+e.target.value === 0)
                        if (+e.target.value === 0) return
                        set(+e.target.value)
                        slide(0)
                    }}
                >
                    {[300, 900, 3600, 21600, 86400, 604800, 2592000].map((n, i) => (
                        <option key={n} value={n}>
                            {
                                [
                                    "5 分钟",
                                    "15 分钟",
                                    "1 小时",
                                    "6 小时",
                                    "24 小时",
                                    "7 天",
                                    "30 天",
                                ][i]
                            }
                        </option>
                    ))}
                    <option value={0}>自定义区间</option>
                </select>
                {custom && (
                    <>
                        <input
                            type="datetime-local"
                            aria-label="开始时间"
                            value={start}
                            onChange={(e) => from(e.target.value)}
                        />
                        <input
                            type="datetime-local"
                            aria-label="结束时间"
                            value={finish}
                            onChange={(e) => to(e.target.value)}
                        />
                        {!valid && "请选择最近 30 天内的有效区间"}
                    </>
                )}
                {error || (!data.some((l) => l.points.length) && "暂无历史记录")}
            </header>
            {custom ? (
                valid && (
                    <Chart lines={data} seconds={(rightTime - leftTime) / 1000} end={rightTime} />
                )
            ) : (
                <Chart lines={data} seconds={range} end={end + right * 1000} />
            )}
            {!custom && (
                <input
                    type="range"
                    max={0}
                    min={range - parseInt(period) * 86400}
                    value={right}
                    onChange={(e) => slide(+e.target.value)}
                />
            )}
        </section>
    )
}
