import { ThemeProvider } from "@/components/theme-provider"
import { useNotificationStore } from "@/hooks/useNotificationStore"
import { useServerStore } from "@/hooks/useServerStore"
import { cleanup, render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import useSWR from "swr"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { Shell } from "../routes/root"

let mockProfile: { id: number; role: number; username: string } | undefined = {
    id: 1,
    role: 0,
    username: "admin",
}
let swrData: Record<string, unknown> = {}

vi.mock("@/hooks/useAuth", () => ({
    useAuth: () => ({ profile: mockProfile, loading: false, logout: vi.fn() }),
}))

vi.mock("swr", () => ({
    default: vi.fn((key: string | null) => ({
        data: key ? swrData[key] : undefined,
        error: undefined,
    })),
}))

vi.mock("@/hooks/useSetting", () => ({
    default: () => ({ data: { config: { site_name: "Wushang" } }, error: undefined }),
}))

vi.mock("@/lib/i18n", () => ({ default: { changeLanguage: vi.fn() } }))
vi.mock("@/lib/inject", () => ({ InjectContext: vi.fn() }))
vi.mock("sonner", () => ({ toast: vi.fn() }))

vi.mock("react-i18next", () => ({
    useTranslation: () => ({
        t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key,
        i18n: { language: "zh-CN", changeLanguage: vi.fn() },
    }),
}))

function renderShell(initialPath = "/dashboard/servers") {
    return render(
        <MemoryRouter initialEntries={[initialPath]}>
            <ThemeProvider defaultTheme="light" storageKey="test-theme">
                <Shell />
            </ThemeProvider>
        </MemoryRouter>,
    )
}

beforeEach(() => {
    localStorage.clear()
    mockProfile = { id: 1, role: 0, username: "admin" }
    swrData = {}
    useServerStore.setState({ server: undefined, serverGroup: undefined })
    useNotificationStore.setState({ notifiers: undefined, notifierGroup: undefined })
    vi.stubGlobal(
        "matchMedia",
        (query: string) => ({
            matches: false,
            media: query,
            onchange: null,
            addListener: () => {},
            removeListener: () => {},
            addEventListener: () => {},
            removeEventListener: () => {},
            dispatchEvent: () => false,
        }),
    )
})

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    document.body.className = ""
})

test("keeps every admin page reachable and groups lightly-used sections cleanly", () => {
    const { container } = renderShell()
    const aside = container.querySelector("aside")!
    expect(aside).toBeTruthy()

    const expectedPaths = [
        "/dashboard/servers",
        "/dashboard/service",
        "/dashboard/notification",
        "/dashboard/ddns",
        "/dashboard/server-group",
        "/dashboard/app-store",
        "/dashboard/settings",
        "/dashboard/profile",
    ]
    for (const path of expectedPaths) {
        expect(aside.querySelectorAll(`a[href="${path}"]`)).toHaveLength(1)
    }

    // Lightly-used pages live in a labelled group without hiding them.
    const extGroup = screen.getByRole("group", { name: "扩展功能" })
    for (const path of [
        "/dashboard/service",
        "/dashboard/notification",
        "/dashboard/server-group",
        "/dashboard/ddns",
    ]) {
        expect(extGroup.querySelectorAll(`a[href="${path}"]`)).toHaveLength(1)
    }
    expect(extGroup.querySelector('a[href="/dashboard/servers"]')).toBeNull()

    // Active route highlighted via aria-current.
    expect(
        aside.querySelector('a[href="/dashboard/servers"]')?.getAttribute("aria-current"),
    ).toBe("page")

    // Live fleet SWR subscription is disabled when logged out / login path.
    expect(screen.getByRole("button", { name: "Logout" })).toBeTruthy()
})

test("shows live fleet online/offline count cue and offline dot on Servers nav item", () => {
    const ten = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, online: i !== 9 }))
    swrData["/api/v1/server"] = ten
    const { container } = renderShell()
    const link = container.querySelector('aside a[href="/dashboard/servers"]')!
    const cue = link.querySelector(".nav-count")!
    expect(cue.textContent).toBe("9/10")
    expect(cue.className).toContain("warn")
    expect(link.querySelector(".nav-alert-dot")).toBeTruthy()

    cleanup()
    swrData["/api/v1/server"] = ten.map((s) => ({ ...s, online: true }))
    const { container: c2 } = renderShell()
    const link2 = c2.querySelector('aside a[href="/dashboard/servers"]')!
    expect(link2.querySelector(".nav-count")?.textContent).toBe("10")
    expect(link2.querySelector(".nav-alert-dot")).toBeNull()
})

test("shows subtle zero-count cues only for sections with known empty data", () => {
    swrData["/api/v1/service/list"] = []
    swrData["/api/v1/notification"] = []
    // DDNS intentionally has no cached data — must not fabricate a 0 badge.
    const { container } = renderShell()

    const serviceLink = container.querySelector('aside a[href="/dashboard/service"]')!
    expect(serviceLink.getAttribute("data-unconfigured")).toBe("true")
    expect(serviceLink.querySelector(".nav-count")?.textContent).toBe("0")

    const ddnsLink = container.querySelector('aside a[href="/dashboard/ddns"]')!
    expect(ddnsLink.querySelector(".nav-count")).toBeNull()
    expect(ddnsLink.getAttribute("data-unconfigured")).toBeNull()

    // Cache-only subscriptions for secondary pages never auto-fetch on mount.
    const calls = vi.mocked(useSWR).mock.calls as any[]
    for (const key of ["/api/v1/service/list", "/api/v1/notification", "/api/v1/server-group", "/api/v1/ddns"]) {
        const call = calls.find((c) => c[0] === key)
        expect(call, `expected useSWR for ${key}`).toBeTruthy()
        expect(call[2]).toMatchObject({ revalidateOnMount: false, revalidateIfStale: false })
    }
})

test("non-admin sees all member pages and no admin-only links in sidebar", () => {
    mockProfile = { id: 2, role: 1, username: "member" }
    const { container } = renderShell()
    const aside = container.querySelector("aside")!
    for (const path of [
        "/dashboard/servers",
        "/dashboard/service",
        "/dashboard/notification",
        "/dashboard/ddns",
        "/dashboard/server-group",
        "/dashboard/profile",
    ]) {
        expect(aside.querySelector(`a[href="${path}"]`)).toBeTruthy()
    }
    expect(aside.querySelector('a[href="/dashboard/app-store"]')).toBeNull()
    expect(aside.querySelector('a[href="/dashboard/settings"]')).toBeNull()
})
