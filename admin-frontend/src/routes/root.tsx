import { swrFetcher } from "@/api/api"
import { Logo } from "@/components/brand"
import { ThemeProvider, useTheme } from "@/components/theme-provider"
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Toaster } from "@/components/ui/sonner"
import { useAuth } from "@/hooks/useAuth"
import { useNotificationStore } from "@/hooks/useNotificationStore"
import { useServerStore } from "@/hooks/useServerStore"
import useSetting from "@/hooks/useSetting"
import i18n from "@/lib/i18n"
import { InjectContext } from "@/lib/inject"
import { cn } from "@/lib/utils"
import {
    ModelDDNSProfile,
    ModelNotification,
    ModelServer,
    ModelServerGroupResponseItem,
    ModelService,
} from "@/types"
import {
    Activity,
    Bell,
    Globe,
    Home,
    Layers,
    LayoutGrid,
    LogOut,
    Menu,
    Moon,
    Package,
    Settings2,
    Sun,
    UserRound,
} from "lucide-react"
import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { Link, Outlet, useLocation, useNavigate } from "react-router-dom"
import useSWR from "swr"

const LOGIN_PATH = "/dashboard/login"

function useSystemDark() {
    const [dark, setDark] = useState(() => matchMedia("(prefers-color-scheme: dark)").matches)
    useEffect(() => {
        const media = matchMedia("(prefers-color-scheme: dark)")
        const update = () => setDark(media.matches)
        media.addEventListener("change", update)
        return () => media.removeEventListener("change", update)
    }, [])
    return dark
}

// panel 样式系统挂在 body.app 上（弹层 Portal 也渲染在 body 下）；任务管理器页
// 保留自己的 .tm 外观，不挂这个类。
function usePanelBody(enabled: boolean) {
    const { theme } = useTheme()
    const systemDark = useSystemDark()
    const dark = theme === "dark" || (theme === "system" && systemDark)

    useEffect(() => {
        const body = document.body
        if (!enabled) {
            body.classList.remove("app")
            delete body.dataset.dark
            return
        }
        body.classList.add("app")
        body.dataset.dark = dark ? "true" : "false"
    }, [enabled, dark])

    return dark
}

function useClock() {
    const [now, setNow] = useState(() => new Date())
    useEffect(() => {
        const timer = setInterval(() => setNow(new Date()), 1000)
        return () => clearInterval(timer)
    }, [])
    return now.toLocaleTimeString("zh-CN", { hour12: false })
}

type NavCue = {
    text: string
    tone?: "default" | "muted" | "warn"
    title?: string
}

type NavPage = {
    to: string
    label: string
    short?: string
    icon: typeof LayoutGrid
    match: string[]
    cue?: NavCue
    alertDot?: boolean
    alertTitle?: string
}

const cacheOnlyOptions = {
    revalidateOnMount: false,
    revalidateIfStale: false,
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
} as const

export function Shell() {
    const { t } = useTranslation()
    const { profile, logout } = useAuth()
    const { setTheme } = useTheme()
    const location = useLocation()
    const navigate = useNavigate()
    const clock = useClock()

    const isLogin = location.pathname === LOGIN_PATH
    const isTaskManager = location.pathname.endsWith("/task-manager")
    const isAdmin = profile?.role === 0
    const dark = usePanelBody(!isTaskManager)

    // Live fleet cue on the Servers nav item (shared SWR key with the servers
    // page; modest 30s refresh when browsing other admin pages).
    const { data: liveServers } = useSWR<ModelServer[]>(
        profile && !isLogin && !isTaskManager ? "/api/v1/server" : null,
        swrFetcher,
        { refreshInterval: 30_000, revalidateOnFocus: false },
    )

    // Cache-only SWR subscriptions power count cues for lightly-used pages when
    // their data has already been loaded, WITHOUT firing extra API requests for
    // unconfigured features on every route. Persisted stores provide the initial
    // cached snapshot for notifications / server groups before first visit.
    const { data: cachedServices } = useSWR<ModelService[]>(
        profile ? "/api/v1/service/list" : null,
        swrFetcher,
        cacheOnlyOptions,
    )
    const { data: cachedNotifiers } = useSWR<ModelNotification[]>(
        profile ? "/api/v1/notification" : null,
        swrFetcher,
        cacheOnlyOptions,
    )
    const { data: cachedGroups } = useSWR<ModelServerGroupResponseItem[]>(
        profile ? "/api/v1/server-group" : null,
        swrFetcher,
        cacheOnlyOptions,
    )
    const { data: cachedDdns } = useSWR<ModelDDNSProfile[]>(
        profile ? "/api/v1/ddns" : null,
        swrFetcher,
        cacheOnlyOptions,
    )

    const storedServers = useServerStore((s) => s.server)
    const storedGroups = useServerStore((s) => s.serverGroup)
    const storedNotifiers = useNotificationStore((s) => s.notifiers)

    if (isTaskManager) {
        return <Outlet />
    }

    if (isLogin) {
        return (
            <main className="login">
                <Outlet />
            </main>
        )
    }

    const serverCountCue = (() => {
        if (liveServers) {
            const total = liveServers.length
            const online = liveServers.filter((s) => s.online).length
            const offline = total - online
            return {
                cue: {
                    text: offline > 0 ? `${online}/${total}` : `${total}`,
                    tone: offline > 0 ? ("warn" as const) : ("default" as const),
                    title: `在线 ${online} / 共 ${total} 台`,
                },
                alertDot: offline > 0,
                alertTitle: offline > 0 ? `${offline} 台服务器离线` : undefined,
            }
        }
        if (storedServers?.length) {
            return { cue: { text: `${storedServers.length}`, tone: "muted" as const } }
        }
        return {}
    })()

    const optionalCountCue = (
        count: number | undefined,
        unconfiguredTitle: string,
    ): NavCue | undefined => {
        if (count === undefined) return undefined
        return {
            text: String(count),
            tone: count === 0 ? "muted" : "default",
            title: count === 0 ? unconfiguredTitle : `共 ${count} 项`,
        }
    }

    const serverPage: NavPage = {
        to: "/dashboard/servers",
        label: t("Server"),
        icon: LayoutGrid,
        match: [
            "/dashboard/servers",
            ...(/^\/dashboard\/server\/\d+\/(?:openwrt|access-ips)\/?$/.test(location.pathname)
                ? [location.pathname]
                : []),
        ],
        ...serverCountCue,
    }
    const servicePage: NavPage = {
        to: "/dashboard/service",
        label: t("Service"),
        icon: Activity,
        match: ["/dashboard/service"],
        cue: optionalCountCue(cachedServices?.length, "尚未配置服务监控"),
    }
    const notificationPage: NavPage = {
        to: "/dashboard/notification",
        label: t("Notification"),
        icon: Bell,
        match: ["/dashboard/notification", "/dashboard/alert-rule"],
        cue: optionalCountCue(
            cachedNotifiers?.length ?? storedNotifiers?.length,
            "尚未配置通知渠道；告警规则可在前台「警报」页管理",
        ),
    }
    const groupPage: NavPage = {
        to: "/dashboard/server-group",
        label: t("Group"),
        icon: Layers,
        match: ["/dashboard/server-group", "/dashboard/notification-group"],
        cue: optionalCountCue(
            cachedGroups?.length ?? storedGroups?.length,
            "尚未创建服务器分组",
        ),
    }
    const ddnsPage: NavPage = {
        to: "/dashboard/ddns",
        label: t("DDNS"),
        short: "DDNS",
        icon: Globe,
        match: ["/dashboard/ddns"],
        cue: optionalCountCue(cachedDdns?.length, "尚未配置 DDNS"),
    }
    const appStorePage: NavPage = {
        to: "/dashboard/app-store",
        label: t("AppStore", { defaultValue: "应用商店" }),
        icon: Package,
        match: ["/dashboard/app-store"],
    }
    const settingsPage: NavPage = {
        to: "/dashboard/settings",
        label: t("Settings"),
        icon: Settings2,
        match: ["/dashboard/settings", "/dashboard/settings/waf", "/dashboard/settings/online-user"],
    }
    const profilePage: NavPage = {
        to: "/dashboard/profile",
        label: t("Profile"),
        icon: UserRound,
        match: ["/dashboard/profile"],
    }

    const primaryPages = [serverPage, ...(isAdmin ? [appStorePage] : [])]
    const extensionPages = [servicePage, notificationPage, groupPage, ddnsPage]
    const systemPages = [...(isAdmin ? [settingsPage] : []), profilePage]
    const pages = [...primaryPages, ...extensionPages, ...systemPages]
    const current = pages.find((page) => page.match.includes(location.pathname))

    const navSections = [
        {
            key: "primary",
            label: t("NavMain", { defaultValue: "主导航" }),
            items: primaryPages,
            showLabel: false,
        },
        {
            key: "extensions",
            label: t("NavExtensions", { defaultValue: "扩展功能" }),
            items: extensionPages,
            showLabel: true,
        },
        {
            key: "system",
            label: t("NavSystem", { defaultValue: "系统" }),
            items: systemPages,
            showLabel: true,
        },
    ]

    const navButtons = (list: NavPage[], compact = false) =>
        list.map((page) => {
            const Icon = page.icon
            const active = page.match.includes(location.pathname)
            return (
                <Link
                    key={page.to}
                    to={page.to}
                    aria-label={page.label}
                    title={page.cue?.title ? `${page.label}（${page.cue.title}）` : page.label}
                    aria-current={active ? "page" : undefined}
                    data-unconfigured={page.cue?.text === "0" ? "true" : undefined}
                    className={`navbtn ${active ? "current" : ""}`}
                >
                    <span className="nav-icon">
                        <Icon />
                        {page.alertDot && (
                            <i className="nav-alert-dot" title={page.alertTitle} aria-hidden="true" />
                        )}
                    </span>
                    <span className="nav-label">{(compact && page.short) || page.label}</span>
                    {page.cue && !compact && (
                        <span
                            className={cn("nav-count", page.cue.tone)}
                            title={page.cue.title}
                            aria-hidden="true"
                        >
                            {page.cue.text}
                        </span>
                    )}
                </Link>
            )
        })

    const quickMobilePages = [
        serverPage,
        ...(isAdmin ? [appStorePage] : []),
        servicePage,
        notificationPage,
    ]
    const overflowMobilePages = pages.filter((p) => !quickMobilePages.includes(p))
    const isOverflowActive = overflowMobilePages.some((p) => p.match.includes(location.pathname))

    const themeMenu = (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <button className="icon" aria-label={t("theme.toggle", { defaultValue: "主题" })}>
                    {dark ? <Moon /> : <Sun />}
                </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => setTheme("light")}>
                    {t("theme.light")}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setTheme("dark")}>
                    {t("theme.dark")}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setTheme("system")}>
                    {t("theme.system")}
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    )

    return (
        <>
            <aside>
                <Link className="brand" to="/dashboard" aria-label="Wushang">
                    <Logo />
                    <strong>Wushang</strong>
                </Link>
                <nav aria-label={t("NavigateTo")}>
                    {navSections.map((section) => (
                        <div
                            key={section.key}
                            className={cn("nav-group", section.showLabel && "nav-subgroup")}
                            role="group"
                            aria-label={section.label}
                        >
                            {section.showLabel && (
                                <div className="nav-group-label" aria-hidden="true">
                                    {section.label}
                                </div>
                            )}
                            {navButtons(section.items)}
                        </div>
                    ))}
                </nav>
                <div className="spacer" />
                <a className="navbtn" href="/" aria-label={t("BackToHome")}>
                    <Home />
                    <span>{t("BackToHome")}</span>
                </a>
                <button className="navbtn" onClick={logout} aria-label={t("Logout")}>
                    <LogOut />
                    <span>{t("Logout")}</span>
                </button>
            </aside>
            <main>
                <header className="top row">
                    <h1>{current?.label ?? ""}</h1>
                    <div className="live">
                        <i />
                        {t("CurrentTime")}
                        <span>{clock}</span>
                    </div>
                    <div className="spacer" />
                    <a className="icon" href="/" aria-label={t("BackToHome")}>
                        <Home />
                    </a>
                    {themeMenu}
                    {profile && (
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <button className="account" aria-label={profile.username}>
                                    <UserRound />
                                    {profile.username}
                                </button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                                <DropdownMenuLabel>{profile.username}</DropdownMenuLabel>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem onClick={() => navigate("/dashboard/profile")}>
                                    {t("Profile")}
                                </DropdownMenuItem>
                                {isAdmin && (
                                    <DropdownMenuItem onClick={() => navigate("/dashboard/settings")}>
                                        {t("Settings")}
                                    </DropdownMenuItem>
                                )}
                                <DropdownMenuSeparator />
                                <DropdownMenuItem onClick={logout}>{t("Logout")}</DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    )}
                </header>
                <div className="page" key={location.pathname}>
                    <Outlet />
                </div>
            </main>
            <div className="mobilebar">
                {navButtons(quickMobilePages, true)}
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <button
                            className={cn("navbtn", isOverflowActive && "current")}
                            aria-label={t("More", { defaultValue: "更多" })}
                        >
                            <Menu />
                            <span>{t("More", { defaultValue: "更多" })}</span>
                        </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" side="top">
                        <DropdownMenuLabel>
                            {t("NavExtensions", { defaultValue: "扩展功能" })}
                        </DropdownMenuLabel>
                        {overflowMobilePages.map((page) => (
                            <DropdownMenuItem
                                key={page.to}
                                onClick={() => navigate(page.to)}
                                aria-current={
                                    page.match.includes(location.pathname) ? "page" : undefined
                                }
                            >
                                {page.label}
                            </DropdownMenuItem>
                        ))}
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onClick={logout}>{t("Logout")}</DropdownMenuItem>
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>
        </>
    )
}

export default function Root() {
    const { data: settingData, error } = useSetting()

    useEffect(() => {
        document.title = settingData?.config?.site_name || "Wushang"
    }, [settingData?.config?.site_name])

    useEffect(() => {
        if (settingData?.config?.custom_code_dashboard) {
            InjectContext(settingData?.config?.custom_code_dashboard)
        }
    }, [settingData?.config?.custom_code_dashboard])

    useEffect(() => {
        if (settingData?.config?.language && !localStorage.getItem("language")) {
            i18n.changeLanguage(settingData?.config?.language)
        }
    }, [settingData?.config?.language])

    if (error) {
        throw error
    }

    if (!settingData) {
        return null
    }

    return (
        <ThemeProvider defaultTheme="system" storageKey="vite-ui-theme">
            <Shell />
            <Toaster />
        </ThemeProvider>
    )
}
