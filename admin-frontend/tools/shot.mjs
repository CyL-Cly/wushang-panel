// 预览截图：node tools/shot.mjs <outDir> <path[,path...]> [width] [height] [light|dark]
// 用系统 Edge 无头打开 4188 预览服务并逐页截图，仅用于人工核对外观。
import { chromium } from "@playwright/test"
import fs from "node:fs"
import path from "node:path"

const [, , outDir = "shots", pathsArg = "/dashboard/servers", w = "1440", h = "900", scheme = "dark", ...actions] =
    process.argv
const base = process.env.PREVIEW || "http://127.0.0.1:4188"
const paths = pathsArg.split(",")
fs.mkdirSync(outDir, { recursive: true })

const browser = await chromium.launch({ channel: "msedge", headless: true })
const context = await browser.newContext({
    viewport: { width: Number(w), height: Number(h) },
    colorScheme: scheme === "light" ? "light" : "dark",
    deviceScaleFactor: 1,
})
const page = await context.newPage()
page.on("pageerror", (e) => console.log("[pageerror]", e.message))
page.on("console", (m) => {
    if (m.type() === "error") console.log("[console.error]", m.text())
})
for (const p of paths) {
    await page.goto(base + p, { waitUntil: "networkidle" })
    await page.waitForTimeout(900)
    for (const action of actions) {
        if (action.startsWith("click=")) {
            await page.locator(action.slice(6)).first().click()
            await page.waitForTimeout(500)
        } else if (action.startsWith("shot=")) {
            await page.screenshot({ path: path.join(outDir, action.slice(5) + `.${scheme}.png`) })
            console.log("shot", action.slice(5))
        }
    }
    const name = (p.replace(/^\/dashboard\/?/, "").replace(/[/?#]/g, "_") || "index") + `.${scheme}.png`
    await page.screenshot({ path: path.join(outDir, name), fullPage: true })
    console.log("shot", name)
}
await browser.close()
