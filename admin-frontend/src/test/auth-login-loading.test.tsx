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

test.each([403, 500])("logout() preserves authentication on HTTP %i", async (status) => {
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
