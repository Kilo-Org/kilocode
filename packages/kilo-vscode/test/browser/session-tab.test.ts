import { expect, test } from "bun:test"
import type { Locator } from "playwright-core"
import { executable } from "../fixtures/chromium"
import { mountInline, withWebview } from "./fixture"

test.skipIf(!executable)(
  "worker tabs use one activity indicator and announce their status and pin through transitions",
  () =>
    withWebview("session-tab", 600, async (page, files) => {
      await mountInline(page, files)
      const worker = page.getByRole("tab", { name: /Worker/ })
      const chat = page.getByRole("tab", { name: /Chat/ })
      const indicators = (tab: Locator) =>
        tab
          .locator(".am-tab-title [data-component]")
          .evaluateAll((items) => items.map((item) => item.getAttribute("data-component")))
      const avatar = worker.locator('[data-component="agent-avatar"]')
      const color = await avatar.getAttribute("data-color")
      expect(color).not.toBeNull()

      for (const [state, label, icon, regular] of [
        ["idle", "", "agent-avatar", null],
        ["busy", "In progress.", "agent-avatar", "spinner"],
        ["retry", "Retrying automatically.", "agent-avatar", "spinner"],
        ["waiting", "Waiting for an answer or approval.", "icon", "icon"],
        ["error", "Error or connection lost.", "icon", "icon"],
        ["done", "Turn completed.", "icon", "icon"],
        ["scheduled", "Waiting for a scheduled wakeup.", "icon", "icon"],
        ["idle", "", "agent-avatar", null],
      ] as const) {
        await page.evaluate((detail) => document.dispatchEvent(new CustomEvent("activity", { detail })), state)
        const name = label ? `Worker: ${label}` : "Worker"
        expect(await worker.getAttribute("aria-label")).toBe(`${name} · Kilo Swarm · Pinned`)
        expect(await chat.getAttribute("aria-label")).toBeNull()
        expect(await indicators(worker)).toEqual([icon])
        expect(await indicators(chat)).toEqual(regular ? [regular] : [])
        if (label) {
          expect(await worker.locator(".am-tab-icon").getAttribute("aria-label")).toBe(label)
          expect(await chat.locator(".am-tab-icon").getAttribute("aria-label")).toBe(label)
        }
        if (icon !== "agent-avatar") continue
        expect(await avatar.getAttribute("data-color")).toBe(color)
        const running = regular === "spinner"
        expect(await avatar.getAttribute("data-status")).toBe(running ? "running" : null)
        expect(await avatar.evaluate((svg) => svg.getAnimations({ subtree: true }).length > 0)).toBe(running)
      }
    }),
  40_000,
)
