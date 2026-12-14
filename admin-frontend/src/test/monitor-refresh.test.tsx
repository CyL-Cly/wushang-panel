import { act, renderHook } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { useMonitor } from "../hooks/useMonitor"
import type { Live } from "../lib/task"

class MockWebSocket {
    static instances: MockWebSocket[] = []
    readonly sent: string[] = []
    readyState = 0
    onopen: ((event: Event) => void) | null = null
    onclose: ((event: CloseEvent) => void) | null = null
    onmessage: ((event: MessageEvent) => void) | null = null

    constructor(readonly url: string) {
        MockWebSocket.instances.push(this)
    }

    send(data: string) {
        this.sent.push(data)
    }

    close() {
        this.readyState = 3
        this.onclose?.(new CloseEvent("close"))
    }

    open() {
        this.readyState = 1
        this.onopen?.(new Event("open"))
    }

    message(frame: Live) {
        this.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent)
    }

    unsubscribeCount() {
        return this.sent.filter((data) => {
            const message = JSON.parse(data)
            return Array.isArray(message.topics) && message.topics.length === 0
        }).length
    }
}

function table(at: number): Live["tables"][keyof Live["tables"]] {
    return {
        at,
        revision: at,
        rows: {
            row: { key: "row", metrics: { cpu: at } },
        },
    }
}

function frame(tables: Live["tables"]): Live {
    return {
        at: 1,
        session: "local-session",
        name: "local-server",
        hello: { platform: "test" },
        host: { version: "test", arch: "test", mem_total: 1 },
        state: { net_in_speed: 1, net_out_speed: 2 },
        tables,
    }
}

function renderPausedMonitor() {
    const rendered = renderHook(() => useMonitor("1/", "processes", 0, false))
    const socket = MockWebSocket.instances.at(-1)!
    act(() => socket.open())
    socket.sent.length = 0
    return { ...rendered, socket }
}

afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    MockWebSocket.instances = []
})

describe("visibility-aware subscriptions", () => {
    it("records combined disk and network throughput for the resource strip", () => {
        vi.stubGlobal("WebSocket", MockWebSocket)
        const { result, unmount } = renderHook(() => useMonitor("1/", "processes", 1, false))
        const socket = MockWebSocket.instances[0]
        act(() => socket.open())
        act(() =>
            socket.message(
                frame({
                    performance: {
                        at: 123,
                        revision: 1,
                        rows: {
                            "disk:a": {
                                key: "disk:a",
                                metrics: { read: 1024, write: 0, busy: 12 },
                            },
                            "disk:b": { key: "disk:b", metrics: { read: 0, write: 200, busy: 7 } },
                        },
                    },
                }),
            ),
        )
        const devices = result.current.history[0].devices
        expect(devices["summary:disk"]).toEqual({ read: 1024, write: 200, io: 1224, busy: 12 })
        expect(devices["summary:net"]).toEqual({ rx: 1, tx: 2, io: 3 })
        unmount()
    })

    it("keeps the same socket and topics active past 30 seconds and restores the chosen interval", () => {
        vi.useFakeTimers()
        vi.stubGlobal("WebSocket", MockWebSocket)
        const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible")
        const { unmount, rerender } = renderHook(
            (n: number) => useMonitor("1/", "processes", n, false),
            { initialProps: 1 },
        )
        const socket = MockWebSocket.instances[0]
        const latest = () => JSON.parse(socket.sent.at(-1)!)
        act(() => socket.open())
        expect(latest().seconds).toBe(1)
        visibility.mockReturnValue("hidden")
        act(() => {
            document.dispatchEvent(new Event("visibilitychange"))
        })
        expect(latest().seconds).toBe(5)
        act(() => vi.advanceTimersByTime(60000))
        expect(latest()).toMatchObject({ topics: ["processes", "performance"], seconds: 5 })
        expect(socket.unsubscribeCount()).toBe(0)
        rerender(10)
        expect(latest().seconds).toBe(10)
        rerender(2)
        expect(latest().seconds).toBe(5)
        visibility.mockReturnValue("visible")
        act(() => {
            document.dispatchEvent(new Event("visibilitychange"))
        })
        expect(latest().seconds).toBe(2)
        expect(MockWebSocket.instances).toHaveLength(1)
        unmount()
    })

    it("starts hidden at five seconds and keeps pause on return", () => {
        vi.stubGlobal("WebSocket", MockWebSocket)
        const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden")
        const { unmount, rerender } = renderHook(
            (n: number) => useMonitor("1/", "services", n, false),
            { initialProps: 1 },
        )
        const socket = MockWebSocket.instances[0]
        act(() => socket.open())
        expect(JSON.parse(socket.sent[0])).toMatchObject({ topics: ["services"], seconds: 5 })
        rerender(0)
        visibility.mockReturnValue("visible")
        act(() => {
            document.dispatchEvent(new Event("visibilitychange"))
        })
        expect(JSON.parse(socket.sent.at(-1)!).topics).toEqual([])
        unmount()
    })
})

describe("paused manual monitor refresh", () => {
    it("does not cancel a resumed stream when a manual request is outstanding", () => {
        vi.useFakeTimers()
        vi.stubGlobal("WebSocket", MockWebSocket)
        const { result, rerender, unmount } = renderHook(
            (n: number) => useMonitor("1/", "processes", n, false),
            { initialProps: 0 },
        )
        const socket = MockWebSocket.instances[0]
        act(() => socket.open())
        socket.sent.length = 0
        act(() => result.current.refresh())
        rerender(2)
        act(() => socket.message(frame({ processes: table(1), performance: table(1) })))
        act(() => vi.advanceTimersByTime(15000))
        expect(socket.unsubscribeCount()).toBe(0)
        expect(JSON.parse(socket.sent.at(-1)!).seconds).toBe(2)
        unmount()
    })

    it("waits for every requested topic before unsubscribing", () => {
        vi.stubGlobal("WebSocket", MockWebSocket)
        const { result, socket, unmount } = renderPausedMonitor()

        act(() => result.current.refresh())
        expect(JSON.parse(socket.sent[0])).toMatchObject({
            topics: ["processes", "performance"],
            refresh: true,
        })

        act(() => socket.message(frame({ processes: table(1) })))
        expect(socket.unsubscribeCount()).toBe(0)
        expect(result.current.live?.tables.processes).toBeDefined()
        expect(result.current.live?.tables.performance).toBeUndefined()

        act(() => socket.message(frame({ performance: table(2) })))
        expect(socket.unsubscribeCount()).toBe(1)
        expect(result.current.live?.tables.processes).toBeDefined()
        expect(result.current.live?.tables.performance).toBeDefined()
        unmount()
    })

    it("unsubscribes after the refresh timeout if a topic never arrives", () => {
        vi.useFakeTimers()
        vi.stubGlobal("WebSocket", MockWebSocket)
        const { result, socket, unmount } = renderPausedMonitor()

        act(() => result.current.refresh())
        act(() => socket.message(frame({ processes: table(1) })))
        expect(socket.unsubscribeCount()).toBe(0)

        act(() => vi.advanceTimersByTime(15000))
        expect(socket.unsubscribeCount()).toBe(1)
        unmount()
    })
})
