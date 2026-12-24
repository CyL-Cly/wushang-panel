import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

const toastCalls: Array<{ title: string; opts?: { description?: string } }> = []
vi.mock("sonner", () => ({
    toast: (title: string, opts?: { description?: string }) => {
        toastCalls.push({ title, opts })
    },
}))

vi.mock("react-i18next", () => ({
    useTranslation: () => ({
        t: (k: string, opts?: Record<string, unknown>) =>
            opts?.count !== undefined ? `${k}:${opts.count}` : k,
    }),
}))

const getGeoIPStatus = vi.fn()
const refreshGeoIP = vi.fn()
vi.mock("@/api/geoip", () => ({
    getGeoIPStatus: (...args: unknown[]) => getGeoIPStatus(...args),
    refreshGeoIP: (...args: unknown[]) => refreshGeoIP(...args),
}))

beforeEach(() => {
    toastCalls.length = 0
    getGeoIPStatus.mockReset()
    refreshGeoIP.mockReset()
})

afterEach(() => {
    document.body.innerHTML = ""
})

test("GeoIPStatusCard displays status and refreshes successfully", async () => {
    getGeoIPStatus.mockResolvedValue({
        state: "error",
        source: "local",
        last_error: "network down",
    })
    refreshGeoIP.mockResolvedValue({
        status: {
            state: "ready",
            source: "cdn.jsdelivr.net",
            size: 8 * 1024 * 1024,
            updated_at: 1734567890,
            build_epoch: 1734567800,
        },
        updated_servers: 3,
    })

    const { GeoIPStatusCard } = await import("@/components/geoip-status")
    await act(async () => {
        render(<GeoIPStatusCard />)
    })

    await screen.findByText("GeoIPStateError")
    expect(screen.getByText("network down")).toBeTruthy()

    await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: /RefreshGeoIP/i }))
    })

    await waitFor(() => expect(refreshGeoIP).toHaveBeenCalledTimes(1))
    await screen.findByText("GeoIPStateReady")
    expect(screen.getByText("cdn.jsdelivr.net")).toBeTruthy()
    expect(screen.getByText("8.00 MB")).toBeTruthy()
    expect(toastCalls).toContainEqual({
        title: "Success",
        opts: { description: "GeoIPRefreshSuccess:3" },
    })
})

test("GeoIPStatusCard toasts Error when refresh fails", async () => {
    getGeoIPStatus.mockResolvedValue({ state: "ready", source: "local" })
    refreshGeoIP.mockRejectedValue(new Error("all mirrors failed"))

    const { GeoIPStatusCard } = await import("@/components/geoip-status")
    await act(async () => {
        render(<GeoIPStatusCard />)
    })

    await screen.findByText("GeoIPStateReady")

    await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: /RefreshGeoIP/i }))
    })

    await waitFor(() => expect(refreshGeoIP).toHaveBeenCalledTimes(1))
    expect(toastCalls).toContainEqual({
        title: "Error",
        opts: { description: "all mirrors failed" },
    })
})
