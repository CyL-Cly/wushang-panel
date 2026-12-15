export const tabs = {
    processes: "进程",
    performance: "性能",
    services: "服务",
    startup: "启动",
    connections: "连接",
    history: "历史",
}
export type Tab = keyof typeof tabs
export const pages = { ...tabs, components: "组件", settings: "设置", about: "关于" }
export type Page = keyof typeof pages
export type Row = {
    key: string
    labels?: Record<string, string>
    metrics?: Record<string, number>
    allowed?: number[]
}
export type Table = {
    at: number
    revision: number
    rows: Record<string, Row>
    unavailable?: string
}
export type Live = {
    at: number
    session: string
    name: string
    hello: { platform: string; management?: boolean }
    host: {
        hostname?: string
        platform_version?: string
        version: string
        arch: string
        mem_total: number
    }
    state: Record<string, number>
    tables: Partial<Record<Tab, Table>>
}
export type Point = { ts: number; value: number }
export type ChartScale = { min: number; max: number }
export type ChartSeries = { k: string; points: Point[] }
function chartBaseline(k: string) {
    return ["cpu", "battery", "gpu", "busy"].includes(k) || k.startsWith("core ") ? 100 : 1
}
export function chartScales(lines: ChartSeries[], sharedScale = false) {
    const grouped = new Map<string, Point[]>()
    for (const { k, points } of lines) {
        const existing = grouped.get(k)
        if (existing) existing.push(...points)
        else grouped.set(k, [...points])
    }
    const scales = new Map<string, ChartScale>()
    for (const [k, points] of grouped) {
        const min = points.reduce((m, p) => Math.min(m, p.value), 0)
        const dataMax = points.reduce((m, p) => Math.max(m, p.value), Number.NEGATIVE_INFINITY)
        const max =
            dataMax === Number.NEGATIVE_INFINITY
                ? chartBaseline(k)
                : dataMax < 0
                  ? 0
                  : Math.max(chartBaseline(k), dataMax)
        scales.set(k, { min, max })
    }
    if (sharedScale && scales.size) {
        let min = 0,
            max = 0
        for (const scale of scales.values()) {
            min = Math.min(min, scale.min)
            max = Math.max(max, scale.max)
        }
        for (const key of scales.keys()) scales.set(key, { min, max })
    }
    return scales
}
export function chartY(value: number, { min, max }: ChartScale) {
    // A zero baseline preserves the existing non-negative rendering while also
    // keeping negative samples inside the same 4..198 plotting range.
    return 198 - ((value - min) / (max - min)) * 194
}
export const titles: Record<string, string> = {
    name: "名称",
    pid: "PID",
    ppid: "父 PID",
    status: "状态",
    cpu: "CPU",
    memory: "内存",
    read: "磁盘读取",
    write: "磁盘写入",
    io: "I/O",
    threads: "线程",
    handles: "句柄 / FD",
    path: "路径",
    started: "启动时间",
    user: "用户",
    service: "服务名",
    description: "描述",
    mode: "启动类型",
    source: "来源",
    trend: "趋势 · CPU",
    local: "本地地址",
    remote: "远程地址",
    port: "本地端口",
    remotePort: "远程端口",
    protocol: "协议",
    family: "地址类型",
    total: "总容量",
    available: "可用",
    cached: "缓存",
    commit: "已提交",
    used: "已用",
    busy: "活动时间",
    iops: "IOPS",
    rx: "接收",
    tx: "发送",
    in: "累计接收",
    out: "累计发送",
    speed: "链路速率",
    errors: "错误",
    kind: "类型",
    packets: "数据包",
    dropped: "丢弃",
    filesystem: "文件系统",
    mem_info_vram_total: "显存容量",
    mem_info_vram_used: "已用显存",
    cores: "逻辑核心",
    physical: "物理核心",
    sockets: "插槽",
    mhz: "当前频率",
    max_mhz: "最大频率",
    base_mhz: "基准频率",
    virtualization: "固件虚拟化",
    model: "型号",
    role: "用途",
    health: "电池健康度",
    power: "功率",
    L1: "L1 缓存",
    L2: "L2 缓存",
    L3: "L3 缓存",
    battery: "电池",
    gpu: "GPU",
    temperature: "温度",
    disk: "磁盘",
    net: "网络",
    volume: "存储卷",
    sensor: "传感器",
    net_in_speed: "下载",
    net_out_speed: "上传",
    net_in_transfer: "累计下载",
    net_out_transfer: "累计上传",
    load1: "负载",
    tcp_conn: "TCP",
    udp_conn: "UDP",
    process_count: "进程数",
    uptime: "运行时间",
    first: "首次观察",
    peak: "CPU 峰值",
    avg: "CPU 均值",
    percent: "内存占比",
    mtu: "MTU",
    kernel: "内核",
    swap: "交换空间",
}
export const palette = ["#46cff4", "#9b8cff", "#f4b446", "#4fd18b", "#ff7aa8", "#b1d349", "#ed8357"]
export const values = (t?: Table) => Object.values(t?.rows ?? {})
export function sumRates(a?: number, b?: number) {
    return a === undefined || b === undefined ? undefined : a + b
}
export function field(r: Row, k: string) {
    if (k === "io") return sumRates(r.metrics?.read, r.metrics?.write)
    return r.metrics?.[k] ?? r.labels?.[k]
}
// 状态点：运行中 / 监听 / 已启用 / 已建立 视为“正常”，其余为灰点。
export function stateOk(v: unknown) {
    return ["running", "LISTEN", "enabled", "ESTABLISHED", "up", "registered"].includes(String(v))
}
const words: Record<string, string> = {
    enabled: "已启用",
    disabled: "已禁用",
    running: "运行中",
    stopped: "已停止",
    paused: "已暂停",
    failed: "异常",
    registered: "已注册",
    pending: "切换中",
    auto: "自动",
    delayed: "自动（延迟启动）",
    manual: "手动",
    boot: "开机时",
    logon: "登录时",
    LISTEN: "监听",
    ESTABLISHED: "已建立",
    up: "已连接",
    down: "已断开",
    AC: "接通电源",
    DC: "电池供电",
    SCM: "服务管理器",
    Run: "注册表",
    Startup: "启动文件夹",
    "Task Scheduler": "计划任务",
}
export function format(k: string, v?: number | string): string {
    if (v === undefined || v === "") return "—"
    if (typeof v === "string") return words[v] ?? v
    if (["first", "started"].includes(k)) return new Date(v * 1000).toLocaleString()
    if (k === "uptime")
        return `${Math.floor(v / 3600)}h ${Math.floor(v / 60) % 60}m ${Math.floor(v % 60)}s`
    if (
        ["cpu", "kernel", "percent", "avg", "peak", "busy", "battery", "gpu"].includes(k) ||
        k.startsWith("core ")
    )
        return v.toFixed(1) + "%"
    if (k === "temperature") return v.toFixed(1) + " °C"
    if (k === "health") return v.toFixed(1) + "%"
    if (k === "power") return v.toFixed(1) + " W"
    if (k.endsWith("mhz")) return (v / 1000).toFixed(2) + " GHz"
    if (k === "speed") return (v / 1e6).toFixed(0) + " Mbps"
    const speed = ["io", "rx", "tx", "read", "write", "net_in_speed", "net_out_speed"].includes(k)
    if (
        speed ||
        [
            "total",
            "used",
            "available",
            "memory",
            "cached",
            "L1",
            "L2",
            "L3",
            "commit",
            "disk",
            "in",
            "out",
            "net_in_transfer",
            "net_out_transfer",
            "swap",
            "mem_info_vram_total",
            "mem_info_vram_used",
        ].includes(k)
    ) {
        const i = Math.max(0, Math.min(5, Math.floor(Math.log2(Math.max(v, 1)) / 10)))
        return (
            (v / 1024 ** i).toFixed(i ? 1 : 0) +
            " " +
            ["B", "KB", "MB", "GB", "TB", "PB"][i] +
            (speed ? "/s" : "")
        )
    }
    return String(+v.toFixed(2))
}
export type Item = { row: Row; level: number; group?: string; members?: Row[] }
export function arrange(
    rows: Row[],
    view: string,
    fold: Set<string>,
    compare?: (a: Row, b: Row) => number,
): Item[] {
    if (view === "flat") return rows.map((row) => ({ row, level: 0 }))
    const byParent = new Map<string, Row[]>(),
        seen = new Set<string>(),
        out: Item[] = []
    for (const r of rows) {
        const key = String(field(r, view === "groups" ? "name" : "ppid"))
        if (!byParent.has(key)) byParent.set(key, [])
        byParent.get(key)!.push(r)
    }
    if (view === "groups") {
        for (const [name, list] of byParent) {
            if (list.length === 1) {
                out.push({ row: list[0], level: 0 })
                continue
            }
            const metrics: Record<string, number> = {}
            for (const r of list)
                for (const k of [
                    "cpu",
                    "memory",
                    "threads",
                    "read",
                    "write",
                    "handles",
                    "percent",
                ]) {
                    const value = r.metrics?.[k]
                    if (value !== undefined) metrics[k] = (metrics[k] ?? 0) + value
                }
            out.push({
                row: {
                    key: "group:" + name,
                    labels: { name },
                    metrics,
                },
                level: 0,
                group: name,
                members: list,
            })
        }
        if (compare) out.sort((a, b) => compare(a.row, b.row))
        return out.flatMap((item) =>
            item.group && fold.has(item.group)
                ? [item, ...item.members!.map((row) => ({ row, level: 1 }))]
                : [item],
        )
    }
    const pids = new Set(rows.map((r) => field(r, "pid")))
    function visit(root: Row) {
        const stack = [{ row: root, level: 0 }]
        while (stack.length) {
            const item = stack.pop()!,
                r = item.row
            if (seen.has(r.key)) continue
            seen.add(r.key)
            out.push(item)
            const children = byParent.get(String(field(r, "pid"))) ?? []
            for (let j = children.length - 1; j >= 0; j--)
                stack.push({ row: children[j], level: item.level + 1 })
        }
    }
    for (const r of rows) if (!pids.has(field(r, "ppid"))) visit(r)
    for (const r of rows) if (!seen.has(r.key)) visit(r)
    return out
}
// In-memory only. Each point belongs to a particular device session and process birth.
export type Sample = { ts: number; cpu?: number; memory?: number; read?: number; write?: number }
export type Trace = { row: Row; samples: Sample[] }
export function observe(history: Map<string, Trace>, table: Table, session: string) {
    const ts = table.at
    for (const row of values(table)) {
        const key = session + ":" + row.key
        if (!history.has(key)) history.set(key, { row, samples: [] })
        const tr = history.get(key)!
        tr.row = row
        if (tr.samples.at(-1)?.ts === ts) continue
        const { cpu, memory, read, write } = row.metrics ?? {}
        tr.samples.push({ ts, cpu, memory, read, write })
    }
    for (const [key, tr] of history) {
        const a = tr.samples
        while (a.length && a[0].ts < ts - 1800000) a.shift()
        if (!a.length) {
            history.delete(key)
            continue
        }
        // Decimate older samples by timestamp, independently of the selected refresh rate.
        let keep = 0
        while (keep < a.length && a[keep].ts < ts - 600000) {
            if (keep && a[keep].ts - a[keep - 1].ts < 10000) a.splice(keep, 1)
            else keep++
        }
        if (a.length > 740) a.shift()
    }
    while (history.size > 1500) history.delete(history.keys().next().value!)
}
