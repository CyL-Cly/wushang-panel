export const installPlatforms = [
    { id: "linux", label: "Linux x86_64" },
    { id: "openwrt", label: "OpenWrt ARM64" },
    { id: "windows", label: "Windows x64" },
] as const

export type InstallPlatform = (typeof installPlatforms)[number]["id"]

function shellQuote(value: string) {
    return `'${value.replaceAll("'", `'"'"'`)}'`
}

function powerShellQuote(value: string) {
    return `'${value.replaceAll("'", "''")}'`
}

function panelOrigin(currentUrl: string) {
    const url = new URL(currentUrl)
    if (url.protocol !== "https:") throw new Error("面板地址必须使用 HTTPS")
    return url.origin
}

export function generateInstallCommand(
    platform: InstallPlatform,
    currentUrl: string,
    pairingCode: string,
) {
    if (!/^[0-9a-f]{64}$/.test(pairingCode)) throw new Error("配对码格式无效")
    const origin = panelOrigin(currentUrl)
    if (platform === "windows") {
        const scriptUrl = powerShellQuote(`${origin}/install.ps1`)
        return `& ([scriptblock]::Create((Invoke-WebRequest -UseBasicParsing ${scriptUrl}).Content)) -PanelUrl ${powerShellQuote(origin)} -PairingCode ${powerShellQuote(pairingCode)}`
    }
    const scriptUrl = shellQuote(`${origin}/install.sh`)
    const args = `${shellQuote(origin)} ${shellQuote(pairingCode)} ${platform}`
    return platform === "linux"
        ? `curl -fsSL ${scriptUrl} | sudo sh -s -- ${args}`
        : `wget -qO- ${scriptUrl} | sh -s -- ${args}`
}
