import type { HistoryPoint } from "@/components/task-charts"
import { type Live, type Tab, type Trace, observe, sumRates, values } from "@/lib/task"
import { useEffect, useMemo, useRef, useState } from "react"

export function useMonitor(base: string, tab: Tab, interval: number, system: boolean) {
    const [live, set] = useState<Live>(),
        [online, status] = useState(false),
        [stale, expire] = useState(false),
        [hidden, setHidden] = useState(() => document.visibilityState === "hidden")
    const seconds = hidden && interval ? Math.max(5, interval) : interval
    useEffect(() => {
        const sync = () => setHidden(document.visibilityState === "hidden")
        document.addEventListener("visibilitychange", sync)
        sync()
        return () => document.removeEventListener("visibilitychange", sync)
    }, [])
    const traces = useRef(new Map<string, Trace>()),
        history = useRef<HistoryPoint[]>([]),
        send = useRef((_refresh: boolean) => {})
    const topics = useMemo(() => {
        if (tab === "processes" || (tab === "history" && !system))
            return ["processes", "performance"]
        return [tab === "history" ? "performance" : tab]
    }, [tab, system])
    const query = useRef({ topics, seconds })
    useEffect(() => {
        query.current = { topics, seconds }
        send.current(false)
    }, [topics, seconds])
    useEffect(() => {
        const sessionTraces = traces.current
        let closed = false,
            ws: WebSocket,
            attempt = 0,
            retry = 0,
            last = 0,
            session = "",
            pendingTopics: Set<string> | undefined,
            refreshTimeout = 0
        const clearPendingRefresh = () => {
            if (refreshTimeout) window.clearTimeout(refreshTimeout)
            refreshTimeout = 0
            pendingTopics = undefined
        }
        const cancel = () => {
            if (ws.readyState === 1) ws.send(JSON.stringify({ topics: [], seconds: 10 }))
        }
        const finishRefresh = (timedOut = false) => {
            clearPendingRefresh()
            if (timedOut) expire(true)
            cancel()
        }
        function subscribe(refresh = false) {
            if (ws.readyState !== 1) return
            const q = query.current
            if (q.seconds && pendingTopics) clearPendingRefresh()
            if (!q.seconds && !refresh) {
                clearPendingRefresh()
                cancel()
                return
            }
            if (refresh && !q.seconds) {
                pendingTopics = new Set(q.topics)
                if (refreshTimeout) window.clearTimeout(refreshTimeout)
                refreshTimeout = window.setTimeout(() => finishRefresh(true), 15000)
            }
            ws.send(JSON.stringify({ ...q, refresh, seconds: q.seconds || 1 }))
        }
        send.current = subscribe
        function connect() {
            if (closed) return
            ws = new WebSocket(
                `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/v2/${base}task-manager`,
            )
            ws.onopen = () => {
                last = Date.now()
                subscribe()
            }
            ws.onclose = () => {
                clearPendingRefresh()
                if (closed) return
                status(false)
                void fetch("/api/v1/profile", { cache: "no-store" })
                    .then((r) => r.json())
                    .then((r) => {
                        if (!closed && !r.success) {
                            closed = true
                            sessionTraces.clear()
                            history.current = []
                            set(undefined)
                            window.location.replace("/dashboard/login")
                        }
                    })
                    .catch(() => {})
                retry = window.setTimeout(connect, Math.min(15000, 1000 * 2 ** attempt++))
            }
            ws.onmessage = (e) => {
                if (closed) return
                const frame: Live = JSON.parse(e.data)
                last = Date.now()
                attempt = 0
                status(true)
                expire(false)
                if (session !== frame.session) {
                    history.current = []
                    session = frame.session
                }
                const perf = frame.tables.performance
                if (perf && history.current.at(-1)?.ts !== perf.at) {
                    const devices: HistoryPoint["devices"] = {}
                    for (const row of values(perf)) {
                        if (!row.metrics) continue
                        devices[row.key] = row.metrics
                        if (row.key.startsWith("disk:")) {
                            const m = (devices["summary:disk"] ??= {})
                            if (row.metrics.busy !== undefined)
                                m.busy = Math.max(m.busy ?? 0, row.metrics.busy)
                            for (const k of ["read", "write"])
                                if (row.metrics[k] !== undefined)
                                    m[k] = (m[k] ?? 0) + row.metrics[k]
                        }
                    }
                    if (frame.state)
                        devices["summary:net"] = {
                            rx: frame.state.net_in_speed,
                            tx: frame.state.net_out_speed,
                        }
                    const disk = devices["summary:disk"],
                        net = devices["summary:net"]
                    const io = sumRates(disk?.read, disk?.write)
                    const traffic = sumRates(net?.rx, net?.tx)
                    if (io !== undefined) disk.io = io
                    if (traffic !== undefined) net.io = traffic
                    history.current.push({ ts: perf.at, devices })
                    if (history.current.length > 3600) history.current.shift()
                }
                if (frame.tables.processes)
                    observe(sessionTraces, frame.tables.processes, frame.session)
                set((prev) => ({
                    ...frame,
                    tables: {
                        ...(prev?.session === frame.session ? prev.tables : {}),
                        ...frame.tables,
                    },
                }))
                if (pendingTopics) {
                    for (const topic of Object.keys(frame.tables)) pendingTopics.delete(topic)
                    if (pendingTopics.size === 0) finishRefresh()
                }
            }
        }
        connect()
        const timer = setInterval(() => {
            if (!pendingTopics) subscribe()
            if (query.current.seconds && Date.now() - last > 24000) expire(true)
        }, 15000)
        return () => {
            closed = true
            clearPendingRefresh()
            clearInterval(timer)
            clearTimeout(retry)
            ws.close()
            sessionTraces.clear()
            history.current = []
        }
    }, [base])
    return {
        live,
        hidden,
        seconds,
        online: online && !stale,
        refresh: () => send.current(true),
        traces: traces.current,
        history: history.current,
    }
}
