import { createAppStoreApp, updateAppStoreApp } from "@/api/app-store"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from "@/components/ui/dialog"
import {
    Form,
    FormControl,
    FormField,
    FormItem,
    FormLabel,
    FormMessage,
} from "@/components/ui/form"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { IconButton } from "@/components/xui/icon-button"
import { ModelAppStoreApp } from "@/types"
import { zodResolver } from "@hookform/resolvers/zod"
import { useEffect, useState } from "react"
import { useForm } from "react-hook-form"
import { toast } from "sonner"
import { KeyedMutator } from "swr"
import { z } from "zod"

interface AppStoreCardProps {
    data?: ModelAppStoreApp
    mutate: KeyedMutator<ModelAppStoreApp[]>
}

const appStoreFormSchema = z.object({
    slug: z
        .string()
        .trim()
        .min(1, "请输入软件标识")
        .max(64, "标识长度不能超过 64")
        .regex(/^[a-z0-9][a-z0-9_-]*$/, "仅允许小写字母、数字、- 和 _，且以字母或数字开头"),
    name: z.string().trim().min(1, "请输入软件名称").max(128),
    version: z.string().trim().min(1, "请输入版本号").max(64),
    category: z.string().trim().max(64).optional(),
    arch: z.string().trim().max(128).optional(),
    install_type: z.enum(["script", "command"]),
    description: z.string().max(4096).optional(),
    homepage: z.string().trim().max(512).optional(),
    install_command: z.string().trim().min(1, "请输入一键安装脚本或命令"),
    uninstall_command: z.string().optional(),
    check_path: z.string().trim().max(256).optional(),
    service_name: z.string().trim().max(128).optional(),
    sort_order: z.coerce.number().int().min(-9999).max(9999),
    enabled: z.boolean(),
})

type AppStoreFormInput = z.input<typeof appStoreFormSchema>
type AppStoreFormOutput = z.output<typeof appStoreFormSchema>

function toDefaults(data?: ModelAppStoreApp): AppStoreFormInput {
    if (data) {
        return {
            slug: data.slug ?? "",
            name: data.name ?? "",
            version: data.version ?? "",
            category: data.category ?? "通用",
            arch: data.arch ?? "",
            install_type: data.install_type === "command" ? "command" : "script",
            description: data.description ?? "",
            homepage: data.homepage ?? "",
            install_command: data.install_command ?? "",
            uninstall_command: data.uninstall_command ?? "",
            check_path: data.check_path ?? "",
            service_name: data.service_name ?? "",
            sort_order: data.sort_order ?? 100,
            enabled: data.enabled ?? true,
        }
    }
    return {
        slug: "",
        name: "",
        version: "",
        category: "通用",
        arch: "amd64,arm64",
        install_type: "script",
        description: "",
        homepage: "",
        install_command: "",
        uninstall_command: "",
        check_path: "",
        service_name: "",
        sort_order: 100,
        enabled: true,
    }
}

export const AppStoreCard: React.FC<AppStoreCardProps> = ({ data, mutate }) => {
    const [open, setOpen] = useState(false)
    const [saving, setSaving] = useState(false)
    const form = useForm<AppStoreFormInput, unknown, AppStoreFormOutput>({
        resolver: zodResolver(appStoreFormSchema),
        defaultValues: toDefaults(data),
    })

    useEffect(() => {
        if (open) {
            form.reset(toDefaults(data))
        }
    }, [open, data, form])

    const onSubmit = async (values: AppStoreFormOutput) => {
        setSaving(true)
        try {
            if (data?.id) {
                await updateAppStoreApp(data.id, values)
                toast.success("已更新软件信息")
            } else {
                await createAppStoreApp(values)
                toast.success("已添加软件到应用商店")
            }
            setOpen(false)
            await mutate()
        } catch (error: any) {
            toast.error("保存失败", {
                description: error?.message || String(error),
            })
        } finally {
            setSaving(false)
        }
    }

    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
                {data ? (
                    <IconButton variant="outline" icon="edit" aria-label="编辑软件" />
                ) : (
                    <IconButton icon="plus" aria-label="添加软件" />
                )}
            </DialogTrigger>
            <DialogContent className="sm:max-w-2xl">
                <ScrollArea className="max-h-[82vh] pr-3">
                    <DialogHeader>
                        <DialogTitle>{data ? `编辑软件：${data.name}` : "添加应用商店软件"}</DialogTitle>
                        <DialogDescription>
                            保存后会立即同步到托管 JSON（<code>/app-store/apps.json</code>）与一键安装脚本接口。
                        </DialogDescription>
                    </DialogHeader>
                    <Form {...form}>
                        <form onSubmit={form.handleSubmit(onSubmit)} className="mt-4 space-y-3">
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                <FormField
                                    control={form.control}
                                    name="slug"
                                    render={({ field }) => (
                                        <FormItem>
                                            <FormLabel>软件标识 (slug) *</FormLabel>
                                            <FormControl>
                                                <Input placeholder="如 codexrm-agent" {...field} />
                                            </FormControl>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                                <FormField
                                    control={form.control}
                                    name="name"
                                    render={({ field }) => (
                                        <FormItem>
                                            <FormLabel>软件名称 *</FormLabel>
                                            <FormControl>
                                                <Input placeholder="如 CodexRM Agent" {...field} />
                                            </FormControl>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                                <FormField
                                    control={form.control}
                                    name="version"
                                    render={({ field }) => (
                                        <FormItem>
                                            <FormLabel>版本号 *</FormLabel>
                                            <FormControl>
                                                <Input placeholder="如 1.7.0" {...field} />
                                            </FormControl>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                                <FormField
                                    control={form.control}
                                    name="category"
                                    render={({ field }) => (
                                        <FormItem>
                                            <FormLabel>分类</FormLabel>
                                            <FormControl>
                                                <Input placeholder="如 CodexRM / 工具" {...field} />
                                            </FormControl>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                                <FormField
                                    control={form.control}
                                    name="arch"
                                    render={({ field }) => (
                                        <FormItem>
                                            <FormLabel>支持架构（逗号分隔）</FormLabel>
                                            <FormControl>
                                                <Input placeholder="如 amd64,arm64（留空不限）" {...field} />
                                            </FormControl>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                                <FormField
                                    control={form.control}
                                    name="install_type"
                                    render={({ field }) => (
                                        <FormItem>
                                            <FormLabel>安装类型</FormLabel>
                                            <Select onValueChange={field.onChange} value={field.value}>
                                                <FormControl>
                                                    <SelectTrigger>
                                                        <SelectValue placeholder="选择类型" />
                                                    </SelectTrigger>
                                                </FormControl>
                                                <SelectContent>
                                                    <SelectItem value="script">Bash 脚本 (script)</SelectItem>
                                                    <SelectItem value="command">单行/多行命令 (command)</SelectItem>
                                                </SelectContent>
                                            </Select>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                            </div>

                            <FormField
                                control={form.control}
                                name="description"
                                render={({ field }) => (
                                    <FormItem>
                                        <FormLabel>简介</FormLabel>
                                        <FormControl>
                                            <Textarea rows={2} placeholder="简要描述软件用途与安装说明" {...field} />
                                        </FormControl>
                                        <FormMessage />
                                    </FormItem>
                                )}
                            />

                            <FormField
                                control={form.control}
                                name="install_command"
                                render={({ field }) => (
                                    <FormItem>
                                        <FormLabel>一键安装脚本 / 命令 *</FormLabel>
                                        <FormControl>
                                            <Textarea
                                                rows={8}
                                                className="font-mono text-xs"
                                                placeholder={"#!/usr/bin/env bash\nset -euo pipefail\n# 填写完整安装脚本或命令"}
                                                {...field}
                                            />
                                        </FormControl>
                                        <FormMessage />
                                    </FormItem>
                                )}
                            />

                            <FormField
                                control={form.control}
                                name="uninstall_command"
                                render={({ field }) => (
                                    <FormItem>
                                        <FormLabel>卸载脚本 / 命令（可选）</FormLabel>
                                        <FormControl>
                                            <Textarea
                                                rows={4}
                                                className="font-mono text-xs"
                                                placeholder="留空则面板不提供卸载按钮"
                                                {...field}
                                            />
                                        </FormControl>
                                        <FormMessage />
                                    </FormItem>
                                )}
                            />

                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                <FormField
                                    control={form.control}
                                    name="check_path"
                                    render={({ field }) => (
                                        <FormItem>
                                            <FormLabel>已安装检测路径（可选）</FormLabel>
                                            <FormControl>
                                                <Input placeholder="/opt/codexrm/bin/codexrm-server" {...field} />
                                            </FormControl>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                                <FormField
                                    control={form.control}
                                    name="service_name"
                                    render={({ field }) => (
                                        <FormItem>
                                            <FormLabel>systemd 服务名（可选）</FormLabel>
                                            <FormControl>
                                                <Input placeholder="如 codexrm-agent" {...field} />
                                            </FormControl>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                                <FormField
                                    control={form.control}
                                    name="homepage"
                                    render={({ field }) => (
                                        <FormItem>
                                            <FormLabel>项目主页（可选）</FormLabel>
                                            <FormControl>
                                                <Input placeholder="https://github.com/..." {...field} />
                                            </FormControl>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                                <FormField
                                    control={form.control}
                                    name="sort_order"
                                    render={({ field }) => (
                                        <FormItem>
                                            <FormLabel>排序（越小越靠前）</FormLabel>
                                            <FormControl>
                                                <Input
                                                    type="number"
                                                    name={field.name}
                                                    ref={field.ref}
                                                    onBlur={field.onBlur}
                                                    value={typeof field.value === "number" || typeof field.value === "string" ? field.value : ""}
                                                    onChange={(e) => field.onChange(e.target.value)}
                                                />
                                            </FormControl>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                            </div>

                            <FormField
                                control={form.control}
                                name="enabled"
                                render={({ field }) => (
                                    <FormItem className="flex items-center gap-2 space-y-0 pt-1">
                                        <FormControl>
                                            <Checkbox
                                                id="app-store-enabled"
                                                checked={field.value}
                                                onCheckedChange={(checked) => field.onChange(checked === true)}
                                            />
                                        </FormControl>
                                        <Label htmlFor="app-store-enabled">在应用商店源 JSON 中启用此软件</Label>
                                    </FormItem>
                                )}
                            />

                            <DialogFooter className="pt-2">
                                <DialogClose asChild>
                                    <Button type="button" variant="outline">
                                        取消
                                    </Button>
                                </DialogClose>
                                <Button type="submit" disabled={saving}>
                                    {saving ? "保存中..." : "保存"}
                                </Button>
                            </DialogFooter>
                        </form>
                    </Form>
                </ScrollArea>
            </DialogContent>
        </Dialog>
    )
}
