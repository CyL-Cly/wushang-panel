import { v2 } from "@/api/v2"
import { Chart, Devices, SystemChart } from "@/components/task-charts"
import { TaskTable, actions, fields } from "@/components/task-table"
import { useTheme } from "@/components/theme-provider"
import { useMonitor } from "@/hooks/useMonitor"
import { type Row, type Tab, field, format, tabs, titles, values } from "@/lib/task"
import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { useParams } from "react-router-dom"
import { toast } from "sonner"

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
    const { t } = useTranslation(),
        { theme, setTheme } = useTheme()
    const [tab, change] = useState<Tab>("processes"),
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
    const { live, online, history, traces, refresh } = useMonitor(base, tab, seconds, system)
    const input = useRef<HTMLInputElement>(null)
    function go(k: Tab, q = "") {
        change(k)
        query(q)
        pick(undefined)
    }
    useEffect(() => {
        const listener = (e: KeyboardEvent) => {
            if (e.key === "Escape") pick(undefined)
            if (e.ctrlKey && e.key === "f") {
                e.preventDefault()
                input.current?.focus()
            }
            if (e.altKey && /^[1-6]$/.test(e.key)) {
                e.preventDefault()
                go((Object.keys(tabs) as Tab[])[+e.key - 1])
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
    const current = detail && rows.find((r) => r.key === detail.key)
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
    return (
        <main className="tm">
            <header className="tm-title">
                <a href="/dashboard">← 服务器</a>
                <b>{live?.name ?? "任务管理器"}</b>
                <span style={{ color: online ? "#48c68d" : "#e69350" }}>
                    ● {online ? (seconds ? "在线" : "已暂停") : "离线 · 正在重连"}
                </span>
                <small>
                    {host?.hostname} {"\u00b7"} {live?.hello.platform} {host?.platform_version}{" "}
                    {host?.arch}
                </small>
                {!chart && (
                    <input
                        ref={input}
                        type="search"
                        placeholder="搜索名称、PID、地址或路径　Ctrl+F"
                        value={search}
                        onChange={(e) => query(e.target.value)}
                    />
                )}
                <select
                    aria-label="主题"
                    value={theme}
                    onChange={(e) => setTheme(e.target.value as typeof theme)}
                >
                    <option value="dark">深色</option>
                    <option value="light">浅色</option>
                    <option value="system">跟随系统</option>
                </select>
                <button
                    onClick={() =>
                        document.fullscreenElement
                            ? document.exitFullscreen()
                            : document.documentElement.requestFullscreen()
                    }
                >
                    全屏
                </button>
            </header>
            <nav>
                {(Object.keys(tabs) as Tab[]).map((key, i) => (
                    <button
                        key={key}
                        title={`Alt+${i + 1}`}
                        data-on={tab === key}
                        onClick={() => go(key)}
                    >
                        {t("TaskManager." + key, { defaultValue: tabs[key] })}
                    </button>
                ))}
                <button
                    className="tm-right"
                    onClick={() =>
                        v2<NonNullable<typeof audit>>("audit")
                            .then((a) =>
                                setAudit(
                                    (a ?? []).filter((op) => `servers/${op.server_id}/` === base),
                                ),
                            )
                            .catch((e) => toast(String(e)))
                    }
                >
                    操作记录
                </button>
                <button onClick={refresh}>↻ 刷新</button>
            </nav>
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
                    <SystemChart base={base} paused={!seconds} />
                ) : (
                    <Chart seconds={range} end={end} lines={lines(compare)} />
                ))}
            {(tab === "performance" || tab === "processes") && (
                <Devices
                    base={base}
                    compact={tab === "processes"}
                    table={performance}
                    history={history}
                    selected={device}
                    select={(key) => {
                        select(key)
                        go("performance")
                    }}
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
                <aside>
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
            {detail && (
                <aside>
                    <header>
                        <h2>{field(detail, "name")}</h2>
                        <button onClick={() => pick(undefined)}>✕</button>
                    </header>
                    {!current ? (
                        <p>对象已退出或不在当前筛选范围。</p>
                    ) : (
                        <>
                            {tab === "processes" && (
                                <Chart
                                    seconds={300}
                                    lines={lines([live?.session + ":" + current.key])}
                                    end={end}
                                />
                            )}
                            {fields[tab].map((k) => (
                                <div className="tm-pair" key={k}>
                                    <small>{titles[k]}</small>
                                    {format(k, field(current, k))}
                                </div>
                            ))}
                            {tab === "processes" ? (
                                <>
                                    <button
                                        onClick={() =>
                                            go("connections", "pid:" + field(current, "pid"))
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
                                    <p>只读 · 操作受设备本地策略、对象保护或当前状态限制。</p>
                                ) : (
                                    current.allowed.map((n) => (
                                        <button key={n} onClick={() => act(current, n)}>
                                            {actions[n]}
                                        </button>
                                    ))
                                ))}
                        </>
                    )}
                </aside>
            )}
            <footer>
                {tab === "connections"
                    ? `监听 ${counts("status", "LISTEN")}　已连接 ${counts("status", "ESTABLISHED")}　UDP ${counts("protocol", "UDP")}　TCP ${counts("protocol", "TCP")}　IPv6 ${counts("family", "IPv6")}`
                    : `${state?.process_count ?? "—"} 个进程　 线程 ${performance?.rows.cpu?.metrics?.threads ?? "—"}　句柄 ${performance?.rows.cpu?.metrics?.handles ?? "—"}　运行 ${format("uptime", state?.uptime)}`}
                <span className="tm-right">
                    v{host?.version ?? "—"}　{live?.hello.management ? "受限管理" : "只读"}
                </span>
                <select value={seconds} onChange={(e) => interval(+e.target.value)}>
                    {[1, 2, 3, 5, 10, 0].map((n) => (
                        <option key={n} value={n}>
                            {n ? `每 ${n} 秒刷新` : "暂停"}
                        </option>
                    ))}
                </select>
                <button onClick={() => interval(seconds ? 0 : 1)}>{seconds ? "Ⅱ" : "▶"}</button>
            </footer>
        </main>
    )
}
