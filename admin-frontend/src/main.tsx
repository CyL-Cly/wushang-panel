// NOTE: Do not modify the import order unless absolutely necessary.
import { Suspense, lazy, useEffect } from "react"
import { createRoot } from "react-dom/client"
import { RouterProvider, createBrowserRouter } from "react-router-dom"

import "./index.css"
import "./panel/panel.css"
import "./panel/skin.css"
import "./lib/i18n"

import { AuthProvider } from "./hooks/useAuth"
import { NotificationProvider } from "./hooks/useNotfication"
import { ServerProvider } from "./hooks/useServer"

import Root from "./routes/root"
import ErrorPage from "./error-page"
import ProtectedRoute from "./routes/protect"

// Route pages are split into their own chunks. The shell (Root, providers,
// error page) stays eager because every navigation needs it; anything below is
// only fetched when that page is actually visited.
//
// IMPORTANT: adding or removing a route path here must be mirrored in
// cmd/dashboard/controller/controller.go (frontendPageUrlRegistry), otherwise a
// hard refresh on the new path returns 404 even though client-side navigation
// works.
const LoginPage = lazy(() => import("./routes/login"))
const ServerPage = lazy(() => import("./routes/server"))
const ServicePage = lazy(() => import("./routes/service"))
const DDNSPage = lazy(() => import("./routes/ddns"))
const AppStorePage = lazy(() => import("./routes/app-store"))
const NotificationGroupPage = lazy(() => import("./routes/notification-group"))
const ServerGroupPage = lazy(() => import("./routes/server-group"))
function Home({ hash = "" }: { hash?: string }) {
    useEffect(() => { window.location.replace("/" + hash) }, [hash])
    return null
}
const NotificationPage = lazy(() => import("./routes/notification"))
const OnlineUserPage = lazy(() => import("./routes/online-user"))
const ProfilePage = lazy(() => import("./routes/profile"))
const SettingsPage = lazy(() => import("./routes/settings"))
const WAFPage = lazy(() => import("./routes/waf"))
const TaskManager = lazy(() => import("./routes/task-manager"))
const OpenWrtPage = lazy(() => import("./routes/openwrt"))
const AccessIpsPage = lazy(() => import("./routes/access-ips"))

function PageFallback() {
    return (
        <div className="flex min-h-[60vh] w-full items-center justify-center" aria-busy="true">
            <div className="size-8 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-primary" />
        </div>
    )
}

const router = createBrowserRouter([
    {
        path: "/dashboard",
        element: (
            <AuthProvider>
                <ProtectedRoute>
                    <Suspense fallback={<PageFallback />}>
                        <Root />
                    </Suspense>
                </ProtectedRoute>
            </AuthProvider>
        ),
        errorElement: <ErrorPage />,
        children: [
            {
                path: "/dashboard/login",
                element: <LoginPage />,
            },
            {
                path: "/dashboard",
                element: <Home />,
            },
            {
                path: "/dashboard/servers",
                element: (
                    <ServerProvider withServerGroup>
                        <ServerPage />
                    </ServerProvider>
                ),
            },
            {
                path: "/dashboard/service",
                element: (
                    <ServerProvider withServer>
                        <NotificationProvider withNotifierGroup>
                            <ServicePage />
                        </NotificationProvider>
                    </ServerProvider>
                ),
            },
            {
                path: "/dashboard/alert-rule",
                element: <Home hash="#alerts" />,
            },
            {
                path: "/dashboard/ddns",
                element: <DDNSPage />,
            },
            {
                path: "/dashboard/app-store",
                element: <AppStorePage />,
            },
            {
                path: "/dashboard/server-group",
                element: (
                    <ServerProvider withServer>
                        <ServerGroupPage />
                    </ServerProvider>
                ),
            },
            {
                path: "/dashboard/notification-group",
                element: (
                    <NotificationProvider withNotifier>
                        <NotificationGroupPage />
                    </NotificationProvider>
                ),
            },
            {
                path: "/dashboard/server/:id/openwrt",
                element: <OpenWrtPage />,
            },
            {
                path: "/dashboard/server/:id/access-ips",
                element: <AccessIpsPage />,
            },
            {
                path: "/dashboard/server/:id/task-manager",
                element: <TaskManager />,
            },
            {
                path: "/dashboard/notification",
                element: (
                    <NotificationProvider withNotifierGroup>
                        <NotificationPage />
                    </NotificationProvider>
                ),
            },
            {
                path: "/dashboard/profile",
                element: (
                    <ServerProvider withServer withServerGroup>
                        <ProfilePage />
                    </ServerProvider>
                ),
            },
            {
                path: "/dashboard/settings",
                element: (
                    <NotificationProvider withNotifierGroup>
                        <SettingsPage />
                    </NotificationProvider>
                ),
            },
            {
                path: "/dashboard/settings/waf",
                element: <WAFPage />,
            },
            {
                path: "/dashboard/settings/online-user",
                element: <OnlineUserPage />,
            },
        ],
    },
])

createRoot(document.getElementById("root")!).render(<RouterProvider router={router} />)
