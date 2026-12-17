import { v2 } from "@/api/v2"
import { InstallQwenWork, installMessages } from "@/components/install-qwenwork"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { toast } from "sonner"
import { afterEach, expect, it, vi } from "vitest"

vi.mock("@/api/v2", () => ({ v2: vi.fn() }))
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }))

afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.clearAllMocks()
})

it("confirms a single device, submits only an ID, then polls until the installer exits", async () => {
    vi.useFakeTimers()
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true)
    vi.mocked(v2)
        .mockResolvedValueOnce({ status: "pending" })
        .mockResolvedValueOnce({ status: "pending" })
        .mockResolvedValueOnce({ status: "ok" })
    render(<InstallQwenWork id={8} name="设备 A" />)
    const button = screen.getByRole("button", { name: "安装千问办公" }) as HTMLButtonElement
    fireEvent.click(button)
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("设备 A"))
    expect(v2).not.toHaveBeenCalled()
    await act(async () => {
        fireEvent.click(button)
    })
    const { id } = vi.mocked(v2).mock.calls[0][1] as { id: string }
    expect(id).toHaveLength(36)
    expect(v2).toHaveBeenCalledWith("servers/8/install-qwenwork", { id })
    expect(button.disabled).toBe(true)
    expect(toast).toHaveBeenLastCalledWith("设备 A", { description: installMessages.pending })
    await act(async () => {
        await vi.advanceTimersByTimeAsync(8000)
    })
    expect(v2).toHaveBeenLastCalledWith("servers/8/operations/" + id)
    expect(toast).toHaveBeenLastCalledWith("设备 A", { description: installMessages.ok })
    expect(button.disabled).toBe(false)
})
