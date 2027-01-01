import { v2 } from "@/api/v2"
import AccessIpsPage from "@/routes/access-ips"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { SWRConfig } from "swr"
import { afterEach, expect, test, vi } from "vitest"

vi.mock("@/api/v2", async (original) => ({
    ...(await original<typeof import("@/api/v2")>()),
    v2: vi.fn(),
}))

const request = vi.mocked(v2)
const firstPage = {
    data: {
        rows: [{ ip: "192.0.2.5", region: "深圳", visits: 1120 }],
        total: 24438,
        visits: 2055682,
    },
}
const settingsWarning = {
    data: {
        setting: {
            warning: "部分日志无法读取或格式不支持（格式不匹配 2：access.log、trap80.log）",
        },
    },
}

function mockRequests(pageResp: unknown, settingsResp: unknown = settingsWarning) {
    request.mockImplementation(async (path: string) =>
        path.endsWith("/access-ips/settings") ? settingsResp : pageResp,
    )
}

function renderPage() {
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <MemoryRouter initialEntries={["/dashboard/server/7/access-ips"]}>
                <Routes>
                    <Route path="/dashboard/server/:id/access-ips" element={<AccessIpsPage />} />
                </Routes>
            </MemoryRouter>
        </SWRConfig>,
    )
}

afterEach(() => {
    cleanup()
    vi.useRealTimers()
    request.mockReset()
})

test("summarizes the page and exposes the sampled log files on demand", async () => {
    mockRequests(firstPage)
    renderPage()
    expect(await screen.findByText("1 / 24,438")).toBeTruthy()
    expect(screen.getByText("1,120 / 2,055,682")).toBeTruthy()
    expect(await screen.findByText("日志告警")).toBeTruthy()
    const badge = screen.getByText("格式不匹配 2")
    const details = badge.closest("details")!
    expect(details.open).toBe(false)
    fireEvent.click(badge)
    expect(details.open).toBe(true)
    expect(details.textContent).toContain("access.log")
    expect(details.textContent).toContain("trap80.log")
})

test("debounces typing on page two into a single page-one search and cancels a pending edit on reset", async () => {
    mockRequests(firstPage)
    renderPage()
    fireEvent.click(await screen.findByRole("button", { name: "下一页" }))
    await screen.findByDisplayValue("2")
    expect(request).toHaveBeenCalledWith("servers/7/access-ips?page=2")
    request.mockClear()
    request.mockResolvedValueOnce({ data: { rows: [], total: 0 } })
    vi.useFakeTimers()
    const input = screen.getByRole("searchbox")
    fireEvent.change(input, { target: { value: "192" } })
    act(() => vi.advanceTimersByTime(150))
    fireEvent.change(input, { target: { value: " 192.0.2 " } })
    act(() => vi.advanceTimersByTime(299))
    expect(request).not.toHaveBeenCalled()
    await act(async () => {
        await vi.advanceTimersByTimeAsync(1)
    })
    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith("servers/7/access-ips?page=1&ip=192.0.2")
    expect(screen.getByText("没有匹配的访问 IP")).toBeTruthy()
    fireEvent.change(input, { target: { value: "香港" } })
    fireEvent.click(screen.getByRole("button", { name: "清除筛选" }))
    await act(async () => {
        await vi.advanceTimersByTimeAsync(500)
    })
    expect(request).toHaveBeenCalledTimes(2)
    expect(request).toHaveBeenLastCalledWith("servers/7/access-ips?page=1")
    expect(screen.getByText("192.0.2.5")).toBeTruthy()
    expect(screen.queryByText("清除筛选")).toBeNull()
})

test("filters by region immediately and keeps a legacy warning readable", async () => {
    mockRequests(firstPage, { data: { setting: { warning: "日志读取失败" } } })
    renderPage()
    expect((await screen.findByRole("alert")).textContent).toBe("日志读取失败")
    fireEvent.click(screen.getByRole("button", { name: "筛选地区 深圳" }))
    await screen.findByText("本页 / 筛选结果")
    expect(request).toHaveBeenCalledWith("servers/7/access-ips?page=1&region=%E6%B7%B1%E5%9C%B3")
})

test("jumps directly to a distant page without fetching the intermediate rows", async () => {
    request
        .mockImplementationOnce(async () => firstPage)
        .mockImplementationOnce(async () => settingsWarning)
        .mockResolvedValueOnce({
            data: { rows: [{ ip: "2001:db8::7", visits: 9 }], total: 24438 },
        })
    renderPage()
    const page = await screen.findByRole("spinbutton", { name: "跳转页码" })
    fireEvent.change(page, { target: { value: "489" } })
    fireEvent.click(screen.getByRole("button", { name: "跳转" }))
    expect(await screen.findByText("2001:db8::7")).toBeTruthy()
    expect(screen.getByText("9 / —")).toBeTruthy()
    expect(request).toHaveBeenLastCalledWith("servers/7/access-ips?page=489")
    expect(screen.getByRole("button", { name: "下一页" }).hasAttribute("disabled")).toBe(true)
})

test("distinguishes an unexpected response from an empty page", async () => {
    mockRequests({}, {})
    renderPage()
    expect((await screen.findByRole("alert")).textContent).toContain("加载失败")
    expect(screen.queryByText("无告警")).toBeNull()
    expect(screen.queryByText("暂无访问记录")).toBeNull()
})
