import { cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, expect, test, vi } from "vitest"

import PairDevice from "@/components/pair-device"
import { copyToClipboard } from "@/lib/utils"

vi.mock("@/lib/utils", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/utils")>()),
    copyToClipboard: vi.fn().mockResolvedValue(undefined),
}))
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }))

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
})

function openPairing() {
    render(<PairDevice />)
    fireEvent.click(screen.getByRole("button", { name: /添加服务器/ }))
    return within(screen.getByRole("dialog"))
}

test("shows the upgrade response inline, then clears the warning on retry", async () => {
    const problem = {
        message: "此设备需要升级。",
        minimum_agent_versions: { windows: "2.4.5" },
    }
    const request = vi
        .fn()
        .mockResolvedValueOnce(Response.json(problem, { status: 426 }))
        .mockResolvedValueOnce(new Response(null, { status: 409 }))
    vi.stubGlobal("fetch", request)
    const dialog = openPairing()
    fireEvent.change(dialog.getByPlaceholderText("服务器名称"), { target: { value: "workstation" } })
    const submit = dialog.getByRole("button", { name: "生成安装命令" })
    fireEvent.click(submit)
    const warning = await dialog.findByRole("alert")
    expect(warning.textContent).toContain("此设备需要升级。")
    expect(warning.textContent).toContain("Windows 2.4.5")
    expect(warning.textContent).toContain("重试")
    fireEvent.click(submit)
    expect(dialog.queryByRole("alert")).toBeNull()
})

test("reads a device report locally and copies only the version guide and next steps", () => {
    const request = vi.fn()
    vi.stubGlobal("fetch", request)
    const dialog = openPairing()
    fireEvent.click(dialog.getByText(/配对报 426/))
    expect(dialog.getByText(/先核对面板地址/)).toBeTruthy()
    const input = dialog.getByLabelText("设备端 426 响应")
    fireEvent.change(input, { target: { value: "invalid" } })
    expect(dialog.getByRole("alert").textContent).toContain("JSON")
    const report = { message: "设备提示", minimum_agent_versions: { openwrt: "2.4.6" } }
    fireEvent.change(input, { target: { value: JSON.stringify(report) } })
    expect(dialog.getByRole("alert").textContent).toContain("设备提示")
    fireEvent.click(dialog.getByRole("button", { name: "复制升级说明" }))
    const copied = vi.mocked(copyToClipboard).mock.calls[0][0]
    expect(copied).toContain("OpenWrt 2.4.6")
    expect(copied).toContain("重新生成安装命令")
    expect(copied).not.toContain("设备提示")
    expect(request).not.toHaveBeenCalled()
})
