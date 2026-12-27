import { act, render } from "@testing-library/react"
import { useEffect } from "react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

let profileStore: { id: number; role: number } | undefined
const setProfileSpy = vi.fn((p: any) => {
    profileStore = p
})

vi.mock("./useMainStore", () => ({}))
vi.mock("@/hooks/useMainStore", () => ({
    useMainStore: (selector: any) => selector({ profile: profileStore, setProfile: setProfileSpy }),
}))

vi.mock("react-i18next", () => ({
    useTranslation: () => ({ t: (k: string) => k }),
}))

const toastMock = vi.fn()
vi.mock("sonner", () => ({ toast: toastMock }))

const fetchMock = vi.fn()
const navigate = vi.fn()
vi.mock("react-router-dom", () => ({
    useNavigate: () => navigate,
}))

// Initial getProfile() stays pending forever so loading can only be cleared
// by an explicit login/logout, which is exactly what these tests assert.
let initialProfilePromise: Promise<any>
let getProfileCall = 0
const loginRequest = vi.fn(async () => {})
vi.mock("@/api/user", () => ({
    getProfile: vi.fn(() => {
        getProfileCall++
        if (getProfileCall === 1) return initialProfilePromise
        return Promise.resolve({ id: 42, role: 0 })
    }),
    login: () => loginRequest(),
}))

async function renderCapturedAuth() {
    const { AuthProvider, useAuth } = await import("@/hooks/useAuth")
    const captured: { auth?: ReturnType<typeof useAuth> } = {}
    function Capture() {
        const auth = useAuth()
        useEffect(() => {
            captured.auth = auth
        })
        captured.auth = auth
        return null
    }
    await act(async () => {
        render(
            <AuthProvider>
                <Capture />
            </AuthProvider>,
        )
    })
    return captured
}

beforeEach(() => {
    document.cookie = "nz-csrf=; Max-Age=0; Path=/"
    profileStore = undefined
    getProfileCall = 0
    initialProfilePromise = new Promise<any>(() => {})
    setProfileSpy.mockClear()
    toastMock.mockClear()
    navigate.mockClear()
    fetchMock.mockReset()
    fetchMock.mockResolvedValue({ ok: true, status: 204 } as Response)
    vi.stubGlobal("fetch", fetchMock)
})

afterEach(() => {
    document.cookie = "nz-csrf=; Max-Age=0; Path=/"
    document.body.innerHTML = ""
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
})

// AuthProvider starts with loading=true and only clears it in the initial
// mount probe's finally{}. A user can log in while that probe is still in
// flight (ProtectedRoute renders the login page during loading). If login()
// does not clear loading itself, ProtectedRoute keeps returning null for
// /dashboard and the freshly-authenticated user sees a blank screen until the
// unrelated probe settles.
test("login() clears loading even while the initial profile probe is still pending", async () => {
    const { AuthProvider, useAuth } = await import("@/hooks/useAuth")

    const captured: { auth?: ReturnType<typeof useAuth> } = {}
    function Capture() {
        const auth = useAuth()
        useEffect(() => {
            captured.auth = auth
        })
        captured.auth = auth
        return null
    }

    await act(async () => {
        render(
            <AuthProvider>
                <Capture />
            </AuthProvider>,
        )
    })

    // Initial probe still pending -> loading must be true.
    expect(captured.auth!.loading).toBe(true)

    await act(async () => {
        await captured.auth!.login("u", "p")
    })

    // Login succeeded; loading must be false so ProtectedRoute renders.
    expect(profileStore).toEqual({ id: 42, role: 0 })
    expect(captured.auth!.loading).toBe(false)
})

test("loginOauth2() clears loading even while the initial profile probe is still pending", async () => {
    const { AuthProvider, useAuth } = await import("@/hooks/useAuth")

    const captured: { auth?: ReturnType<typeof useAuth> } = {}
    function Capture() {
        const auth = useAuth()
        useEffect(() => {
            captured.auth = auth
        })
        captured.auth = auth
        return null
    }

    await act(async () => {
        render(
            <AuthProvider>
                <Capture />
            </AuthProvider>,
        )
    })

    expect(captured.auth!.loading).toBe(true)

    await act(async () => {
        await captured.auth!.loginOauth2()
    })

    expect(captured.auth!.loading).toBe(false)
})

test("logout() clears loading even while the initial profile probe is still pending", async () => {
    profileStore = { id: 42, role: 0 }
    const captured = await renderCapturedAuth()

    expect(captured.auth!.loading).toBe(true)

    await act(async () => {
        await captured.auth!.logout()
    })

    expect(captured.auth!.loading).toBe(false)
    expect(profileStore).toBeUndefined()
    expect(navigate).toHaveBeenCalledWith("/dashboard/login", { replace: true })
    expect(toastMock).not.toHaveBeenCalled()
})

// P2-05: backend logoutSession returns 401 when sessionOnlyMiddleware finds the
// session already invalid/revoked. Leaving profile in store would keep the user
// stuck "logged in" locally while every API call fails.
test("logout() treats HTTP 401 (session already invalid) as logged out and redirects", async () => {
    profileStore = { id: 42, role: 0 }
    document.cookie = "nz-csrf=stale-token; Path=/"
    fetchMock.mockResolvedValueOnce({ ok: false, status: 401 } as Response)
    const captured = await renderCapturedAuth()
    expect(profileStore).toEqual({ id: 42, role: 0 })

    await act(async () => {
        await captured.auth!.logout()
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(profileStore).toBeUndefined()
    expect(captured.auth!.loading).toBe(false)
    expect(navigate).toHaveBeenCalledWith("/dashboard/login", { replace: true })
    expect(toastMock).not.toHaveBeenCalled()
    expect(document.cookie).not.toContain("nz-csrf=stale-token")
})

test("logout() on 401 invalidates an in-flight initial profile probe so it cannot resurrect profile", async () => {
    profileStore = { id: 42, role: 0 }
    let resolveInitial!: (u: any) => void
    initialProfilePromise = new Promise<any>((resolve) => {
        resolveInitial = resolve
    })
    fetchMock.mockResolvedValueOnce({ ok: false, status: 401 } as Response)
    const captured = await renderCapturedAuth()

    await act(async () => {
        await captured.auth!.logout()
    })
    expect(profileStore).toBeUndefined()

    await act(async () => {
        resolveInitial({ id: 42, role: 0 })
        await initialProfilePromise
    })
    expect(profileStore).toBeUndefined()
    expect(navigate).toHaveBeenCalledWith("/dashboard/login", { replace: true })
})

// P2-05: backend middleware order is sessionOnlyMiddleware -> csrfMiddleware.
// A 403 therefore proves the session cookie is still valid on the server and
// only CSRF failed (e.g. session-lifetime nz-csrf dropped while persistent
// nz-jwt remains). Backend csrfMiddleware re-seeds nz-csrf on a safe GET, so
// logout self-heals and retries once before reporting failure.
test("logout() self-heals CSRF on HTTP 403 via safe GET and retries with the fresh token", async () => {
    profileStore = { id: 42, role: 0 }
    document.cookie = "nz-csrf=expired-or-missing; Path=/"
    const calls: { url: string; method?: string; csrf?: string }[] = []
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        const headers = (init?.headers ?? {}) as Record<string, string>
        calls.push({ url: String(url), method: init?.method, csrf: headers["X-CSRF-Token"] })
        if (url === "/api/v1/profile" && (init?.method ?? "GET") === "GET") {
            // Simulate backend Set-Cookie: nz-csrf=<fresh signed token>
            document.cookie = "nz-csrf=fresh-signed; Path=/"
            return { ok: true, status: 200 } as Response
        }
        // POST logout: first attempt 403, retry succeeds once cookie re-seeded.
        if (calls.filter((c) => c.method === "POST").length === 1) {
            return { ok: false, status: 403 } as Response
        }
        return { ok: true, status: 204 } as Response
    })
    const captured = await renderCapturedAuth()

    await act(async () => {
        await captured.auth!.logout()
    })

    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
        "POST /api/v2/logout",
        "GET /api/v1/profile",
        "POST /api/v2/logout",
    ])
    expect(calls[2].csrf).toBe("fresh-signed")
    expect(profileStore).toBeUndefined()
    expect(captured.auth!.loading).toBe(false)
    expect(navigate).toHaveBeenCalledWith("/dashboard/login", { replace: true })
    expect(toastMock).not.toHaveBeenCalled()
})

test("logout() keeps still-valid session when HTTP 403 persists after self-heal retry", async () => {
    profileStore = { id: 42, role: 0 }
    fetchMock.mockImplementation(async (url: string) => {
        if (String(url) === "/api/v2/logout") return { ok: false, status: 403 } as Response
        return { ok: true, status: 200 } as Response
    })
    const captured = await renderCapturedAuth()

    await act(async () => {
        await captured.auth!.logout()
    })

    const logoutPosts = fetchMock.mock.calls.filter((c) => c[0] === "/api/v2/logout")
    expect(logoutPosts).toHaveLength(2) // initial + exactly one self-heal retry
    expect(profileStore).toEqual({ id: 42, role: 0 })
    expect(navigate).not.toHaveBeenCalled()
    expect(toastMock).toHaveBeenCalledWith("LogoutFailed")
})

test("logout() treats a 401 on the post-403 retry as session now invalid and logs out", async () => {
    profileStore = { id: 42, role: 0 }
    fetchMock
        .mockResolvedValueOnce({ ok: false, status: 403 } as Response) // initial POST
        .mockResolvedValueOnce({ ok: true, status: 200 } as Response) // GET /profile seed
        .mockResolvedValueOnce({ ok: false, status: 401 } as Response) // retry POST -> 401
    const captured = await renderCapturedAuth()

    await act(async () => {
        await captured.auth!.logout()
    })

    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(profileStore).toBeUndefined()
    expect(navigate).toHaveBeenCalledWith("/dashboard/login", { replace: true })
    expect(toastMock).not.toHaveBeenCalled()
})

test.each([500, 502, 503])("logout() preserves authentication on HTTP %i", async (status) => {
    profileStore = { id: 42, role: 0 }
    fetchMock.mockResolvedValueOnce({ ok: false, status } as Response)
    const captured = await renderCapturedAuth()

    await act(async () => {
        await captured.auth!.logout()
    })

    expect(profileStore).toEqual({ id: 42, role: 0 })
    expect(captured.auth!.loading).toBe(true)
    expect(setProfileSpy).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
    expect(toastMock).toHaveBeenCalledWith("LogoutFailed")
})

test("logout() preserves authentication on network failure", async () => {
    profileStore = { id: 42, role: 0 }
    fetchMock.mockRejectedValueOnce(new Error("offline"))
    const captured = await renderCapturedAuth()

    await act(async () => {
        await captured.auth!.logout()
    })

    expect(profileStore).toEqual({ id: 42, role: 0 })
    expect(setProfileSpy).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
    expect(toastMock).toHaveBeenCalledWith("LogoutFailed")
})

test("logout() aborts a pending request after a finite timeout", async () => {
    vi.useFakeTimers()
    profileStore = { id: 42, role: 0 }
    let signal: AbortSignal | undefined
    fetchMock.mockImplementationOnce((_input, init: RequestInit) => {
        signal = init.signal as AbortSignal
        return new Promise<Response>((_resolve, reject) => {
            const abort = () => reject(new DOMException("Aborted", "AbortError"))
            if (signal!.aborted) abort()
            else signal!.addEventListener("abort", abort, { once: true })
        })
    })
    const captured = await renderCapturedAuth()
    let completion!: Promise<void>

    await act(async () => {
        completion = Promise.resolve(captured.auth!.logout())
        await vi.advanceTimersByTimeAsync(9_999)
    })
    expect(toastMock).not.toHaveBeenCalled()

    await act(async () => {
        await vi.advanceTimersByTimeAsync(1)
        await completion
    })

    expect(signal!.aborted).toBe(true)
    expect(profileStore).toEqual({ id: 42, role: 0 })
    expect(setProfileSpy).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
    expect(toastMock).toHaveBeenCalledWith("LogoutFailed")
})
