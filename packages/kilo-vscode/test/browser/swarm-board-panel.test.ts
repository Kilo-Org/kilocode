import { expect, test } from "bun:test"
import path from "node:path"
import { executable } from "../fixtures/chromium"
import { mountInline, withWebview } from "./fixture"

test.skipIf(!executable)(
  "a cached Swarm chat stops animating its working indicator until selected again",
  () =>
    withWebview("swarm-board-panel", 1000, async (page, files) => {
      await mountInline(page, files)
      await page.addStyleTag({ content: "html, body { height: 100%; margin: 0 }" })
      const indicator = page.locator(".session-dock-state[data-active] .working-indicator")
      await indicator.waitFor({ state: "visible", timeout: 5000 })
      const running = () =>
        indicator.evaluate((element) =>
          element.getAnimations({ subtree: true }).filter((a) =>
            a.effect?.getTiming().iterations === Infinity && a.playState === "running",
          ).length,
        )
      const select = (active: boolean) =>
        page.locator(".am-chat-slot").evaluate((slot, selected) => {
          slot.classList.toggle("am-chat-slot-active", selected)
          slot.classList.toggle("am-chat-wrapper-hidden", !selected)
        }, active)
      expect(await running()).toBeGreaterThan(0)
      await select(false)
      expect(await running()).toBe(0)
      await select(true)
      expect(await running()).toBeGreaterThan(0)
    }),
  40_000,
)

test.skipIf(!executable)(
  "opens the Swarm board in the Agent Manager inspector panel when hosted",
  () =>
    withWebview("swarm-board-panel", 1000, async (page, files) => {
      page.setDefaultTimeout(15_000)
      await page.route(/^http:\/\/webview\.test\/(\?worker)?$/, (route) =>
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

      const routes = page.locator('[data-message="msg_epic"] [data-component="board-route"]')
      const recipient = '[data-slot="board-route-recipient-icon"] .board-route-parent'
      const avatar = '[data-component="agent-avatar"]'
      await routes.locator(recipient).waitFor()
      expect(await routes.locator(avatar).count()).toBe(1)
      expect(await page.locator(`[data-message="msg_independent"] ${avatar}`).count()).toBe(2)

      await page.locator('[data-component="board-trigger"]:visible').click()
      await page.getByRole("button", { name: "Open board", exact: true }).press("Enter")

      const panel = page.locator(".am-board-panel")
      // The inspector shell can be visible before the board posts render.
      const post = panel.getByText("Board post from main", { exact: true })
      await post.waitFor({ state: "visible" })
      expect(await panel.evaluate((element) => element.classList.contains("am-board-panel-visible"))).toBe(true)
      expect(await post.count()).toBe(1)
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
      expect(await post.count()).toBe(1)

      await page.goto("http://webview.test/?worker", { waitUntil: "commit" })
      const assignment = routes.first()
      await assignment.locator(".board-route-parent").click()
      expect(
        await page.evaluate(() => (window as unknown as { boardCalls: { opened: string[] } }).boardCalls.opened),
      ).toEqual(["ses_parent"])
      expect(await assignment.locator(`[data-slot="board-route-recipient-icon"] ${avatar}`).count()).toBe(1)
      expect(await routes.nth(1).locator(avatar).count()).toBe(2)
      const pending = page.locator('[data-component="board-route"][data-pending="true"]')
      await pending.locator(recipient).waitFor()
      expect(await pending.locator(avatar).count()).toBe(1)
      await page.locator('[data-component="board-trigger"]:visible').click()
      const preview = page.locator('[data-slot="board-panel-list"]')
      await preview.locator(recipient).waitFor()
      expect(await preview.locator(avatar).count()).toBe(1)
      await page.getByRole("button", { name: "Open board", exact: true }).press("Enter")
      await panel.locator(recipient).waitFor()
      expect(await panel.locator(avatar).count()).toBe(1)
    }),
  40_000,
)
