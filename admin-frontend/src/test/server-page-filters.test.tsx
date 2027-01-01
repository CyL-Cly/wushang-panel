import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import type { ComponentProps } from "react"

import type { CheckAgentUpdate } from "@/components/check-agent-update"
import ServerPage from "../routes/server"

let mockServers: any[] = []

vi.mock("swr", () => ({
    default: () => ({ data: mockServers, mutate: vi.fn(), error: undefined, isLoading: false }),
}))

vi.mock("@/hooks/useServer", () => ({
    useServer: () => ({ serverGroups: [] }),
}))

vi.mock("sonner", () => ({ toast: vi.fn() }))

vi.mock("react-i18next", () => ({
    useTranslation: () => ({
        t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key,
    }),
}))

vi.mock("@/components/action-button-group", () => ({
    ActionButtonGroup: ({ children }: any) => <div>{children}</div>,
}))
vi.mock("@/components/header-button-group", () => ({
    HeaderButtonGroup: ({ children }: any) => <div>{children}</div>,
}))
vi.mock("@/components/check-agent-update", () => ({
    CheckAgentUpdate: ({ id, name, version, onResult }: ComponentProps<typeof CheckAgentUpdate>) => (
        <button
            onClick={() => onResult?.({ id, name, status: "manual", latest: "2.3.9" }, version)}
        >
            检查设备 {id}
        </button>
    ),
    CheckAllAgentUpdates: () => null,
}))
vi.mock("@/components/install-qwenwork", () => ({ InstallQwenWork: () => null }))
vi.mock("@/components/note-menu", () => ({ NoteMenu: () => null }))
vi.mock("@/components/pair-device", () => ({ default: () => null }))
vi.mock("@/components/server", () => ({ ServerCard: () => null }))

function makeServer(partial: Record<string, unknown>) {
    return {
        id: 1,
        name: "node",
        display_index: 0,
        online: true,
        enable_ddns: false,
        hide_for_guest: false,
        note: "",
        public_note: "",
        last_active: "2026-06-01T00:00:00Z",
        state: { cpu: 10, mem_used: 1024, net_in_speed: 0 },
        geoip: { ip: { ipv4_addr: "", ipv6_addr: "" } },
        ...partial,
    }
}

beforeEach(() => {
    mockServers = [
        makeServer({
            id: 1,
            name: "openwrt-a",
            online: true,
            host: { platform: "openwrt", platform_version: "OpenWrt 23.05", version: "2.2.13" },
            geoip: { ip: { ipv4_addr: "10.0.0.1", ipv6_addr: "" } },
        }),
        makeServer({
            id: 2,
            name: "win-node",
            online: true,
            host: { platform: "windows", platform_version: "Windows", version: "2.2.12" },
            geoip: { ip: { ipv4_addr: "10.0.0.2", ipv6_addr: "" } },
        }),
        makeServer({
            id: 3,
            name: "linux-core",
            online: true,
            note: "核心业务机",
            host: { platform: "linux", platform_version: "Debian", version: "2.3.7" },
            geoip: { ip: { ipv4_addr: "10.0.0.3", ipv6_addr: "" } },
        }),
        makeServer({
            id: 4,
            name: "stuck-platform",
            online: false,
            last_active: "2025-12-25T08:00:00Z",
            upgrade_required: true,
            host: { platform: "platform", platform_version: "platform", version: "" },
            geoip: { ip: { ipv4_addr: "10.0.0.4", ipv6_addr: "" } },
        }),
        makeServer({
            id: 5,
            name: "legacy-linux",
            online: true,
            host: { platform: "linux", platform_version: "Debian", version: "2.3.5" },
            geoip: { ip: { ipv4_addr: "10.0.0.5", ipv6_addr: "" } },
        }),
    ]
})

afterEach(() => {
    cleanup()
})

test("links each node to its own access IP list", () => {
    render(<ServerPage />)
    expect(screen.getAllByRole("link", { name: "访问 IP" }).map((link) => link.getAttribute("href"))).toEqual(
        mockServers.map(({ id }) => `/dashboard/server/${id}/access-ips`),
    )
})

test("links only OpenWrt routers to their client lists, including Linux hosts reporting OpenWrt", () => {
    mockServers[2].host.platform_version = "OpenWrt 24.10"
    render(<ServerPage />)
    expect(screen.getAllByRole("link", { name: "OpenWrt 客户端" }).map((a) => a.getAttribute("href"))).toEqual([
        "/dashboard/server/1/openwrt",
        "/dashboard/server/3/openwrt",
    ])
})

test("renders quick 全部/在线/离线 filters with counts and filters offline nodes", () => {
    render(<ServerPage />)

    const allBtn = screen.getByRole("button", { name: /全部/ })
    const onlineBtn = screen.getByRole("button", { name: /在线/ })
    const offlineBtn = screen.getByRole("button", { name: /离线/ })

    expect(allBtn.getAttribute("aria-pressed")).toBe("true")
    expect(allBtn.textContent).toContain("5")
    expect(onlineBtn.textContent).toContain("4")
    expect(offlineBtn.textContent).toContain("1")

    // Initially all nodes render.
    expect(screen.getByText("stuck-platform")).toBeTruthy()
    expect(screen.getByText("openwrt-a")).toBeTruthy()

    // API upgrade flags surface clearly without switching pages.
    expect(document.querySelector('[data-upgrade="required"]')?.textContent).toBe("需安全更新")
    expect(document.querySelector('[data-upgrade="below_floor"]')?.textContent).toBe("需升级")

    fireEvent.click(offlineBtn)
    expect(offlineBtn.getAttribute("aria-pressed")).toBe("true")
    expect(allBtn.getAttribute("aria-pressed")).toBe("false")
    expect(screen.getByText("stuck-platform")).toBeTruthy()
    expect(screen.queryByText("openwrt-a")).toBeNull()

    const offlineRow = screen.getByText("stuck-platform").closest("tr")!
    expect(offlineRow.getAttribute("data-offline")).toBe("true")
    expect(offlineRow.textContent).toContain("最后在线")

    fireEvent.click(onlineBtn)
    expect(screen.queryByText("stuck-platform")).toBeNull()
    expect(screen.getByText("openwrt-a")).toBeTruthy()

    fireEvent.click(allBtn)
    expect(screen.getByText("stuck-platform")).toBeTruthy()
})

test("keyword search filters by name, IP, note and supports clear/reset", () => {
    render(<ServerPage />)
    const input = screen.getByRole("searchbox") as HTMLInputElement
    expect(input.getAttribute("aria-label")).toBeTruthy()

    fireEvent.change(input, { target: { value: "10.0.0.2" } })
    expect(screen.getByText("win-node")).toBeTruthy()
    expect(screen.queryByText("openwrt-a")).toBeNull()

    fireEvent.change(input, { target: { value: "核心" } })
    expect(screen.getByText("linux-core")).toBeTruthy()
    expect(screen.queryByText("win-node")).toBeNull()

    fireEvent.change(input, { target: { value: "does-not-exist" } })
    expect(screen.getByText("没有符合筛选条件的服务器")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "清除筛选" }))
    expect(input.value).toBe("")
    expect(screen.getByText("stuck-platform")).toBeTruthy()
    expect(screen.getByText("win-node")).toBeTruthy()

    fireEvent.change(input, { target: { value: "openwrt" } })
    expect(screen.queryByText("win-node")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "清除搜索" }))
    expect(input.value).toBe("")
    expect(screen.getByText("win-node")).toBeTruthy()
})

test("需更新 stays visible and selected when the last outdated nodes disappear", () => {
    const { rerender } = render(<ServerPage />)
    fireEvent.click(screen.getByRole("button", { name: /需更新\s*2/ }))
    expect(screen.getByText("stuck-platform")).toBeTruthy()
    expect(screen.getByText("legacy-linux")).toBeTruthy()
    expect(screen.queryByText("openwrt-a")).toBeNull()
    mockServers = mockServers.slice(0, 3)
    rerender(<ServerPage />)
    expect(screen.getByRole("button", { name: /需更新\s*0/ }).getAttribute("aria-pressed")).toBe("true")
    fireEvent.click(screen.getByRole("button", { name: "清除筛选" }))
    expect(screen.getByText("openwrt-a")).toBeTruthy()
})

test("a newer release found above the security floor clears after the server reconnects", () => {
    const { rerender } = render(<ServerPage />)
    fireEvent.click(screen.getByRole("button", { name: "检查设备 3" }))
    fireEvent.click(screen.getByRole("button", { name: /需更新\s*3/ }))
    const row = screen.getByText("linux-core").closest("tr")
    expect(row?.querySelector('[data-upgrade="available"]')).toBeTruthy()
    mockServers = mockServers.map((s) =>
        s.id === 3 ? { ...s, host: { ...s.host, version: "2.3.9" } } : s,
    )
    rerender(<ServerPage />)
    expect(screen.queryByText("linux-core")).toBeNull()
    expect(screen.getByRole("button", { name: /需更新\s*2/ })).toBeTruthy()
})
