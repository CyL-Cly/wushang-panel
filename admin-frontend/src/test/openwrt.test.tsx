import { type OpenWrtClient, type WolStatus, clientLabel } from "@/api/openwrt"
import OpenWrtPage from "@/routes/openwrt"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { SWRConfig } from "swr"
import { afterEach, expect, test, vi } from "vitest"

const mac = "02:11:22:33:44:ab"
const client = { mac, hostname: "studio", ip: "192.0.2.8" }
const base = "/api/v2/servers/7/openwrt"
const addLabel = "添加到远程开机"

function mount({
    clients = [client],
    wol = { available: true, targets: [] },
    write = () => new Response(null, { status: 204 }),
}: {
    clients?: OpenWrtClient[]
    wol?: WolStatus | Response
    write?: () => Response | Promise<Response>
} = {}) {
    const writes: { url: string; method?: string; body: unknown }[] = []
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        if (init.method === "GET") {
            if (url === base + "/clients") return Response.json({ clients })
            if (url === base + "/wol") return wol instanceof Response ? wol : Response.json(wol)
            throw new Error("unexpected request")
        }
        writes.push({ url, method: init.method, body: JSON.parse(String(init.body)) })
        return write()
    })
    render(
        <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
            <MemoryRouter initialEntries={["/dashboard/server/7/openwrt"]}>
                <Routes>
                    <Route path="/dashboard/server/:id/openwrt" element={<OpenWrtPage />} />
                </Routes>
            </MemoryRouter>
        </SWRConfig>,
    )
    return writes
}

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
})

test("uses a trimmed alias, then hostname, reported name, or MAC", () => {
    expect(clientLabel({ ...client, alias: "  书房电脑  " })).toBe("书房电脑")
    expect(clientLabel({ ...client, alias: "  " })).toBe("studio")
    expect(clientLabel({ mac, name: "PC" })).toBe("PC")
    expect(clientLabel({ mac })).toBe(mac)
})

test.each([
    ["openwrt_offline", "路由器离线"],
    ["wol_unsupported", "不支持远程开机"],
    ["not_ready", "尚未就绪"],
])("shows %s guidance and keeps alias editing available", async (reason, hint) => {
    const writes = mount({ wol: { available: false, reason, message: "来自路由器的说明" } })
    expect(await screen.findByText(new RegExp(hint))).toBeTruthy()
    expect(screen.getByText("来自路由器的说明")).toBeTruthy()
    expect(screen.queryByText(/还没有开机目标/)).toBeNull()
    const button = await screen.findByRole("button", { name: addLabel })
    expect(button.hasAttribute("disabled")).toBe(true)
    fireEvent.click(button)
    fireEvent.click(screen.getByRole("button", { name: /编辑 studio/ }))
    expect(screen.getByLabelText("别名")).toBeTruthy()
    expect(writes).toHaveLength(0)
})

test("available and empty lists guide the first edit and one-click add with the saved name", async () => {
    const writes = mount()
    expect(await screen.findByText("可用 · 已添加 0 台")).toBeTruthy()
    expect(screen.getByText(/还没有开机目标/)).toBeTruthy()
    expect(await screen.findByText(/还没有客户端别名/)).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: /编辑 studio/ }))
    const alias = screen.getByLabelText("别名")
    expect(document.activeElement).toBe(alias)
    fireEvent.change(alias, { target: { value: "  书房电脑 " } })
    fireEvent.change(screen.getByLabelText("分类"), { target: { value: " 电脑 " } })
    fireEvent.click(screen.getByRole("button", { name: "保存" }))
    expect(await screen.findByText("书房电脑")).toBeTruthy()
    expect(screen.getByText("电脑")).toBeTruthy()
    expect(screen.queryByText(/还没有客户端别名/)).toBeNull()

    fireEvent.click(screen.getByRole("button", { name: addLabel }))
    expect(await screen.findByText("已添加到远程开机")).toBeTruthy()
    expect(screen.queryByText(/还没有开机目标/)).toBeNull()
    expect(screen.getByText("可用 · 已添加 1 台")).toBeTruthy()
    expect(writes).toEqual([
        {
            url: `${base}/clients/${encodeURIComponent(mac)}/alias`,
            method: "PUT",
            body: { alias: "书房电脑", category: "电脑" },
        },
        { url: base + "/wol", method: "POST", body: { mac, name: "书房电脑" } },
    ])
})

test("recognizes saved targets by MAC across case and separator differences", async () => {
    const writes = mount({ wol: { targets: [{ mac: "02-11-22-33-44-AB" }] } })
    expect(await screen.findByText("已添加到远程开机")).toBeTruthy()
    expect(screen.queryByRole("button", { name: addLabel })).toBeNull()
    expect(writes).toHaveLength(0)
})

test("refreshes readiness and prevents multiple submissions while the add is pending", async () => {
    const wol = { available: false, reason: "not_ready", targets: [] }
    let finish!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => {
        finish = resolve
    })
    const writes = mount({ wol, write: () => pending })
    expect(await screen.findByText(/尚未就绪/)).toBeTruthy()
    wol.available = true
    fireEvent.click(screen.getByRole("button", { name: "刷新" }))
    expect(await screen.findByText(/可用 · 已添加 0 台/)).toBeTruthy()
    const add = screen.getByRole("button", { name: addLabel })
    fireEvent.click(add)
    fireEvent.click(add)
    expect(add.hasAttribute("disabled")).toBe(true)
    finish(new Response(null, { status: 204 }))
    expect(await screen.findByText("已添加到远程开机")).toBeTruthy()
    expect(writes).toHaveLength(1)
})

test("searches across clients and applies the action only to the matching MAC", async () => {
    const other = { mac: "02:11:22:33:44:cd", alias: "影音室", category: "电脑" }
    const writes = mount({ clients: [client, other] })
    expect(await screen.findByText("studio")).toBeTruthy()
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "电脑" } })
    expect(screen.queryByText("studio")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: addLabel }))
    expect(await screen.findByText("已添加到远程开机")).toBeTruthy()
    expect(writes[0].body).toEqual({ mac: other.mac, name: other.alias })
})

test("does not mistake a readiness conflict for a duplicate target", async () => {
    mount({
        write: () => Response.json({ error: "not_ready", message: "请稍后重试" }, { status: 409 }),
    })
    fireEvent.click(await screen.findByRole("button", { name: addLabel }))
    expect((await screen.findByRole("alert")).textContent).toBe("请稍后重试")
    expect(screen.queryByText("目标已存在")).toBeNull()
    expect(screen.getByText(/尚未就绪/)).toBeTruthy()
    expect(screen.getByRole("button", { name: addLabel }).hasAttribute("disabled")).toBe(true)
})

test.each([409, 400])("treats a duplicate response (%i) as already saved", async (status) => {
    const writes = mount({
        write: () =>
            status === 409
                ? new Response(null, { status })
                : Response.json({ error: "wol_target_exists", message: "目标已存在" }, { status }),
    })
    fireEvent.click(await screen.findByRole("button", { name: addLabel }))
    expect(await screen.findByText("目标已存在")).toBeTruthy()
    expect(screen.queryByRole("button", { name: addLabel })).toBeNull()
    expect(screen.queryByRole("alert")).toBeNull()
    expect(writes).toEqual([{ url: base + "/wol", method: "POST", body: { mac, name: "studio" } }])
})

test("shows WOL errors separately from the client list and the unavailable state", async () => {
    mount({ wol: Response.json({ error: "busy", message: "服务繁忙，请重试" }, { status: 503 }) })
    expect((await screen.findByRole("alert")).textContent).toContain("服务繁忙，请重试")
    expect(screen.getByText("studio")).toBeTruthy()
    expect(screen.getByRole("button", { name: addLabel }).hasAttribute("disabled")).toBe(true)
    expect(screen.queryByText(/还没有开机目标/)).toBeNull()
})

test("keeps the alias draft on failure, allows cancellation and retries failed additions", async () => {
    const writes = mount({
        write: () =>
            Response.json({ error: "invalid", message: "保存失败，请重试" }, { status: 422 }),
    })
    fireEvent.click(await screen.findByRole("button", { name: /编辑 studio/ }))
    fireEvent.change(screen.getByLabelText("别名"), { target: { value: "工作机" } })
    fireEvent.click(screen.getByRole("button", { name: "保存" }))
    expect(await screen.findByRole("alert")).toBeTruthy()
    expect(screen.getByDisplayValue("工作机")).toBeTruthy()
    fireEvent.keyDown(screen.getByLabelText("别名"), { key: "Escape" })
    expect(screen.queryByRole("alert")).toBeNull()

    const add = screen.getByRole("button", { name: addLabel })
    fireEvent.click(add)
    expect((await screen.findByRole("alert")).textContent).toBe("保存失败，请重试")
    await waitFor(() => expect(add.hasAttribute("disabled")).toBe(false))
    expect(writes).toHaveLength(2)
    expect(writes[1].body).toEqual({ mac, name: "studio" })
})
