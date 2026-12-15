const hexes = {
    light: {
        background: "#f4f6fa",
        foreground: "#172136",
        card: "#ffffff",
        popover: "#ffffff",
        primary: "#237bfa",
        "primary-foreground": "#ffffff",
        secondary: "#eef1f6",
        "secondary-foreground": "#172136",
        muted: "#eef1f6",
        "muted-foreground": "#607089",
        accent: "#f7f9fc",
        "accent-foreground": "#237bfa",
        destructive: "#ed534e",
        "destructive-foreground": "#ffffff",
        border: "#e9edf4",
        input: "#e9edf4",
        ring: "#237bfa",
        "chart-1": "#237bfa",
        "chart-2": "#8860f7",
        "chart-3": "#0ab99f",
        "chart-4": "#ff9031",
        "chart-5": "#0eb77d",
    },
    dark: {
        background: "#0f1118",
        foreground: "#eff3ff",
        card: "#1b1e28",
        popover: "#1b1e28",
        primary: "#549aff",
        "primary-foreground": "#0f1118",
        secondary: "#303644",
        "secondary-foreground": "#eff3ff",
        muted: "#232734",
        "muted-foreground": "#98a6bd",
        accent: "#232734",
        "accent-foreground": "#549aff",
        destructive: "#ff6a5c",
        "destructive-foreground": "#0f1118",
        border: "#2c3140",
        input: "#2c3140",
        ring: "#549aff",
        "chart-1": "#549aff",
        "chart-2": "#ac8aff",
        "chart-3": "#25cfb2",
        "chart-4": "#ff9031",
        "chart-5": "#2cd897",
    },
}
function hsl(h) {
    const n = parseInt(h.slice(1), 16)
    const r = ((n >> 16) & 255) / 255
    const g = ((n >> 8) & 255) / 255
    const b = (n & 255) / 255
    const mx = Math.max(r, g, b)
    const mn = Math.min(r, g, b)
    const l = (mx + mn) / 2
    let s = 0
    let hh = 0
    if (mx !== mn) {
        const d = mx - mn
        s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn)
        if (mx === r) hh = (g - b) / d + (g < b ? 6 : 0)
        else if (mx === g) hh = (b - r) / d + 2
        else hh = (r - g) / d + 4
        hh /= 6
    }
    return `${(hh * 360).toFixed(1)} ${(s * 100).toFixed(1)}% ${(l * 100).toFixed(1)}%`
}
for (const [k, v] of Object.entries(hexes)) {
    console.log(`--- ${k}`)
    for (const [n, h] of Object.entries(v)) console.log(`    --${n}: ${hsl(h)};`)
}
