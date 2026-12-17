import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { toast } from "sonner"
import { afterEach, expect, it, vi } from "vitest"

import { v2 } from "@/api/v2"
import { CheckAgentUpdate } from "@/components/check-agent-update"

vi.mock("@/api/v2", () => ({ v2: vi.fn() }))
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }))
afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.clearAllMocks()
})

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
