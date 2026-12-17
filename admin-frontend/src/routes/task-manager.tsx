import { v2 } from "@/api/v2"
import { CheckAgentUpdate } from "@/components/check-agent-update"
import { InstallQwenWork, installMessages } from "@/components/install-qwenwork"
import { Chart, Devices, ResourceStrip, SystemChart } from "@/components/task-charts"
import { TaskTable, actions, fields } from "@/components/task-table"
import { useTheme } from "@/components/theme-provider"
import { useMonitor } from "@/hooks/useMonitor"
import {
    type Item,
    type Page,
    type Row,
    type Tab,
    field,
    format,
    pages,
    palette,
    tabs,
    titles,
    values,
} from "@/lib/task"
import {
    AppWindow,
    ArrowUpRight,
    BatteryCharging,
    Code,
    Copy,
    Cpu,
    Database,
    Download,
    GitBranch,
    HardDrive,
    History,
    Keyboard,
    Languages,
    Lock,
    Maximize,
    MemoryStick,
    Monitor,
    Network,
    Pause,
    Play,
    Power,
    RefreshCw,
    Search,
    Server,
    ShieldCheck,
    Thermometer,
    X,
} from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { useParams } from "react-router-dom"
import { toast } from "sonner"

import { getServers } from "@/api/server"
import i18n from "@/lib/i18n"
import "./task-manager.css"

const result: Record<string, string> = {
    ok: "已确认成功",
    denied: "权限不足",
    protected: "受保护对象",
    changed: "对象状态变化",
    unsupported: "不支持此操作",
    missing: "对象不存在",
    failed: "系统拒绝操作",
}
const placeholders: Record<string, string> = {
    processes: "搜索名称、PID、路径或服务",
    services: "搜索服务名称、描述或 PID",
    startup: "搜索名称、来源或用户",
    connections: "端口、地址或进程，例如 8080",
    history: "搜索进程名称或 PID",
    components: "搜索设备名称",
}
const languages: [string, string][] = [
    ["zh-CN", "简体中文"],
    ["zh-TW", "繁體中文"],
    ["en-US", "English"],
    ["ja-JP", "日本語"],
    ["ru-RU", "Русский"],
    ["de-DE", "Deutsch"],
    ["es-ES", "Español"],
    ["fr-FR", "Français"],
    ["it-IT", "Italiano"],
    ["id-ID", "Bahasa Indonesia"],
    ["uk-UA", "Українська"],
    ["ro-RO", "Română"],
    ["gl-ES", "Galego"],
    ["ta-IN", "தமிழ்"],
]
const kinds = ["cpu", "memory", "disk", "volume", "net", "gpu", "battery", "sensor"] as const
const kindLabel: Record<string, string> = {
    cpu: "处理器",
    memory: "内存",
    disk: "磁盘",
    volume: "存储卷",
    net: "网络",
    gpu: "显卡",
    battery: "电池",
    sensor: "传感器",
}
const kindIcon: Record<string, typeof Cpu> = {
    cpu: Cpu,
    memory: MemoryStick,
    disk: HardDrive,
    volume: HardDrive,
    net: Network,
    gpu: Monitor,
    battery: BatteryCharging,
    sensor: Thermometer,
}
const settingsGroups = [
    ["appearance", "语言与外观", Languages],
    ["startup", "启动与后台", Power],
    ["shortcuts", "快捷键", Keyboard],
    ["permission", "权限", Lock],
    ["data", "数据与历史", Database],
    ["update", "更新", Download],
] as const
type Group = (typeof settingsGroups)[number][0]
const baseName = (p: unknown) => String(p ?? "").split(/[\\/]/).pop() || ""
export default function TaskManager() {
    const { id } = useParams()
    return <Manager key={id} base={`servers/${id}/`} />
}
function Manager({ base }: { base: string }) {
    const { id: current } = useParams()
    const [servers, setServers] = useState<Awaited<ReturnType<typeof getServers>>>([])
    useEffect(() => {
        getServers()
            .then(setServers)
            .catch(() => setServers([]))
    }, [])
    const { t } = useTranslation(),
        { theme, setTheme } = useTheme()
    const [page, change] = useState<Page>("processes"),
        [toolbar, setToolbar] = useState<HTMLDivElement | null>(null),
        [seconds, interval] = useState(1),
        [search, query] = useState(""),
        [device, select] = useState("cpu"),
        [detail, pick] = useState<Row>(),
        [system, mode] = useState(true),
        [compare, track] = useState<string[]>([]),
        [range, duration] = useState(600),
        [busy, lock] = useState(false),
        [metric, setMetric] = useState("cpu"),
        [versus, versusSet] = useState(""),
        [latestMode, latest] = useState<"now" | "range">("now"),
        [latestSearch, latestQuery] = useState(""),
        [group, setGroup] = useState<Group>("appearance"),
        [kind, pickKind] = useState<string>("cpu"),
        [audit, setAudit] = useState<
            {
                id: string
                action: string
                target: string
                status: string
                created_at: string
                server_id: number
            }[]
        >()
    const tab: Tab = page in tabs ? (page as Tab) : "performance"
    const resumeRate = useRef(1)
    function setRate(value: number) {
        if (value) resumeRate.current = value
        interval(value)
    }
    const {
        live,
        online,
        history,
        traces,
        refresh,
        hidden,
        seconds: effectiveRate,
    } = useMonitor(base, tab, seconds, system)
    const input = useRef<HTMLInputElement>(null)
    function go(k: Page, q = "") {
        change(k)
        query(q)
        pick(undefined)
    }
    useEffect(() => {
        const listener = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                pick(undefined)
                setAudit(undefined)
            }
            if (e.ctrlKey && e.key === "f" && input.current) {
                e.preventDefault()
                input.current?.focus()
            }
            if (e.altKey && /^[1-9]$/.test(e.key)) {
                e.preventDefault()
                go((Object.keys(pages) as Page[])[+e.key - 1])
            }
        }
        window.addEventListener("keydown", listener)
        return () => window.removeEventListener("keydown", listener)
    }, [])
    const end = live?.at ?? Date.now(),
        table = live?.tables[tab],
        performance = live?.tables.performance,
        state = live?.state,
        host = live?.host
    let rows = values(table)
    if (tab === "processes" && host?.mem_total)
        rows = rows.map((r) =>
            r.metrics?.memory === undefined
                ? r
                : {
                      ...r,
                      metrics: { ...r.metrics, percent: (r.metrics.memory / host.mem_total) * 100 },
                  },
        )
    const watch = (span: number) => {
        const out: Row[] = []
        for (const [key, tr] of traces) {
            const data = tr.samples.filter((p) => p.ts > end - span * 1000 && p.cpu !== undefined)
            if (!data.length) continue
            const cpu = data.map((p) => p.cpu!)
            out.push({
                ...tr.row,
                key,
                allowed: [],
                metrics: {
                    ...tr.row.metrics,
                    cpu: cpu.at(-1) ?? 0,
                    avg: cpu.reduce((a, b) => a + b) / cpu.length,
                    peak: Math.max(...cpu),
                },
            })
        }
        return out
    }
    const watched = tab === "history" && !system ? watch(range) : []
    const latestRows = tab === "history" && system ? watch(latestMode === "now" ? 60 : range) : []
    const lines = (keys: string[]) =>
        keys.flatMap((key) => {
            const tr = traces.get(key)
            return tr
                ? [
                      {
                          name: `${field(tr.row, "name")} #${field(tr.row, "pid")}`,
                          k: "cpu",
                          points: tr.samples.flatMap((p) =>
                              p.cpu === undefined ? [] : [{ ts: p.ts, value: p.cpu }],
                          ),
                      },
                  ]
                : []
        })
    const chart = tab === "performance" || tab === "history"
    const counts = (key: string, v: string) => rows.filter((r) => field(r, key) === v).length
    const canSearch =
        !(tab === "performance" || (tab === "history" && system)) || page === "components"
    const viewDevice = (key: string) => {
        select(key)
        go("performance")
    }
    const cpu = performance?.rows.cpu?.metrics,
        memory = performance?.rows.memory?.metrics
    const disk = history.at(-1)?.devices["summary:disk"]
    const memPercent =
        memory?.total && memory.memory !== undefined
            ? Math.round((memory.memory / memory.total) * 100) + "%"
            : "—"
    const totals = {
        cpu: cpu?.cpu === undefined ? "—" : Math.round(cpu.cpu) + "%",
        memory: memPercent,
        read: format("read", disk?.read),
        write: format("write", disk?.write),
        io: format("io", disk?.io),
    }
    const intervalPicker = (
        <select aria-label="刷新间隔" value={seconds} onChange={(e) => setRate(+e.target.value)}>
            {[1, 2, 3, 5, 10, 0].map((n) => (
                <option key={n} value={n}>
                    {n ? `每 ${n} 秒刷新` : "暂停"}
                </option>
            ))}
        </select>
    )
    const status = seconds === 0 ? "已暂停" : online ? "在线" : "离线 · 正在重连"
    const access = live?.hello.management ? "受限管理" : "只读"
    const writable = !!(online && live?.hello.management && seconds && !busy)
    async function act(row: Row, action: number) {
        if (!live || !writable || !row.allowed?.includes(action)) return
        const pid = field(row, "pid"),
            start = field(row, "started")
        if (
            !confirm(
                `${live.name} · ${actions[action]} ${field(row, "name")}？${pid ? "\nPID " + pid : ""}${start ? "\n启动于 " + format("started", start) : ""}`,
            )
        )
            return
        lock(true)
        const id = crypto.randomUUID()
        try {
            const path =
                action === 1
                    ? "processes/terminate"
                    : action < 5
                      ? "services/action"
                      : "startup/toggle"
            let op = await v2<{ status: string }>(base + path, {
                id,
                session: live.session,
                key: row.key,
                action,
            })
            for (let i = 0; i < 32 && op.status === "pending"; i++) {
                await new Promise((r) => setTimeout(r, 500))
                op = await v2(base + "operations/" + id)
            }
            toast(result[op.status] ?? "结果未确认，请检查实际状态。不会自动重试。")
        } catch (e) {
            toast(String(e) + " · 请核对实际状态")
        } finally {
            refresh()
            lock(false)
        }
    }
    const jump = (row: Row) => {
        if (field(row, "pid") && ["connections", "services"].includes(tab))
            go("processes", "pid:" + field(row, "pid"))
    }
    function showAudit() {
        v2<NonNullable<typeof audit>>("audit")
            .then((a) => setAudit((a ?? []).filter((op) => `servers/${op.server_id}/` === base)))
            .catch((e) => toast(String(e)))
    }
    const sparkOf = (r: Row) =>
        traces
            .get(r.key)
            ?.samples.slice(-40)
            .map((p) => p.cpu ?? 0)
    function showDetail(item?: Item) {
        if (!detail) return null
        const current = item?.row,
            members = item?.members
        const name = String(field(current ?? detail, "name") ?? "—")
        const details =
            tab === "processes"
                ? [
                      "threads",
                      "handles",
                      "percent",
                      "read",
                      "write",
                      "io",
                      "pid",
                      "ppid",
                      "user",
                      "status",
                      "started",
                      "path",
                  ]
                : fields[tab].filter((k) => !["name", "trend"].includes(k)).slice(0)
        const sub = current
            ? tab === "processes"
                ? [
                      members
                          ? `${members.length} 个进程`
                          : [
                                field(current, "path") && baseName(field(current, "path")),
                                "PID " + field(current, "pid"),
                            ]
                              .filter(Boolean)
                              .join(" · "),
                      members ? "" : String(field(current, "user") ?? ""),
                      members ? "" : String(field(current, "path") ?? ""),
                  ]
                : [
                      [format("status", field(current, "status")), field(current, "source")]
                          .filter((v) => v && v !== "—")
                          .join(" · "),
                      String(field(current, "description") ?? field(current, "user") ?? ""),
                  ]
            : []
        const killable = tab === "processes" && !members && !!current?.allowed?.includes(1)
        return (
            <aside className="tm-detail" aria-label="详细信息">
                <header>
                    <span className="tm-avatar">
                        <AppWindow size={22} />
                    </span>
                    <div className="tm-detail-title">
                        <h2>{name}</h2>
                        {sub.filter(Boolean).map((line, i) => (
                            <small key={i}>{line}</small>
                        ))}
                    </div>
                    <button
                        className="tm-icon"
                        title="复制名称"
                        aria-label="复制名称"
                        onClick={() => void navigator.clipboard.writeText(name)}
                    >
                        <Copy size={16} />
                    </button>
                    <button
                        className="tm-icon"
                        title="关闭详情"
                        aria-label="关闭详情"
                        onClick={() => pick(undefined)}
                    >
                        <X size={17} />
                    </button>
                </header>
                {!current ? (
                    <p>对象已退出或不在当前视图中。</p>
                ) : (
                    <>
                        {tab === "processes" && (
                            <>
                                <div className="tm-samples">
                                    {(["cpu", "memory"] as const).map((k, index) => {
                                        const samples = new Map<number, number>()
                                        for (const row of members ?? [current]) {
                                            const tr = traces.get(live?.session + ":" + row.key)
                                            if (!tr) continue
                                            for (const p of tr.samples.slice(-62)) {
                                                const n = p[k]
                                                if (n !== undefined && p.ts >= end - 60000)
                                                    samples.set(p.ts, (samples.get(p.ts) ?? 0) + n)
                                            }
                                        }
                                        const points = Array.from(samples, ([ts, value]) => ({
                                            ts,
                                            value,
                                        })).sort((a, b) => a.ts - b.ts)
                                        return (
                                            <div key={k}>
                                                <small>{titles[k]}</small>
                                                <strong>{format(k, field(current, k))}</strong>
                                                <Chart
                                                    small
                                                    end={end}
                                                    seconds={60}
                                                    lines={[
                                                        { k, points, color: palette[index] },
                                                    ]}
                                                />
                                            </div>
                                        )
                                    })}
                                </div>
                                <h3>资源</h3>
                            </>
                        )}
                        {details.map(
                            (k) =>
                                field(current, k) !== undefined && (
                                    <div className="tm-pair" key={k}>
                                        <small>{titles[k] ?? k}</small>
                                        <span className={k === "path" ? "tm-mono" : undefined}>
                                            {format(k, field(current, k))}
                                        </span>
                                    </div>
                                ),
                        )}
                        <div className="tm-actions sticky">
                            {members ? (
                                <small>展开应用分组后可查看单个进程。</small>
                            ) : (
                                <>
                                    {tab === "processes" ? (
                                        <>
                                            <button
                                                onClick={() =>
                                                    go(
                                                        "connections",
                                                        "pid:" + field(current, "pid"),
                                                    )
                                                }
                                            >
                                                查看连接
                                            </button>
                                            <button
                                                onClick={() =>
                                                    go("services", "pid:" + field(current, "pid"))
                                                }
                                            >
                                                关联服务
                                            </button>
                                        </>
                                    ) : (
                                        !!field(current, "pid") && (
                                            <button onClick={() => jump(current)}>查看进程</button>
                                        )
                                    )}
                                    {tab !== "connections" &&
                                        (!current.allowed?.length || !writable ? (
                                            <small>
                                                只读 · 操作受设备本地策略、对象保护或当前状态限制。
                                            </small>
                                        ) : (
                                            current.allowed
                                                .filter((n) => n !== 1)
                                                .map((n) => (
                                                    <button key={n} onClick={() => act(current, n)}>
                                                        {actions[n]}
                                                    </button>
                                                ))
                                        ))}
                                    {killable && (
                                        <button
                                            className="tm-danger"
                                            disabled={!writable}
                                            onClick={() => act(current, 1)}
                                        >
                                            结束进程
                                        </button>
                                    )}
                                </>
                            )}
                        </div>
                    </>
                )}
            </aside>
        )
    }
    // 历史页指标 chips：只列出服务端历史接口支持的指标。
    const latestDevices = history.at(-1)?.devices
    const chips: [string, string, string, number | undefined][] = [
        ["cpu", "CPU", "cpu", latestDevices?.cpu?.cpu],
        ["memory", "内存", "memory", latestDevices?.memory?.memory],
        ["disk", "磁盘", "io", latestDevices?.["summary:disk"]?.io],
        ["net_in_speed", "网络", "io", latestDevices?.["summary:net"]?.io],
        ["gpu", "GPU", "gpu", latestDevices?.gpu?.gpu],
        ["temperature", "温度", "temperature", latestDevices?.cpu?.temperature],
    ]
    const chipColor: Record<string, string> = {
        cpu: palette[0],
        memory: palette[1],
        disk: palette[2],
        net_in_speed: palette[3],
        gpu: palette[4],
        temperature: palette[6],
    }
    const groups = kinds
        .map((k) => ({ kind: k, rows: values(performance).filter((r) => r.key.split(":")[0] === k) }))
        .filter((g) => g.rows.length)
    const activeKind = groups.find((g) => g.kind === kind) ?? groups[0]
    const foot: Record<string, [string, string]> = {
        services: [
            `正在运行 ${counts("status", "running")} / 共 ${rows.length} 个服务`,
            "管理多数服务需要特权服务或管理员权限。",
        ],
        startup: [
            `已启用 ${counts("status", "enabled")} / 共 ${rows.length} 项`,
            "禁用后可重新启用。更改“所有用户”的启动项需要管理员权限。",
        ],
        connections: [
            `监听 ${counts("status", "LISTEN")} · 已连接 ${counts("status", "ESTABLISHED")} · UDP ${counts("protocol", "UDP")} · TCP ${counts("protocol", "TCP")}`,
            "双击连接可转到对应进程。",
        ],
    }
    const card = (
        icon: typeof Cpu,
        title: string,
        desc: string,
        control?: React.ReactNode,
        key?: string,
    ) => {
        const Icon = icon
        return (
            <div className="tm-card" key={key ?? title}>
                <div className="tm-card-row">
                    <Icon size={22} />
                    <div className="tm-card-text">
                        <b>{title}</b>
                        <small>{desc}</small>
                    </div>
                    {control && <div className="tm-card-ctl">{control}</div>}
                </div>
            </div>
        )
    }
    const settingsBody: Record<Group, React.ReactNode> = {
        appearance: (
            <>
                {card(
                    Languages,
                    "界面语言",
                    "用于全部界面文字；缺少的字符改用系统字体显示。",
                    <select
                        aria-label="界面语言"
                        value={i18n.language}
                        onChange={(e) => void i18n.changeLanguage(e.target.value)}
                    >
                        {languages.map(([code, name]) => (
                            <option key={code} value={code}>
                                {name}
                            </option>
                        ))}
                    </select>,
                )}
                {card(
                    Monitor,
                    "主题",
                    "跟随系统，或固定为浅色 / 深色。",
                    <div className="tm-seg">
                        {(
                            [
                                ["system", "跟随系统"],
                                ["light", "浅色"],
                                ["dark", "深色"],
                            ] as const
                        ).map(([value, label]) => (
                            <button
                                key={value}
                                aria-pressed={theme === value}
                                onClick={() => setTheme(value)}
                            >
                                {label}
                            </button>
                        ))}
                    </div>,
                )}
                {card(Code, "界面字体", "用于全部界面文字。", <span>Segoe UI Variable Text</span>)}
                {card(
                    Code,
                    "等宽字体",
                    "用于路径、命令行、网络地址与端口。",
                    <span>Cascadia Mono / Consolas</span>,
                )}
            </>
        ),
        startup: (
            <>
                {card(
                    RefreshCw,
                    "刷新间隔",
                    "前台采样周期；暂停后仍可手动刷新。",
                    intervalPicker,
                )}
                {card(
                    Power,
                    "后台刷新",
                    "页面隐藏时自动降低采样频率以节省设备开销。",
                    <span>
                        {seconds ? "每 " + Math.max(seconds, 5) + " 秒刷新" : "已暂停"}
                    </span>,
                )}
                {card(
                    Server,
                    "进程列表",
                    "在进程页右上角选择要显示的列，列宽可拖拽调整。",
                    <button onClick={() => go("processes")}>前往进程页</button>,
                )}
            </>
        ),
        shortcuts: (
            <>
                {card(Keyboard, "切换栏目", "Alt+1–9 在进程、性能、服务等栏目之间切换。")}
                {card(Search, "搜索", "Ctrl+F 聚焦搜索框；支持 pid:1234 精确筛选。")}
                {card(X, "关闭面板", "Esc 关闭详情面板或操作记录。")}
                {card(Monitor, "跳转", "双击连接或服务行可转到对应进程。")}
            </>
        ),
        permission: (
            <>
                {card(
                    ShieldCheck,
                    "管理权限",
                    "由设备端 Agent 上报；只读时无法执行结束进程、服务控制等操作。",
                    <span>{access}</span>,
                )}
                {card(
                    Lock,
                    "受保护对象",
                    "系统关键进程与受保护服务始终只读，即使拥有管理权限。",
                )}
            </>
        ),
        data: (
            <>
                {card(
                    Database,
                    "系统指标历史",
                    "CPU、内存、磁盘、网络等系统指标历史由服务端保存，可在历史页回看。",
                )}
                {card(
                    History,
                    "进程观察",
                    "进程级采样仅在当前会话内记录，关闭页面后不再保留。",
                )}
                {card(
                    History,
                    "操作记录",
                    "查看本页执行过的结束进程、服务控制与启动项更改。",
                    <button onClick={showAudit}>查看记录</button>,
                )}
            </>
        ),
        update: (
            <>
                {card(Download, "Agent 版本", "设备端 Agent 的当前版本。", <span>{host?.version ?? "—"}</span>)}
                {card(
                    RefreshCw,
                    "检查 Agent 更新",
                    "立即查询签名发布版。已启用自动更新的服务发现新版后会升级并重连。",
                    <CheckAgentUpdate id={Number(current)} name={live?.name ?? `#${current}`} />,
                )}
                {card(Server, "服务器", "当前任务管理器连接的设备。", <span>{live?.name ?? "—"}</span>)}
                {live?.hello.platform === "windows" &&
                    card(
                        Download,
                        "千问办公",
                        "由本机 Agent 下载并验证官方安装包。需要开启远程控制。",
                        <InstallQwenWork key={current} id={Number(current)} name={live.name} />,
                    )}
                {card(
                    Monitor,
                    "平台",
                    [live?.hello.platform, host?.platform_version, host?.arch]
                        .filter(Boolean)
                        .join(" ") || "—",
                )}
            </>
        ),
    }
    return (
        <main className="tm">
            <header className="tm-title">
                <div className="tm-brand">
                    <a className="tm-logo" href="/" aria-label="返回服务器" title="返回服务器">
                        <Server size={18} />
                    </a>
                    {servers.length ? (
                        <select
                            aria-label="切换服务器"
                            value={current}
                            onChange={(e) =>
                                window.location.assign(
                                    "/dashboard/server/" + e.target.value + "/task-manager",
                                )
                            }
                        >
                            {servers.map((node) => (
                                <option key={node.id} value={node.id}>
                                    {node.name}
                                </option>
                            ))}
                        </select>
                    ) : (
                        <b title={live?.name}>{live?.name || "任务管理器"}</b>
                    )}
                    <a
                        className="tm-icon"
                        href={"/server/" + current}
                        title="服务器详情"
                        aria-label="服务器详情"
                    >
                        <Search size={16} />
                    </a>
                    <small data-online={online}>{status}</small>
                </div>
                {canSearch && (
                    <label className="tm-search">
                        <Search size={17} />
                        <input
                            ref={input}
                            type="search"
                            aria-label="搜索"
                            placeholder={placeholders[page] ?? placeholders.processes}
                            value={search}
                            onChange={(e) => query(e.target.value)}
                        />
                        <kbd>Ctrl+F</kbd>
                    </label>
                )}
                <div className="tm-window">
                    <button
                        className="tm-icon"
                        aria-label="切换主题"
                        title="切换主题"
                        onClick={() =>
                            setTheme(theme === "dark" ? "light" : theme === "light" ? "system" : "dark")
                        }
                    >
                        <Monitor size={17} />
                    </button>
                    <button
                        className="tm-icon"
                        aria-label="全屏"
                        title="全屏"
                        onClick={() =>
                            document.fullscreenElement
                                ? document.exitFullscreen()
                                : document.documentElement.requestFullscreen()
                        }
                    >
                        <Maximize size={16} />
                    </button>
                </div>
            </header>
            <nav>
                <div className="tm-tabs">
                    {(Object.keys(pages) as Page[]).map((key, i) => (
                        <button
                            key={key}
                            title={`Alt+${i + 1}`}
                            data-on={page === key}
                            onClick={() => go(key)}
                        >
                            {t("TaskManager." + key, { defaultValue: pages[key] })}
                        </button>
                    ))}
                </div>
                <div className="tm-tools">
                    <div ref={setToolbar} />
                    <button className="tm-icon" onClick={refresh} title="刷新" aria-label="刷新">
                        <RefreshCw size={17} />
                    </button>
                    <button
                        className="tm-icon"
                        onClick={showAudit}
                        title="操作记录"
                        aria-label="操作记录"
                    >
                        <History size={17} />
                    </button>
                </div>
            </nav>
            {page === "components" && (
                <section className="tm-pane">
                    <div className="tm-pane-nav">
                        {groups.map(({ kind: k, rows: list }) => {
                            const Icon = kindIcon[k] ?? Cpu
                            return (
                                <button
                                    key={k}
                                    data-on={activeKind?.kind === k}
                                    onClick={() => pickKind(k)}
                                >
                                    <Icon size={17} />
                                    {kindLabel[k] ?? k}
                                    <small style={{ marginLeft: "auto" }}>{list.length}</small>
                                </button>
                            )
                        })}
                    </div>
                    <div className="tm-pane-body">
                        <h2>{activeKind ? (kindLabel[activeKind.kind] ?? activeKind.kind) : "设备组件"}</h2>
                        <div className="tm-inventory">
                            {(activeKind?.rows ?? [])
                                .filter((r) =>
                                    [r.key, r.labels?.name, titles[r.key.split(":")[0]]]
                                        .join(" ")
                                        .toLowerCase()
                                        .includes(search.trim().toLowerCase()),
                                )
                                .map((r) => (
                                    <button key={r.key} onClick={() => viewDevice(r.key)}>
                                        <small>{titles[r.key.split(":")[0]] ?? r.key.split(":")[0]}</small>
                                        <strong>{r.labels?.name || r.key}</strong>
                                        <span>
                                            {[
                                                "cores",
                                                "total",
                                                "speed",
                                                "temperature",
                                                "battery",
                                                "gpu",
                                                "cpu",
                                                "memory",
                                                "read",
                                                "write",
                                                "rx",
                                                "tx",
                                            ]
                                                .filter((k) => field(r, k) !== undefined)
                                                .slice(0, 3)
                                                .map((k) => titles[k] + " " + format(k, field(r, k)))
                                                .join(" · ")}
                                        </span>
                                    </button>
                                ))}
                        </div>
                    </div>
                </section>
            )}
            {page === "settings" && (
                <section className="tm-pane">
                    <div className="tm-pane-nav">
                        {settingsGroups.map(([key, label, Icon]) => (
                            <button
                                key={key}
                                data-on={group === key}
                                onClick={() => setGroup(key)}
                            >
                                <Icon size={17} />
                                {label}
                            </button>
                        ))}
                    </div>
                    <div className="tm-pane-body">
                        <h2>{settingsGroups.find(([key]) => key === group)?.[1]}</h2>
                        <div className="tm-cards">{settingsBody[group]}</div>
                    </div>
                </section>
            )}
            {page === "about" && (
                <section className="tm-info">
                    <h2>关于任务管理器</h2>
                    <a
                        className="tm-card tm-repo"
                        href="https://github.com/CyL-Cly/wushang-panel"
                        target="_blank"
                        rel="noreferrer"
                    >
                        <div className="tm-card-row">
                            <GitBranch size={18} />
                            <div className="tm-card-text">
                                <b>GitHub 仓库</b>
                                <small>CyL-Cly/wushang-panel</small>
                            </div>
                            <span className="tm-repo-go">
                                github.com/CyL-Cly/wushang-panel
                                <ArrowUpRight size={14} />
                            </span>
                        </div>
                    </a>
                    <div className="tm-cards">
                        {[
                            ["服务器", live?.name],
                            ["主机名", host?.hostname],
                            [
                                "平台",
                                [live?.hello.platform, host?.platform_version, host?.arch]
                                    .filter(Boolean)
                                    .join(" "),
                            ],
                            ["Agent 版本", host?.version],
                            ["管理权限", access],
                            ["运行时间", format("uptime", state?.uptime)],
                            ["快捷键", "Alt+1–9 切换栏目　Ctrl+F 搜索　Esc 关闭详情"],
                        ].map(([k, v]) => (
                            <div className="tm-card" key={k}>
                                <div className="tm-card-row">
                                    <div className="tm-card-text">
                                        <b>{k}</b>
                                        <small>{v || "—"}</small>
                                    </div>
                                </div>
                            </div>
                        ))}
                    </div>
                    <button style={{ marginTop: 14 }} onClick={showAudit}>
                        操作记录
                    </button>
                </section>
            )}
            {tab === "history" && (
                <header className="tm-history">
                    <div className="tm-seg tm-modes">
                        <button data-on={system} onClick={() => mode(true)}>
                            系统历史
                        </button>
                        <button data-on={!system} onClick={() => mode(false)}>
                            进程观察
                        </button>
                    </div>
                    <div className="tm-chips">
                        {system &&
                            chips.map(([key, label, fmt, value]) => (
                                <button
                                    className="tm-chip"
                                    key={key}
                                    aria-pressed={metric === key}
                                    onClick={() => setMetric(key)}
                                >
                                    <i style={{ background: chipColor[key] }} />
                                    {label}
                                    <b>{format(fmt, value)}</b>
                                </button>
                            ))}
                    </div>
                    {!system && (
                        <select
                            aria-label="时间范围"
                            value={range}
                            onChange={(e) => duration(+e.target.value)}
                        >
                            {[60, 300, 600, 1800].map((n) => (
                                <option value={n} key={n}>
                                    {n / 60} 分钟
                                </option>
                            ))}
                        </select>
                    )}
                </header>
            )}
            {tab === "history" &&
                (system ? (
                    <>
                        <SystemChart
                            hidden={hidden && !!seconds}
                            base={base}
                            paused={!seconds}
                            metric={metric}
                            compare={versus}
                            onCompare={versusSet}
                        />
                        <section className="tm-latest">
                            <header className="tm-latest-head">
                                <h3>最新的进程</h3>
                                <div className="tm-seg">
                                    <button
                                        aria-pressed={latestMode === "now"}
                                        onClick={() => latest("now")}
                                    >
                                        此刻
                                    </button>
                                    <button
                                        aria-pressed={latestMode === "range"}
                                        onClick={() => latest("range")}
                                    >
                                        区间
                                    </button>
                                </div>
                                <label className="tm-search">
                                    <Search size={15} />
                                    <input
                                        type="search"
                                        aria-label="搜索进程"
                                        placeholder="搜索进程"
                                        value={latestSearch}
                                        onChange={(e) => latestQuery(e.target.value)}
                                    />
                                </label>
                            </header>
                            <TaskTable
                                tab="history"
                                rows={latestRows}
                                toolbar={null}
                                search={latestSearch}
                                spark={sparkOf}
                                columns={
                                    latestMode === "now"
                                        ? ["name", "trend", "cpu", "memory", "io", "threads"]
                                        : ["name", "trend", "avg", "peak", "memory", "io"]
                                }
                                onPick={(r) => {
                                    const pid = field(r, "pid")
                                    if (pid) go("processes", "pid:" + pid)
                                }}
                                jump={() => {}}
                            />
                        </section>
                    </>
                ) : (
                    <>
                        <Chart seconds={range} end={end} lines={lines(compare)} />
                        {!compare.length && (
                            <p className="tm-note">
                                点击下方进程行可加入 CPU 对比（最多 6 个），再次点击移除。
                            </p>
                        )}
                        <TaskTable
                            key="watch"
                            tab={tab}
                            rows={watched}
                            toolbar={toolbar}
                            selected={detail?.key}
                            marked={compare}
                            detail={showDetail}
                            search={search}
                            spark={sparkOf}
                            jump={jump}
                            onPick={(r) =>
                                track(
                                    compare.includes(r.key)
                                        ? compare.filter((k) => k !== r.key)
                                        : [...compare.slice(-5), r.key],
                                )
                            }
                        />
                    </>
                ))}
            {page === "processes" && (
                <ResourceStrip
                    table={performance}
                    history={history}
                    end={end}
                    select={viewDevice}
                />
            )}
            {page === "performance" && (
                <Devices
                    base={base}
                    table={performance}
                    history={history}
                    selected={device}
                    select={viewDevice}
                    end={end}
                />
            )}
            {!chart &&
                (table?.unavailable ? (
                    <p>当前平台或权限不支持此数据源</p>
                ) : (
                    <TaskTable
                        key={tab}
                        tab={tab}
                        rows={rows}
                        toolbar={toolbar}
                        selected={detail?.key}
                        detail={showDetail}
                        totals={tab === "processes" ? totals : undefined}
                        search={search}
                        jump={jump}
                        foot={foot[tab]}
                        onPick={(r) => pick(r)}
                        act={writable ? act : undefined}
                    />
                ))}
            {audit && (
                <aside className="tm-audit">
                    <header>
                        <h2>操作记录</h2>
                        <button className="tm-icon" aria-label="关闭" onClick={() => setAudit(undefined)}>
                            <X size={17} />
                        </button>
                    </header>
                    {audit.length === 0 && <p>暂无记录</p>}
                    {audit.map((op) => (
                        <div className="tm-pair" key={op.id}>
                            <small>{new Date(op.created_at).toLocaleString()}</small>
                            {op.action === "INSTALL_QWENWORK"
                                ? `安装 · ${op.target} · ${installMessages[op.status] ?? op.status}`
                                : `${op.action} · ${op.target} · ${result[op.status] ?? op.status}`}
                        </div>
                    ))}
                </aside>
            )}
            <footer>
                <span className="tm-version">v{host?.version ?? "—"}</span>
                <span className="tm-status">
                    {tab === "connections"
                        ? `监听 ${counts("status", "LISTEN")}　已连接 ${counts("status", "ESTABLISHED")}　UDP ${counts("protocol", "UDP")}　TCP ${counts("protocol", "TCP")}`
                        : [
                              state?.process_count !== undefined && state.process_count + " 个进程",
                              cpu?.threads !== undefined && "线程 " + cpu.threads.toLocaleString(),
                              cpu?.handles !== undefined && "句柄 " + cpu.handles.toLocaleString(),
                              memory?.cached !== undefined &&
                                  "缓存 " + format("cached", memory.cached),
                              state?.uptime !== undefined &&
                                  "已运行 " + format("uptime", state.uptime),
                          ]
                              .filter(Boolean)
                              .join("　")}
                </span>
                <div className="tm-rate">
                    {hidden && effectiveRate !== seconds ? (
                        <span>后台每 {effectiveRate} 秒刷新</span>
                    ) : (
                        intervalPicker
                    )}
                    <button
                        aria-label={seconds ? "暂停刷新" : "继续刷新"}
                        title={seconds ? "暂停刷新" : "继续刷新"}
                        onClick={() => setRate(seconds ? 0 : resumeRate.current)}
                    >
                        {seconds ? <Pause size={14} /> : <Play size={14} />}
                    </button>
                </div>
                <span className="tm-access">
                    <ShieldCheck size={14} />
                    {access}
                </span>
            </footer>
        </main>
    )
}
