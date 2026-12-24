interface CommonResponse<T> {
    success: boolean
    error: string
    data: T
}

function buildUrl(path: string, data?: any): string {
    if (!data) return path
    const url = new URL(window.location.origin + path)
    for (const key in data) {
        url.searchParams.append(key, data[key])
    }
    return url.toString()
}

export enum FetcherMethod {
    GET = "GET",
    POST = "POST",
    PUT = "PUT",
    PATCH = "PATCH",
    DELETE = "DELETE",
}

let lastestRefreshTokenAt = 0
let sessionExpiresAt = 0
let refreshFailures = 0
let refreshInFlight = false

// Renew ahead of the server-side expiry instead of on a fixed hourly cadence,
// and never let one failed attempt silence renewal for an hour.
const REFRESH_LEAD_MS = 10 * 60 * 1000
const REFRESH_MIN_RETRY_MS = 60 * 1000
const REFRESH_MAX_RETRY_MS = 15 * 60 * 1000
const REFRESH_FALLBACK_INTERVAL_MS = 60 * 60 * 1000

const csrfCookieName = "nz-csrf"
const csrfHeaderName = "X-CSRF-Token"

function refreshRetryDelay(): number {
    if (refreshFailures === 0) return 0
    return Math.min(REFRESH_MIN_RETRY_MS * 2 ** (refreshFailures - 1), REFRESH_MAX_RETRY_MS)
}

// The backend is the authority on session validity: login and refresh both
// return the new expiry, so the client can schedule renewal from it.
export function noteSessionExpiry(expire: unknown) {
    if (typeof expire !== "string") return
    const at = Date.parse(expire)
    if (!Number.isNaN(at)) sessionExpiresAt = at
}

function shouldRefresh(now: number): boolean {
    if (refreshInFlight) return false
    // A failed attempt only delays the next try by an exponential backoff.
    if (now - lastestRefreshTokenAt < refreshRetryDelay()) return false
    if (sessionExpiresAt > 0) return now >= sessionExpiresAt - REFRESH_LEAD_MS
    return now - lastestRefreshTokenAt >= REFRESH_FALLBACK_INTERVAL_MS
}

function readCookie(name: string): string {
    const prefix = name + "="
    for (const part of document.cookie.split(";")) {
        const c = part.trim()
        if (c.startsWith(prefix)) return c.slice(prefix.length)
    }
    return ""
}

function isUnsafeMethod(method: FetcherMethod): boolean {
    return method !== FetcherMethod.GET
}

// Only attach the CSRF token to same-origin requests. Keying on HTTP method
// alone would leak the nz-csrf value to any absolute cross-origin URL a caller
// passes in; the double-submit token is meaningful only to our own backend.
function isSameOrigin(path: string): boolean {
    try {
        return new URL(path, window.location.origin).origin === window.location.origin
    } catch {
        return false
    }
}

// Double-submit CSRF: backend requires X-CSRF-Token == nz-csrf cookie on
// cookie-authenticated unsafe methods.
export function csrfHeaders(method: FetcherMethod, path: string): Record<string, string> {
    if (!isUnsafeMethod(method)) return {}
    if (!isSameOrigin(path)) return {}
    const token = readCookie(csrfCookieName)
    return token ? { [csrfHeaderName]: token } : {}
}

export async function fetcher<T>(method: FetcherMethod, path: string, data?: any): Promise<T> {
    let response
    if (method === FetcherMethod.GET || method === FetcherMethod.DELETE) {
        response = await fetch(buildUrl(path, data), {
            method: method,
            headers: csrfHeaders(method, path),
        })
    } else {
        response = await fetch(path, {
            method: method,
            headers: {
                "Content-Type": "application/json",
                ...csrfHeaders(method, path),
            },
            body: data ? JSON.stringify(data) : null,
        })
    }
    if (!response.ok) {
        throw new Error(response.statusText)
    }
    const text = await response.text()
    if (text !== "") {
        let responseData: CommonResponse<T>
        try {
            responseData = JSON.parse(text)
        } catch {
            throw new Error("invalid server response")
        }
        if (!responseData.success) {
            throw new Error(responseData.error)
        }
        noteSessionExpiry((responseData.data as { expire?: unknown } | null)?.expire)
        triggerAutoRefresh()
        return responseData.data
    }
    triggerAutoRefresh()
    return undefined as T
}

// Refresh route is POST behind the CSRF gate. Defer until an nz-csrf cookie is
// available: firing without the header would only 403. The throttle timestamp is
// recorded per attempt and a failure only schedules an exponential backoff, so a
// transient error can no longer strand an active session until it expires.
function triggerAutoRefresh() {
    if (!document.cookie) return
    if (!readCookie(csrfCookieName)) return
    const now = Date.now()
    if (!shouldRefresh(now)) return

    refreshInFlight = true
    lastestRefreshTokenAt = now
    ;(async () => {
        try {
            const response = await fetch("/api/v1/refresh-token", {
                method: "POST",
                headers: csrfHeaders(FetcherMethod.POST, "/api/v1/refresh-token"),
            })
            if (!response.ok) throw new Error(`refresh failed (${response.status})`)
            const text = await response.text()
            if (text !== "") {
                const parsed = JSON.parse(text) as CommonResponse<{ expire?: string }>
                if (!parsed.success) throw new Error(parsed.error || "refresh failed")
                noteSessionExpiry(parsed.data?.expire)
            }
            refreshFailures = 0
        } catch {
            refreshFailures += 1
        } finally {
            refreshInFlight = false
            lastestRefreshTokenAt = Date.now()
        }
    })()
}

export async function swrFetcher<T>(input: string | URL | globalThis.Request, init?: RequestInit) {
    // SWR 默认不带 init，method 为 undefined：必须落到 GET，否则 fetcher 会走
    // 带 body 的分支并对只读请求附加 CSRF 头，把 token 暴露到 GET 请求上。
    const method = (init?.method as FetcherMethod) ?? FetcherMethod.GET
    return fetcher<T>(method, input.toString(), init?.body)
}
