import { FetcherMethod, fetcher } from "./api"

export interface GeoIPStatus {
    state: "uninitialized" | "updating" | "ready" | "error" | string
    updated_at?: number
    build_epoch?: number
    size?: number
    source?: string
    last_error?: string
}

export interface GeoIPRefreshResult {
    status: GeoIPStatus
    updated_servers: number
}

export const getGeoIPStatus = async (): Promise<GeoIPStatus> => {
    return fetcher<GeoIPStatus>(FetcherMethod.GET, "/api/v1/geoip/status")
}

export const refreshGeoIP = async (): Promise<GeoIPRefreshResult> => {
    return fetcher<GeoIPRefreshResult>(FetcherMethod.POST, "/api/v1/geoip/refresh")
}
