import { v2 } from "@/api/v2"
import { SystemHealthCard } from "@/components/system-health-card"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

vi.mock("@/api/v2", () => ({ v2: vi.fn() }))
vi.mock("react-i18next", () => ({
    useTranslation: () => ({
        t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key,
    }),
}))

const sampleHealth = {
    version: "2.0.8",
    uptime_sec: 3700,
    runtime: {
        goroutines: 128,
        heap_alloc_mb: 64.25,
        heap_sys_mb: 96.5,
        go_mem_limit_mb: 512,
        num_gc: 12,
    },
    sqlite: {
        journal_mode: "wal",
        page_count: 2048,
        freelist_count: 16,
        db_bytes: 8 * 1024 * 1024,
        wal_bytes: 2 * 1024 * 1024,
        shm_bytes: 32768,
    },
    tsdb: { enabled: true, writable: true },
    fleet: { total_servers: 20, online_servers: 18, offline_servers: 2, paired_devices: 20 },
    openwrt_ingest: {
        reports_ok: 1520,
        reports_failed: 3,
        busy_retries: 7,
        noop_profile_skips: 410,
    },
    upgrade_diagnostics: [
        {
            server_id: 16,
            attempts: 5,
            last_status: "failed",
            last_reason: "grace_expired_noncompliant",
            in_progress: false,
            cooldown_until: new Date(Date.now() + 120_000).toISOString(),
        },
        {
            server_id: 8,
            attempts: 1,
            last_status: "upgraded",
            last_reason: "",
            in_progress: false,
        },
    ],
}

beforeEach(() => {
    vi.mocked(v2).mockReset()
})

afterEach(() => {
    cleanup()
})

test("SystemHealthCard fetches on mount and renders WAL, heap, TSDB, ingest and stuck upgrades", async () => {
    vi.mocked(v2).mockResolvedValueOnce(sampleHealth)

    render(<SystemHealthCard />)

    await screen.findByText("WAL")
    expect(v2).toHaveBeenCalledTimes(1)
    expect(v2).toHaveBeenCalledWith("system/health")

    expect(screen.getByTestId("sqlite-wal-size").textContent).toContain("WAL 2.0 MB")
    expect(screen.getByTestId("go-heap-usage").textContent).toContain("64.3 MB / 512 MB")
    expect(screen.getByText("可写")).toBeTruthy()
    expect(screen.getByTestId("openwrt-ingest-summary").textContent).toContain("成功 1520")
    expect(screen.getByTestId("openwrt-ingest-summary").textContent).toContain("跳过 410")

    const alerts = screen.getByTestId("upgrade-alerts")
    expect(alerts.textContent).toContain("Server #16")
    expect(alerts.textContent).toContain("5")
    expect(alerts.textContent).toContain("grace_expired_noncompliant")
    expect(alerts.textContent).not.toContain("Server #8")

    // Refresh button triggers a second fetch and renders updated values.
    vi.mocked(v2).mockResolvedValueOnce({
        ...sampleHealth,
        tsdb: { enabled: true, writable: false },
        upgrade_diagnostics: [],
        sqlite: { ...sampleHealth.sqlite, wal_bytes: 0 },
    })
    await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "刷新" }))
    })
    await waitFor(() => expect(v2).toHaveBeenCalledTimes(2))
    await screen.findByText("只读")
    expect(screen.getByTestId("sqlite-wal-size").textContent).toContain("WAL 0 MB")
    expect(screen.queryByTestId("upgrade-alerts")).toBeNull()
})

test("SystemHealthCard degrades gracefully when unavailable and recovers on retry", async () => {
    vi.mocked(v2).mockRejectedValueOnce(new Error("403"))
    render(<SystemHealthCard />)

    await screen.findByText("系统健康接口暂不可用，请稍后重试。")

    vi.mocked(v2).mockResolvedValueOnce({
        ...sampleHealth,
        tsdb: { enabled: false, writable: false },
        openwrt_ingest: {
            reports_ok: 1,
            reports_failed: 0,
            busy_retries: 0,
            no_op_profile_skips: 9,
        },
        runtime: { ...sampleHealth.runtime, go_mem_limit_mb: 0 },
    })
    await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "刷新" }))
    })

    await screen.findByText("WAL")
    expect(screen.queryByText("系统健康接口暂不可用，请稍后重试。")).toBeNull()
    expect(screen.getByText("未启用")).toBeTruthy()
    expect(screen.getByTestId("go-heap-usage").textContent).toContain("∞")
    expect(screen.getByTestId("openwrt-ingest-summary").textContent).toContain("跳过 9")
})
