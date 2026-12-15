import { v2 } from "@/api/v2"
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
    Copy,
    History,
    Maximize,
    Pause,
    Play,
    RefreshCw,
    Search,
    Server,
    ShieldCheck,
    X,
} from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { useParams } from "react-router-dom"
import { toast } from "sonner"

import { getServers } from "@/api/server"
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
export default function TaskManager() {
    const { id } = useParams()
    return <Manager key={id} base={`servers/${id}/`} />
}
function Manager({ base }: { base: string }) {
    const { id: current } = useParams()
    const [servers, setServers] = useState<Awaited<ReturnType<typeof getServers>>>([])
    useEffect(() => { getServers().then(setServers).catch(() => setServers([])) }, [])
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
    if (tab === "history" && !system) {
        rows = []
        for (const [key, tr] of traces) {
            const data = tr.samples
                .filter((p) => p.ts > end - range * 1000 && p.cpu !== undefined)
                .map((p) => p.cpu!)
            if (!data.length) continue
            rows.push({
                ...tr.row,
                key,
                allowed: [],
                metrics: {
                    ...tr.row.metrics,
                    avg: data.reduce((a, b) => a + b) / data.length,
                    peak: Math.max(...data),
                },
            })
        }
    }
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
    const chart = tab === "performance" || (tab === "history" && system)
    const counts = (key: string, v: string) => rows.filter((r) => field(r, key) === v).length
    const canSearch = !chart || page === "components"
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
    const themePicker = (
        <select
            aria-label="主题"
            value={theme}
            onChange={(e) => setTheme(e.target.value as typeof theme)}
        >
            <option value="dark">深色</option>
            <option value="light">浅色</option>
            <option value="system">跟随系统</option>
        </select>
    )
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
    function showAudit() {
        v2<NonNullable<typeof audit>>("audit")
            .then((a) => setAudit((a ?? []).filter((op) => `servers/${op.server_id}/` === base)))
            .catch((e) => toast(String(e)))
    }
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
                : fields[tab].slice(1)
        return (
            <aside className="tm-detail" aria-label="详细信息">
                <header>
                    <AppWindow className="tm-avatar" size={38} />
                    <h2>{name}</h2>
                    <button
                        title="复制名称"
                        aria-label="复制名称"
                        onClick={() => void navigator.clipboard.writeText(name)}
                    >
                        <Copy size={17} />
                    </button>
                    <button title="关闭详情" aria-label="关闭详情" onClick={() => pick(undefined)}>
                        <X size={18} />
                    </button>
                </header>
                {!current ? (
                    <p>对象已退出或不在当前视图中。</p>
                ) : (
                    <>
                        {tab === "processes" && (
                            <>
                                <small>
                                    {members
                                        ? members.length + " 个进程"
                                        : ["PID " + field(current, "pid"), current.labels?.user]
                                              .filter(Boolean)
                                              .join(" · ")}
                                </small>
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
                                                    lines={[{ k, points, color: palette[index] }]}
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
                                        <small>{titles[k]}</small>
                                        <span>{format(k, field(current, k))}</span>
                                    </div>
                                ),
                        )}
                        <div className="tm-actions">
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
                                            <p>
                                                只读 · 操作受设备本地策略、对象保护或当前状态限制。
                                            </p>
                                        ) : (
                                            current.allowed.map((n) => (
                                                <button key={n} onClick={() => act(current, n)}>
                                                    {actions[n]}
                                                </button>
                                            ))
                                        ))}
                                </>
                            )}
                        </div>
                    </>
                )}
            </aside>
        )
    }
    return (
        <main className="tm">
            <header className="tm-title">
                <div className="tm-brand">
                    <a href="/" aria-label="返回服务器" title="返回服务器">
                        <Server size={19} />
                    </a>
                    {servers.length ? <select aria-label="切换服务器" value={current} onChange={e => window.location.assign("/dashboard/server/" + e.target.value + "/task-manager")}>
                        {servers.map(node => <option key={node.id} value={node.id}>{node.name}</option>)}
                    </select> : <b title={live?.name}>{live?.name || "任务管理器"}</b>}
                    <a href={"/server/" + current} title="服务器详情" aria-label="服务器详情"><Search size={16}/></a>
                    <small data-online={online}>{status}</small>
                </div>
                {canSearch && (
                    <label className="tm-search">
                        <Search size={19} />
                        <input
                            ref={input}
                            type="search"
                            aria-label="搜索"
                            placeholder="搜索名称、PID、路径或服务"
                            value={search}
                            onChange={(e) => query(e.target.value)}
                        />
                        <kbd>Ctrl+F</kbd>
                    </label>
                )}
                <div className="tm-window">
                    {themePicker}
                    <button
                        aria-label="全屏"
                        title="全屏"
                        onClick={() =>
                            document.fullscreenElement
                                ? document.exitFullscreen()
                                : document.documentElement.requestFullscreen()
                        }
                    >
                        <Maximize size={17} />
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
                    <button onClick={refresh} title="刷新" aria-label="刷新">
                        <RefreshCw size={18} />
                    </button>
                    <button onClick={showAudit} title="操作记录" aria-label="操作记录">
                        <History size={19} />
                    </button>
                </div>
            </nav>
            {page === "components" && (
                <section className="tm-info">
                    <h2>设备组件</h2>
                    <div className="tm-inventory">
                        {values(performance)
                            .filter((r) =>
                                [r.key, r.labels?.name, titles[r.key.split(":")[0]]]
                                    .join(" ")
                                    .toLowerCase()
                                    .includes(search.trim().toLowerCase()),
                            )
                            .map((r) => (
                                <button key={r.key} onClick={() => viewDevice(r.key)}>
                                    <small>
                                        {titles[r.key.split(":")[0]] ?? r.key.split(":")[0]}
                                    </small>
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
                </section>
            )}
            {page === "settings" && (
                <section className="tm-info">
                    <h2>任务管理器设置</h2>
                    <div className="tm-pair">主题{themePicker}</div>
                    <div className="tm-pair">刷新间隔{intervalPicker}</div>
                    <div className="tm-pair">
                        后台刷新
                        <small>
                            {seconds ? "每 " + Math.max(seconds, 5) + " 秒刷新" : "已暂停"}
                        </small>
                    </div>
                    <div className="tm-pair">
                        进程列表
                        <button onClick={() => go("processes")}>返回进程页选择显示列</button>
                    </div>
                </section>
            )}
            {page === "about" && (
                <section className="tm-info">
                    <h2>关于任务管理器</h2>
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
                        <div className="tm-pair" key={k}>
                            <small>{k}</small>
                            {v || "—"}
                        </div>
                    ))}
                    <button onClick={showAudit}>操作记录</button>
                </section>
            )}
            {tab === "history" && (
                <header>
                    <button data-on={system} onClick={() => mode(true)}>
                        系统历史
                    </button>
                    <button data-on={!system} onClick={() => mode(false)}>
                        进程观察
                    </button>
                    {!system && (
                        <>
                            <select value={range} onChange={(e) => duration(+e.target.value)}>
                                {[60, 300, 600, 1800].map((n) => (
                                    <option value={n} key={n}>
                                        {n / 60} 分钟
                                    </option>
                                ))}
                            </select>
                            选中进程对比 CPU · 仅在查看时记录
                        </>
                    )}
                </header>
            )}
            {tab === "history" &&
                (system ? (
                    <SystemChart hidden={hidden && !!seconds} base={base} paused={!seconds} />
                ) : (
                    <Chart seconds={range} end={end} lines={lines(compare)} />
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
                        onPick={(r) => {
                            if (tab === "history") {
                                track(
                                    compare.includes(r.key)
                                        ? compare.filter((k) => k !== r.key)
                                        : [...compare.slice(-5), r.key],
                                )
                                return
                            }
                            pick(r)
                        }}
                        act={writable ? act : undefined}
                    />
                ))}
            {audit && (
                <aside className="tm-audit">
                    <header>
                        <h2>操作记录</h2>
                        <button onClick={() => setAudit(undefined)}>✕</button>
                    </header>
                    {audit.length === 0 && <p>暂无记录</p>}
                    {audit.map((op) => (
                        <div className="tm-pair" key={op.id}>
                            <small>{new Date(op.created_at).toLocaleString()}</small>
                            {op.action} · {op.target} · {result[op.status] ?? op.status}
                        </div>
                    ))}
                </aside>
            )}
            <footer>
                <span className="tm-version">v{host?.version ?? "—"}</span>
                <span className="tm-status">
                    {tab === "connections"
                        ? `监听 ${counts("status", "LISTEN")}　已连接 ${counts("status", "ESTABLISHED")}　UDP ${counts("protocol", "UDP")}　TCP ${counts("protocol", "TCP")}　IPv6 ${counts("family", "IPv6")}`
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
                        {seconds ? <Pause size={15} /> : <Play size={15} />}
                    </button>
                </div>
                <span className="tm-access">
                    <ShieldCheck size={15} />
                    {access}
                </span>
            </footer>
        </main>
    )
}
