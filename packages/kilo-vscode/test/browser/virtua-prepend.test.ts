import { expect, test } from "bun:test"
import { executable, launchTimeout } from "../fixtures/chromium"
import { mountInline, withWebview } from "./fixture"

test.skipIf(!executable)(
  "prepending older rows while a resize jump is pending keeps the visible inline edit diff mounted",
  () =>
    withWebview("virtua-prepend", 800, async (page, files) => {
      await mountInline(page, files)

      // Scroll to the bottom so row p0_16 (the expanded edit diff) is in view and rendered,
      // while row p0_8 sits above the viewport so growing it triggers a real Virtua resize jump.
      await page.evaluate(async () => {
        const list = document.querySelector(".message-list")!
        list.scrollTop = list.scrollHeight
        await new Promise(requestAnimationFrame)
        await new Promise(requestAnimationFrame)
        list.scrollTop = list.scrollHeight
      })
      const editLine = page.locator('[data-row-key="p0_16"] [data-line]').filter({ hasText: "export const NAME" })
      await editLine.waitFor()

      const result = await page.evaluate(async () => {
        const list = document.querySelector(".message-list")!
        const resize = [...document.querySelectorAll("button")].find((b) => b.textContent === "Resize")!
        const prepend = [...document.querySelectorAll("button")].find((b) => b.textContent === "Prepend")!
        const initialHost = document.querySelector('[data-row-key="p0_16"] diffs-container')!
        const counts = (window as unknown as { __counts: { cleanUp: number; render: number; rerender: number } })
          .__counts
        const cleanUpBefore = counts.cleanUp

        const waitForScrollChange = async (before: number) => {
          const deadline = performance.now() + 1000
          while (performance.now() < deadline) {
            if (Math.abs(list.scrollTop - before) >= 40) return list.scrollTop
            await new Promise(requestAnimationFrame)
          }
          return list.scrollTop
        }

        const sameDuring: boolean[] = []
        const resizeDeltas: number[] = []
        const prependDeltas: number[] = []
        for (let i = 0; i < 4; i++) {
          const beforeResize = list.scrollTop
          resize.click()
          // Wait until ResizeObserver actually delivers and flushes the resize jump into scrollTop.
          const afterResize = await waitForScrollChange(beforeResize)
          resizeDeltas.push(Math.round(afterResize - beforeResize))

          // Prepend immediately after the resize jump flushed (before scroll settling).
          prepend.click()
          sameDuring.push(document.querySelector('[data-row-key="p0_16"] diffs-container') === initialHost)
          await new Promise(requestAnimationFrame)
          sameDuring.push(document.querySelector('[data-row-key="p0_16"] diffs-container') === initialHost)
          // Allow one more frame for Virtua's ResizeObserver on any newly mounted buffer item.
          await new Promise(requestAnimationFrame)
          sameDuring.push(document.querySelector('[data-row-key="p0_16"] diffs-container') === initialHost)
          prependDeltas.push(Math.round(list.scrollTop - afterResize))
        }

        return {
          allSameHost: sameDuring.every(Boolean),
          stillConnected: initialHost.isConnected,
          cleanUpsDuringPrepend: counts.cleanUp - cleanUpBefore,
          allResizesJumped: resizeDeltas.every((delta) => Math.abs(delta) >= 60),
          allPrependsPreservedScroll: prependDeltas.every((delta) => delta >= 4000),
        }
      })

      expect(result).toEqual({
        allSameHost: true,
        stillConnected: true,
        cleanUpsDuringPrepend: 0,
        allResizesJumped: true,
        allPrependsPreservedScroll: true,
      })
      await editLine.waitFor()
    }),
  launchTimeout + 20_000,
)
