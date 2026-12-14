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
    vi.unstubAllGlobals()
    MockWebSocket.instances = []
})

describe("paused manual monitor refresh", () => {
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
