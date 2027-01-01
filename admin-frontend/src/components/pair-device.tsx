import { FetcherMethod } from "@/api/api"
import { v2, V2Error } from "@/api/v2"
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
import {
    type AgentUpgrade,
    agentVersionGuide,
    parseDeviceReport,
    upgradeReason,
    upgradeSteps,
} from "@/lib/agent-upgrade"
import { copyToClipboard } from "@/lib/utils"
import { useState } from "react"
import { toast } from "sonner"

const retryPairing = "配对码已用过或过期时，请重新生成安装命令。"
const reconnectTip = "连接反复报 401 时，先核对面板地址。设备未配对或配对已失效时，请重新配对。"

function UpgradeNote({ upgrade }: { upgrade?: AgentUpgrade }) {
    const versions = agentVersionGuide(upgrade)
    const instructions = ["Agent 升级（HTTP 426）", versions, upgradeSteps, retryPairing].join("\n")
    return (
        <div className="space-y-2" role={upgrade ? "alert" : undefined}>
            <p className="break-words font-medium">
                426 · {upgrade?.message ?? upgradeReason}
            </p>
            <p className="muted">{versions}</p>
            <p>{upgradeSteps + retryPairing}</p>
            <button
                type="button"
                className="link"
                onClick={() =>
                    copyToClipboard(instructions)
                        .then(() => toast("升级说明已复制"))
                        .catch(() => toast("复制失败，请手动选择说明"))
                }
            >
                复制升级说明
            </button>
        </div>
    )
}

// The device calls /agent/pair directly. Its error response never reaches this tab.
function PairingHelp() {
    const [report, setReport] = useState<AgentUpgrade | null>()
    return (
        <details className="text-sm leading-6">
            <summary className="muted cursor-pointer">配对报 426 或连接反复报 401？</summary>
            <div className="mt-2 space-y-3 rounded-[12px] bg-[var(--dim)] p-3">
                <UpgradeNote upgrade={report ?? undefined} />
                <Input
                    aria-label="设备端 426 响应"
                    placeholder="可粘贴设备端 426 响应 JSON，仅在本地解析"
                    autoComplete="off"
                    spellCheck={false}
                    aria-invalid={report === null}
                    onChange={(event) => {
                        const text = event.target.value.trim()
                        setReport(text ? parseDeviceReport(text) ?? null : undefined)
                    }}
                />
                {report === null && <p role="alert">请仅粘贴 426 错误的 JSON 响应正文。</p>}
                <p className="muted">{reconnectTip}</p>
            </div>
        </details>
    )
}

export default function PairDevice() {
    const [code, setCode] = useState<{ code: string; id: string; expires_at: string }>()
    const [busy, setBusy] = useState(false)
    const [upgrade, setUpgrade] = useState<AgentUpgrade>()
    const [platform, setPlatform] = useState<InstallPlatform>("linux")
    const command = code ? generateInstallCommand(platform, window.location.href, code.code) : ""

    function showError(error: unknown) {
        const notice = error instanceof V2Error ? error.upgrade : undefined
        setUpgrade(notice)
        if (!notice) toast.error(error instanceof Error ? error.message : String(error))
    }

    return (
        <Dialog
            defaultOpen={window.location.hash === "#pair"}
            onOpenChange={(open) => {
                if (!open) {
                    setCode(undefined)
                    setUpgrade(undefined)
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
                                            .then(() => {
                                                setCode(undefined)
                                                setUpgrade(undefined)
                                            })
                                            .catch(showError)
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
                                setUpgrade(undefined)
                                try {
                                    setCode(
                                        await v2("pairing-codes", {
                                            name: new FormData(e.currentTarget).get("name"),
                                        }),
                                    )
                                } catch (e) {
                                    showError(e)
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
                    {upgrade ? (
                        <div className="rounded-[12px] bg-[var(--dim)] p-3 text-sm leading-6">
                            <UpgradeNote upgrade={upgrade} />
                        </div>
                    ) : (
                        <PairingHelp />
                    )}
                </div>
            </DialogContent>
        </Dialog>
    )
}
