import { v2 } from "@/api/v2"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { RefreshCw } from "lucide-react"
import { useCallback, useEffect, useState } from "react"
import { useTranslation } from "react-i18next"

export interface SystemHealthRuntime {
    goroutines: number
    heap_alloc_mb: number
    heap_sys_mb: number
    go_mem_limit_mb: number
    num_gc: number
}

export interface SystemHealthSQLite {
    journal_mode: string
    page_count: number
    freelist_count: number
    db_bytes: number
    wal_bytes: number
    shm_bytes: number
}

export interface SystemHealthTSDB {
    enabled: boolean
    writable: boolean
}

export interface SystemHealthFleet {
    total_servers: number
    online_servers: number
    offline_servers: number
    paired_devices: number
}

export interface SystemHealthOpenWrtIngest {
    reports_ok: number
    reports_failed: number
    busy_retries: number
    noop_profile_skips?: number
    no_op_profile_skips?: number
}

export interface SystemHealthUpgradeDiag {
    server_id: number
    attempts: number
    last_status?: string
    last_reason?: string
    in_progress?: boolean
    cooldown_until?: string
    target_version?: string
}

export interface SystemHealth {
    version: string
    uptime_sec: number
    runtime: SystemHealthRuntime
    sqlite: SystemHealthSQLite
    tsdb: SystemHealthTSDB
    fleet: SystemHealthFleet
    openwrt_ingest: SystemHealthOpenWrtIngest
    upgrade_diagnostics: SystemHealthUpgradeDiag[]
}

function formatMB(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB"
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatUptime(sec: number): string {
    if (!Number.isFinite(sec) || sec < 0) return "—"
    const s = Math.floor(sec)
    const days = Math.floor(s / 86400)
    const hours = Math.floor((s % 86400) / 3600)
    const mins = Math.floor((s % 3600) / 60)
    if (days > 0) return `${days}d ${hours}h`
    if (hours > 0) return `${hours}h ${mins}m`
    return `${mins}m`
}

function cooldownLabel(until?: string): string {
    if (!until) return ""
    const ms = new Date(until).getTime() - Date.now()
    if (!Number.isFinite(ms) || ms <= 0) return ""
    return `${Math.ceil(ms / 1000)}s`
}

function isStuckUpgrade(d: SystemHealthUpgradeDiag): boolean {
    if (d.in_progress) return false
    if (d.attempts >= 3) return true
    if (d.last_status === "failed") return true
    if (cooldownLabel(d.cooldown_until) !== "" && Boolean(d.last_reason)) return true
    return false
}

export function SystemHealthCard() {
    const { t } = useTranslation()
    const [health, setHealth] = useState<SystemHealth | null>(null)
    const [loading, setLoading] = useState(false)
    const [failed, setFailed] = useState(false)

    const load = useCallback(async () => {
        setLoading(true)
        try {
            const data = await v2<SystemHealth>("system/health")
            if (data && data.runtime && data.sqlite) {
                setHealth(data)
                setFailed(false)
            } else {
                setFailed(true)
            }
        } catch {
            setFailed(true)
        } finally {
            setLoading(false)
        }
    }, [])

    useEffect(() => {
        void load()
    }, [load])

    const noopSkips = health
        ? (health.openwrt_ingest?.noop_profile_skips ??
          health.openwrt_ingest?.no_op_profile_skips ??
          0)
        : 0
    const stuck = (health?.upgrade_diagnostics ?? []).filter(isStuckUpgrade)

    return (
        <div className="panel item">
            <Card className="w-full" data-testid="system-health-card">
                <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
                    <CardTitle className="text-base">
                        {t("SystemHealth", { defaultValue: "系统健康" })}
                    </CardTitle>
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={loading}
                        onClick={() => void load()}
                        aria-label={t("Refresh", { defaultValue: "刷新" })}
                    >
                        <RefreshCw className={`mr-2 h-4 w-4${loading ? " animate-spin" : ""}`} />
                        {t("Refresh", { defaultValue: "刷新" })}
                    </Button>
                </CardHeader>
                <CardContent className="space-y-3 text-sm">
                    {!health && failed && (
                        <div className="text-muted-foreground" role="status">
                            {t("SystemHealthUnavailable", {
                                defaultValue: "系统健康接口暂不可用，请稍后重试。",
                            })}
                        </div>
                    )}
                    {!health && !failed && (
                        <div className="text-muted-foreground">
                            {t("Loading", { defaultValue: "加载中…" })}
                        </div>
                    )}
                    {health && (
                        <>
                            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                                <div>
                                    <span className="text-muted-foreground">SQLite </span>
                                    <Badge variant="secondary">
                                        {(health.sqlite.journal_mode || "—").toUpperCase()}
                                    </Badge>{" "}
                                    <span data-testid="sqlite-wal-size">
                                        WAL {formatMB(health.sqlite.wal_bytes)}
                                    </span>
                                    <div className="text-xs text-muted-foreground">
                                        DB {formatMB(health.sqlite.db_bytes)} · freelist{" "}
                                        {health.sqlite.freelist_count}/{health.sqlite.page_count}
                                    </div>
                                </div>
                                <div>
                                    <span className="text-muted-foreground">Go Heap </span>
                                    <span data-testid="go-heap-usage">
                                        {Number(health.runtime.heap_alloc_mb).toFixed(1)} MB /{" "}
                                        {health.runtime.go_mem_limit_mb > 0
                                            ? `${health.runtime.go_mem_limit_mb} MB`
                                            : "∞"}
                                    </span>
                                    <div className="text-xs text-muted-foreground">
                                        v{health.version} · {formatUptime(health.uptime_sec)} ·{" "}
                                        {health.runtime.goroutines} goroutines
                                    </div>
                                </div>
                                <div>
                                    <span className="text-muted-foreground mr-2">TSDB</span>
                                    <Badge
                                        variant={
                                            health.tsdb.writable
                                                ? "default"
                                                : health.tsdb.enabled
                                                  ? "secondary"
                                                  : "outline"
                                        }
                                    >
                                        {health.tsdb.writable
                                            ? t("TSDBWritable", { defaultValue: "可写" })
                                            : health.tsdb.enabled
                                              ? t("TSDBReadOnly", { defaultValue: "只读" })
                                              : t("TSDBDisabled", { defaultValue: "未启用" })}
                                    </Badge>
                                </div>
                                <div className="sm:col-span-2 lg:col-span-3 text-xs text-muted-foreground">
                                    <span>
                                        节点 {health.fleet.online_servers}/{health.fleet.total_servers} 在线 ·
                                        离线 {health.fleet.offline_servers} · 已配对设备{" "}
                                        {health.fleet.paired_devices}
                                    </span>
                                    {" · "}
                                    <span data-testid="openwrt-ingest-summary">
                                        OpenWrt 上报: 成功 {health.openwrt_ingest?.reports_ok ?? 0} /
                                        失败 {health.openwrt_ingest?.reports_failed ?? 0} / Busy 重试{" "}
                                        {health.openwrt_ingest?.busy_retries ?? 0} / 跳过 {noopSkips}
                                    </span>
                                </div>
                            </div>
                            {stuck.length > 0 && (
                                <div
                                    className="rounded-md border border-destructive/40 bg-destructive/5 p-2 space-y-1"
                                    data-testid="upgrade-alerts"
                                >
                                    <div className="font-medium text-destructive text-xs">
                                        {t("StuckUpgrades", { defaultValue: "升级异常节点" })} (
                                        {stuck.length})
                                    </div>
                                    {stuck.map((d) => (
                                        <div key={d.server_id} className="text-xs">
                                            <span className="font-medium">
                                                Server #{d.server_id}
                                            </span>{" "}
                                            · {t("Attempts", { defaultValue: "尝试" })} {d.attempts}
                                            {d.last_status ? ` · ${d.last_status}` : ""}
                                            {d.last_reason ? ` · ${d.last_reason}` : ""}
                                            {cooldownLabel(d.cooldown_until)
                                                ? ` · 冷却 ${cooldownLabel(d.cooldown_until)}`
                                                : ""}
                                        </div>
                                    ))}
                                </div>
                            )}
                        </>
                    )}
                    {health && failed && (
                        <div className="text-xs text-destructive">
                            {t("SystemHealthRefreshFailed", {
                                defaultValue: "刷新失败，当前显示上次获取的结果。",
                            })}
                        </div>
                    )}
                </CardContent>
            </Card>
        </div>
    )
}
