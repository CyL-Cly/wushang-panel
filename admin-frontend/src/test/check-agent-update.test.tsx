import { v2 } from "@/api/v2"
import { CheckAgentUpdate, CheckAllAgentUpdates } from "@/components/check-agent-update"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { toast } from "sonner"
import { afterEach, expect, it, vi } from "vitest"

vi.mock("@/api/v2", () => ({ v2: vi.fn() }))
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }))

class MockWebSocket {
    static instances: MockWebSocket[] = []
    readyState = 0
    onopen: ((event: Event) => void) | null = null
    onmessage: ((event: MessageEvent) => void) | null = null
    onclose: ((event: CloseEvent) => void) | null = null
    onerror: ((event: Event) => void) | null = null

    constructor(readonly url: string) {
        MockWebSocket.instances.push(this)
    }

    close() {
        this.readyState = 3
    }

    open() {
        this.readyState = 1
        this.onopen?.(new Event("open"))
    }

    message(frame: unknown) {
        this.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent)
    }

    serverClose() {
        this.readyState = 3
        this.onclose?.(new CloseEvent("close"))
    }
}

afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
    MockWebSocket.instances = []
})

function card(name: string) {
    return screen.getByText(name).closest("[data-state]") as HTMLElement
}

it("checks only the selected device after confirmation and distinguishes the update request from completion", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true)
    vi.mocked(v2).mockResolvedValue({ status: "requested", latest: "2.3.0" })
    render(<CheckAgentUpdate id={13} name="111" />)
    const button = screen.getByRole("button", { name: "检查更新" })
    fireEvent.click(button)
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("111"))
    expect(v2).not.toHaveBeenCalled()
    fireEvent.click(button)
    expect((button as HTMLButtonElement).disabled).toBe(true)
    expect(v2).toHaveBeenCalledWith("servers/13/check-update", {})
    await waitFor(() =>
        expect(toast).toHaveBeenCalledWith("111", {
            description: expect.stringContaining("2.3.0，已请求本机更新"),
        }),
    )
})

it("shows one card per server and updates each card as websocket results arrive", async () => {
    vi.stubGlobal("WebSocket", MockWebSocket)
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true)
    vi.mocked(v2).mockResolvedValue({ id: "batch", total: 3 })
    const mutate = vi.fn()
    const servers = [
        { id: 1, name: "甲", host: { version: "2.1.0" } },
        { id: 2, name: "乙", host: { version: "2.1.0" } },
        { id: 3, name: "丙", host: { version: "2.1.0" } },
    ]
    const onResult = vi.fn()
    render(<CheckAllAgentUpdates servers={servers} mutate={mutate} onResult={onResult} />)
    const button = screen.getByRole("button", { name: "全部检查更新" })
    fireEvent.click(button)
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("3 台"))
    expect(MockWebSocket.instances).toHaveLength(0)
    expect(v2).not.toHaveBeenCalled()

    fireEvent.click(button)
    const socket = MockWebSocket.instances[0]
    expect(socket.url).toMatch(/\/api\/v2\/ws\/update-checks$/)
    // 批次一启动，每台服务器就有一张卡片，初始为“等待下发更新”。
    expect(card("甲").dataset.state).toBe("pending")
    expect(card("乙").dataset.state).toBe("pending")
    expect(card("丙").dataset.state).toBe("pending")
    expect(screen.getAllByText("等待下发更新")).toHaveLength(3)

    await act(async () => {
        socket.open()
    })
    await waitFor(() =>
        expect(v2).toHaveBeenCalledWith("servers/check-update", { id: expect.any(String) }),
    )
    const batch = (vi.mocked(v2).mock.calls[0][1] as { id: string }).id
    await waitFor(() =>
        expect(screen.getByRole("button", { name: "检查中… 0/3", hidden: true })).toHaveProperty(
            "disabled",
            true,
        ),
    )

    // 后端每返回一台就通过 WSS 推送一条，对应卡片立即切换状态。
    act(() =>
        socket.message({
            type: "update-check",
            id: batch,
            server_id: 2,
            name: "乙",
            status: "offline",
            done: 1,
            total: 3,
        }),
    )
    expect(card("乙").dataset.state).toBe("offline")
    expect(screen.getByText("设备离线")).toBeTruthy()
    expect(card("甲").dataset.state).toBe("pending")
    expect(screen.getByRole("button", { name: "检查中… 1/3", hidden: true })).toHaveProperty(
        "disabled",
        true,
    )
    expect(toast).not.toHaveBeenCalled()
    expect(mutate).not.toHaveBeenCalled()

    // 其他批次的推送被忽略。
    act(() =>
        socket.message({
            type: "update-check",
            id: "another-batch",
            server_id: 9,
            name: "别人",
            status: "current",
            latest: "2.3.0",
            done: 1,
            total: 1,
        }),
    )
    expect(screen.queryByText("别人")).toBeNull()

    act(() => {
        socket.message({
            type: "update-check",
            id: batch,
            server_id: 3,
            name: "丙",
            status: "current",
            latest: "2.3.0",
            done: 2,
            total: 3,
        })
        socket.message({
            type: "update-check",
            id: batch,
            server_id: 1,
            name: "甲",
            status: "requested",
            latest: "2.2.0",
            done: 3,
            total: 3,
        })
    })
    expect(card("丙").dataset.state).toBe("current")
    expect(screen.getByText("未检测到新版本")).toBeTruthy()
    expect(card("甲").dataset.state).toBe("requested")
    expect(onResult).toHaveBeenCalledWith(
        { id: 1, name: "甲", status: "requested", latest: "2.2.0" },
        "2.1.0",
    )
    expect(screen.getByText("已下发更新")).toBeTruthy()
    expect(screen.getByText("已请求本机升级到 2.2.0，等待重连后核对版本。")).toBeTruthy()
    expect(toast).not.toHaveBeenCalled()

    act(() => socket.message({ type: "update-check-done", id: batch, done: 3, total: 3 }))
    const [title, options] = vi.mocked(toast).mock.calls[0] as [string, { description: string }]
    expect(title).toContain("3 台")
    expect(options.description).toContain("已下发更新（1）：甲")
    expect(options.description).toContain("离线 1")
    expect(options.description).toContain("未检测到新版本 1")
    expect(mutate).toHaveBeenCalled()
    expect(socket.readyState).toBe(3)
    expect(screen.getByRole("button", { name: "全部检查更新", hidden: true })).toHaveProperty(
        "disabled",
        false,
    )
})

it("marks a dispatched server as successfully updated once its version rises", async () => {
    vi.stubGlobal("WebSocket", MockWebSocket)
    vi.spyOn(window, "confirm").mockReturnValue(true)
    vi.mocked(v2).mockResolvedValue({ id: "batch", total: 1 })
    const { rerender } = render(
        <CheckAllAgentUpdates servers={[{ id: 1, name: "甲", host: { version: "2.1.0" } }]} />,
    )
    fireEvent.click(screen.getByRole("button", { name: "全部检查更新" }))
    const socket = MockWebSocket.instances[0]
    await act(async () => socket.open())
    await waitFor(() => expect(v2).toHaveBeenCalled())
    const batch = (vi.mocked(v2).mock.calls[0][1] as { id: string }).id
    act(() => {
        socket.message({
            type: "update-check",
            id: batch,
            server_id: 1,
            name: "甲",
            status: "requested",
            latest: "2.2.0",
            done: 1,
            total: 1,
        })
        socket.message({ type: "update-check-done", id: batch, done: 1, total: 1 })
    })
    expect(card("甲").dataset.state).toBe("requested")

    // 设备升级并重连后，列表里的版本号升高，卡片转为“已成功更新”。
    rerender(<CheckAllAgentUpdates servers={[{ id: 1, name: "甲", host: { version: "2.2.0" } }]} />)
    expect(card("甲").dataset.state).toBe("updated")
    expect(screen.getByText("已成功更新")).toBeTruthy()
    expect(screen.getByText("已升级到 2.2.0（原 2.1.0）。")).toBeTruthy()
})

it("fills unreturned servers when the stream drops mid-batch", async () => {
    vi.stubGlobal("WebSocket", MockWebSocket)
    vi.spyOn(window, "confirm").mockReturnValue(true)
    vi.mocked(v2).mockResolvedValue({ id: "batch", total: 2 })
    const mutate = vi.fn()
    render(
        <CheckAllAgentUpdates
            servers={[
                { id: 1, name: "甲" },
                { id: 2, name: "乙" },
            ]}
            mutate={mutate}
        />,
    )
    fireEvent.click(screen.getByRole("button", { name: "全部检查更新" }))
    const socket = MockWebSocket.instances[0]
    await act(async () => socket.open())
    await waitFor(() => expect(v2).toHaveBeenCalled())
    const batch = (vi.mocked(v2).mock.calls[0][1] as { id: string }).id
    act(() =>
        socket.message({
            type: "update-check",
            id: batch,
            server_id: 1,
            name: "甲",
            status: "current",
            latest: "2.3.0",
            done: 1,
            total: 2,
        }),
    )
    act(() => socket.serverClose())
    const [title, options] = vi.mocked(toast).mock.calls[0] as [string, { description: string }]
    expect(title).toContain("2 台")
    expect(options.description).toContain("未检测到新版本 1")
    expect(options.description).toContain("未收到结果 1")
    expect(card("乙").dataset.state).toBe("unknown")
    expect(mutate).toHaveBeenCalled()
})

it("reports an error when the realtime channel cannot be opened", () => {
    vi.stubGlobal("WebSocket", MockWebSocket)
    vi.spyOn(window, "confirm").mockReturnValue(true)
    const mutate = vi.fn()
    render(<CheckAllAgentUpdates servers={[{ id: 1, name: "甲" }]} mutate={mutate} />)
    fireEvent.click(screen.getByRole("button", { name: "全部检查更新" }))
    act(() => MockWebSocket.instances[0].serverClose())
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith("全部检查更新失败", {
        description: expect.stringContaining("WebSocket"),
    })
    expect(screen.getByRole("button", { name: "全部检查更新" })).toHaveProperty("disabled", false)
    expect(mutate).not.toHaveBeenCalled()
})

it("disables the batch button when there are no servers", () => {
    render(<CheckAllAgentUpdates servers={[]} />)
    expect(
        (screen.getByRole("button", { name: "全部检查更新" }) as HTMLButtonElement).disabled,
    ).toBe(true)
})

it("reports a rejected old Agent as requiring a security update", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true)
    vi.mocked(v2).mockResolvedValue({ status: "upgrade_required" })
    render(<CheckAgentUpdate id={13} name="legacy" />)
    fireEvent.click(screen.getByRole("button"))
    await waitFor(() => expect(toast).toHaveBeenCalledWith("legacy", {
        description: expect.stringContaining("已禁止正常业务"),
    }))
})

it("reports a 426 against the checked version and shows the upgrade instructions", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true)
    const message = "426 · Linux 2.4.0 · 安装最新版 Agent 后重试。"
    vi.mocked(v2).mockRejectedValue(Object.assign(new Error(message), { status: 426 }))
    const onResult = vi.fn()
    render(<CheckAgentUpdate id={9} name="node" version="2.3.9" onResult={onResult} />)
    fireEvent.click(screen.getByRole("button"))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("node", { description: message }))
    expect(onResult).toHaveBeenCalledWith(
        { id: 9, name: "node", status: "upgrade_required" },
        "2.3.9",
    )
})
