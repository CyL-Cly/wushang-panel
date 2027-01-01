import type { InstallPlatform } from "./agent-install"
import { MIN_AGENT_SECURITY_VERSIONS } from "./server-status"

const platforms: Record<InstallPlatform, string> = {
    linux: "Linux",
    windows: "Windows",
    openwrt: "OpenWrt",
}
const platformIds = Object.keys(platforms) as InstallPlatform[]

export const upgradeReason = "Agent 版本过旧或未按要求使用安全协议。"
export const upgradeSteps = "在目标设备安装最新版 Agent，重启 Agent 服务后重试。"

export interface AgentUpgrade {
    message: string
    minimumVersions: Partial<Record<InstallPlatform, string>>
    protocol?: string
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function parseAgentUpgrade(status: number, body: unknown): AgentUpgrade | undefined {
    if (status !== 426) return
    const problem = isObject(body) ? body : {}
    const message = typeof problem.message === "string" ? problem.message.trim() : ""
    const legacy = typeof problem.error === "string" ? problem.error.trim() : ""
    const minimumVersions: AgentUpgrade["minimumVersions"] = {}
    if (isObject(problem.minimum_agent_versions)) {
        for (const id of platformIds) {
            const version = problem.minimum_agent_versions[id]
            if (typeof version === "string" && /^v?\d+\.\d+\.\d+$/i.test(version.trim())) {
                minimumVersions[id] = version.trim()
            }
        }
    }
    const rawProtocol = problem.security_protocol
    const protocol =
        typeof rawProtocol === "string" || typeof rawProtocol === "number"
            ? String(rawProtocol).trim()
            : ""
    return {
        message: message || (legacy && !/^[a-z_]+$/i.test(legacy) ? legacy : upgradeReason),
        minimumVersions,
        protocol: /^[\w.-]{1,40}$/.test(protocol) ? protocol : undefined,
    }
}

// Only accept the error body, never an entire terminal transcript.
export function parseDeviceReport(text: string): AgentUpgrade | undefined {
    try {
        const body: unknown = JSON.parse(text)
        if (!isObject(body)) return
        // Older device output may omit the HTTP status. Require some upgrade
        // evidence before inferring 426 from an otherwise unrelated JSON error.
        const reason = [body.error, body.message].filter((v) => typeof v === "string").join(" ")
        if (!reason && !isObject(body.minimum_agent_versions)) return
        if (
            body.status == null &&
            !isObject(body.minimum_agent_versions) &&
            !body.security_protocol &&
            !/upgrade|outdated|protocol|升级|版本过旧|安全协议/i.test(reason)
        ) return
        return parseAgentUpgrade(Number(body.status ?? 426), body)
    } catch {
        return
    }
}

export function agentVersionGuide(upgrade?: AgentUpgrade) {
    const versions = platformIds.map((id) => {
        const version = upgrade?.minimumVersions[id]
        const fallback = MIN_AGENT_SECURITY_VERSIONS[id] + (upgrade ? "（参考）" : "")
        return `${platforms[id]} ${version ?? fallback}`
    })
    const protocol = upgrade?.protocol ? ` · 安全协议 ${upgrade.protocol}` : ""
    return `${upgrade ? "最低版本" : "最低版本参考"}：${versions.join(" · ")}${protocol}`
}
