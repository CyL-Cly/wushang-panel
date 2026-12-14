import { type Item, type Row, type Tab, arrange, field, format, titles } from "@/lib/task"
import {
    AppWindow,
    ChevronDown,
    ChevronRight,
    Columns3,
    LayoutGrid,
    List,
    ListTree,
} from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"

export const fields: Record<Tab, string[]> = {
    processes: [
        "name",
        "pid",
        "cpu",
        "memory",
        "read",
        "write",
        "io",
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
const numeric = new Set([
    "pid",
    "ppid",
    "cpu",
    "memory",
    "read",
    "write",
    "io",
    "threads",
    "handles",
    "percent",
    "peak",
    "avg",
    "port",
    "remotePort",
])
const defaults: Record<string, number> = {
    name: 210,
    pid: 82,
    cpu: 82,
    read: 116,
    write: 116,
    io: 116,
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
const processColumns = fields.processes.slice(0, 7)
const previousColumns = processColumns.slice(0, 6).concat("threads", "handles", "user")
function load(tab: Tab): Pref {
    try {
        const p = JSON.parse(localStorage.getItem("tm:" + tab) ?? "null")
        if (
            tab === "processes" &&
            p?.cols?.join() === previousColumns.join() &&
            !Object.keys(p.width).length
        )
            return { cols: processColumns, width: {} }
        if (p?.cols?.length && p.width && p.cols.every((c: string) => fields[tab].includes(c)))
            return p
    } catch {
        /* reset */
    }
    return { cols: tab === "processes" ? processColumns : fields[tab], width: {} }
}
export const actions = ["", "结束进程", "启动", "停止", "重启", "启用", "禁用"]
export function TaskTable({
    tab,
    rows,
    onPick,
    search,
    act,
    jump,
    toolbar,
    selected,
    detail,
    totals,
}: {
    tab: Tab
    toolbar: HTMLDivElement | null
    selected?: string
    detail?: (item?: Item) => React.ReactNode
    totals?: Record<string, string>
    rows: Row[]
    onPick: (r: Row) => void
    search: string
    act?: (r: Row, n: number) => void
    jump: (r: Row) => void
}) {
    const processes = tab === "processes"
    const [offset, scroll] = useState(0),
        [view, mode] = useState(processes ? "groups" : "flat"),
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
    const { list, count } = useMemo(() => {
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
        const compare = (a: Row, b: Row) => {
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
        }
        result.sort(compare)
        return { list: arrange(result, view, fold, compare), count: result.length }
    }, [rows, filter, order, hide, view, fold, search, tab])
    const rowHeight = 37
    const start = Math.max(0, Math.floor(offset / rowHeight) - 6),
        end = start + Math.ceil(window.innerHeight / rowHeight) + 14
    const actionColumn = !processes && !!act && rows.some((r) => r.allowed?.length)
    const size = (k: string) => width[k] ?? defaults[k] ?? 107
    const fluid = cols.includes("name") && !width.name ? "name" : cols.at(-1)
    const template =
        cols.map((k) => (k === fluid ? `minmax(${size(k)}px,1fr)` : size(k) + "px")).join(" ") +
        (actionColumn ? " 175px" : "")
    const style = { gridTemplateColumns: template, height: rowHeight }
    const filters =
        tab === "connections"
            ? ["TCP", "UDP", "IPv4", "IPv6", "LISTEN", "ESTABLISHED"]
            : Array.from(new Set(rows.map((r) => r.labels?.status).filter(Boolean)))
    const current = selected ? list.find((item) => item.row.key === selected) : undefined
    const controls = (
        <>
            {(processes || tab === "connections") && (
                <div className="tm-views">
                    {(
                        [
                            ["groups", "应用分组", LayoutGrid],
                            ["tree", "进程树", ListTree],
                            ["flat", "平铺", List],
                        ] as const
                    ).map(
                        ([key, title, Icon]) =>
                            (key !== "tree" || processes) && (
                                <button
                                    key={key}
                                    title={title}
                                    aria-label={title}
                                    aria-pressed={view === key}
                                    onClick={() => mode(key)}
                                >
                                    <Icon size={19} />
                                </button>
                            ),
                    )}
                </div>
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
            <button
                title="选择列"
                aria-label="选择列"
                aria-expanded={show}
                onClick={() => settings(!show)}
            >
                <Columns3 size={19} />
            </button>
        </>
    )
    return (
        <div className="tm-split">
            <div className="tm-list">
                {toolbar && createPortal(controls, toolbar)}
                {show && (
                    <div className="tm-columns">
                        <button
                            onClick={() =>
                                save({ cols: processes ? processColumns : fields[tab], width: {} })
                            }
                        >
                            恢复默认列
                        </button>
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
                            minWidth: cols.reduce((s, k) => s + size(k), actionColumn ? 175 : 0),
                        }}
                    >
                        <div className="tm-line tm-head" style={{ gridTemplateColumns: template }}>
                            {cols.map((k, index) => (
                                <div
                                    key={k}
                                    data-number={numeric.has(k)}
                                    data-sort={order.k === k}
                                    title={k === "io" ? "读取与写入速率之和" : titles[k]}
                                    onClick={() =>
                                        sort({
                                            k,
                                            asc: order.k === k ? !order.asc : !numeric.has(k),
                                        })
                                    }
                                >
                                    <strong>
                                        {index === 0
                                            ? count + (processes ? " 个进程" : " 项")
                                            : totals?.[k]}
                                    </strong>
                                    {titles[k]}
                                    {order.k === k && (
                                        <ChevronDown
                                            size={14}
                                            style={{
                                                transform: order.asc ? "rotate(180deg)" : undefined,
                                            }}
                                        />
                                    )}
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
                                                () =>
                                                    window.removeEventListener("pointermove", move),
                                                { once: true },
                                            )
                                        }}
                                    />
                                </div>
                            ))}
                        </div>
                        <div style={{ height: list.length * rowHeight, position: "relative" }}>
                            {list.slice(start, end).map(({ row: r, level, group, members }, i) => (
                                <div
                                    className="tm-line tm-row"
                                    data-selected={selected === r.key}
                                    style={{ ...style, top: (start + i) * rowHeight }}
                                    key={r.key}
                                    onClick={() => {
                                        if (group) {
                                            const f = new Set(fold)
                                            if (f.has(group)) f.delete(group)
                                            else f.add(group)
                                            toggle(f)
                                        }
                                        if (!group || processes) onPick(r)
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
                                                        : ["read", "write", "io"].includes(k)
                                                          ? v / 1e7
                                                          : 0
                                        return (
                                            <div
                                                key={k}
                                                data-number={numeric.has(k)}
                                                data-muted={
                                                    k === "pid" || v === 0 || v === undefined
                                                }
                                                className={k === "name" ? "tm-name" : undefined}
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
                                                    (group ? (
                                                        <button
                                                            className="tm-fold"
                                                            aria-label={
                                                                fold.has(group) ? "折叠" : "展开"
                                                            }
                                                            aria-expanded={fold.has(group)}
                                                            onClick={(e) => {
                                                                e.stopPropagation()
                                                                const f = new Set(fold)
                                                                if (!f.delete(group)) f.add(group)
                                                                toggle(f)
                                                            }}
                                                        >
                                                            {fold.has(group) ? (
                                                                <ChevronDown size={15} />
                                                            ) : (
                                                                <ChevronRight size={15} />
                                                            )}
                                                        </button>
                                                    ) : (
                                                        processes && (
                                                            <span className="tm-indent">
                                                                {level ? "└" : ""}
                                                            </span>
                                                        )
                                                    ))}
                                                {k === "name" && processes && (
                                                    <AppWindow size={17} />
                                                )}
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
                                                {k === "name" ? (
                                                    <>
                                                        <span>{text}</span>
                                                        {members && <small>{members.length}</small>}
                                                    </>
                                                ) : (
                                                    text
                                                )}
                                            </div>
                                        )
                                    })}
                                    {actionColumn && (
                                        <div>
                                            {act &&
                                                r.allowed?.map((n) => (
                                                    <button
                                                        key={n}
                                                        role={
                                                            tab === "startup" ? "switch" : undefined
                                                        }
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
                                    )}
                                </div>
                            ))}
                        </div>
                    </div>
                    {!list.length && (
                        <p className="tm-empty">
                            {search || filter ? "没有匹配的结果" : "暂无数据"}
                        </p>
                    )}
                </div>
            </div>
            {detail?.(current)}
        </div>
    )
}
