import { swrFetcher } from "@/api/api"
import { deleteAppStoreApps } from "@/api/app-store"
import { ActionButtonGroup } from "@/components/action-button-group"
import { AppStoreCard } from "@/components/app-store-card"
import { CopyButton } from "@/components/copy-button"
import { HeaderButtonGroup } from "@/components/header-button-group"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table"
import { selectableTableFeatures } from "@/lib/table"
import { ModelAppStoreApp } from "@/types"
import { ColumnDef, flexRender, useTable } from "@tanstack/react-table"
import { ExternalLink } from "lucide-react"
import { useEffect, useMemo } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import useSWR from "swr"

export default function AppStorePage() {
    const { t } = useTranslation()
    const { data, mutate, error, isLoading } = useSWR<ModelAppStoreApp[]>(
        "/api/v1/app-store",
        swrFetcher,
    )

    const origin = useMemo(() => window.location.origin, [])
    const catalogUrl = `${origin}/app-store/apps.json`

    useEffect(() => {
        if (error) {
            toast.error(t("Error"), {
                description: t("Results.ErrorFetchingResource", {
                    error: error.message,
                }),
            })
        }
    }, [error, t])

    const columns = useMemo<ColumnDef<typeof selectableTableFeatures, ModelAppStoreApp>[]>(
        () => [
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
                header: "软件",
                accessorKey: "name",
                cell: ({ row }) => {
                    const s = row.original
                    return (
                        <div className="min-w-36">
                            <div className="font-medium">{s.name}</div>
                            <div className="text-muted-foreground font-mono text-xs">{s.slug}</div>
                        </div>
                    )
                },
            },
            {
                header: "版本",
                accessorKey: "version",
                cell: ({ row }) => (
                    <Badge variant="secondary" className="font-mono">
                        v{row.original.version}
                    </Badge>
                ),
            },
            {
                header: "分类",
                accessorKey: "category",
                cell: ({ row }) => row.original.category || "通用",
            },
            {
                header: "架构",
                accessorKey: "arch",
                cell: ({ row }) => (
                    <span className="font-mono text-xs">{row.original.arch || "不限"}</span>
                ),
            },
            {
                header: "状态",
                accessorKey: "enabled",
                cell: ({ row }) => (
                    <Badge variant={row.original.enabled ? "default" : "outline"}>
                        {row.original.enabled ? "已启用" : "已停用"}
                    </Badge>
                ),
            },
            {
                id: "oneliner",
                header: "一键安装命令",
                cell: ({ row }) => {
                    const s = row.original
                    const cmd = `curl -fsSL ${origin}/app-store/scripts/${s.slug}.sh | sudo bash`
                    return (
                        <div className="flex items-center gap-2">
                            <code className="bg-muted max-w-64 truncate rounded px-2 py-1 text-xs">
                                {cmd}
                            </code>
                            <CopyButton text={cmd} aria-label={`复制 ${s.name} 安装命令`} />
                        </div>
                    )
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
                            delete={{
                                fn: deleteAppStoreApps,
                                id: s.id,
                                mutate: mutate,
                            }}
                        >
                            <AppStoreCard mutate={mutate} data={s} />
                        </ActionButtonGroup>
                    )
                },
            },
        ],
        [mutate, origin, t],
    )

    const dataCache = useMemo(() => data ?? [], [data])

    const table = useTable({
        features: selectableTableFeatures,
        data: dataCache,
        columns,
    })

    const selectedRows = table.getSelectedRowModel().rows

    return (
        <div className="stack">
            <div className="rounded-lg border p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                        <div className="font-medium">托管应用商店源 JSON</div>
                        <div className="text-muted-foreground mt-1 text-sm">
                            Linux Agent 默认订阅此源（<code>https://wushang.dagongren.tech/app-store/apps.json</code>），此处新增、修改或停用会立即生效。
                        </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        <code className="bg-muted rounded px-2.5 py-1.5 text-xs">{catalogUrl}</code>
                        <CopyButton text={catalogUrl} aria-label="复制 JSON 地址" />
                        <Button variant="outline" size="sm" asChild>
                            <a href={catalogUrl} target="_blank" rel="noreferrer">
                                <ExternalLink className="mr-1 size-4" />
                                查看 JSON
                            </a>
                        </Button>
                    </div>
                </div>
            </div>

            <div className="page-head">
                <HeaderButtonGroup
                    className="row wrap"
                    delete={{
                        fn: deleteAppStoreApps,
                        id: selectedRows.map((r) => r.original.id),
                        mutate: mutate,
                    }}
                >
                    <AppStoreCard mutate={mutate} />
                </HeaderButtonGroup>
            </div>

            <Table>
                <TableHeader>
                    {table.getHeaderGroups().map((headerGroup) => (
                        <TableRow key={headerGroup.id}>
                            {headerGroup.headers.map((header) => (
                                <TableHead key={header.id}>
                                    {header.isPlaceholder
                                        ? null
                                        : flexRender(
                                              header.column.columnDef.header,
                                              header.getContext(),
                                          )}
                                </TableHead>
                            ))}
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
                            <TableRow key={row.id} data-state={row.getIsSelected() && "selected"}>
                                {row.getVisibleCells().map((cell) => (
                                    <TableCell key={cell.id}>
                                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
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
