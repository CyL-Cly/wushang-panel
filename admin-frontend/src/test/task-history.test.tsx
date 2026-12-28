import { v2 } from "@/api/v2"
import { SystemChart } from "@/components/task-charts"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { expect, it, vi } from "vitest"

vi.mock("@/api/v2", () => ({ v2: vi.fn() }))

it("queries the recent hour at full density and keeps earlier hours scrollable", async () => {
    const now = Date.now()
    vi.mocked(v2).mockImplementation(async (path) => {
        const recent = path.endsWith("period=1h")
        const end = recent ? now : now - 3_600_000
        const step = recent ? 30_000 : 180_000
        const data_points = [3, 2, 1].map((value) => ({ ts: end - value * step, value }))
        return { success: true, data: { data_points } }
    })
    const { container } = render(
        <SystemChart
            base="nodes/7/"
            paused
            hidden={false}
            metric="cpu"
            compare=""
            onCompare={vi.fn()}
        />,
    )
    const slider = screen.getByLabelText("时间偏移") as HTMLInputElement
    expect(slider.min).toBe("-82800")
    expect(v2).toHaveBeenCalledWith("nodes/7/history?metric=cpu&period=1h")
    await waitFor(() => expect(container.querySelectorAll(".tm-line")).toHaveLength(1))
    fireEvent.change(slider, { target: { value: "-3600" } })
    expect(v2).toHaveBeenCalledWith("nodes/7/history?metric=cpu&period=1d&max_points=1200")
    await waitFor(() => expect(container.querySelectorAll(".tm-line")).toHaveLength(1))
    fireEvent.change(slider, { target: { value: "0" } })
    expect(v2).toHaveBeenLastCalledWith("nodes/7/history?metric=cpu&period=1h")
    await waitFor(() => expect(container.querySelectorAll(".tm-line")).toHaveLength(1))
})
