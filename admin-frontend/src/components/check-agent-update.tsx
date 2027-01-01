import { v2 } from "@/api/v2"
import { Button } from "@/components/ui/button"
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog"
import { compareVersions } from "@/lib/server-status"
import { cn } from "@/lib/utils"
import { useEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"

const statusMessages: Record<string, string> = {
    upgrade_required: "Agent 安全更新未完成，已禁止正常业务。请等待自动重试或手动安装最新签名版本。",
    upgrade_in_progress: "Agent 已进入限时升级通道，正在检查签名更新。升级并重连后恢复正常业务。",
    current: `没有更高版本，当前发布版为 {latest}。`,
    requested: `发现 {latest}，已请求本机更新。请在重连后核对版本。`,
    manual: `发现 {latest}，设备未使用配套更新服务，请手动升级。`,
    disabled: "设备已关闭自动更新，未发起检查。",
    offline: "设备离线，未发起检查。",
    unsupported: "此 Agent 不支持主动检查，请等待定时升级或手动安装 2.1.3 及以上版本。",
    busy: "设备正在检查或刚刚检查过，请一分钟后重试。",
    failed: "检查或启动更新失败，请查看设备日志。",
    unknown: "未收到检查结果，请稍后核对版本。",
}

export function updateStatusMessage(status: string, latest?: string) {
    const message = statusMessages[status] ?? statusMessages.unknown
    return message.replace("{latest}", latest ?? "")
}

type ServerRef = { id: number; name: string; host?: { version?: string } | null }

export type UpdateCheckResult = {
    id: number
    name: string
    status: string
    latest?: string
}

type UpdateEventFrame = {
    type: "update-check" | "update-check-done"
    id: string
    server_id?: number
    name?: string
    status?: string
    latest?: string
    done: number
    total: number
}

// 后端每台设备最长等待 20 秒，这里多留余量作为推送通道异常时的兜底。
const BATCH_TIMEOUT = 30000

// 卡片状态：等待下发更新 / 已下发更新 / 已成功更新 / 未检测到新版本，其余为异常分支。
const cardLabels: Record<string, string> = {
    upgrade_required: "必须安全更新",
    upgrade_in_progress: "正在安全升级",
    pending: "等待下发更新",
    requested: "已下发更新",
    updated: "已成功更新",
    current: "未检测到新版本",
    manual: "需手动升级",
    disabled: "已关闭自动更新",
    offline: "设备离线",
    unsupported: "不支持主动检查",
    busy: "设备忙碌",
    failed: "检查失败",
    unknown: "未收到结果",
}

const cardTones: Record<string, string> = {
    upgrade_required: "destructive",
    upgrade_in_progress: "orange",
    pending: "outline",
    requested: "orange",
    updated: "green",
    current: "secondary",
    manual: "orange",
    disabled: "secondary",
    offline: "secondary",
    unsupported: "secondary",
    busy: "secondary",
    failed: "destructive",
    unknown: "secondary",
}

export function isNewerVersion(current?: string, baseline?: string) {
    return compareVersions(current, baseline) === 1
}

type ReportResult = (result: UpdateCheckResult, baseline?: string) => void

type UpdateCard = {
    id: number
    name: string
    state: string
    detail: string
    baseline?: string
    current?: string
}

function summarize(results: UpdateCheckResult[]) {
    const groups = new Map<string, UpdateCheckResult[]>()
    for (const result of results) {
        groups.set(result.status, [...(groups.get(result.status) ?? []), result])
    }
    const names = (items: UpdateCheckResult[]) =>
        items.length <= 3
            ? items.map((item) => item.name).join("、")
            : `${items
                  .slice(0, 3)
                  .map((item) => item.name)
                  .join("、")} 等 ${items.length} 台`
    const parts: string[] = []
    const requested = groups.get("requested") ?? []
    if (requested.length) parts.push(`已下发更新（${requested.length}）：${names(requested)}`)
    const manual = groups.get("manual") ?? []
    if (manual.length) parts.push(`发现新版需手动升级（${manual.length}）：${names(manual)}`)
    const counts = [
        ["upgrade_required", "必须安全更新"],
        ["upgrade_in_progress", "正在安全升级"],
        ["current", "未检测到新版本"],
        ["disabled", "已关闭自动更新"],
        ["offline", "离线"],
        ["unsupported", "不支持主动检查"],
        ["busy", "忙碌"],
        ["failed", "检查失败"],
        ["unknown", "未收到结果"],
    ] as const
    for (const [status, label] of counts) {
        const items = groups.get(status) ?? []
        if (items.length) parts.push(`${label} ${items.length}`)
    }
    return parts.join("；")
}

export function CheckAllAgentUpdates({
    servers,
    mutate,
    onResult,
}: {
    servers: ServerRef[]
    mutate?: () => Promise<unknown> | void
    onResult?: ReportResult
}) {
    const [progress, setProgress] = useState<{ done: number; total: number }>()
    const [targets, setTargets] = useState<ServerRef[]>([])
    const [results, setResults] = useState<UpdateCheckResult[]>([])
    const [baselines, setBaselines] = useState<Record<number, string | undefined>>({})
    const [open, setOpen] = useState(false)
    const wsRef = useRef<WebSocket | null>(null)
    const timerRef = useRef<number | undefined>(undefined)
    const resultsRef = useRef<UpdateCheckResult[]>([])
    const targetsRef = useRef<ServerRef[]>([])
    const finishedRef = useRef(true)

    const cleanup = () => {
        if (timerRef.current !== undefined) {
            window.clearTimeout(timerRef.current)
            timerRef.current = undefined
        }
        const ws = wsRef.current
        wsRef.current = null
        if (ws) {
            ws.onopen = null
            ws.onmessage = null
            ws.onclose = null
            ws.onerror = null
            ws.close()
        }
    }

    useEffect(() => {
        return () => {
            finishedRef.current = true
            cleanup()
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    // 批次结束（收到 done 帧或兜底超时）：补齐未返回的服务器并弹出汇总。
    const finishBatch = () => {
        if (finishedRef.current) return
        finishedRef.current = true
        cleanup()
        for (const target of targetsRef.current) {
            if (!resultsRef.current.some((r) => r.id === target.id)) {
                resultsRef.current = [...resultsRef.current, { ...target, status: "unknown" }]
            }
        }
        setResults(resultsRef.current)
        setProgress(undefined)
        const summary = summarize(resultsRef.current)
        const failed = resultsRef.current.filter(
            (r) => r.status === "offline" || r.status === "failed",
        )
        const title = `全部检查更新完成（共 ${resultsRef.current.length} 台）`
        if (failed.length && failed.length === resultsRef.current.length)
            toast.error(title, { description: summary })
        else toast(title, { description: summary })
        void mutate?.()
    }

    const failStart = (error: unknown) => {
        if (finishedRef.current) return
        finishedRef.current = true
        cleanup()
        setProgress(undefined)
        setOpen(false)
        toast.error("全部检查更新失败", {
            description: error instanceof Error ? error.message : String(error),
        })
    }

    function checkAll() {
        if (progress) return
        if (!servers.length) {
            toast("没有可检查的服务器")
            return
        }
        if (
            !confirm(
                `检查全部 ${servers.length} 台服务器的 Agent 更新？发现新版时，已启用自动更新的服务会升级并短暂重连。`,
            )
        )
            return
        const nextTargets = servers.map(({ id, name }) => ({ id, name }))
        targetsRef.current = nextTargets
        resultsRef.current = []
        // 记录发起检查时的版本，用于之后判断是否已成功升级。
        const initialVersions = Object.fromEntries(servers.map((s) => [s.id, s.host?.version]))
        setBaselines(initialVersions)
        setTargets(nextTargets)
        setResults([])
        setProgress({ done: 0, total: nextTargets.length })
        setOpen(true)
        finishedRef.current = false
        const batch = crypto.randomUUID()
        const socket = new WebSocket(
            `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/v2/ws/update-checks`,
        )
        wsRef.current = socket

        socket.onopen = async () => {
            try {
                const res = await v2<{ id: string; total: number }>("servers/check-update", {
                    id: batch,
                })
                if (finishedRef.current) return
                setProgress((prev) => ({ done: prev?.done ?? 0, total: res.total }))
                if (res.total === 0) {
                    finishBatch()
                    return
                }
                timerRef.current = window.setTimeout(() => finishBatch(), BATCH_TIMEOUT)
            } catch (error) {
                failStart(error)
            }
        }
        socket.onmessage = (event) => {
            if (finishedRef.current) return
            let frame: UpdateEventFrame
            try {
                frame = JSON.parse(String(event.data))
            } catch {
                return
            }
            if (!frame || frame.id !== batch) return
            if (frame.type === "update-check" && typeof frame.server_id === "number") {
                if (resultsRef.current.some((r) => r.id === frame.server_id)) return
                const result = {
                    id: frame.server_id,
                    name: frame.name ?? "",
                    status: frame.status ?? "unknown",
                    latest: frame.latest,
                }
                onResult?.(result, initialVersions[result.id])
                resultsRef.current = [...resultsRef.current, result]
                setResults(resultsRef.current)
                setProgress((prev) => ({
                    done: frame.done,
                    total: frame.total ?? prev?.total ?? nextTargets.length,
                }))
            } else if (frame.type === "update-check-done") {
                finishBatch()
            }
        }
        socket.onclose = () => {
            if (finishedRef.current) return
            if (resultsRef.current.length > 0) finishBatch()
            else failStart("实时更新连接已断开，请确认反向代理支持 WebSocket。")
        }
        socket.onerror = () => {
            // 浏览器随后会触发 onclose，统一在那里收尾。
        }
    }

    // 列表每 3 秒刷新一次，版本变化即代表设备已完成升级并重连。
    const currentVersions = useMemo(() => {
        const map = new Map<number, string | undefined>()
        for (const server of servers) map.set(server.id, server.host?.version)
        return map
    }, [servers])

    const cards = useMemo<UpdateCard[]>(() => {
        const byId = new Map(results.map((result) => [result.id, result]))
        return targets.map((target) => {
            const result = byId.get(target.id)
            const baseline = baselines[target.id]
            const current = currentVersions.get(target.id)
            const name = result?.name || target.name || `#${target.id}`
            if (!result) {
                return {
                    id: target.id,
                    name,
                    state: "pending",
                    detail: "已排队，等待后端向该服务器下发检查。",
                    baseline,
                    current,
                }
            }
            if (result.status === "requested") {
                // 已下发更新后，设备升级并重连，列表里的版本号随之升高。
                const upgraded =
                    isNewerVersion(current, baseline) ||
                    (!baseline && !!result.latest && current === result.latest)
                if (upgraded) {
                    return {
                        id: target.id,
                        name,
                        state: "updated",
                        detail: `已升级到 ${current}${baseline ? `（原 ${baseline}）` : ""}。`,
                        baseline,
                        current,
                    }
                }
                return {
                    id: target.id,
                    name,
                    state: "requested",
                    detail: result.latest
                        ? `已请求本机升级到 ${result.latest}，等待重连后核对版本。`
                        : "已请求本机更新，等待重连后核对版本。",
                    baseline,
                    current,
                }
            }
            return {
                id: target.id,
                name,
                state: result.status,
                detail: updateStatusMessage(result.status, result.latest),
                baseline,
                current,
            }
        })
    }, [targets, results, baselines, currentVersions])

    return (
        <>
            <Button
                type="button"
                variant="outline"
                onClick={checkAll}
                disabled={progress !== undefined || !servers.length}
            >
                {progress ? `检查中… ${progress.done}/${progress.total}` : "全部检查更新"}
            </Button>
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent className="sm:max-w-2xl">
                    <DialogHeader>
                        <DialogTitle>
                            全部检查更新
                            {progress
                                ? `（${progress.done}/${progress.total}）`
                                : `（共 ${cards.length} 台）`}
                        </DialogTitle>
                        <DialogDescription>
                            后端已向全部服务器下发检查，结果通过实时连接逐台返回。发现新版时，已启用自动更新的服务会升级并短暂重连。
                        </DialogDescription>
                    </DialogHeader>
                    <div className="sheet-body">
                        {cards.length === 0 ? (
                            <p className="muted">等待服务器返回结果…</p>
                        ) : (
                            <div className="grid gap-3 sm:grid-cols-2">
                                {cards.map((card) => (
                                    <div
                                        key={card.id}
                                        className="panel flex flex-col gap-2 p-4"
                                        data-state={card.state}
                                    >
                                        <div className="row between gap-2">
                                            <strong className="truncate text-sm">
                                                {card.name}
                                            </strong>
                                            <span
                                                className={cn(
                                                    "badge",
                                                    cardTones[card.state] ?? "secondary",
                                                )}
                                            >
                                                {cardLabels[card.state] ?? cardLabels.unknown}
                                            </span>
                                        </div>
                                        <p className="muted text-xs">{card.detail}</p>
                                        {card.current && (
                                            <p className="muted text-xs">
                                                当前版本：{card.current}
                                                {card.baseline && card.baseline !== card.current
                                                    ? `（检查前 ${card.baseline}）`
                                                    : ""}
                                            </p>
                                        )}
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                </DialogContent>
            </Dialog>
        </>
    )
}

export function CheckAgentUpdate({
    id,
    name,
    version,
    onResult,
}: {
    id: number
    name: string
    version?: string
    onResult?: ReportResult
}) {
    const [pending, setPending] = useState(false)
    async function check() {
        if (
            pending ||
            !confirm(
                `让「${name}」立即检查更新？发现新版时，已启用自动更新的服务会升级并短暂重连。`,
            )
        )
            return
        setPending(true)
        try {
            const { status, latest } = await v2<{ status: string; latest?: string }>(
                `servers/${id}/check-update`,
                {},
            )
            onResult?.({ id, name, status, latest }, version)
            toast(name, { description: updateStatusMessage(status, latest) })
        } catch (error) {
            if (error instanceof Error && "status" in error && error.status === 426) {
                onResult?.({ id, name, status: "upgrade_required" }, version)
            }
            toast.error(name, { description: error instanceof Error ? error.message : String(error) })
        } finally {
            setPending(false)
        }
    }
    return (
        <button type="button" className="link" onClick={check} disabled={pending}>
            {pending ? "检查中…" : "检查更新"}
        </button>
    )
}
