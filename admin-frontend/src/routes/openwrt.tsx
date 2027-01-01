import {
    type OpenWrtClient,
    type WolStatus,
    clientLabel,
    normalizeMac,
    openWrtApi,
    openWrtError,
} from "@/api/openwrt"
import { V2Error } from "@/api/v2"
import type { ModelServer } from "@/types"
import { Check, Pencil, Plus, RefreshCw, Search } from "lucide-react"
import { useState } from "react"
import { Link, useParams } from "react-router-dom"
import useSWR from "swr"

const unavailableReasons: Record<string, string> = {
    openwrt_offline: "路由器离线，请在路由器重新连接后刷新。",
    wol_unsupported: "此路由器不支持远程开机，请检查固件和 Agent 版本。",
    not_ready: "远程开机尚未就绪，请稍后刷新。",
}

function WolBanner({ status, error }: { status?: WolStatus; error?: unknown }) {
    const targets = status?.targets ?? []
    return (
        <section className="panel space-y-2 p-4" aria-label="远程开机">
            <div className="row wrap" role="status">
                <h3>远程开机</h3>
                {error ? (
                    <span className="badge destructive">状态获取失败</span>
                ) : !status ? (
                    <span className="muted">正在检查…</span>
                ) : status.available === false ? (
                    <>
                        <span className="badge orange">暂不可用</span>
                        <span>
                            {unavailableReasons[status.reason ?? ""] ?? "当前无法添加开机目标。"}
                        </span>
                    </>
                ) : (
                    <span className="badge green">可用 · 已添加 {targets.length} 台</span>
                )}
            </div>
            {error ? (
                <p role="alert">{openWrtError(error)}</p>
            ) : status?.available === false ? (
                status.message && <p className="muted">{status.message}</p>
            ) : status && !targets.length ? (
                <p className="muted">
                    还没有开机目标。找到支持网络唤醒的电脑，点击「添加到远程开机」即可保存名称和 MAC
                    地址。
                </p>
            ) : (
                targets.length > 0 && (
                    <details>
                        <summary className="cursor-pointer text-sm">查看已添加的目标</summary>
                        <ul className="mt-2 space-y-1 text-sm">
                            {targets.map((target) => (
                                <li key={target.mac} className="break-all">
                                    {target.name}{" "}
                                    <span className="muted font-mono">{target.mac}</span>
                                </li>
                            ))}
                        </ul>
                    </details>
                )
            )}
        </section>
    )
}

interface RowProps {
    client: OpenWrtClient
    canAdd: boolean
    added: boolean
    saveAlias: (alias: string, category: string) => Promise<void>
    addTarget: () => Promise<boolean>
}

function ClientRow({ client, canAdd, added, saveAlias, addTarget }: RowProps) {
    const [draft, setDraft] = useState<{ alias: string; category: string }>()
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState("")
    const [duplicate, setDuplicate] = useState(false)
    const label = clientLabel(client)
    const mac = normalizeMac(client.mac)

    function cancelEdit() {
        setDraft(undefined)
        setError("")
    }

    async function submit() {
        if (busy) return
        setBusy(true)
        setError("")
        try {
            if (draft) {
                await saveAlias(draft.alias.trim(), draft.category.trim())
                setDraft(undefined)
            } else if (canAdd && !added) {
                setDuplicate(await addTarget())
            }
        } catch (e) {
            setError(openWrtError(e))
        } finally {
            setBusy(false)
        }
    }

    return (
        <li className="space-y-2 py-4" aria-label={label} aria-busy={busy}>
            <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-[1_1_15rem]">
                    <div className="row wrap">
                        <strong className="break-all">{label}</strong>
                        {client.category && (
                            <span
                                className="badge secondary max-w-full truncate"
                                title={client.category}
                            >
                                {client.category}
                            </span>
                        )}
                        {client.online !== undefined && (
                            <small className="muted">{client.online ? "在线" : "离线"}</small>
                        )}
                    </div>
                    <div className="muted mt-1 break-all text-xs">
                        {[client.hostname || client.name, client.ip, client.mac]
                            .filter((part) => part && part !== label)
                            .join(" · ")}
                    </div>
                </div>
                {!mac ? (
                    <small className="muted">缺少有效 MAC 地址</small>
                ) : (
                    !draft && (
                        <div className="row wrap">
                            <button
                                type="button"
                                className="link"
                                disabled={busy}
                                aria-label={`编辑 ${label} 的别名和分类`}
                                onClick={() => {
                                    setError("")
                                    setDraft({
                                        alias: client.alias ?? "",
                                        category: client.category ?? "",
                                    })
                                }}
                            >
                                <Pencil size={15} />
                                {client.alias?.trim() ? "编辑别名和分类" : "设置别名和分类"}
                            </button>
                            {added ? (
                                <span className="badge green" role="status">
                                    <Check size={15} />
                                    {duplicate ? "目标已存在" : "已添加到远程开机"}
                                </span>
                            ) : (
                                <button type="button" disabled={!canAdd || busy} onClick={submit}>
                                    <Plus size={15} />
                                    {busy ? "正在添加…" : "添加到远程开机"}
                                </button>
                            )}
                        </div>
                    )
                )}
            </div>
            {draft && (
                <form
                    className="flex flex-wrap items-end gap-3"
                    aria-label={`编辑 ${label}`}
                    onSubmit={(event) => {
                        event.preventDefault()
                        void submit()
                    }}
                    onKeyDown={(event) => {
                        if (event.key === "Escape" && !busy && !event.nativeEvent.isComposing)
                            cancelEdit()
                    }}
                >
                    <label className="min-w-0 flex-[2_1_12rem]">
                        别名
                        <input
                            autoFocus
                            value={draft.alias}
                            disabled={busy}
                            placeholder="例如 书房电脑"
                            onChange={(e) => setDraft({ ...draft, alias: e.target.value })}
                        />
                    </label>
                    <label className="min-w-0 flex-[1_1_9rem]">
                        分类
                        <input
                            value={draft.category}
                            disabled={busy}
                            placeholder="例如 电脑"
                            onChange={(e) => setDraft({ ...draft, category: e.target.value })}
                        />
                    </label>
                    <div className="row">
                        <button type="submit" className="primary" disabled={busy}>
                            {busy ? "保存中…" : "保存"}
                        </button>
                        <button type="button" disabled={busy} onClick={cancelEdit}>
                            取消
                        </button>
                    </div>
                </form>
            )}
            {error && <p role="alert">{error}</p>}
        </li>
    )
}

export default function OpenWrtPage() {
    const { id } = useParams()
    const { data: servers } = useSWR<ModelServer[]>("/api/v1/server", null)
    const serverId = Number(id)
    if (!Number.isSafeInteger(serverId) || serverId <= 0) return <p role="alert">路由器编号无效</p>
    const name = servers?.find((server) => server.id === serverId)?.name
    return <OpenWrtClients key={serverId} serverId={serverId} name={name} />
}

function OpenWrtClients({ serverId, name }: { serverId: number; name?: string }) {
    const api = openWrtApi(serverId)
    const clients = useSWR(api.clients, api.loadClients)
    const wol = useSWR(api.wol, api.loadWol)
    const [query, setQuery] = useState("")
    const rows = clients.data ?? []
    const needle = query.trim().toLowerCase()
    const filtered = !needle
        ? rows
        : rows.filter((client) =>
              [
                  client.alias,
                  client.category,
                  client.name,
                  client.hostname,
                  client.ip,
                  client.mac,
              ].some((part) => part?.toLowerCase().includes(needle)),
          )
    const targets = new Set(wol.data?.targets?.map((target) => normalizeMac(target.mac)))
    const canAdd = !!wol.data && !wol.error && wol.data.available !== false

    async function saveAlias(mac: string, alias: string, category: string) {
        await api.saveAlias(mac, alias, category)
        await clients.mutate(
            (current) =>
                current?.map((row) =>
                    normalizeMac(row.mac) === mac ? { ...row, alias, category } : row,
                ),
            { revalidate: false },
        )
    }

    async function addTarget(client: OpenWrtClient) {
        const { target, duplicate } = await api.addTarget(client).catch(async (error) => {
            // The router can go offline after the initial readiness check.
            if (
                error instanceof V2Error &&
                error.code &&
                Object.hasOwn(unavailableReasons, error.code)
            ) {
                await wol.mutate(
                    (current) => ({ ...current, available: false, reason: error.code }),
                    { revalidate: false },
                )
            }
            throw error
        })
        await wol.mutate(
            (current) => {
                if (
                    !current ||
                    current.targets?.some((item) => normalizeMac(item.mac) === target.mac)
                ) {
                    return current
                }
                return { ...current, targets: [...(current.targets ?? []), target] }
            },
            { revalidate: false },
        )
        return duplicate
    }

    return (
        <div className="stack">
            <div className="page-head">
                <Link className="link" to="/dashboard/servers">
                    返回服务器
                </Link>
                <h2>OpenWrt 客户端 · {name || `#${serverId}`}</h2>
                <button
                    type="button"
                    disabled={clients.isValidating || wol.isValidating}
                    onClick={() => {
                        void clients.mutate()
                        void wol.mutate()
                    }}
                >
                    <RefreshCw size={15} />
                    刷新
                </button>
            </div>
            <WolBanner status={wol.data} error={wol.error} />
            <section className="panel px-4 pt-4" aria-label="客户端列表">
                <div className="row wrap justify-between">
                    <h3>
                        客户端{" "}
                        {clients.data &&
                            (needle ? `${filtered.length}/${rows.length}` : rows.length)}
                    </h3>
                    <div className="search w-72 max-w-full">
                        <Search size={15} aria-hidden="true" />
                        <input
                            type="search"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            aria-label="搜索客户端"
                            placeholder="别名、分类、主机名、IP 或 MAC"
                        />
                    </div>
                </div>
                {rows.length > 0 && !rows.some((client) => client.alias?.trim()) && (
                    <p className="muted mt-3">
                        还没有客户端别名。点击「设置别名和分类」，为常用设备取个好记的名字。
                    </p>
                )}
                {clients.error && (
                    <p className="py-4" role="alert">
                        客户端加载失败。{openWrtError(clients.error)}
                    </p>
                )}
                {clients.isLoading ? (
                    <p className="empty">正在加载客户端…</p>
                ) : !clients.error && !filtered.length ? (
                    <p className="empty">
                        {needle
                            ? "没有匹配的客户端，请更换搜索词。"
                            : "暂无客户端。设备连接路由器并上报后，点击刷新。"}
                    </p>
                ) : (
                    <ul className="divide-y divide-[var(--line)]">
                        {filtered.map((client, index) => {
                            const mac = normalizeMac(client.mac)
                            return (
                                <ClientRow
                                    key={mac || index}
                                    client={client}
                                    canAdd={canAdd}
                                    added={!!mac && targets.has(mac)}
                                    saveAlias={(alias, category) => saveAlias(mac, alias, category)}
                                    addTarget={() => addTarget(client)}
                                />
                            )
                        })}
                    </ul>
                )}
            </section>
        </div>
    )
}
