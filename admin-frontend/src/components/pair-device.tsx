import { FetcherMethod } from "@/api/api"
import { v2 } from "@/api/v2"
import { Button } from "@/components/ui/button"
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { type InstallPlatform, generateInstallCommand, installPlatforms } from "@/lib/agent-install"
import { copyToClipboard } from "@/lib/utils"
import { useState } from "react"
import { toast } from "sonner"

export default function PairDevice() {
    const [code, setCode] = useState<{ code: string; id: string; expires_at: string }>()
    const [busy, setBusy] = useState(false)
    const [platform, setPlatform] = useState<InstallPlatform>("linux")
    const command = code ? generateInstallCommand(platform, window.location.href, code.code) : ""

    return (
        <Dialog
            defaultOpen={window.location.hash === "#pair"}
            onOpenChange={(open) => {
                if (!open) {
                    setCode(undefined)
                    setPlatform("linux")
                }
            }}
        >
            <DialogTrigger asChild>
                <Button>＋ 添加服务器</Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>安装并配对 Agent</DialogTitle>
                    <DialogDescription>
                        生成包含当前面板地址和一次性配对码的一键安装命令。面板托管的脚本会从
                        GitHub Releases 下载最新版 Agent（国内优先使用 gh-proxy.com）、完成配对并启动服务。
                    </DialogDescription>
                </DialogHeader>
                <div className="sheet-body">
                    {code ? (
                        <>
                            <div className="row between wrap text-sm">
                                <span>
                                    服务器地址：<code>{window.location.host}</code>
                                </span>
                                <span className="muted">
                                    {new Date(code.expires_at).toLocaleTimeString()} 失效 ·
                                    仅可使用一次
                                </span>
                            </div>
                            <div className="row wrap" aria-label="选择安装平台">
                                {installPlatforms.map((item) => (
                                    <Button
                                        key={item.id}
                                        type="button"
                                        size="sm"
                                        variant={platform === item.id ? "default" : "outline"}
                                        onClick={() => setPlatform(item.id)}
                                    >
                                        {item.label}
                                    </Button>
                                ))}
                            </div>
                            <pre className="max-h-72 select-all overflow-auto whitespace-pre-wrap break-all rounded-[12px] bg-[var(--dim)] p-4 text-xs leading-5">
                                {command}
                            </pre>
                            <p className="muted">
                                {platform === "windows"
                                    ? "在目标设备的管理员 PowerShell 中执行。"
                                    : platform === "linux"
                                      ? "在目标设备终端执行，系统会通过 sudo 获取管理员权限。"
                                      : "在 OpenWrt 的 root 终端执行。"}
                            </p>
                            <div className="row wrap">
                                <Button
                                    onClick={() =>
                                        copyToClipboard(command)
                                            .then(() => toast("一键安装命令已复制"))
                                            .catch(() => toast("复制失败，请手动选择命令"))
                                    }
                                >
                                    复制一键安装命令
                                </Button>
                                <Button
                                    variant="outline"
                                    onClick={() =>
                                        v2(
                                            "pairing-codes/" + code.id,
                                            undefined,
                                            FetcherMethod.DELETE,
                                        )
                                            .then(() => setCode(undefined))
                                            .catch((e) => toast(e.message))
                                    }
                                >
                                    撤销配对码
                                </Button>
                            </div>
                        </>
                    ) : (
                        <form
                            className="row"
                            onSubmit={async (e) => {
                                e.preventDefault()
                                setBusy(true)
                                try {
                                    setCode(
                                        await v2("pairing-codes", {
                                            name: new FormData(e.currentTarget).get("name"),
                                        }),
                                    )
                                } catch (e) {
                                    toast(String(e))
                                } finally {
                                    setBusy(false)
                                }
                            }}
                        >
                            <Input name="name" required maxLength={42} placeholder="服务器名称" />
                            <Button disabled={busy} className="shrink-0">
                                生成安装命令
                            </Button>
                        </form>
                    )}
                </div>
            </DialogContent>
        </Dialog>
    )
}
