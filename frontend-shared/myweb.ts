// Only the same-origin callback result is readable. OAuth codes, the verifier
// and token exchange stay outside the SPA.
export function checkMyWeb(done: (result: string) => void) {
    const frame = document.createElement("iframe")
    frame.hidden = true
    frame.title = "统一登录状态"
    frame.referrerPolicy = "no-referrer"
    const cancel = () => {
        clearTimeout(timer)
        frame.onload = null
        frame.remove()
    }
    const timer = window.setTimeout(cancel, 16000)
    frame.onload = () => {
        const page = frame.contentDocument
        if (!page || page.URL === "about:blank") return
        const result = page.body?.textContent?.trim()
        cancel()
        if (result && ["authenticated", "paused", "guest", "disabled"].includes(result)) done(result)
    }
    frame.src = "/api/sso/silent"
    document.body.append(frame)
    return cancel
}
