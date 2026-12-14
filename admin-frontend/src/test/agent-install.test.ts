import { describe, expect, test } from "vitest"

import { generateInstallCommand } from "../lib/agent-install"

const code = "0123456789abcdef".repeat(4)

describe("agent install commands", () => {
    test("Linux runs the panel-hosted script with the current origin and pairing code", () => {
        const command = generateInstallCommand(
            "linux",
            "https://panel.example.com:8443/dashboard/servers",
            code,
        )
        expect(command).toBe(
            `curl -fsSL 'https://panel.example.com:8443/install.sh' | sudo sh -s -- 'https://panel.example.com:8443' '${code}' linux`,
        )
    })

    test("OpenWrt uses wget and selects its ARM64 package in the hosted script", () => {
        const command = generateInstallCommand(
            "openwrt",
            "https://openwrt-panel.example.com/dashboard",
            code,
        )
        expect(command).toBe(
            `wget -qO- 'https://openwrt-panel.example.com/install.sh' | sh -s -- 'https://openwrt-panel.example.com' '${code}' openwrt`,
        )
    })

    test("Windows invokes the panel-hosted PowerShell script with named arguments", () => {
        const command = generateInstallCommand(
            "windows",
            "https://panel.example.com:9443/dashboard",
            code,
        )
        expect(command).toContain(
            "Invoke-WebRequest -UseBasicParsing 'https://panel.example.com:9443/install.ps1'",
        )
        expect(command).toContain("-PanelUrl 'https://panel.example.com:9443'")
        expect(command).toContain(`-PairingCode '${code}'`)
    })

    test("IPv6 panel origins are preserved in both script and server URLs", () => {
        const command = generateInstallCommand("linux", "https://[2001:db8::1]/", code)
        expect(command).toContain("'https://[2001:db8::1]/install.sh'")
        expect(command).toContain(`-- 'https://[2001:db8::1]' '${code}' linux`)
    })

    test("invalid pairing codes cannot inject shell commands", () => {
        expect(() =>
            generateInstallCommand("linux", "https://panel.example.com", `${code}'; reboot; #`),
        ).toThrow("配对码格式无效")
    })

    test("non-HTTPS panel URLs are rejected because pairing requires TLS", () => {
        expect(() => generateInstallCommand("linux", "http://panel.example.com", code)).toThrow(
            "面板地址必须使用 HTTPS",
        )
    })
})
