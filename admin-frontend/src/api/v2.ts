import {
    type AgentUpgrade,
    agentVersionGuide,
    parseAgentUpgrade,
    upgradeSteps,
} from "@/lib/agent-upgrade"
import { FetcherMethod, csrfHeaders } from "./api"

const statusMessages: Record<number, string> = {
    401: "会话已失效，请重新登录",
    403: "权限不足，请检查登录状态和 HTTPS",
    409: "对象已变化或请求重复",
    503: "设备离线",
}
const agentEndpoint = /^(?:agent\/pair|pairing-codes(?:\/[^/]+)?|servers\/(?:\d+\/)?check-update)$/

export class V2Error extends Error {
    constructor(
        readonly status: number,
        readonly code?: string,
        readonly detail?: string,
        readonly upgrade?: AgentUpgrade,
    ) {
        super(
            upgrade
                ? `426 · ${upgrade.message} ${agentVersionGuide(upgrade)}。 ${upgradeSteps}`
                : statusMessages[status] ?? `请求失败 (${status})`,
        )
    }
}

export async function v2<T>(
    path: string,
    body?: unknown,
    method = body === undefined ? FetcherMethod.GET : FetcherMethod.POST,
): Promise<T> {
    const url = "/api/v2/" + path
    const response = await fetch(url, {
        method,
        cache: "no-store",
        headers: { "Content-Type": "application/json", ...csrfHeaders(method, url) },
        body: JSON.stringify(body),
    })
    if (!response.ok) {
        const problem = await response.json().catch(() => null)
        throw new V2Error(
            response.status,
            typeof problem?.error === "string" ? problem.error : undefined,
            typeof problem?.message === "string" ? problem.message.trim() : undefined,
            agentEndpoint.test(path) ? parseAgentUpgrade(response.status, problem) : undefined,
        )
    }
    return response.status === 204 ? (undefined as T) : response.json()
}
