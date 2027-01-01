import {
    ACCESS_PAGE_SIZE,
    accessPath,
    accessSettingsPath,
    loadAccessPage,
    loadAccessSettingsWarning,
} from "@/api/access-ips"
import { V2Error } from "@/api/v2"
import { useAccessFilters } from "@/hooks/useAccessFilters"
import { type AccessWarning, formatAccessSummary, parseAccessWarning } from "@/lib/access-ips"
import type { ModelServer } from "@/types"
import { AlertTriangle, RefreshCw, Search } from "lucide-react"
import { Link, useParams } from "react-router-dom"
import useSWR from "swr"

function WarningBanner({ warning }: { warning: AccessWarning }) {
    return (
        <aside className="panel space-y-2 p-4 text-sm" role="alert">
            <div className="row wrap">
                <AlertTriangle size={16} className="text-[var(--badge-orange-ink)]" aria-hidden />
                <strong className="min-w-0 break-words">{warning.message}</strong>
            </div>
            {warning.reasons.map(({ label, count, files }, index) => (
                <details key={index}>
                    <summary className="cursor-pointer">
                        <span className="badge orange">
                            {label} {count}
                        </span>
                        <span className="muted ml-2 text-xs">查看日志文件</span>
                    </summary>
                    <ul className="row wrap mt-2">
                        {files.map((file, i) => (
                            <li key={i} className="max-w-full">
                                <code className="break-all rounded bg-[var(--dim)] px-2 py-1">
                                    {file}
                                </code>
                            </li>
                        ))}
                    </ul>
                </details>
            ))}
        </aside>
    )
}

function AccessPager({
    page,
    pages,
    pending,
    setPage,
}: {
    page: number
    pages: number
    pending: boolean
    setPage: (page: number) => void
}) {
    if (page > pages) {
        return (
            <button type="button" onClick={() => setPage(1)}>
                返回首页
            </button>
        )
    }
    if (pages === 1) return null

    return (
        <nav className="pager row wrap" aria-label="访问 IP 分页">
            <button type="button" disabled={pending || page <= 1} onClick={() => setPage(page - 1)}>
                上一页
            </button>
            <form
                className="row whitespace-nowrap"
                onSubmit={(event) => {
                    event.preventDefault()
                    const target = Number(new FormData(event.currentTarget).get("page"))
                    if (Number.isInteger(target) && target >= 1 && target <= pages) setPage(target)
                }}
            >
                <input
                    key={page}
                    type="number"
                    name="page"
                    className="max-w-24 tabular-nums"
                    aria-label="跳转页码"
                    min={1}
                    max={pages}
                    defaultValue={page}
                    required
                    disabled={pending}
                />
                <span className="muted tabular-nums">/ {pages} 页</span>
                <button type="submit" disabled={pending}>
                    跳转
                </button>
            </form>
            <button
                type="button"
                disabled={pending || page >= pages}
                onClick={() => setPage(page + 1)}
            >
                下一页
            </button>
        </nav>
    )
}

export default function AccessIpsPage() {
    const { id } = useParams()
    const serverId = Number(id)
    const { data: servers } = useSWR<ModelServer[]>("/api/v1/server", null)
    if (!Number.isSafeInteger(serverId) || serverId <= 0) return <p role="alert">服务器编号无效</p>
    const name = servers?.find((server) => server.id === serverId)?.name
    return <AccessList key={serverId} serverId={serverId} name={name} />
}

function AccessList({ serverId, name }: { serverId: number; name?: string }) {
    const { input, setInput, filters, pending, applyQuery, setPage } = useAccessFilters()
    const path = accessPath(serverId, filters)
    const { data, error, isValidating, mutate } = useSWR(path, loadAccessPage, {
        revalidateOnFocus: false,
        shouldRetryOnError: false,
    })
    const { data: settingsWarning } = useSWR(
        accessSettingsPath(serverId),
        loadAccessSettingsWarning,
        { revalidateOnFocus: false, shouldRetryOnError: false },
    )
    const warning = parseAccessWarning(data?.warning ?? settingsWarning)
    const summary = data && formatAccessSummary(data.rows, data.total, data.totalVisits)
    const pages = Math.max(1, Math.ceil((data?.total ?? 0) / ACCESS_PAGE_SIZE))
    const { query, page } = filters

    return (
        <div className="stack">
            <div className="page-head">
                <Link className="link" to="/dashboard/servers">
                    返回服务器
                </Link>
                <h2>访问 IP · {name || `#${serverId}`}</h2>
                <button
                    type="button"
                    disabled={isValidating || pending}
                    onClick={() => void mutate()}
                >
                    <RefreshCw size={15} aria-hidden />
                    刷新
                </button>
            </div>
            <section className="panel space-y-3 p-4" aria-label="访问 IP 筛选与统计">
                <div className="row wrap">
                    <div className="search w-80 max-w-full">
                        <Search size={15} aria-hidden />
                        <input
                            type="search"
                            aria-label="搜索 IP 或地区"
                            placeholder="搜索 IP 或地区"
                            value={input}
                            onChange={(event) => setInput(event.target.value)}
                        />
                    </div>
                    {(input || query) && (
                        <button type="button" onClick={() => applyQuery("")}>
                            清除筛选
                        </button>
                    )}
                </div>
                {summary && (
                    <div className="row wrap text-sm tabular-nums" role="status">
                        <span className="muted">本页 / {query ? "筛选结果" : "全部"}</span>
                        <span>
                            IP 数 <strong>{summary.rows}</strong>
                        </span>
                        <span>
                            访问次数 <strong>{summary.visits}</strong>
                        </span>
                        {warning ? (
                            <span className="badge orange">日志告警</span>
                        ) : (
                            <span className="badge green">无告警</span>
                        )}
                    </div>
                )}
            </section>
            {warning && <WarningBanner warning={warning} />}
            {error && (
                <p className="panel p-4" role="alert">
                    访问 IP 加载失败，{error instanceof V2Error ? error.message : "请刷新重试。"}
                </p>
            )}
            {!data && !error && (
                <p className="empty" role="status">
                    正在加载访问 IP…
                </p>
            )}
            {data && (
                <section
                    className="stack min-w-0"
                    aria-label="访问 IP 列表"
                    aria-busy={pending || isValidating}
                >
                    {data.rows.length ? (
                        <div className="table-wrap max-h-[60vh]" key={path}>
                            <table aria-label="访问 IP">
                                <thead className="sticky top-0">
                                    <tr>
                                        <th scope="col">IP 地址</th>
                                        <th scope="col">地区</th>
                                        <th scope="col">访问次数</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {data.rows.map(({ ip, region, visits }) => (
                                        <tr key={ip}>
                                            <td className="font-mono">{ip}</td>
                                            <td>
                                                {region && region !== query ? (
                                                    <button
                                                        type="button"
                                                        className="badge secondary"
                                                        aria-label={`筛选地区 ${region}`}
                                                        onClick={() => applyQuery(region)}
                                                    >
                                                        {region}
                                                    </button>
                                                ) : (
                                                    region || "—"
                                                )}
                                            </td>
                                            <td className="tabular-nums">
                                                {visits.toLocaleString("zh-CN")}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    ) : (
                        <p className="empty" role="status">
                            {page > 1
                                ? "当前页暂无数据"
                                : query
                                  ? "没有匹配的访问 IP"
                                  : "暂无访问记录"}
                        </p>
                    )}
                    <AccessPager page={page} pages={pages} pending={pending} setPage={setPage} />
                </section>
            )}
        </div>
    )
}
