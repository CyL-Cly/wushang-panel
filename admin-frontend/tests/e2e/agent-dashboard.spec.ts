import { expect } from "@playwright/test"

import { test } from "./fixtures"

const id = process.env.E2E_SERVER_ID
test("paired v2 device: live views and history", async ({ adminPage: page }) => {
    test.skip(!id, "Set E2E_SERVER_ID to an online v2 device with services")
    await page.goto(`/dashboard/server/${id}/task-manager`)
    for (const [i, selector] of [
        ".tm-row",
        ".tm-performance section .tm-chart",
        ".tm-row",
        ".tm-row",
        ".tm-row",
        ".tm-system",
    ].entries()) {
        await page.locator(".tm nav button").nth(i).click()
        await expect(page.locator(selector).first()).toBeVisible({ timeout: 10000 })
    }
    await page.locator(".tm>header").nth(1).locator("button").nth(1).click()
    await expect(page.locator(".tm-row").first()).toBeVisible()
})
