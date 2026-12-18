import { expect, test } from "bun:test"
import path from "node:path"
import type { Locator } from "playwright-core"
import { executable } from "../fixtures/chromium"
import { withWebview } from "./fixture"

test.skipIf(!executable)(
  "the Swarm dock, board and inspector use the transcript's agent identities",
  () =>
    withWebview("swarm-avatar-colors", 1000, async (page, files) => {
      page.setDefaultTimeout(15_000)
      await page.route("http://webview.test/", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: `<!doctype html>
            <link rel="stylesheet" href="swarm-avatar-colors.css">
            <style>
              :root { --vscode-charts-orange: #d18616; --vscode-charts-green: #388a34; }
              html, body { height: 100%; margin: 0; overflow: hidden; }
              body { display: flex; }
              .am-subagent-panel { width: 220px; }
            </style>
            <script defer src="swarm-avatar-colors.js"></script><body></body>`,
        }),
      )
      for (const file of files) {
        const contentType = file.path.endsWith(".css") ? "text/css" : "text/javascript"
        await page.route(`http://webview.test/${path.basename(file.path)}`, (route) =>
          route.fulfill({ contentType, body: file.text }),
        )
      }
      await page.goto("http://webview.test/", { waitUntil: "commit" })

      const transcript = page.locator('[data-slot="task-agent-avatar"] [data-component="agent-avatar"]')
      const stack = page.locator('[data-component="agent-stack"]:visible')
      const avatars = stack.locator('[data-component="agent-avatar"]')
      const appearance = (avatar: Locator) =>
        avatar.evaluate((element) => ({
          color: getComputedStyle(element).color,
          dots: [...element.querySelectorAll("circle[data-lit]")].map((dot) => [
            dot.getAttribute("cx"),
            dot.getAttribute("cy"),
          ]),
        }))
      // The board portals mount before the avatar's color rule applies, so wait for the
      // computed color instead of racing the first paint on a loaded runner.
      // Re-resolve the locator on each read: opening the full board can remount the avatar, and a
      // detached element reports an empty computed color.
      const settled = async (avatar: Locator) => {
        await avatar.waitFor({ state: "visible" })
        const deadline = Date.now() + 10_000
        for (;;) {
          const result = await appearance(avatar)
          if (result.color !== "" || Date.now() > deadline) return result
          await page.waitForTimeout(50)
        }
      }

      const first = await settled(transcript.nth(0))
      const second = await settled(transcript.nth(1))
      expect(second.color).not.toBe(first.color)
      expect(await settled(avatars.nth(0))).toEqual(first)
      expect(await settled(avatars.nth(1))).toEqual(second)
      const participants = page.locator('[data-component="board-participant-stack"] [data-component="agent-avatar"]')
      expect(await settled(participants.nth(0))).toEqual(first)
      expect(await settled(participants.nth(1))).toEqual(second)

      const inspector = page.locator(".am-subagent-panel")
      const tabAvatar = (name: string) =>
        inspector.getByRole("tab", { name }).locator('[data-component="agent-avatar"]')
      expect(await settled(tabAvatar("Agent 1"))).toEqual(first)
      expect(await settled(tabAvatar("Agent 2"))).toEqual(second)

      await stack.click()
      const row = page.locator('[data-slot="agent-panel-main"]').filter({ hasText: "Agent 2" })
      expect(await settled(row.locator('[data-component="agent-avatar"]'))).toEqual(second)
      // The popover restores focus after its exit animation. Opening the board earlier dismisses its preview.
      await row.press("Escape")
      await stack.and(page.locator(":focus")).waitFor()

      await page.locator('[data-component="board-trigger"]:visible').click()
      const boardAvatar = (container: Locator, name: string) =>
        container.getByRole("button", { name, exact: true }).locator('[data-component="agent-avatar"]')
      const preview = page.locator('[data-slot="board-panel-list"]')
      expect(await settled(boardAvatar(preview, "Agent 1"))).toEqual(first)
      expect(await settled(boardAvatar(preview, "Agent 2"))).toEqual(second)

      await page.getByRole("button", { name: "Open board", exact: true }).press("Enter")
      const full = page.locator(".task-board-list")
      expect(await settled(boardAvatar(full, "Agent 1"))).toEqual(first)
      expect(await settled(boardAvatar(full, "Agent 2"))).toEqual(second)
    }),
  40_000,
)
