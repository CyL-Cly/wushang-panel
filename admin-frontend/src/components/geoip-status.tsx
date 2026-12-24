import { getGeoIPStatus, type GeoIPStatus, refreshGeoIP } from "@/api/geoip"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { RefreshCw } from "lucide-react"
import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

const stateKeys: Record<string, string> = {
    ready: "GeoIPStateReady",
    updating: "GeoIPStateUpdating",
    error: "GeoIPStateError",
    uninitialized: "GeoIPStateUninitialized",
}

function formatSize(bytes?: number) {
    if (!bytes) return "—"
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function formatTime(epoch?: number) {
    if (!epoch) return "—"
    return new Date(epoch * 1000).toLocaleString()
}

export function GeoIPStatusCard() {
    const { t } = useTranslation()
    const [status, setStatus] = useState<GeoIPStatus | null>(null)
    const [refreshing, setRefreshing] = useState(false)

    useEffect(() => {
        let active = true
        getGeoIPStatus()
            .then((data) => {
                if (active && data) {
                    setStatus(data)
                }
            })
            .catch(() => {})
        return () => {
            active = false
        }
    }, [])

    const handleRefresh = async () => {
        if (refreshing) return
        setRefreshing(true)
        try {
            const result = await refreshGeoIP()
            if (result?.status) {
                setStatus(result.status)
            }
            toast(t("Success"), {
                description: t("GeoIPRefreshSuccess", {
                    count: result?.updated_servers ?? 0,
                }),
            })
        } catch (e) {
            toast(t("Error"), {
                description: e instanceof Error ? e.message : String(e),
            })
            getGeoIPStatus()
                .then((data) => {
                    if (data) setStatus(data)
                })
                .catch(() => {})
        } finally {
            setRefreshing(false)
        }
    }

    const currentState = refreshing ? "updating" : (status?.state ?? "uninitialized")
    const stateLabel = t(stateKeys[currentState] ?? "GeoIPStateUninitialized")

    return (
        <div className="panel item">
            <Card className="w-full">
                <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
                    <CardTitle className="text-base">{t("GeoIPDatabase")}</CardTitle>
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={refreshing}
                        onClick={handleRefresh}
                    >
                        <RefreshCw
                            className={`mr-2 h-4 w-4${refreshing ? " animate-spin" : ""}`}
                        />
                        {refreshing ? t("GeoIPRefreshing") : t("RefreshGeoIP")}
                    </Button>
                </CardHeader>
                <CardContent className="grid gap-2 text-sm sm:grid-cols-2">
                    <div>
                        <span className="text-muted-foreground">{t("GeoIPStatus")}: </span>
                        <span>{stateLabel}</span>
                    </div>
                    <div>
                        <span className="text-muted-foreground">{t("GeoIPSource")}: </span>
                        <span>{status?.source || "—"}</span>
                    </div>
                    <div>
                        <span className="text-muted-foreground">{t("GeoIPUpdatedAt")}: </span>
                        <span>{formatTime(status?.updated_at)}</span>
                    </div>
                    <div>
                        <span className="text-muted-foreground">{t("GeoIPBuildTime")}: </span>
                        <span>{formatTime(status?.build_epoch)}</span>
                    </div>
                    <div>
                        <span className="text-muted-foreground">{t("GeoIPSize")}: </span>
                        <span>{formatSize(status?.size)}</span>
                    </div>
                    {status?.last_error && (
                        <div className="sm:col-span-2 text-destructive break-all">
                            {status.last_error}
                        </div>
                    )}
                </CardContent>
            </Card>
        </div>
    )
}
