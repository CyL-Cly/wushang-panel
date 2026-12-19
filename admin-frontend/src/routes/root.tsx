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
import useSetting from "@/hooks/useSetting"
import i18n from "@/lib/i18n"
import { InjectContext } from "@/lib/inject"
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

function Shell() {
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

    const pages = [
        {
            to: "/dashboard/servers",
            label: t("Server"),
            icon: LayoutGrid,
            match: ["/dashboard/servers"],
        },
        { to: "/dashboard/service", label: t("Service"), icon: Activity, match: ["/dashboard/service"] },
        {
            to: "/dashboard/notification",
            label: t("Notification"),
            icon: Bell,
            match: ["/dashboard/notification", "/dashboard/alert-rule"],
        },
        { to: "/dashboard/ddns", label: t("DDNS"), short: "DDNS", icon: Globe, match: ["/dashboard/ddns"] },
        {
            to: "/dashboard/server-group",
            label: t("Group"),
            icon: Layers,
            match: ["/dashboard/server-group", "/dashboard/notification-group"],
        },
        ...(isAdmin
            ? [
                  {
                      to: "/dashboard/app-store",
                      label: t("AppStore", { defaultValue: "应用商店" }),
                      icon: Package,
                      match: ["/dashboard/app-store"],
                  },
                  {
                      to: "/dashboard/settings",
                      label: t("Settings"),
                      icon: Settings2,
                      match: [
                          "/dashboard/settings",
                          "/dashboard/settings/waf",
                          "/dashboard/settings/online-user",
                      ],
                  },
              ]
            : []),
        { to: "/dashboard/profile", label: t("Profile"), icon: UserRound, match: ["/dashboard/profile"] },
    ]
    const current = pages.find((page) => page.match.includes(location.pathname))

    const navButtons = (list: typeof pages, compact = false) =>
        list.map((page) => {
            const Icon = page.icon
            const active = page.match.includes(location.pathname)
            return (
                <Link
                    key={page.to}
                    to={page.to}
                    aria-label={page.label}
                    aria-current={active ? "page" : undefined}
                    className={`navbtn ${active ? "current" : ""}`}
                >
                    <Icon />
                    <span>{(compact && page.short) || page.label}</span>
                </Link>
            )
        })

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
                <nav>{navButtons(pages)}</nav>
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
                                <button className="account">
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
                {navButtons(pages.slice(0, 4), true)}
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <button className="navbtn" aria-label="更多">
                            <Menu />
                            <span>更多</span>
                        </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" side="top">
                        {pages.slice(4).map((page) => (
                            <DropdownMenuItem key={page.to} onClick={() => navigate(page.to)}>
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
