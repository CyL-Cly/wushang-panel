import { v2 } from "@/api/v2"
import { useCallback, useEffect, useState } from "react"
import { toast } from "sonner"

export const installMessages: Record<string, string> = {
    pending: "正在下载或安装千问办公，可在任务管理器的操作记录中查看结果。",
    ok: "千问办公安装程序已成功退出。",
    denied: "请在本机 Agent 为此面板开启远程控制。",
    unsupported: "需要支持安装千问办公的 Windows x64 Agent（2.1.4 起）。",
    busy: "设备正在处理其他操作，请先查看操作记录。",
    download_failed: "安装包下载失败，请检查设备网络和磁盘空间。",
    verify_failed: "安装包签名或产品校验失败，已取消安装。",
    launch_failed: "无法启动安装程序，请检查本机权限。",
    install_failed: "安装程序返回错误，请检查本机安装状态。",
    failed: "设备执行失败，请检查本机配置和目录权限。",
    unknown: "安装结果未确认，请先核对设备和操作记录，系统不会自动重试。",
}

type Operation = { status: string }

export function InstallQwenWork({ id, name }: { id: number; name: string }) {
    const [pending, setPending] = useState(false)
    const [request, setRequest] = useState("")
    const base = `servers/${id}/`

    const finish = useCallback(
        (status: string) => {
            setPending(false)
            setRequest("")
            toast(name, { description: installMessages[status] ?? installMessages.unknown })
        },
        [name],
    )

    useEffect(() => {
        if (!request) return
        let cancelled = false
        let timer: ReturnType<typeof setTimeout>
        async function poll() {
            try {
                const op = await v2<Operation>(base + "operations/" + request)
                if (cancelled) return
                if (op.status === "pending") timer = setTimeout(poll, 5000)
                else finish(op.status)
            } catch {
                if (!cancelled) finish("unknown")
            }
        }
        timer = setTimeout(poll, 3000)
        return () => {
            cancelled = true
            clearTimeout(timer)
        }
    }, [base, request, finish])

    async function install() {
        if (
            pending ||
            !confirm(
                `在「${name}」下载并静默安装最新版千问办公？\n服务模式将为所有用户安装，桌面模式使用默认安装范围。可能覆盖已有版本，请先保存工作。`,
            )
        )
            return
        setPending(true)
        try {
            const requestId = crypto.randomUUID()
            const op = await v2<Operation>(base + "install-qwenwork", { id: requestId })
            if (op.status !== "pending") return finish(op.status)
            setRequest(requestId)
            toast(name, { description: installMessages.pending })
        } catch (error) {
            setPending(false)
            toast.error(name, { description: String(error) + "，请核对操作记录。" })
        }
    }

    return (
        <button type="button" className="link" disabled={pending} onClick={install}>
            {pending ? "正在安装千问办公…" : "安装千问办公"}
        </button>
    )
}
