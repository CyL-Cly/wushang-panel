import { formatAccessSummary, parseAccessWarning } from "@/lib/access-ips"
import { describe, expect, test } from "vitest"

describe("access log diagnostics", () => {
    test("keeps reported counts independent of the bounded file samples", () => {
        expect(
            parseAccessWarning(
                "部分日志无法读取或格式不支持（格式不匹配 2：access.log、trap80.log；读取失败 7：error.log）",
            ),
        ).toEqual({
            message: "部分日志无法读取或格式不支持",
            reasons: [
                { label: "格式不匹配", count: 2, files: ["access.log", "trap80.log"] },
                { label: "读取失败", count: 7, files: ["error.log"] },
            ],
        })
    })

    test("accepts a single reason and comma-separated groups", () => {
        expect(
            parseAccessWarning("日志异常（格式不匹配 2：access.log、trap80.log）")?.reasons,
        ).toEqual([{ label: "格式不匹配", count: 2, files: ["access.log", "trap80.log"] }])
        expect(
            parseAccessWarning("异常(不可读 1: a.log, 格式不匹配 1: b.log)")?.reasons,
        ).toHaveLength(2)
    })

    test.each(["旧版日志告警", "日志读取失败（无权限）", "异常（读取失败 1：a.log；原因未知）"])(
        "preserves unrecognized messages verbatim: %s",
        (message) => {
            expect(parseAccessWarning(message)).toEqual({ message, reasons: [] })
        },
    )

    test.each(["", "  ", undefined, null])("ignores empty diagnostics", (value) => {
        expect(parseAccessWarning(value)).toBeNull()
    })
})

describe("access page summary", () => {
    test("compares only the visible rows and visits with the full result", () => {
        expect(formatAccessSummary([{ visits: 1000 }, { visits: 37 }], 24438, 2055682)).toEqual({
            rows: "2 / 24,438",
            visits: "1,037 / 2,055,682",
        })
    })

    test("distinguishes missing totals on partial pages from a real zero", () => {
        expect(formatAccessSummary([{ visits: 31 }], 2).visits).toBe("31 / —")
        expect(formatAccessSummary([{ visits: 31 }], 1).visits).toBe("31 / 31")
        expect(formatAccessSummary([], 0)).toEqual({ rows: "0 / 0", visits: "0 / 0" })
    })
})
