// 把 user-frontend/src/panel 的 style.css + panel.css 转成 admin-frontend 用的作用域版本。
// 规则：除 .app* 外的选择器一律加 body.app 前缀；.app* 改成 body.app*。
// 丢弃会污染通用元素的裸规则（i / form / footer / dialog），由 skin.css 单独处理。
import fs from "node:fs"
import path from "node:path"
import postcss from "postcss"

const [, , srcDir, outFile] = process.argv
const files = ["style.css", "panel.css"]
const DROP = new Set(["i", "form", "footer", "dialog", "dialog.wide", "dialog::backdrop"])
const REPLACE = { footer: ".sheet footer", dialog: ".sheet", "dialog.wide": ".sheet.wide" }

function map(sel) {
    const s = sel.trim()
    if (!s) return null
    if (DROP.has(s)) return REPLACE[s] ? "body.app " + REPLACE[s] : null
    if (s === "*") return "body.app *"
    if (s === "body") return "body.app"
    if (s.startsWith("body")) return "body.app" + s.slice(4)
    if (s.startsWith("html:root body #root .app")) return "body.app" + s.slice("html:root body #root .app".length)
    if (s.startsWith(".app")) return "body" + s
    return "body.app " + s
}

const root = postcss.parse(files.map((f) => fs.readFileSync(path.join(srcDir, f), "utf8")).join("\n"))
let dropped = 0
root.walkRules((rule) => {
    if (rule.parent?.type === "atrule" && /keyframes$/.test(rule.parent.name)) return
    const out = []
    for (const sel of rule.selectors) {
        const m = map(sel)
        if (m) out.push(m)
        else dropped++
    }
    if (!out.length) {
        rule.remove()
        return
    }
    rule.selectors = [...new Set(out)]
})

const css = `@layer components {\n/* 管理后台 · panel 样式系统（与用户端主页同源，作用域 body.app） */\n${root.toString()}\n}\n`
fs.writeFileSync(outFile, css)
console.log(`written ${outFile} (${css.length} bytes), dropped selectors: ${dropped}`)
