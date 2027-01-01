import type { ModelServer } from "@/types"

export type ServerStatusFilter = "all" | "online" | "offline" | "needs_update"

// Optional upgrade fields a security-aware backend payload can attach to a
// server row. Older payloads omit them and still work via host.version floors.
export interface ServerUpgradeFields {
    upgrade_required?: boolean
    security_update_required?: boolean
    upgrade_in_progress?: boolean
    upgrade_status?: string
    update_status?: string
}

export type ServerWithUpgrade = ModelServer & ServerUpgradeFields

export interface ServerUpdateCheck {
    status: string
    baseline?: string
    latest?: string
}

export type ServerUpdateChecks = Readonly<Record<number, ServerUpdateCheck>>

export type UpgradeIndicatorKind = "required" | "in_progress" | "below_floor" | "available"

export interface ServerUpgradeIndicator {
    kind: UpgradeIndicatorKind
    label: string
    detail: string
}

// Mirrors minimumAgentRelease in cmd/dashboard/controller/agent_security.go.
// Agents below these floors are rejected from the v3 security protocol and can
// fall into a legacy security-update loop (exactly the offline-node symptom).
export const MIN_AGENT_SECURITY_VERSIONS: Record<string, string> = {
    windows: "2.2.12",
    linux: "2.3.7",
    openwrt: "2.2.13",
}

function parseSemver(version?: string | null): number[] | undefined {
    if (typeof version !== "string") return undefined
    const raw = version.trim().replace(/^v/i, "")
    if (!raw) return undefined
    const parts = raw.split(".")
    if (parts.length !== 3) return undefined
    const nums = parts.map((part) => (/^\d+$/.test(part) ? Number(part) : NaN))
    return nums.every((n) => Number.isSafeInteger(n) && n >= 0) ? nums : undefined
}

export function compareVersions(a?: string | null, b?: string | null): number | undefined {
    const pa = parseSemver(a)
    const pb = parseSemver(b)
    if (!pa || !pb) return undefined
    for (let i = 0; i < 3; i++) {
        if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1
    }
    return 0
}

export function isOpenWrtServer(s: ModelServer): boolean {
    const platform = (s.host?.platform ?? "").toLowerCase()
    const platformVersion = (s.host?.platform_version ?? "").toLowerCase()
    return platform.includes("openwrt") || platformVersion.includes("openwrt")
}

function securityPlatformKey(s: ModelServer): string | undefined {
    if (isOpenWrtServer(s)) return "openwrt"
    const platform = (s.host?.platform ?? "").toLowerCase()
    if (platform.includes("windows")) return "windows"
    if (platform.includes("linux")) return "linux"
    return undefined
}

export function isServerUpgradeRequired(s: ServerWithUpgrade): boolean {
    return (
        s.upgrade_required === true ||
        s.security_update_required === true ||
        s.upgrade_status === "upgrade_required" ||
        s.update_status === "upgrade_required"
    )
}

export function isServerUpgradeInProgress(s: ServerWithUpgrade): boolean {
    return (
        s.upgrade_in_progress === true ||
        s.upgrade_status === "upgrade_in_progress" ||
        s.update_status === "upgrade_in_progress"
    )
}

export function getServerUpgradeIndicator(
    s: ServerWithUpgrade,
    check?: ServerUpdateCheck,
): ServerUpgradeIndicator | null {
    const version = s.host?.version
    // A result without a target version only applies to the Agent we checked.
    const status = check?.baseline === version ? check?.status : undefined
    if (isServerUpgradeRequired(s) || status === "upgrade_required") {
        return {
            kind: "required",
            label: "需安全更新",
            detail: "后端标记该服务器需要安全更新，业务已受限，请立即升级 Agent。",
        }
    }
    if (isServerUpgradeInProgress(s) || status === "upgrade_in_progress") {
        return {
            kind: "in_progress",
            label: "升级中",
            detail: "Agent 正在安全升级通道中，升级并重连后恢复。",
        }
    }
    const key = securityPlatformKey(s)
    const floor = key && MIN_AGENT_SECURITY_VERSIONS[key]
    if (compareVersions(version, floor) === -1) {
        return {
            kind: "below_floor",
            label: "需升级",
            detail: `当前版本 ${version} 低于 ${key} 安全基线 ${floor}，可能无法通过新版安全协议接入。`,
        }
    }
    const latest = check?.latest
    const comparison = compareVersions(version, latest)
    const reportedUpdate = status === "manual" || status === "requested"
    if (comparison === -1 || (comparison === undefined && reportedUpdate)) {
        return {
            kind: "available",
            label: "需更新",
            detail: `检查到新版${latest ? " " + latest : ""}，升级并重连后请核对版本。`,
        }
    }
    return null
}

export type ServerStatusCounts = Record<ServerStatusFilter, number>

export function countServersByStatus(
    servers: readonly ServerWithUpgrade[],
    checks: ServerUpdateChecks = {},
): ServerStatusCounts {
    let online = 0
    let needsUpdate = 0
    for (const s of servers) {
        if (s.online) online += 1
        if (getServerUpgradeIndicator(s, checks[s.id])) needsUpdate += 1
    }
    return { all: servers.length, online, offline: servers.length - online, needs_update: needsUpdate }
}

export function filterServers(
    servers: readonly ServerWithUpgrade[],
    filter: ServerStatusFilter,
    query: string,
    checks: ServerUpdateChecks = {},
): ServerWithUpgrade[] {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
    return servers.filter((s) => {
        if (filter === "online" && !s.online) return false
        if (filter === "offline" && s.online) return false
        if (filter === "needs_update" && !getServerUpgradeIndicator(s, checks[s.id])) return false
        if (tokens.length === 0) return true

        const fields = [
            s.name,
            s.note,
            s.public_note,
            s.uuid,
            String(s.id),
            String(s.display_index ?? ""),
            s.geoip?.ip?.ipv4_addr,
            s.geoip?.ip?.ipv6_addr,
            s.host?.platform,
            s.host?.platform_version,
            s.host?.version,
        ]
            .filter((v): v is string => typeof v === "string" && v.length > 0)
            .map((v) => v.toLowerCase())

        return tokens.every((token) => fields.some((field) => field.includes(token)))
    })
}

// Go zero time ("0001-01-01T00:00:00Z") means "never reported" — do not render
// year 1 as a real timestamp.
export function formatLastActive(value?: string | null): string {
    if (!value) return ""
    const ts = Date.parse(value)
    if (Number.isNaN(ts) || ts < Date.UTC(2000, 0, 1)) return ""
    const d = new Date(ts)
    const pad = (n: number) => String(n).padStart(2, "0")
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
