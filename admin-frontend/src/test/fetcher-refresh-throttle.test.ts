import { afterEach, beforeEach, expect, test, vi } from "vitest"

const realFetch = globalThis.fetch
const BASE = Date.parse("2026-06-01T00:00:00.000Z")

function setCookie(value: string) {
    Object.defineProperty(document, "cookie", { value, configurable: true })
}

function apiResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
    })
}

function listOk() {
    return apiResponse({ success: true, data: [] })
}

function refreshOk(expire?: string) {
    return apiResponse({ success: true, data: expire ? { expire } : null })
}

function isRefreshUrl(input: unknown): boolean {
    return String(input).includes("/api/v1/refresh-token")
}

beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE)
    setCookie("nz-jwt=session; nz-csrf=csrf-token")
    vi.resetModules()
})

afterEach(() => {
    globalThis.fetch = realFetch
    vi.useRealTimers()
    vi.restoreAllMocks()
})

test("P2-04: failed refresh never advances success throttle, retries after backoff and recovers inside lead window", async () => {
    const {
        FetcherMethod,
        REFRESH_MIN_RETRY_MS,
        fetcher,
        noteSessionExpiry,
    } = await import("../api/api")
    // Expiry is 9 minutes away — already inside the 10-minute renewal lead window.
    noteSessionExpiry(new Date(BASE + 9 * 60_000).toISOString())

    let refreshCalls = 0
    const refreshTimes: number[] = []
    globalThis.fetch = vi.fn(async (input: unknown) => {
        if (isRefreshUrl(input)) {
            refreshCalls += 1
            refreshTimes.push(Date.now())
            if (refreshCalls <= 2) {
                return apiResponse({ success: false, error: "database is locked" }, 500)
            }
            return refreshOk(new Date(Date.now() + 60 * 60_000).toISOString())
        }
        return listOk()
    }) as unknown as typeof fetch

    // Attempt 1 fails immediately; lastestRefreshTokenAt must NOT advance.
    await fetcher(FetcherMethod.GET, "/api/v1/server")
    await vi.advanceTimersByTimeAsync(0)
    expect(refreshCalls).toBe(1)

    // Backoff window (30s): no retry yet.
    await vi.advanceTimersByTimeAsync(REFRESH_MIN_RETRY_MS - 1)
    await fetcher(FetcherMethod.GET, "/api/v1/server")
    await vi.advanceTimersByTimeAsync(0)
    expect(refreshCalls).toBe(1)

    // At 30s retry #2 fires even though expiry (BASE+9m) is still >5m away —
    // retries must not re-gate on the pre-expiry lead window after a failure.
    await vi.advanceTimersByTimeAsync(1)
    await fetcher(FetcherMethod.GET, "/api/v1/server")
    await vi.advanceTimersByTimeAsync(0)
    expect(refreshCalls).toBe(2)
    expect(refreshTimes[1] - refreshTimes[0]).toBe(REFRESH_MIN_RETRY_MS)

    // Second failure doubles backoff to 60s.
    await vi.advanceTimersByTimeAsync(59_000)
    await fetcher(FetcherMethod.GET, "/api/v1/server")
    await vi.advanceTimersByTimeAsync(0)
    expect(refreshCalls).toBe(2)

    await vi.advanceTimersByTimeAsync(1_000)
    await fetcher(FetcherMethod.GET, "/api/v1/server")
    await vi.advanceTimersByTimeAsync(0)
    expect(refreshCalls).toBe(3)
    expect(refreshTimes[2] - refreshTimes[1]).toBe(60_000)

    // Attempt 3 succeeded and server returned expire = now + 1h: no further
    // refresh until that new expiry enters the lead window.
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    await fetcher(FetcherMethod.GET, "/api/v1/server")
    await vi.advanceTimersByTimeAsync(0)
    expect(refreshCalls).toBe(3)
})

test("P2-04: HTTP 200 with success:false is failure and does not overwrite session expiry", async () => {
    const { FetcherMethod, fetcher, noteSessionExpiry } = await import("../api/api")
    noteSessionExpiry(new Date(BASE + 5 * 60_000).toISOString())

    let refreshCalls = 0
    globalThis.fetch = vi.fn(async (input: unknown) => {
        if (isRefreshUrl(input)) {
            refreshCalls += 1
            if (refreshCalls === 1) {
                // Backend unauthorized() envelope is HTTP 200 + success:false,
                // with a poison expire field to prove failures ignore expire.
                return apiResponse({
                    success: false,
                    error: "ApiErrorUnauthorized",
                    data: { expire: new Date(BASE + 100 * 3_600_000).toISOString() },
                })
            }
            if (refreshCalls === 2) {
                return refreshOk()
            }
            return refreshOk(new Date(Date.now() + 3_600_000).toISOString())
        }
        return listOk()
    }) as unknown as typeof fetch

    await fetcher(FetcherMethod.GET, "/api/v1/server")
    await vi.advanceTimersByTimeAsync(0)
    expect(refreshCalls).toBe(1)

    // Only 10s after failure: still inside failure backoff (throttle not reset
    // in a way that hammers, and not advanced to 1h success throttle either).
    await vi.advanceTimersByTimeAsync(10_000)
    await fetcher(FetcherMethod.GET, "/api/v1/server")
    await vi.advanceTimersByTimeAsync(0)
    expect(refreshCalls).toBe(1)

    await vi.advanceTimersByTimeAsync(20_000)
    await fetcher(FetcherMethod.GET, "/api/v1/server")
    await vi.advanceTimersByTimeAsync(0)
    expect(refreshCalls).toBe(2)

    // Attempt 2 succeeded without expire. If failure #1 had overwritten
    // sessionExpiresAt with BASE+100h, no refresh would be due now. Since
    // sessionExpiresAt stayed BASE+5m (well inside lead window), the next call
    // past the 30s minimum post-success spacing must refresh again.
    await vi.advanceTimersByTimeAsync(31_000)
    await fetcher(FetcherMethod.GET, "/api/v1/server")
    await vi.advanceTimersByTimeAsync(0)
    expect(refreshCalls).toBe(3)
})

test("P2-04: network rejections use capped exponential backoff instead of silencing retries for 1h", async () => {
    const { FetcherMethod, REFRESH_MAX_RETRY_MS, fetcher } = await import("../api/api")

    let refreshCalls = 0
    const refreshTimes: number[] = []
    globalThis.fetch = vi.fn(async (input: unknown) => {
        if (isRefreshUrl(input)) {
            refreshCalls += 1
            refreshTimes.push(Date.now())
            throw new TypeError("network down")
        }
        return listOk()
    }) as unknown as typeof fetch

    const gaps: number[] = []
    for (let attempt = 1; attempt <= 6; attempt++) {
        await fetcher(FetcherMethod.GET, "/api/v1/server")
        await vi.advanceTimersByTimeAsync(0)
        expect(refreshCalls).toBe(attempt)
        if (attempt > 1) gaps.push(refreshTimes[attempt - 1] - refreshTimes[attempt - 2])

        // Step forward until just before the next backoff elapses.
        const nextExpected = Math.min(30_000 * 2 ** (attempt - 1), REFRESH_MAX_RETRY_MS)
        await vi.advanceTimersByTimeAsync(nextExpected - 1)
        await fetcher(FetcherMethod.GET, "/api/v1/server")
        await vi.advanceTimersByTimeAsync(0)
        expect(refreshCalls).toBe(attempt)
        await vi.advanceTimersByTimeAsync(1)
    }

    expect(gaps[0]).toBe(30_000)
    expect(gaps[1]).toBe(60_000)
    expect(gaps.at(-1)!).toBeLessThanOrEqual(REFRESH_MAX_RETRY_MS)
})

test("P2-04: concurrent fetches single-flight an in-flight refresh request", async () => {
    const { FetcherMethod, fetcher } = await import("../api/api")

    let releaseRefresh!: (r: Response) => void
    const pendingRefresh = new Promise<Response>((resolve) => {
        releaseRefresh = resolve
    })
    let refreshCalls = 0
    globalThis.fetch = vi.fn(async (input: unknown) => {
        if (isRefreshUrl(input)) {
            refreshCalls += 1
            return pendingRefresh
        }
        return listOk()
    }) as unknown as typeof fetch

    await Promise.all([
        fetcher(FetcherMethod.GET, "/api/v1/server"),
        fetcher(FetcherMethod.GET, "/api/v1/server"),
        fetcher(FetcherMethod.GET, "/api/v1/server"),
    ])
    expect(refreshCalls).toBe(1)

    releaseRefresh(refreshOk(new Date(BASE + 3_600_000).toISOString()))
    await vi.advanceTimersByTimeAsync(0)
    await fetcher(FetcherMethod.GET, "/api/v1/server")
    expect(refreshCalls).toBe(1)
})

test("P2-04: a hung refresh request aborts on timeout so refreshInFlight cannot wedge renewal", async () => {
    const { FetcherMethod, REFRESH_TIMEOUT_MS, fetcher } = await import("../api/api")

    let refreshCalls = 0
    globalThis.fetch = vi.fn((input: unknown, init?: RequestInit) => {
        if (isRefreshUrl(input)) {
            refreshCalls += 1
            if (refreshCalls === 1) {
                return new Promise<Response>((_resolve, reject) => {
                    const signal = init?.signal
                    signal?.addEventListener("abort", () => {
                        reject(new DOMException("Aborted", "AbortError"))
                    })
                })
            }
            return Promise.resolve(refreshOk(new Date(Date.now() + 3_600_000).toISOString()))
        }
        return Promise.resolve(listOk())
    }) as unknown as typeof fetch

    await fetcher(FetcherMethod.GET, "/api/v1/server")
    expect(refreshCalls).toBe(1)

    // Still hung well past 1s; subsequent calls are deduped, not stacked.
    await vi.advanceTimersByTimeAsync(5_000)
    await fetcher(FetcherMethod.GET, "/api/v1/server")
    expect(refreshCalls).toBe(1)

    // Timeout aborts the hung fetch and marks refreshInFlight=false.
    await vi.advanceTimersByTimeAsync(REFRESH_TIMEOUT_MS - 5_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(refreshCalls).toBe(1)

    // After failure backoff (30s) a fresh retry goes out and succeeds.
    await vi.advanceTimersByTimeAsync(30_000)
    await fetcher(FetcherMethod.GET, "/api/v1/server")
    await vi.advanceTimersByTimeAsync(0)
    expect(refreshCalls).toBe(2)
})
