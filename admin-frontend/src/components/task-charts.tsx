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
import { X } from "lucide-react"
import { useEffect, useState } from "react"

export type Line = {
    k: string
    points: Point[]
    name?: string
    color?: string
    gap?: number
    dashed?: boolean
    axis?: "left" | "right"
}
const axisText = (k: string, v: number) => format(k, v).replace(/\.0(?=%| )/, "")
function segments(points: Point[], gap: number) {
    const out: Point[][] = []
    let cur: Point[] = []
    for (const [j, p] of points.entries()) {
        if (cur.length && p.ts - points[j - 1].ts > gap) {
            out.push(cur)
            cur = []
        }
        cur.push(p)
    }
    if (cur.length) out.push(cur)
    return out
}
export function Chart({
    lines,
    small = false,
    ceiling,
    sharedScale = false,
    seconds,
    end,
    axes = false,
    legend = false,
    xLabels,
    fill = true,
}: {
    lines: Line[]
    small?: boolean
    ceiling?: number
    sharedScale?: boolean
    seconds: number
    end: number
    axes?: boolean
    legend?: boolean
    xLabels?: [string, string]
    fill?: boolean
}) {
    const [x, hover] = useState<number>(),
        from = end - seconds * 1000
    const series = lines.map((l) => ({
        ...l,
        points: l.points.filter((p) => p.ts >= from && p.ts <= end),
    }))
    const leftLines = series.filter((s) => s.axis !== "right"),
        rightLines = series.filter((s) => s.axis === "right")
    const leftScales = chartScales(leftLines, sharedScale),
        rightScales = chartScales(rightLines)
    const scaleOf = (s: (typeof series)[number]) =>
        ceiling
            ? { min: 0, max: ceiling }
            : (s.axis === "right" ? rightScales : leftScales).get(s.k)!
    const at = from + (x ?? 1) * seconds * 1000
    const px = (ts: number) => (ts - from) / seconds
    const leftScale = leftLines.length ? scaleOf(leftLines[0]) : undefined,
        rightScale = rightLines.length ? scaleOf(rightLines[0]) : undefined
    return (
        <>
            <div
                className={small ? "tm-mini" : "tm-chart"}
                onMouseMove={
                    small
                        ? undefined
                        : (e) => {
                              const box = e.currentTarget.getBoundingClientRect()
                              hover(Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)))
                          }
                }
                onMouseLeave={() => hover(undefined)}
            >
                <svg viewBox="0 0 1000 200" preserveAspectRatio="none">
                    {series.map((s, i) => {
                        const scale = scaleOf(s),
                            color = s.color ?? palette[i % 7],
                            gap = lines[i].gap ?? 16000
                        return segments(s.points, gap).map((seg, n) => {
                            const coords = seg.map(
                                (p) =>
                                    `${px(p.ts).toFixed(2)},${chartY(p.value, scale).toFixed(2)}`,
                            )
                            const first = px(seg[0].ts).toFixed(2),
                                last = px(seg[seg.length - 1].ts).toFixed(2)
                            return (
                                <g key={`${i}-${n}`}>
                                    {fill && (
                                        <path
                                            className="tm-area"
                                            d={`${coords.map((c, j) => `${j ? "L" : "M"}${c}`).join(" ")}L${last},198L${first},198Z`}
                                            fill={color}
                                            opacity={small ? 0.2 : 0.14}
                                        />
                                    )}
                                    <path
                                        className="tm-line"
                                        d={
                                            coords.map((c, j) => `${j ? "L" : "M"}${c}`).join(" ") +
                                            "h0.5"
                                        }
                                        stroke={color}
                                        vectorEffect="non-scaling-stroke"
                                        strokeWidth={small ? 1.4 : 1.7}
                                        strokeDasharray={s.dashed ? "5 4" : undefined}
                                    />
                                </g>
                            )
                        })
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
                {!small && axes && leftScale && !rightScale && (
                    <div className="tm-yaxis">
                        <span>{axisText(leftLines[0].k, leftScale.max)}</span>
                        <span>{axisText(leftLines[0].k, leftScale.min)}</span>
                    </div>
                )}
                {!small && axes && leftScale && rightScale && (
                    <>
                        <div className="tm-yaxis left">
                            <span>{axisText(leftLines[0].k, leftScale.max)}</span>
                            <span>{axisText(leftLines[0].k, leftScale.min)}</span>
                        </div>
                        <div
                            className="tm-yaxis"
                            style={{ color: rightLines[0].color ?? palette[2] }}
                        >
                            <span>{axisText(rightLines[0].k, rightScale.max)}</span>
                            <span>{axisText(rightLines[0].k, rightScale.min)}</span>
                        </div>
                    </>
                )}
                {!small && x !== undefined && (
                    <div className="tm-key" style={{ [x > 0.5 ? "right" : "left"]: 12 }}>
                        {new Date(at).toLocaleString()}
                        {series.map(({ k, points, name, color }, i) => {
                            const point = points.reduce<Point | undefined>(
                                (p, v) => (!p || Math.abs(p.ts - at) > Math.abs(v.ts - at) ? v : p),
                                undefined,
                            )
                            return (
                                <span key={i} style={{ color: color ?? palette[i % 7] }}>
                                    {name ?? titles[k] ?? k}　{format(k, point?.value)}
                                </span>
                            )
                        })}
                    </div>
                )}
                {!small && (
                    <div className="tm-axis">
                        <span>{xLabels?.[0] ?? new Date(from).toLocaleTimeString()}</span>
                        <span>{xLabels?.[1] ?? new Date(end).toLocaleTimeString()}</span>
                    </div>
                )}
            </div>
            {!small && legend && (
                <div className="tm-legend">
                    {series.map((s, i) => (
                        <span key={i}>
                            <i
                                className={s.dashed ? "dashed" : undefined}
                                style={{ color: s.color ?? palette[i % 7] }}
                            />
                            <b>{s.name ?? titles[s.k] ?? s.k}</b>
                        </span>
                    ))}
                </div>
            )}
        </>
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
const display = (r: Row) =>
    r.key === "cpu" ? "CPU" : r.key === "memory" ? "内存" : (r.labels?.name ?? r.key)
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
                            {m && ceiling ? format(metric, ceiling).replace(/\.0(?=%| )/, "") : ""}
                        </span>
                        <span className="tm-kind">
                            <i style={{ background: colors[kind] }} />
                            {name}
                            <i style={{ color: colors[kind] }} />
                        </span>
                        <strong>
                            {number}
                            <span>{unit}</span>
                        </strong>
                        <small>
                            {sub ||
                                (kind === "memory" && m?.total
                                    ? "共 " + format("total", m.total)
                                    : "") ||
                                (!m && (table ? "暂无数据" : "等待采样"))}
                        </small>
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
            `${base}history?metric=${k}&period=1h`,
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
    const lines = (row: Row): Line[] => {
        const keys = charts[scope(row.key)] ?? []
        return keys
            .map((k, i) => ({
                k,
                name:
                    i === 0 && keys.length > 1
                        ? "总计"
                        : k === "kernel"
                          ? "内核时间"
                          : k === "cached"
                            ? "缓存"
                            : undefined,
                color: i ? palette[1] : colors[scope(row.key)],
                dashed: i > 0,
                points: series(history, row.key, k),
            }))
            .filter((l) => l.points.length)
    }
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
    const list = (
        <div className="tm-devices">
            {all.map((v) => {
                const kind = scope(v.key),
                    k = charts[kind]?.[0],
                    color = colors[kind]
                return (
                    <button
                        key={v.key}
                        data-on={v.key === r.key}
                        onClick={() => select(v.key)}
                        title={v.labels?.name ?? display(v)}
                    >
                        <span className="tm-kind">
                            <i style={{ background: color }} />
                            {display(v)}
                        </span>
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
    const title = display(r),
        model = r.labels?.name && r.labels.name !== title ? r.labels.name : ""
    return (
        <div className="tm-performance">
            {list}
            <section>
                <header className="tm-perf-head">
                    <h2>{title}</h2>
                    {!!coreKeys.length && (
                        <div className="tm-seg">
                            <button aria-pressed={!cores} onClick={() => toggle(false)}>
                                概览
                            </button>
                            <button aria-pressed={cores} onClick={() => toggle(true)}>
                                详情
                            </button>
                        </div>
                    )}
                    <select
                        aria-label="时间范围"
                        value={duration}
                        onChange={(e) => dur(+e.target.value)}
                    >
                        {[60, 300, 900, 3600].map((d) => (
                            <option value={d} key={d}>
                                {d / 60} 分钟
                            </option>
                        ))}
                    </select>
                    {model && <span className="tm-model">{model}</span>}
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
                    <Chart
                        axes
                        legend
                        end={end}
                        seconds={duration}
                        lines={detailLines(r)}
                        xLabels={[`${duration / 60} 分钟`, "0"]}
                    />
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
                <p className="tm-note">
                    数据由设备端 Agent 实时采样；内核时间、每核心负载与温度等指标需要设备权限。
                </p>
            </section>
        </div>
    )
}

// 历史指标的单位分类：仅当对比指标与主指标单位不同才启用右轴。
const unitOf = (k: string) =>
    k === "temperature" ? "temp" : ["cpu", "gpu"].includes(k) ? "percent" : "other"
const metricColor = (k: string) =>
    k === "cpu"
        ? palette[0]
        : k === "memory" || k === "swap"
          ? palette[1]
          : k.startsWith("disk") || k === "read" || k === "write"
            ? palette[2]
            : k.startsWith("net")
              ? palette[3]
              : k === "gpu"
                ? palette[4]
                : palette[6]

export function SystemChart({
    base,
    paused,
    hidden,
    metric,
    compare,
    onCompare,
}: {
    base: string
    paused: boolean
    hidden: boolean
    metric: string
    compare: string
    onCompare: (k: string) => void
}) {
    const [range, set] = useState(3600),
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
    // Keep the full day scrollable even when the initial query only needs an hour.
    const scrollWindow = range <= 86400 ? 86400 : range
    const lookback = custom ? (valid ? (Date.now() - leftTime) / 1000 : Infinity) : range - right
    const period =
        lookback <= 3600 ? "1h" : lookback <= 86400 ? "1d" : lookback <= 604800 ? "7d" : "30d"
    // A full day has up to 2881 half-minute samples. With 599 min/max buckets
    // the extremes of adjacent buckets can be up to 9 samples apart.
    const density = period === "1d" ? "&max_points=1200" : ""
    const gap = { "1h": 45_000, "1d": 300_000, "7d": 2_700_000, "30d": 10_800_000 }[period]
    useEffect(() => {
        let dead = false
        const fetchData = async () => {
            try {
                const lines = await Promise.all(
                    [metric, compare].filter(Boolean).map(async (k, i) => {
                        const res = await v2<{ success: boolean; data: { data_points: Point[] } }>(
                            `${base}history?metric=${k}&period=${period}${density}`,
                        )
                        if (!res.success) throw Error("历史查询失败")
                        const secondary = i > 0
                        return {
                            k,
                            points: res.data.data_points ?? [],
                            gap,
                            color: secondary ? palette[2] : metricColor(k),
                            dashed: secondary,
                            axis:
                                secondary && unitOf(k) !== unitOf(metric)
                                    ? ("right" as const)
                                    : ("left" as const),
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
    }, [metric, compare, base, period, density, gap, paused, hidden])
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
            <header className="tm-series">
                {data.map((l, i) => (
                    <span
                        className={`tm-tag${l.dashed ? " dashed" : ""}`}
                        key={l.k}
                        style={{ color: l.color }}
                    >
                        <i />
                        <b>{l.name ?? titles[l.k] ?? l.k}</b>
                        <em>{format(l.k, l.points.at(-1)?.value)}</em>
                        {i > 0 && (
                            <button aria-label="移除对比" onClick={() => onCompare("")}>
                                <X size={13} />
                            </button>
                        )}
                    </span>
                ))}
                <select
                    aria-label="对比指标"
                    value={compare}
                    onChange={(e) => onCompare(e.target.value)}
                >
                    <option value="">＋ 对比指标</option>
                    {choices}
                </select>
                <select
                    aria-label="时间范围"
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
                        {!valid && <small>请选择最近 30 天内的有效区间</small>}
                    </>
                )}
            </header>
            {custom ? (
                valid && (
                    <Chart
                        axes
                        legend
                        lines={data}
                        seconds={(rightTime - leftTime) / 1000}
                        end={rightTime}
                    />
                )
            ) : (
                <Chart axes legend lines={data} seconds={range} end={end + right * 1000} />
            )}
            {!custom && (
                <div className="tm-brush">
                    <span>{new Date(end + (right - range) * 1000).toLocaleTimeString()}</span>
                    <input
                        type="range"
                        aria-label="时间偏移"
                        max={0}
                        min={range - scrollWindow}
                        value={right}
                        onChange={(e) => slide(+e.target.value)}
                    />
                    <span>现在</span>
                </div>
            )}
            {(error || !data.some((l) => l.points.length)) && (
                <p className="tm-note">{error || "暂无历史记录"}</p>
            )}
        </section>
    )
}
