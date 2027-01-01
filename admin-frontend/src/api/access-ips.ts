import { v2 } from "./v2"

export const ACCESS_PAGE_SIZE = 50

interface AccessRow {
    ip: string
    region?: string
    visits: number
}

interface AccessPage {
    items?: AccessRow[]
    rows?: AccessRow[]
    total: number
    visits?: number
    total_visits?: number
    warning?: string
    access_state?: { warning?: string }
}

interface AccessEnvelope {
    data?: AccessPage
}

interface AccessSettingsEnvelope {
    data?: { setting?: { warning?: string } }
    setting?: { warning?: string }
    warning?: string
}

const IP_QUERY_RE = /^[0-9a-fA-F.:]+$/

export function accessPath(serverId: number, { page, query }: { page: number; query: string }) {
    const params = new URLSearchParams({ page: String(page) })
    const trimmed = query.trim()
    if (trimmed) params.set(IP_QUERY_RE.test(trimmed) ? "ip" : "region", trimmed)
    return `servers/${serverId}/access-ips?${params}`
}

export function accessSettingsPath(serverId: number) {
    return `servers/${serverId}/access-ips/settings`
}

export async function loadAccessSettingsWarning(path: string): Promise<string | undefined> {
    const raw = await v2<AccessSettingsEnvelope>(path)
    const warning = raw?.data?.setting?.warning ?? raw?.setting?.warning ?? raw?.warning
    return typeof warning === "string" ? warning : undefined
}

export async function loadAccessPage(path: string) {
    const raw = await v2<AccessPage & AccessEnvelope>(path)
    const data = raw?.data ?? raw
    const rows = data?.rows ?? data?.items
    const totalVisits = data?.visits ?? data?.total_visits
    const warning = data?.access_state?.warning ?? data?.warning
    if (
        !Array.isArray(rows) ||
        !Number.isSafeInteger(data.total) ||
        data.total < rows.length ||
        (totalVisits != null && !Number.isSafeInteger(totalVisits)) ||
        (warning != null && typeof warning !== "string") ||
        rows.some(
            (row) =>
                typeof row?.ip !== "string" ||
                !Number.isSafeInteger(row.visits) ||
                (row.region != null && typeof row.region !== "string"),
        )
    ) {
        throw new Error("无法识别访问 IP 列表")
    }
    return { rows, total: data.total, totalVisits, warning }
}
