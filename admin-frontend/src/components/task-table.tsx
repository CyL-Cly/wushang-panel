import { type Row, type Tab, arrange, field, format, titles } from "@/lib/task"
import { useEffect, useMemo, useRef, useState } from "react"

export const fields: Record<Tab, string[]> = {
    processes: [
        "name",
        "pid",
        "cpu",
        "memory",
        "read",
        "write",
        "threads",
        "handles",
        "user",
        "ppid",
        "status",
        "percent",
        "started",
        "path",
    ],
    services: ["name", "service", "pid", "status", "mode", "description", "source", "user"],
    startup: ["name", "status", "source", "user", "service", "mode"],
    connections: [
        "name",
        "pid",
        "protocol",
        "family",
        "local",
        "port",
        "remote",
        "remotePort",
        "status",
        "first",
    ],
    history: ["name", "pid", "cpu", "avg", "peak", "memory", "read", "write", "started"],
    performance: [],
}
const defaults: Record<string, number> = {
    name: 246,
    path: 420,
    service: 180,
    description: 370,
    started: 200,
    first: 200,
    user: 165,
    local: 162,
    remote: 162,
}
type Pref = { cols: string[]; width: Record<string, number> }
function load(tab: Tab): Pref {
    try {
        const p = JSON.parse(localStorage.getItem("tm:" + tab) ?? "null")
        if (p?.cols?.length && p.width && p.cols.every((c: string) => fields[tab].includes(c)))
            return p
    } catch {
        /* reset */
    }
    return { cols: fields[tab].slice(0, tab === "processes" ? 9 : undefined), width: {} }
}
export const actions = ["", "结束进程", "启动", "停止", "重启", "启用", "禁用"]
export function TaskTable({
    tab,
    rows,
    onPick,
    search,
    act,
    jump,
}: {
    tab: Tab
    rows: Row[]
    onPick: (r: Row) => void
    search: string
    act?: (r: Row, n: number) => void
    jump: (r: Row) => void
}) {
    const [offset, scroll] = useState(0),
        [view, mode] = useState("flat"),
        [filter, choose] = useState(""),
        [hide, local] = useState(false),
        [fold, toggle] = useState(new Set<string>()),
        [order, sort] = useState({
            k: tab === "processes" || tab === "history" ? "cpu" : "name",
            asc: tab !== "processes" && tab !== "history",
        }),
        [pref, save] = useState(() => load(tab)),
        [show, settings] = useState(false)
    const { cols, width } = pref
    const wrapper = useRef<HTMLDivElement>(null)
    useEffect(() => {
        localStorage.setItem("tm:" + tab, JSON.stringify(pref))
    }, [pref, tab])
    useEffect(() => {
        wrapper.current?.scrollTo(0, 0)
    }, [search, filter, view, hide])
    const list = useMemo(() => {
        const q = search.trim().toLowerCase()
        const result = rows.filter((r) => {
            if (
                filter &&
                ![field(r, "status"), field(r, "protocol"), field(r, "family")].includes(filter)
            )
                return false
            if (hide && ["local", "remote"].some((k) => /^(127\.|::1$)/.test(String(field(r, k)))))
                return false
            return (
                !q ||
                (q.startsWith("pid:")
                    ? String(field(r, "pid")) === q.slice(4)
                    : fields[tab].some((k) =>
                          String(field(r, k) ?? "")
                              .toLowerCase()
                              .includes(q),
                      ))
            )
        })
        result.sort((a, b) => {
            const x = field(a, order.k),
                y = field(b, order.k)
            if (x === undefined || y === undefined)
                return Number(x === undefined) - Number(y === undefined)
            return (
                (order.asc ? 1 : -1) *
                (typeof x === "number" && typeof y === "number"
                    ? x - y
                    : String(x).localeCompare(String(y), undefined, { numeric: true }))
            )
        })
        return arrange(result, view, fold)
    }, [rows, filter, order, hide, view, fold, search, tab])
    const start = Math.max(0, Math.floor(offset / 34) - 6),
        end = start + Math.ceil(window.innerHeight / 34) + 14
    const template =
        cols.map((k) => `${width[k] ?? defaults[k] ?? 107}px`).join(" ") + " minmax(175px,1fr)"
    const style = { gridTemplateColumns: template }
    const filters =
        tab === "connections"
            ? ["TCP", "UDP", "IPv4", "IPv6", "LISTEN", "ESTABLISHED"]
            : Array.from(new Set(rows.map((r) => r.labels?.status).filter(Boolean)))
    return (
        <div className="tm-list">
            <header>
                <b>{list.length} 项</b>
                {(tab === "processes" || tab === "connections") && (
                    <select value={view} onChange={(e) => mode(e.target.value)}>
                        <option value="flat">平铺</option>
                        {tab === "processes" && <option value="tree">进程树</option>}
                        <option value="groups">应用分组</option>
                    </select>
                )}
                {!!filters.length && (
                    <select value={filter} onChange={(e) => choose(e.target.value)}>
                        <option value="">全部</option>
                        {filters.map((x) => (
                            <option key={x} value={x}>
                                {format("status", x)}
                            </option>
                        ))}
                    </select>
                )}
                {tab === "connections" && (
                    <label>
                        <input
                            type="checkbox"
                            checked={hide}
                            onChange={(e) => local(e.target.checked)}
                        />{" "}
                        隐藏回环
                    </label>
                )}
                <button className="tm-right" onClick={() => settings(!show)}>
                    ▥ 列
                </button>
            </header>
            {show && (
                <div className="tm-columns">
                    {[...cols, ...fields[tab].filter((k) => !cols.includes(k))].map((k, i) => (
                        <label key={k}>
                            <input
                                type="checkbox"
                                checked={cols.includes(k)}
                                disabled={cols.length === 1 && cols.includes(k)}
                                onChange={() =>
                                    save({
                                        ...pref,
                                        cols: cols.includes(k)
                                            ? cols.filter((v) => v !== k)
                                            : [...cols, k],
                                    })
                                }
                            />{" "}
                            {titles[k]}{" "}
                            {i > 0 && i < cols.length && (
                                <button
                                    onClick={() => {
                                        const c = [...cols]
                                        c.splice(i, 1)
                                        c.splice(i - 1, 0, k)
                                        save({ ...pref, cols: c })
                                    }}
                                >
                                    ←
                                </button>
                            )}
                        </label>
                    ))}
                </div>
            )}
            <div
                className="tm-scroll"
                ref={wrapper}
                onScroll={(e) => scroll(e.currentTarget.scrollTop)}
            >
                <div
                    style={{
                        minWidth: cols.reduce((s, k) => s + (width[k] ?? defaults[k] ?? 107), 122),
                    }}
                >
                    <div className="tm-line tm-head" style={style}>
                        {cols.map((k) => (
                            <div
                                key={k}
                                onClick={() => sort({ k, asc: order.k !== k || !order.asc })}
                            >
                                {titles[k]}
                                {order.k === k ? (order.asc ? " ↑" : " ↓") : ""}
                                <i
                                    onClick={(e) => e.stopPropagation()}
                                    onPointerDown={(e) => {
                                        const x = e.clientX,
                                            w = e.currentTarget.parentElement!.offsetWidth
                                        const move = (ev: PointerEvent) =>
                                            save({
                                                ...pref,
                                                width: {
                                                    ...width,
                                                    [k]: Math.min(
                                                        720,
                                                        Math.max(68, w + ev.clientX - x),
                                                    ),
                                                },
                                            })
                                        window.addEventListener("pointermove", move)
                                        window.addEventListener(
                                            "pointerup",
                                            () => window.removeEventListener("pointermove", move),
                                            { once: true },
                                        )
                                    }}
                                />
                            </div>
                        ))}
                    </div>
                    <div style={{ height: list.length * 34, position: "relative" }}>
                        {list.slice(start, end).map(({ row: r, level, group }, i) => (
                            <div
                                className="tm-line tm-row"
                                style={{ ...style, top: (start + i) * 34 }}
                                key={r.key}
                                onClick={() => {
                                    if (group) {
                                        const f = new Set(fold)
                                        if (f.has(group)) f.delete(group)
                                        else f.add(group)
                                        toggle(f)
                                    } else onPick(r)
                                }}
                                onDoubleClick={() => !group && jump(r)}
                            >
                                {cols.map((k) => {
                                    const v = field(r, k),
                                        text = format(k, v),
                                        heat =
                                            typeof v !== "number"
                                                ? 0
                                                : k === "cpu"
                                                  ? v / 60
                                                  : k === "memory"
                                                    ? v / 2e9
                                                    : ["read", "write"].includes(k)
                                                      ? v / 1e7
                                                      : 0
                                    return (
                                        <div
                                            key={k}
                                            style={{
                                                paddingLeft:
                                                    k === "name"
                                                        ? 10 + Math.min(8, level) * 15
                                                        : undefined,
                                                background: heat
                                                    ? `rgba(240,167,59,${Math.min(0.38, heat)})`
                                                    : undefined,
                                            }}
                                            title={text + " · 右键复制"}
                                            onContextMenu={(e) => {
                                                e.preventDefault()
                                                void navigator.clipboard.writeText(text)
                                            }}
                                        >
                                            {k === "name" &&
                                                (group
                                                    ? fold.has(group)
                                                        ? "▾ "
                                                        : "▸ "
                                                    : level
                                                      ? "└ "
                                                      : "")}
                                            {k === "status" && (
                                                <span
                                                    style={{
                                                        color: [
                                                            "running",
                                                            "LISTEN",
                                                            "enabled",
                                                            "ESTABLISHED",
                                                        ].includes(String(v))
                                                            ? "#4cce94"
                                                            : "#999",
                                                    }}
                                                >
                                                    ●{" "}
                                                </span>
                                            )}
                                            {text}
                                        </div>
                                    )
                                })}
                                <div>
                                    {act &&
                                        r.allowed?.map((n) => (
                                            <button
                                                key={n}
                                                role={tab === "startup" ? "switch" : undefined}
                                                aria-checked={
                                                    tab === "startup" ? n === 6 : undefined
                                                }
                                                onClick={(e) => {
                                                    e.stopPropagation()
                                                    act(r, n)
                                                }}
                                            >
                                                {actions[n]}
                                            </button>
                                        ))}
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            </div>
        </div>
    )
}
