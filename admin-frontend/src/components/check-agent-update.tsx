import { v2 } from "@/api/v2"
import { useState } from "react"
import { toast } from "sonner"

export function CheckAgentUpdate({ id, name }: { id: number; name: string }) {
    const [pending, setPending] = useState(false)
    async function check() {
        if (
            pending ||
            !confirm(`让「${name}」立即检查更新？发现新版时，已启用自动更新的服务会升级并短暂重连。`)
        )
            return
        setPending(true)
        try {
            const { status, latest } = await v2<{ status: string; latest?: string }>(
                `servers/${id}/check-update`,
                {},
            )
            const messages: Record<string, string> = {
                current: `没有更高版本，当前发布版为 ${latest}。`,
                requested: `发现 ${latest}，已请求本机更新。请在重连后核对版本。`,
                manual: `发现 ${latest}，设备未使用配套更新服务，请手动升级。`,
                disabled: "设备已关闭自动更新，未发起检查。",
                unsupported: "此 Agent 不支持主动检查，请等待定时升级或手动安装 2.1.3 及以上版本。",
                busy: "设备正在检查或刚刚检查过，请一分钟后重试。",
                failed: "检查或启动更新失败，请查看设备日志。",
                unknown: "未收到检查结果，请稍后核对版本。",
            }
            toast(name, { description: messages[status] ?? messages.unknown })
        } catch (error) {
            toast.error(name, { description: String(error) })
        } finally {
            setPending(false)
        }
    }
    return (
        <button type="button" className="link" onClick={check} disabled={pending}>
            {pending ? "检查中…" : "检查更新"}
        </button>
    )
}
