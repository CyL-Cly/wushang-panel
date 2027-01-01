import { afterEach, describe, expect, test, vi } from "vitest"

import { v2 } from "@/api/v2"
import {
    agentVersionGuide,
    parseAgentUpgrade,
    parseDeviceReport,
    upgradeReason,
} from "@/lib/agent-upgrade"

const problem = {
    error: "upgrade_required",
    message: "请升级 Agent 以使用新的安全协议。",
    minimum_agent_versions: { linux: "2.4.0", windows: "2.2.15", openwrt: "2.2.16" },
    security_protocol: "v3",
}

afterEach(() => vi.unstubAllGlobals())

describe("Agent upgrade diagnostics", () => {
    test("uses the R04 message, protocol and all server-provided versions", () => {
        const result = parseAgentUpgrade(426, problem)
        expect(result).toEqual({
            message: problem.message,
            minimumVersions: problem.minimum_agent_versions,
            protocol: "v3",
        })
        expect(agentVersionGuide(result)).toBe(
            "最低版本：Linux 2.4.0 · Windows 2.2.15 · OpenWrt 2.2.16 · 安全协议 v3",
        )
        expect(parseDeviceReport(JSON.stringify(problem))).toEqual(result)
    })

    test("marks only missing or invalid versions as panel references on legacy responses", () => {
        const result = parseAgentUpgrade(426, {
            message: " ",
            error: "请升级后重试",
            minimum_agent_versions: { linux: "v2.4.1", windows: {}, extra: "3.0.0" },
            security_protocol: 3,
        })
        expect(result?.message).toBe("请升级后重试")
        expect(result?.minimumVersions).toEqual({ linux: "v2.4.1" })
        expect(agentVersionGuide(result)).toContain(
            "Linux v2.4.1 · Windows 2.2.12（参考） · OpenWrt 2.2.13（参考）",
        )
        expect(parseAgentUpgrade(426, { error: "upgrade_required" })?.message).toBe(upgradeReason)
        expect(parseAgentUpgrade(426, null)?.message).toBe(upgradeReason)
    })

    test("excludes non-426 errors and invalid device reports", () => {
        expect(parseAgentUpgrade(401, problem)).toBeUndefined()
        expect(parseDeviceReport(JSON.stringify({ ...problem, status: 401 }))).toBeUndefined()
        expect(parseDeviceReport(JSON.stringify({ error: "unauthorized" }))).toBeUndefined()
        expect(parseDeviceReport(JSON.stringify({ error: "upgrade_required" }))?.message).toBe(upgradeReason)
        expect(parseDeviceReport("not JSON")).toBeUndefined()
        expect(parseDeviceReport("{}")).toBeUndefined()
    })

    test.each(["agent/pair", "pairing-codes", "servers/1/check-update", "servers/check-update"])(
        "preserves upgrade guidance on %s through the v2 client",
        async (path) => {
            vi.stubGlobal("fetch", async () => Response.json(problem, { status: 426 }))
            await expect(v2(path, {})).rejects.toMatchObject({
                status: 426,
                code: problem.error,
                detail: problem.message,
                message: expect.stringMatching(/426.*Linux 2\.4\.0.*重试/),
                upgrade: parseAgentUpgrade(426, problem),
            })
        },
    )

    test("keeps the operator's own session error distinct from device pairing", async () => {
        vi.stubGlobal("fetch", async () => Response.json(problem, { status: 401 }))
        await expect(v2("pairing-codes", {})).rejects.toMatchObject({
            message: "会话已失效，请重新登录",
            upgrade: undefined,
        })
    })
})
