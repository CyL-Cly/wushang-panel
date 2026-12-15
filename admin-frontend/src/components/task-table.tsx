import {
    type Item,
    type Row,
    type Tab,
    arrange,
    field,
    format,
    palette,
    stateOk,
    titles,
} from "@/lib/task"
import {
    AppWindow,
    ChevronDown,
    ChevronRight,
    Columns3,
    Eye,
    EyeOff,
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
    startup: ["name", "source", "status", "mode", "user", "service"],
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
    history: [
        "name",
        "trend",
        "pid",
        "cpu",
        "avg",
        "peak",
        "memory",
        "read",
        "write",
        "io",
        "threads",
        "handles",
        "started",
    ],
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
const mono = new Set(["local", "remote", "port", "remotePort", "path", "service"])
const defaults: Record<string, number> = {
    name: 230,
    pid: 82,
    cpu: 82,
    read: 116,
    write: 116,
    io: 116,
    path: 420,
    service: 180,
    description: 420,
    source: 160,
    mode: 150,
    started: 200,
    first: 200,
    user: 165,
    local: 150,
    remote: 150,
    port: 92,
    remotePort: 100,
    protocol: 100,
    trend: 128,
}
const initial: Record<Tab, string[]> = {
    processes: ["name", "pid", "cpu", "memory", "read", "write", "io"],
    services: ["name", "pid", "status", "mode", "description"],
    startup: ["name", "source", "status", "mode", "user"],
    connections: ["name", "pid", "protocol", "local", "port", "remote", "remotePort", "status"],
    history: ["name", "trend", "cpu", "avg", "peak", "memory", "io"],
    performance: [],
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
    return { cols: initial[tab], width: {} }
}
export const actions = ["", "结束进程", "启动", "停止", "重启", "启用", "禁用"]
function Spark({ points }: { points: number[] }) {
    if (points.length < 2) return <span className="tm-spark" />
    const max = Math.max(1, ...points)
    const d = points
        .map(
            (v, i) =>
                `${i ? "L" : "M"}${((i / (points.length - 1)) * 100).toFixed(1)},${(22 - (v / max) * 20).toFixed(1)}`,
        )
        .join(" ")
    return (
        <svg className="tm-spark" viewBox="0 0 100 22" preserveAspectRatio="none" aria-hidden="true">
            <path d={`${d}L100,22L0,22Z`} fill={palette[0]} opacity={0.18} />
            <path
                d={d}
                fill="none"
                stroke={palette[0]}
                strokeWidth={1.2}
                vectorEffect="non-scaling-stroke"
            />
        </svg>
    )
}
const baseName = (p: unknown) => String(p ?? "").split(/[\\/]/).pop() || ""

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
    columns,
    spark,
    foot,
    marked,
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
    columns?: string[]
    spark?: (r: Row) => number[] | undefined
    foot?: [string, string]
    marked?: string[]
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
    const cols = columns ?? pref.cols
    const width = pref.width
    const wrapper = useRef<HTMLDivElement>(null)
    useEffect(() => {
        if (!columns) localStorage.setItem("tm:" + tab, JSON.stringify(pref))
    }, [pref, tab, columns])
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
    const actionColumn =
        !processes && tab !== "startup" && !!act && rows.some((r) => r.allowed?.length)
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
    function toggleGroup(group: string) {
        const next = new Set(fold)
        if (!next.delete(group)) next.add(group)
        toggle(next)
    }
    const controls = (
        <>
            {(processes || tab === "connections") && (
                <div className="tm-seg tm-seg-icons">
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
                                    <Icon size={17} />
                                </button>
                            ),
                    )}
                </div>
            )}
            {!!filters.length && (
                <select
                    aria-label="筛选"
                    value={filter}
                    onChange={(e) => choose(e.target.value)}
                >
                    <option value="">全部</option>
                    {filters.map((x) => (
                        <option key={x} value={x}>
                            {format("status", x)}
                        </option>
                    ))}
                </select>
            )}
            {tab === "connections" && (
                <button
                    className="tm-icon"
                    title="隐藏回环"
                    aria-label="隐藏回环"
                    aria-pressed={hide}
                    onClick={() => local(!hide)}
                >
                    {hide ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
            )}
            {!columns && (
                <button
                    className="tm-icon"
                    title="选择列"
                    aria-label="选择列"
                    aria-expanded={show}
                    onClick={() => settings(!show)}
                >
                    <Columns3 size={17} />
                </button>
            )}
        </>
    )
    return (
        <div className="tm-split">
            <div className="tm-list">
                {toolbar && createPortal(controls, toolbar)}
                {show && (
                    <div className="tm-columns">
                        <button
                            onClick={() => save({ cols: initial[tab], width: {} })}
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
                                            ? count +
                                              (processes || tab === "history"
                                                  ? " 个进程"
                                                  : tab === "services"
                                                    ? " 个服务"
                                                    : tab === "connections"
                                                      ? " 条连接"
                                                      : " 项")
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
                                    data-selected={selected === r.key || !!marked?.includes(r.key)}
                                    style={{ ...style, top: (start + i) * rowHeight }}
                                    key={r.key}
                                    onClick={() => {
                                        if (group && (!processes || !cols.includes("name")))
                                            toggleGroup(group)
                                        if (!group || processes) onPick(r)
                                    }}
                                    onDoubleClick={() => !group && jump(r)}
                                >
                                    {cols.map((k) => {
                                        const v = field(r, k),
                                            text = format(k, v),
                                            ratio =
                                                typeof v !== "number"
                                                    ? 0
                                                    : k === "cpu"
                                                      ? v / 100
                                                      : k === "memory"
                                                        ? v / 2e9
                                                        : ["read", "write", "io"].includes(k)
                                                          ? v / 2e7
                                                          : 0,
                                            heat =
                                                ratio > 0.35
                                                    ? Math.min(1, (ratio - 0.35) / 0.65) * 0.22
                                                    : 0
                                        const toggleAction =
                                            k === "status" && tab === "startup"
                                                ? r.allowed?.find((n) => n === 5 || n === 6)
                                                : undefined
                                        return (
                                            <div
                                                key={k}
                                                data-number={numeric.has(k)}
                                                data-muted={
                                                    k === "pid" || v === 0 || v === undefined
                                                }
                                                className={
                                                    k === "name"
                                                        ? "tm-name"
                                                        : mono.has(k)
                                                          ? "tm-mono"
                                                          : undefined
                                                }
                                                style={{
                                                    paddingLeft:
                                                        k === "name"
                                                            ? 10 + Math.min(8, level) * 15
                                                            : undefined,
                                                    background: heat
                                                        ? `rgba(var(--heat),${Math.min(0.38, heat)})`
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
                                                                toggleGroup(group)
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
                                                    <AppWindow size={16} />
                                                )}
                                                {k === "status" &&
                                                    (toggleAction !== undefined && act ? (
                                                        <button
                                                            className="tm-switch"
                                                            role="switch"
                                                            aria-label={actions[toggleAction]}
                                                            aria-checked={toggleAction === 6}
                                                            onClick={(e) => {
                                                                e.stopPropagation()
                                                                act(r, toggleAction)
                                                            }}
                                                        />
                                                    ) : (
                                                        <span
                                                            className="tm-dot"
                                                            data-ok={stateOk(v)}
                                                            style={{ marginRight: 7 }}
                                                        />
                                                    ))}
                                                {k === "protocol" && field(r, "family") === "IPv6" && (
                                                    <span className="tm-badge">v6</span>
                                                )}
                                                {k === "trend" ? (
                                                    <Spark points={spark?.(r) ?? []} />
                                                ) : k === "name" ? (
                                                    <>
                                                        <span>{text}</span>
                                                        {members && <small>{members.length}</small>}
                                                        {processes &&
                                                            (members
                                                                ? field(members[0], "path")
                                                                : field(r, "path")) !== undefined && (
                                                                <em>
                                                                    {baseName(
                                                                        members
                                                                            ? field(members[0], "path")
                                                                            : field(r, "path"),
                                                                    )}
                                                                </em>
                                                            )}
                                                    </>
                                                ) : members && k === "pid" ? (
                                                    ""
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
                {foot && (
                    <div className="tm-foot">
                        <span>{foot[0]}</span>
                        <span>{foot[1]}</span>
                    </div>
                )}
            </div>
            {detail?.(current)}
        </div>
    )
}
