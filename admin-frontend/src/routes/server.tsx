import { swrFetcher } from "@/api/api"
import { deleteServer } from "@/api/server"
import { ActionButtonGroup } from "@/components/action-button-group"
import { CheckAgentUpdate, CheckAllAgentUpdates } from "@/components/check-agent-update"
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
import { selectableTableFeatures } from "@/lib/table"
import { format } from "@/lib/task"
import { joinIP } from "@/lib/utils"
import { ModelServer as Server } from "@/types"
import { ColumnDef, flexRender, useTable } from "@tanstack/react-table"
import { useEffect, useMemo } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import useSWR from "swr"

export default function ServerPage() {
    const { t } = useTranslation()
    const { data, mutate, error, isLoading } = useSWR<Server[]>("/api/v1/server", swrFetcher, {
        refreshInterval: 3000,
        revalidateOnReconnect: false,
    })
    const { serverGroups } = useServer()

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
                    aria-label="Select all"
                />
            ),
            cell: ({ row }) => (
                <Checkbox
                    checked={row.getIsSelected()}
                    onCheckedChange={(value) => row.toggleSelected(!!value)}
                    aria-label="Select row"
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
                return <div className="max-w-24 whitespace-normal break-words">{s.name}</div>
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
                    <div className="max-w-24 whitespace-normal break-words">
                        {joinIP(s.geoip?.ip)}
                    </div>
                )
            },
        },
        {
            header: "状态",
            id: "health",
            // 在线状态由服务端判定（agent 会话），前端不比较时间戳。
            accessorFn: (r) => (r.online ? "在线" : "离线"),
        },
        { header: "CPU", id: "cpu", accessorFn: (r) => format("cpu", r.state?.cpu) },
        { header: "内存", id: "memory", accessorFn: (r) => format("memory", r.state?.mem_used) },
        { header: "网络", id: "network", accessorFn: (r) => format("rx", r.state?.net_in_speed) },
        {
            header: t("Version"),
            accessorKey: "host.version",
            accessorFn: (row) => row.host?.version || t("Unknown"),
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
                            <a
                                className="link"
                                href={`/dashboard/server/${s.id}/task-manager`}
                            >
                                任务管理器
                            </a>
                            <CheckAgentUpdate id={s.id} name={s.name} />
                            {s.host?.platform?.toLowerCase() === "windows" && (
                                <InstallQwenWork key={s.id} id={s.id} name={s.name} />
                            )}
                        </>
                    </ActionButtonGroup>
                )
            },
        },
    ], [t, serverGroups, mutate])

    const dataCache = useMemo(() => {
        return data ?? []
    }, [data])

    const table = useTable({
        features: selectableTableFeatures,
        data: dataCache,
        columns,
    })

    const selectedRows = table.getSelectedRowModel().rows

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
                    <CheckAllAgentUpdates servers={dataCache} mutate={mutate} />
                </HeaderButtonGroup>
            </div>
            <Table className="min-w-[960px]">
                <TableHeader className="sticky top-0 z-10">
                    {table.getHeaderGroups().map((headerGroup) => (
                        <TableRow key={headerGroup.id}>
                            {headerGroup.headers.map((header) => {
                                return (
                                    <TableHead key={header.id}>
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
                            >
                                {row.getVisibleCells().map((cell) => (
                                    <TableCell key={cell.id}>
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
                                {t("NoResults")}
                            </TableCell>
                        </TableRow>
                    )}
                </TableBody>
            </Table>
        </div>
    )
}
