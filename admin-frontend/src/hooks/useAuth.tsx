import { FetcherMethod, csrfHeaders } from "@/api/api"
import { getProfile, login as loginRequest } from "@/api/user"
import { AuthContextProps } from "@/types"
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { useNavigate } from "react-router-dom"
import { toast } from "sonner"

import { useMainStore } from "./useMainStore"

const AuthContext = createContext<AuthContextProps>({
    profile: undefined,
    loading: true,
    login: () => {},
    loginOauth2: () => {},
    logout: () => {},
})

// Admin is role 0 on the backend. A missing/non-numeric role must never
// collapse to 0, or a malformed profile response would be treated as admin
// client-side; default unknown roles to a non-admin value instead.
const NON_ADMIN_ROLE = 1
const LOGOUT_TIMEOUT_MS = 10_000

type LogoutAttemptResult = "success" | "unauthorized" | "csrf" | "failed"

function postLogout(signal: AbortSignal): Promise<LogoutAttemptResult> {
    return fetch("/api/v2/logout", {
        method: "POST",
        headers: csrfHeaders(FetcherMethod.POST, "/api/v2/logout"),
        keepalive: true,
        signal,
    }).then(
        (response) => {
            if (response.ok) return "success"
            if (response.status === 401) return "unauthorized"
            if (response.status === 403) return "csrf"
            return "failed"
        },
        () => "failed",
    )
}

function clearCSRFCookie() {
    document.cookie = "nz-csrf=; Max-Age=0; Path=/"
}
function normalizeRole(role: unknown): number {
    return typeof role === "number" && Number.isFinite(role) ? role : NON_ADMIN_ROLE
}

export const AuthProvider = ({ children }: { children: React.ReactNode }) => {
    const profile = useMainStore((store) => store.profile)
    const setProfile = useMainStore((store) => store.setProfile)
    const [loading, setLoading] = useState(true)
    const { t } = useTranslation()

    // An explicit login/logout (or its getProfile) resolving while the initial
    // mount probe is still in flight must win: bump this so the stale probe's
    // result is discarded instead of clobbering the authenticated state.
    const authEpoch = useRef(0)

    useEffect(() => {
        const epoch = authEpoch.current
        ;(async () => {
            try {
                const user = await getProfile()
                if (authEpoch.current !== epoch) return
                user.role = normalizeRole(user.role)
                setProfile(user)
            } catch {
                if (authEpoch.current !== epoch) return
                setProfile(undefined)
            } finally {
                setLoading(false)
            }
        })()
    }, [setProfile])

    const navigate = useNavigate()

    const login = useCallback(
        async (username: string, password: string) => {
            try {
                await loginRequest(username, password)
                const user = await getProfile()
                authEpoch.current++
                user.role = normalizeRole(user.role)
                setProfile(user)
                navigate("/dashboard")
            } catch (error: any) {
                const msg = error?.message
                if (msg === "ApiErrorUnauthorized" || msg === "Unauthorized") {
                    toast(t("InvalidUsernameOrPassword"))
                } else {
                    toast(msg || t("NetworkError"))
                }
            } finally {
                // An explicit login resolves auth regardless of the still-pending
                // mount probe; clear loading so ProtectedRoute stops blanking.
                setLoading(false)
            }
        },
        [navigate, setProfile, t],
    )

    const loginOauth2 = useCallback(async () => {
        try {
            const user = await getProfile()
            authEpoch.current++
            user.role = normalizeRole(user.role)
            setProfile(user)
            navigate("/dashboard")
        } catch (error: any) {
            toast(error.message)
        } finally {
            setLoading(false)
            window.history.replaceState({}, document.title, window.location.pathname)
        }
    }, [navigate, setProfile])

    // Logout contract aligned with backend POST /api/v2/logout middleware chain
    // (sessionOnlyMiddleware -> csrfMiddleware -> logoutSession):
    // - 2xx: server revoked JWTSession and cleared HttpOnly session cookie.
    // - 401: session is already invalid/expired/revoked server-side. Keeping
    //   local profile would leave the UI stuck "logged in" with every API call
    //   failing, so clear local auth state and go to login just like 2xx.
    // - 403: sessionOnlyMiddleware already PASSED (session still valid on the
    //   server); only the double-submit CSRF pair failed (e.g. session-lifetime
    //   nz-csrf lost while persistent nz-jwt remains, or secret rotated).
    //   Clear nz-csrf (never auth), do a safe GET so csrfMiddleware re-mints a
    //   signed nz-csrf, and retry logout once. Only surface LogoutFailed if
    //   revocation still isn't confirmed — clearing profile while HttpOnly
    //   nz-jwt stays valid would pretend a logout that a refresh undoes.
    const logout = useCallback(async () => {
        const controller = new AbortController()
        const timeout = window.setTimeout(() => controller.abort(), LOGOUT_TIMEOUT_MS)
        try {
            let result = await postLogout(controller.signal)
            if (result === "csrf" && !controller.signal.aborted) {
                clearCSRFCookie()
                await fetch("/api/v1/profile", {
                    method: "GET",
                    cache: "no-store",
                    signal: controller.signal,
                }).then(
                    () => undefined,
                    () => undefined,
                )
                if (!controller.signal.aborted) {
                    result = await postLogout(controller.signal)
                }
            }

            if (result === "success" || result === "unauthorized") {
                authEpoch.current++
                clearCSRFCookie()
                setProfile(undefined)
                setLoading(false)
                navigate("/dashboard/login", { replace: true })
                return
            }
            toast(t("LogoutFailed", { defaultValue: "注销失败，请稍后重试" }))
        } finally {
            window.clearTimeout(timeout)
        }
    }, [navigate, setProfile, t])

    const value = useMemo(
        () => ({
            profile,
            loading,
            login,
            loginOauth2,
            logout,
        }),
        [profile, loading, login, loginOauth2, logout],
    )
    return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export const useAuth = () => {
    return useContext(AuthContext)
}
