import { swrFetcher } from "@/api/api"
import { deleteServer } from "@/api/server"
import { ActionButtonGroup } from "@/components/action-button-group"
import {
    CheckAgentUpdate,
    CheckAllAgentUpdates,
    type UpdateCheckResult,
} from "@/components/check-agent-update"
import { InstallQwenWork } from "@/components/install-qwenwork"
import { HeaderButtonGroup } from "@/components/header-button-group"
import { NoteMenu } from "@/components/note-menu"
import PairDevice from "@/components/pair-device"
import { ServerCard } from "@/components/server"
import { Checkbox } from "@/components/ui/checkbox"
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table"
import { useServer } from "@/hooks/useServer"
import {
    ServerStatusFilter,
    ServerUpdateChecks,
    ServerWithUpgrade,
    countServersByStatus,
    filterServers,
    formatLastActive,
    getServerUpgradeIndicator,
    isOpenWrtServer,
} from "@/lib/server-status"
import { selectableTableFeatures } from "@/lib/table"
import { format } from "@/lib/task"
import { cn, joinIP } from "@/lib/utils"
import { ModelServer as Server } from "@/types"
import { ColumnDef, flexRender, useTable } from "@tanstack/react-table"
import { Search, X } from "lucide-react"
import { useCallback, useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import useSWR from "swr"

type ServerTableMeta = { checks: ServerUpdateChecks }
const knownUpdateStates = new Set([
    "manual",
    "requested",
    "current",
    "upgrade_required",
    "upgrade_in_progress",
])

export default function ServerPage() {
    const { t } = useTranslation()
    const { data, mutate, error, isLoading } = useSWR<Server[]>("/api/v1/server", swrFetcher, {
        refreshInterval: 3000,
        revalidateOnReconnect: false,
    })
    const { serverGroups } = useServer()
    const [statusFilter, setStatusFilter] = useState<ServerStatusFilter>("all")
    const [query, setQuery] = useState("")
    const [checks, setChecks] = useState<ServerUpdateChecks>({})
    const reportResult = useCallback((result: UpdateCheckResult, baseline?: string) => {
        const { id, status, latest } = result
        // A failed or offline check should not erase the last known update.
        if (!knownUpdateStates.has(status)) return
        setChecks((prev) => ({ ...prev, [id]: { baseline, status, latest } }))
    }, [])

    useEffect(() => {
        if (error)
            toast(t("Error"), {
                description: t("Results.ErrorFetchingResource", { error: error.message }),
            })
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [error])

    // columns 必须保持引用稳定：flexRender 会把 cell/header 函数当作组件类型，
    // 每次渲染新建的函数会让单元格整棵子树重挂载（弹窗、浮层状态随之丢失）。
    const columns = useMemo<ColumnDef<typeof selectableTableFeatures, Server>[]>(() => [
        {
            id: "select",
            header: ({ table }) => (
                <Checkbox
                    checked={
                        table.getIsAllPageRowsSelected() ||
                        (table.getIsSomePageRowsSelected() && "indeterminate")
                    }
                    onCheckedChange={(value) => table.toggleAllPageRowsSelected(!!value)}
                    aria-label={t("SelectAllServers", { defaultValue: "全选当前列表服务器" })}
                />
            ),
            cell: ({ row }) => (
                <Checkbox
                    checked={row.getIsSelected()}
                    onCheckedChange={(value) => row.toggleSelected(!!value)}
                    aria-label={`${t("SelectServer", { defaultValue: "选择服务器" })} ${row.original.name}`}
                />
            ),
            enableHiding: false,
        },
        {
            header: "ID",
            accessorKey: "id",
            accessorFn: (row) => `${row.id}(${row.display_index})`,
        },
        {
            header: t("Name"),
            accessorKey: "name",
            accessorFn: (row) => row.name,
            cell: ({ row }) => {
                const s = row.original
                return (
                    <div className="max-w-40 whitespace-normal break-words font-medium">
                        <div>{s.name}</div>
                        {isOpenWrtServer(s) && (
                            <a className="link text-xs" href={`/dashboard/server/${s.id}/openwrt`}>
                                OpenWrt 客户端
                            </a>
                        )}
                    </div>
                )
            },
        },
        {
            header: t("Group"),
            accessorKey: "groups",
            accessorFn: (row) => {
                return (
                    serverGroups
                        ?.filter((sg) => sg.servers?.includes(row.id))
                        .map((sg) => sg.group.id) || []
                )
            },
        },
        {
            id: "ip",
            header: "IP",
            cell: ({ row }) => {
                const s = row.original
                return (
                    <div className="max-w-36 whitespace-normal break-words font-mono text-xs">
                        {joinIP(s.geoip?.ip) || "-"}
                    </div>
                )
            },
        },
        {
            header: t("Status", { defaultValue: "状态" }),
            id: "health",
            // 在线状态由服务端判定（agent 会话），前端不比较时间戳。
            accessorFn: (r) => (r.online ? "在线" : "离线"),
            cell: ({ row, table }) => {
                const s = row.original as ServerWithUpgrade
                const meta = table.options.meta as ServerTableMeta
                const indicator = getServerUpgradeIndicator(s, meta.checks[s.id])
                const lastActive = formatLastActive(s.last_active)
                return (
                    <div className="flex min-w-24 flex-col items-start gap-1">
                        {s.online ? (
                            <span className="badge green">
                                {t("Online", { defaultValue: "在线" })}
                            </span>
                        ) : (
                            <span className="badge orange">
                                {t("Offline", { defaultValue: "离线" })}
                            </span>
                        )}
                        {indicator && (
                            <span
                                className={cn(
                                    "badge",
                                    indicator.kind === "required" ? "destructive" : "orange",
                                )}
                                data-upgrade={indicator.kind}
                                title={indicator.detail}
                            >
                                {indicator.label}
                            </span>
                        )}
                        {!s.online && lastActive && (
                            <small className="muted whitespace-nowrap">
                                {t("LastActive", { defaultValue: "最后在线" })} {lastActive}
                            </small>
                        )}
                    </div>
                )
            },
        },
        { header: "CPU", id: "cpu", accessorFn: (r) => format("cpu", r.state?.cpu) },
        { header: "内存", id: "memory", accessorFn: (r) => format("memory", r.state?.mem_used) },
        { header: "网络", id: "network", accessorFn: (r) => format("rx", r.state?.net_in_speed) },
        {
            header: t("Version"),
            accessorKey: "host.version",
            accessorFn: (row) => row.host?.version || t("Unknown"),
            cell: ({ row }) => {
                const s = row.original
                return (
                    <div className="flex flex-col">
                        <span>{s.host?.version || t("Unknown")}</span>
                        {s.host?.platform && (
                            <small className="muted">{s.host.platform}</small>
                        )}
                    </div>
                )
            },
        },
        {
            header: t("EnableDDNS"),
            accessorKey: "enableDDNS",
            accessorFn: (row) => row.enable_ddns ?? false,
        },
        {
            header: t("HideForGuest"),
            accessorKey: "hideForGuest",
            accessorFn: (row) => row.hide_for_guest ?? false,
        },
        {
            id: "note",
            header: t("Note"),
            cell: ({ row }) => {
                const s = row.original
                return <NoteMenu note={{ private: s.note, public: s.public_note }} />
            },
        },

        {
            id: "actions",
            header: t("Actions"),
            cell: ({ row }) => {
                const s = row.original
                return (
                    <ActionButtonGroup
                        className="row"
                        delete={{ fn: deleteServer, id: s.id, mutate: mutate }}
                    >
                        <>
                            <ServerCard mutate={mutate} data={s} />
                            <a className="link" href={`/dashboard/server/${s.id}/access-ips`}>
                                访问 IP
                            </a>
                            <a
                                className="link"
                                href={`/dashboard/server/${s.id}/task-manager`}
                            >
                                任务管理器
                            </a>
                            <CheckAgentUpdate
                                id={s.id}
                                name={s.name}
                                version={s.host?.version}
                                onResult={reportResult}
                            />
                            {s.host?.platform?.toLowerCase() === "windows" && (
                                <InstallQwenWork key={s.id} id={s.id} name={s.name} />
                            )}
                        </>
                    </ActionButtonGroup>
                )
            },
        },
    ], [t, serverGroups, mutate, reportResult])

    const dataCache = useMemo(() => {
        return data ?? []
    }, [data])

    const counts = useMemo(() => countServersByStatus(dataCache, checks), [dataCache, checks])
    const filteredData = useMemo(
        () => filterServers(dataCache, statusFilter, query, checks),
        [dataCache, statusFilter, query, checks],
    )

    const table = useTable({
        features: selectableTableFeatures,
        data: filteredData,
        meta: { checks } satisfies ServerTableMeta,
        columns,
        getRowId: (row) => String(row.id),
    })

    const selectedRows = table.getSelectedRowModel().rows
    const statusOptions: { value: ServerStatusFilter; label: string }[] = [
        { value: "all", label: t("All", { defaultValue: "全部" }) },
        { value: "online", label: t("Online", { defaultValue: "在线" }) },
        { value: "offline", label: t("Offline", { defaultValue: "离线" }) },
        { value: "needs_update", label: t("NeedsUpdate", { defaultValue: "需更新" }) },
    ]

    return (
        <div className="stack">
            <div className="page-head">
                <HeaderButtonGroup
                    className="row wrap"
                    delete={{
                        fn: deleteServer,
                        id: selectedRows.map((r) => r.original.id),
                        mutate: mutate,
                    }}
                >
                    <PairDevice />
                    <CheckAllAgentUpdates
                        servers={dataCache}
                        mutate={mutate}
                        onResult={reportResult}
                    />
                </HeaderButtonGroup>
            </div>

            <div
                className="server-filter-bar"
                role="region"
                aria-label={t("ServerFilterRegion", { defaultValue: "服务器状态与搜索筛选" })}
            >
                <div
                    className="groups"
                    role="group"
                    aria-label={t("Status", { defaultValue: "状态" })}
                >
                    {statusOptions.map((opt) => (
                        <button
                            key={opt.value}
                            type="button"
                            className={statusFilter === opt.value ? "selected" : undefined}
                            aria-pressed={statusFilter === opt.value}
                            onClick={() => setStatusFilter(opt.value)}
                        >
                            <span>{opt.label}</span>
                            <span className="filter-count">{counts[opt.value]}</span>
                        </button>
                    ))}
                </div>
                <div className="search server-search">
                    <Search size={15} aria-hidden="true" />
                    <input
                        type="search"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder={t("SearchServers", {
                            defaultValue: "搜索名称、IP、备注、平台或版本",
                        })}
                        aria-label={t("SearchServers", {
                            defaultValue: "搜索名称、IP、备注、平台或版本",
                        })}
                    />
                    {query && (
                        <button
                            type="button"
                            className="plain server-search-clear"
                            onClick={() => setQuery("")}
                            aria-label={t("ClearSearch", { defaultValue: "清除搜索" })}
                        >
                            <X size={14} aria-hidden="true" />
                        </button>
                    )}
                </div>
                <div className="server-filter-meta muted" aria-live="polite">
                    {query && (
                        <span>
                            {filteredData.length}/{dataCache.length}
                        </span>
                    )}
                    {selectedRows.length > 0 && (
                        <button
                            type="button"
                            className="plain link"
                            onClick={() => table.resetRowSelection()}
                            aria-label={t("ClearSelection", { defaultValue: "清除已选服务器" })}
                        >
                            {t("SelectedCount", { defaultValue: "已选" })} {selectedRows.length}
                        </button>
                    )}
                </div>
            </div>

            <Table className="server-table min-w-[880px]">
                <TableHeader className="sticky top-0 z-10">
                    {table.getHeaderGroups().map((headerGroup) => (
                        <TableRow key={headerGroup.id}>
                            {headerGroup.headers.map((header) => {
                                return (
                                    <TableHead
                                        key={header.id}
                                        className={
                                            header.column.id === "name"
                                                ? "server-name-col"
                                                : undefined
                                        }
                                    >
                                        {header.isPlaceholder
                                            ? null
                                            : flexRender(
                                                  header.column.columnDef.header,
                                                  header.getContext(),
                                              )}
                                    </TableHead>
                                )
                            })}
                        </TableRow>
                    ))}
                </TableHeader>
                <TableBody>
                    {isLoading ? (
                        <TableRow>
                            <TableCell colSpan={columns.length} className="h-24 text-center">
                                {t("Loading")}...
                            </TableCell>
                        </TableRow>
                    ) : table.getRowModel().rows?.length ? (
                        table.getRowModel().rows.map((row) => (
                            <TableRow
                                key={row.id}
                                data-state={row.getIsSelected() && "selected"}
                                data-offline={!row.original.online ? "true" : undefined}
                            >
                                {row.getVisibleCells().map((cell) => (
                                    <TableCell
                                        key={cell.id}
                                        className={
                                            cell.column.id === "name"
                                                ? "server-name-col"
                                                : undefined
                                        }
                                    >
                                        {flexRender(
                                            cell.column.columnDef.cell,
                                            cell.getContext(),
                                        )}
                                    </TableCell>
                                ))}
                            </TableRow>
                        ))
                    ) : (
                        <TableRow>
                            <TableCell colSpan={columns.length} className="h-24 text-center">
                                {dataCache.length > 0 ? (
                                    <div className="flex flex-col items-center gap-3 py-2">
                                        <span className="muted">
                                            {t("NoMatchingServers", {
                                                defaultValue: "没有符合筛选条件的服务器",
                                            })}
                                        </span>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setStatusFilter("all")
                                                setQuery("")
                                            }}
                                        >
                                            {t("ClearFilters", { defaultValue: "清除筛选" })}
                                        </button>
                                    </div>
                                ) : (
                                    t("NoResults")
                                )}
                            </TableCell>
                        </TableRow>
                    )}
                </TableBody>
            </Table>
        </div>
    )
}
