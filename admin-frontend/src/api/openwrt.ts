import { FetcherMethod } from "./api"
import { V2Error, v2 } from "./v2"

export interface OpenWrtClient {
    mac: string
    alias?: string
    category?: string
    hostname?: string
    name?: string
    ip?: string
    online?: boolean
}

export interface WolTarget {
    mac: string
    name?: string
}

export interface WolStatus {
    available?: boolean
    reason?: string
    message?: string
    targets?: WolTarget[]
}

type ClientList = { clients?: OpenWrtClient[]; profiles?: OpenWrtClient[]; items?: OpenWrtClient[] }
type WolList = WolStatus & { items?: WolTarget[] }

export function clientLabel(client: OpenWrtClient) {
    return (
        client.alias?.trim() ||
        client.hostname?.trim() ||
        client.name?.trim() ||
        client.mac?.trim() ||
        client.ip?.trim() ||
        "未知设备"
    )
}

export function normalizeMac(mac?: string) {
    const value = mac?.trim().replace(/-/g, ":").toLowerCase() ?? ""
    if (/^[0-9a-f]{12}$/.test(value)) return value.match(/../g)!.join(":")
    return /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(value) ? value : ""
}

export function openWrtError(error: unknown) {
    if (error instanceof V2Error) return error.detail || error.message
    if (error instanceof Error && !(error instanceof TypeError) && !(error instanceof SyntaxError))
        return error.message
    return "请求失败，请检查网络后重试。"
}

function isDuplicateTarget(error: unknown) {
    if (!(error instanceof V2Error)) return false
    if (error.status === 409 && !error.code && !error.detail) return true
    return /duplicate|already[ _-]exists|target_exists|已存在|已添加|重复/i.test(
        `${error.code ?? ""} ${error.detail ?? ""}`,
    )
}

export function openWrtApi(serverId: number) {
    const base = `servers/${serverId}/openwrt`
    const clients = `${base}/clients`
    const wol = `${base}/wol`
    return {
        clients,
        wol,
        async loadClients() {
            const data = await v2<OpenWrtClient[] | ClientList>(clients)
            const rows = Array.isArray(data) ? data : (data.clients ?? data.profiles ?? data.items)
            if (!Array.isArray(rows)) throw new Error("无法识别客户端列表")
            return rows
        },
        async loadWol(): Promise<WolStatus> {
            const data = await v2<WolList | WolTarget[]>(wol)
            if (Array.isArray(data)) return { targets: data }
            const targets = data.targets ?? data.items ?? []
            if (
                !Array.isArray(targets) ||
                (data.available === undefined && !("targets" in data || "items" in data))
            ) {
                throw new Error(data.message || "无法识别远程开机状态，请刷新重试。")
            }
            return { ...data, targets }
        },
        saveAlias(mac: string, alias: string, category: string) {
            return v2(
                `${clients}/${encodeURIComponent(normalizeMac(mac) || mac)}/alias`,
                { alias, category },
                FetcherMethod.PUT,
            )
        },
        async addTarget(client: OpenWrtClient) {
            const target = { mac: normalizeMac(client.mac), name: clientLabel(client) }
            try {
                await v2(wol, target)
                return { target, duplicate: false }
            } catch (error) {
                if (isDuplicateTarget(error)) {
                    return { target: { mac: target.mac }, duplicate: true }
                }
                throw error
            }
        },
    }
}
