import { describe, expect, test } from "vitest"

import {
    ServerWithUpgrade,
    countServersByStatus,
    filterServers,
    formatLastActive,
    getServerUpgradeIndicator,
} from "../lib/server-status"

function node(partial: Record<string, unknown>): ServerWithUpgrade {
    return {
        id: 1,
        name: "node",
        display_index: 0,
        online: true,
        note: "",
        public_note: "",
        last_active: "2026-06-01T00:00:00Z",
        ...partial,
    } as unknown as ServerWithUpgrade
}

function fleet(): ServerWithUpgrade[] {
    return [
        node({
            id: 1,
            name: "openwrt-home",
            online: true,
            host: { platform: "openwrt", platform_version: "OpenWrt 23.05", version: "2.2.13", arch: "arm64" },
            geoip: { ip: { ipv4_addr: "10.0.0.1", ipv6_addr: "" } },
        }),
        node({
            id: 2,
            name: "win-office",
            online: true,
            host: { platform: "windows", platform_version: "Windows 11", version: "2.2.12", arch: "amd64" },
            geoip: { ip: { ipv4_addr: "10.0.0.2", ipv6_addr: "" } },
        }),
        node({
            id: 3,
            name: "linux-core",
            online: true,
            note: "核心业务机",
            host: { platform: "linux", platform_version: "Debian 12", version: "2.3.7", arch: "amd64" },
            geoip: { ip: { ipv4_addr: "10.0.0.3", ipv6_addr: "2001:db8::3" } },
        }),
        node({
            id: 4,
            name: "offline-legacy",
            online: false,
            last_active: "2025-12-25T08:00:00Z",
            host: { platform: "platform", platform_version: "platform", version: "1.9.0", arch: "amd64" },
            geoip: { ip: { ipv4_addr: "10.0.0.4", ipv6_addr: "" } },
        }),
    ]
}

describe("server status filtering and search", () => {
    test("counts online, offline, and total from server-authoritative online flag", () => {
        expect(countServersByStatus(fleet())).toEqual({
            all: 4,
            online: 3,
            offline: 1,
            needs_update: 0,
        })
    })

    test("quick status filter separates online and offline nodes", () => {
        const s = fleet()
        expect(filterServers(s, "all", "")).toHaveLength(4)
        expect(filterServers(s, "online", "").map((x) => x.id)).toEqual([1, 2, 3])
        expect(filterServers(s, "offline", "").map((x) => x.id)).toEqual([4])
    })

    test("keyword search matches name, IPv4, IPv6, note, platform, version and ID case-insensitively", () => {
        const s = fleet()
        expect(filterServers(s, "all", "OPENWRT").map((x) => x.id)).toEqual([1])
        expect(filterServers(s, "all", "10.0.0.2").map((x) => x.id)).toEqual([2])
        expect(filterServers(s, "all", "2001:db8").map((x) => x.id)).toEqual([3])
        expect(filterServers(s, "all", "核心").map((x) => x.id)).toEqual([3])
        expect(filterServers(s, "all", "windows").map((x) => x.id)).toEqual([2])
        expect(filterServers(s, "all", "2.2.12").map((x) => x.id)).toEqual([2])
        expect(filterServers(s, "all", "4").map((x) => x.id)).toEqual([4])
        // Multi-token AND semantics combine platform and IP.
        expect(filterServers(s, "all", "linux 10.0.0.3").map((x) => x.id)).toEqual([3])
        expect(filterServers(s, "all", "   ").map((x) => x.id)).toEqual([1, 2, 3, 4])
    })

    test("status filter and keyword search compose", () => {
        const s = fleet()
        expect(filterServers(s, "offline", "linux")).toHaveLength(0)
        expect(filterServers(s, "online", "linux").map((x) => x.id)).toEqual([3])
    })
})

describe("upgrade indicators", () => {
    test("explicit API upgrade_required fields win and surface required badge", () => {
        for (const flag of [
            { upgrade_required: true },
            { security_update_required: true },
            { upgrade_status: "upgrade_required" },
            { update_status: "upgrade_required" },
        ]) {
            const ind = getServerUpgradeIndicator(
                node({
                    online: false,
                    host: { platform: "platform", version: "" },
                    ...flag,
                }),
            )
            expect(ind?.kind).toBe("required")
            expect(ind?.label).toBe("需安全更新")
        }
    })

    test("surfaces upgrade-in-progress status", () => {
        const ind = getServerUpgradeIndicator(node({ upgrade_status: "upgrade_in_progress" }))
        expect(ind?.kind).toBe("in_progress")
    })

    test("flags versions below backend per-platform security floors without false positives at floor", () => {
        expect(
            getServerUpgradeIndicator(node({ host: { platform: "windows", version: "2.2.11" } }))
                ?.kind,
        ).toBe("below_floor")
        expect(getServerUpgradeIndicator(node({ host: { platform: "windows", version: "2.2.12" } }))).toBeNull()

        expect(
            getServerUpgradeIndicator(node({ host: { platform: "linux", version: "2.3.6" } }))?.kind,
        ).toBe("below_floor")
        expect(getServerUpgradeIndicator(node({ host: { platform: "linux", version: "2.3.7" } }))).toBeNull()

        // OpenWrt must use its own 2.2.13 floor, not generic Linux's 2.3.7 floor.
        expect(
            getServerUpgradeIndicator(
                node({
                    host: { platform: "linux", platform_version: "OpenWrt 24.10", version: "2.2.12" },
                }),
            )?.kind,
        ).toBe("below_floor")
        expect(
            getServerUpgradeIndicator(
                node({ host: { platform: "openwrt", platform_version: "OpenWrt", version: "2.2.13" } }),
            ),
        ).toBeNull()

        // Unknown platform ("platform") with legacy version only flags when API says so.
        expect(
            getServerUpgradeIndicator(node({ host: { platform: "platform", version: "1.0.0" } })),
        ).toBeNull()
        expect(getServerUpgradeIndicator(node({ host: null }))).toBeNull()
    })

    test("all four counts match their filters, including overlapping offline and update states", () => {
        const s = [
            ...fleet(),
            node({ id: 5, name: "needs-update", online: false, upgrade_required: true }),
            node({ id: 6, name: "old-linux", host: { platform: "linux", version: "2.3.0" } }),
            node({ id: 7, upgrade_in_progress: true }),
        ]
        const checks = {
            2: { status: "manual", latest: "v2.2.14" },
            3: { status: "current", latest: "2.3.7" },
            6: { status: "requested", latest: "2.3.8" },
        }
        const counts = countServersByStatus(s, checks)
        expect(counts).toEqual({ all: 7, online: 5, offline: 2, needs_update: 4 })
        for (const filter of ["all", "online", "offline", "needs_update"] as const) {
            expect(filterServers(s, filter, "", checks)).toHaveLength(counts[filter])
        }
        expect(filterServers(s, "needs_update", "", checks).map((x) => x.id)).toEqual([2, 5, 6, 7])
        expect(filterServers(s, "needs_update", "linux", checks).map((x) => x.id)).toEqual([6])
        expect(countServersByStatus([])).toEqual({ all: 0, online: 0, offline: 0, needs_update: 0 })
    })

    test("a check without a target version expires when the Agent version changes", () => {
        const check = { status: "upgrade_required", baseline: "2.3.7" }
        expect(getServerUpgradeIndicator(fleet()[2], check)?.kind).toBe("required")
        const updated = node({ host: { platform: "linux", version: "2.3.8" } })
        expect(getServerUpgradeIndicator(updated, check)).toBeNull()
    })
})

describe("formatLastActive", () => {
    test("handles empty, invalid, and Go zero time", () => {
        expect(formatLastActive(undefined)).toBe("")
        expect(formatLastActive("")).toBe("")
        expect(formatLastActive("not-a-date")).toBe("")
        expect(formatLastActive("0001-01-01T00:00:00Z")).toBe("")
        expect(formatLastActive("2025-12-25T08:00:00Z")).toMatch(/^\d{4}-12-\d{2} \d{2}:\d{2}$/)
    })
})
