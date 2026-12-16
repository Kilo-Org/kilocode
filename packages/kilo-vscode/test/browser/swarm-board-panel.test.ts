import { expect, test } from "bun:test"
import path from "node:path"
import { executable } from "../fixtures/chromium"
import { withWebview } from "./fixture"

test.skipIf(!executable)(
  "opens the Swarm board in the Agent Manager inspector panel when hosted",
  () =>
    withWebview("swarm-board-panel", 1000, async (page, files) => {
      page.setDefaultTimeout(15_000)
      await page.route("http://webview.test/", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: `<!doctype html>
            <link rel="stylesheet" href="swarm-board-panel.css">
            <style>
              :root { --vscode-charts-orange: #d18616; --vscode-charts-green: #388a34; }
              html, body { height: 100%; margin: 0; overflow: hidden; }
            </style>
            <script defer src="swarm-board-panel.js"></script><body></body>`,
        }),
      )
      for (const file of files) {
        const contentType = file.path.endsWith(".css") ? "text/css" : "text/javascript"
        await page.route(`http://webview.test/${path.basename(file.path)}`, (route) =>
          route.fulfill({ contentType, body: file.text }),
        )
      }
      await page.goto("http://webview.test/", { waitUntil: "commit" })

      await page.locator('[data-component="board-trigger"]:visible').click()
      await page.getByRole("button", { name: "Open board", exact: true }).press("Enter")

      const panel = page.locator(".am-board-panel")
      await panel.waitFor({ state: "visible" })
      expect(await panel.evaluate((element) => element.classList.contains("am-board-panel-visible"))).toBe(true)
      // The panel opens before the post's Markdown finishes rendering.
      const post = panel.getByText("Board post from main", { exact: true })
      await post.waitFor({ state: "visible" })
      expect(await page.locator('[data-component="dialog"]').count()).toBe(0)

      const boardScroll = panel.locator(".task-board-scroll")
      expect(await boardScroll.evaluate((element) => getComputedStyle(element).paddingTop)).toBe("12px")
      expect(
        await boardScroll.evaluate((element) => element.scrollHeight > element.clientHeight),
      ).toBe(true)
      await boardScroll.hover()
      const scrollBefore = await boardScroll.evaluate((element) => element.scrollTop)
      await page.mouse.wheel(0, -600)
      await page.waitForTimeout(200)
      const scrollAfter = await boardScroll.evaluate((element) => element.scrollTop)
      expect(scrollAfter).toBeLessThan(scrollBefore)

      const gets = () =>
        page.evaluate(() => (window as unknown as { boardCalls: { gets: number } }).boardCalls.gets)
      const before = await gets()
      await panel.getByRole("button", { name: "Refresh", exact: true }).click()
      for (let wait = 0; wait < 50 && (await gets()) === before; wait++) await page.waitForTimeout(100)
      expect(await gets()).toBeGreaterThan(before)

      await panel.getByRole("button", { name: "Reset board", exact: true }).click()
      await page.getByText("Reset this board?", { exact: true }).waitFor({ state: "visible" })
      await page.getByRole("button", { name: "Cancel", exact: true }).click()
      await page.getByText("Reset this board?", { exact: true }).waitFor({ state: "hidden" })
      await post.waitFor({ state: "visible" })
    }),
  40_000,
)
