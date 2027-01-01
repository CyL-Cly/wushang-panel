export interface WarningReason {
    label: string
    count: number
    files: string[]
}

export interface AccessWarning {
    message: string
    reasons: WarningReason[]
}

export function parseAccessWarning(warning?: string | null): AccessWarning | null {
    if (!warning?.trim()) return null
    const text = warning.trim()

    // Only replace the original text when the entire breakdown is understood.
    const plain = { message: warning, reasons: [] }
    const match = /^(.+?)(?:（(.+)）|\((.+)\))$/.exec(text)
    if (!match) return plain

    const reasons: WarningReason[] = []
    const parts = (match[2] ?? match[3]).split(/[；;]|[，,、](?=\s*[^，,、：:；;]+\s+\d+\s*[：:])/)
    for (const part of parts) {
        const item = /^([^：:]+?)\s+(\d+)\s*[：:]\s*(.+)$/.exec(part.trim())
        if (!item) return plain
        const count = Number(item[2])
        const files = item[3].split(/[、，,]/).map((file) => file.trim())
        if (!Number.isSafeInteger(count) || !files.every(Boolean)) return plain
        reasons.push({ label: item[1].trim(), count, files })
    }
    return { message: match[1].trim(), reasons }
}

const numbers = new Intl.NumberFormat("zh-CN")

export function formatAccessSummary(
    rows: { visits: number }[],
    total: number,
    totalVisits?: number,
) {
    const pageVisits = rows.reduce((sum, row) => sum + row.visits, 0)
    // Infer the aggregate only when the current page contains every matching row.
    const visits = totalVisits ?? (rows.length === total ? pageVisits : undefined)
    return {
        rows: `${numbers.format(rows.length)} / ${numbers.format(total)}`,
        visits: `${numbers.format(pageVisits)} / ${visits == null ? "—" : numbers.format(visits)}`,
    }
}
