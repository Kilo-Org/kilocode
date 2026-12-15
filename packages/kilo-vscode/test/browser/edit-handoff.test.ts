import { expect, test } from "bun:test"
import { executable, launchTimeout } from "../fixtures/chromium"
import { mountInline, withWebview } from "./fixture"

test.skipIf(!executable)(
  "steering keeps expanded edit and write previews visible as their rows move into history",
  () =>
    withWebview("edit-handoff", 480, async (page, files) => {
      await mountInline(page, files)

      const editLine = page.locator('[data-row-key="edit"] [data-line]').filter({ hasText: "export const NAME" })
      const writeLine = page.locator('[data-row-key="write"] [data-line]').filter({ hasText: "Fixture content." })
      await editLine.waitFor()
      await writeLine.waitFor()
      // Waiting for a locator again after the click would miss the skipped frame. Sample in the browser task
      // that moves the rows and the first animation frame, before Playwright can retry a visibility assertion.
      const result = await page.getByRole("button", { name: "Steer" }).evaluate(async (button) => {
        if (!(button instanceof HTMLButtonElement)) throw new Error("Missing steer button")
        const card = (key: string) => {
          const host = document.querySelector(`[data-row-key="${key}"] diffs-container`)!
          return {
            host,
            slot: host.closest('[data-slot="transcript-row-slot"]')!,
            visible: () => host.checkVisibility({ contentVisibilityAuto: true }),
          }
        }
        const edit = card("edit")
        const write = card("write")
        const outside = document.querySelector('[data-outside="true"] [data-component="file"]')!
        if (!outside) throw new Error("Missing card outside the transcript")

        const before = edit.visible()
        const writeBefore = write.visible()
        button.click()
        const moved = edit.host.isConnected && !edit.slot.contains(edit.host)
        const writeMoved = write.host.isConnected && !write.slot.contains(write.host)
        const during = edit.visible()
        const writeDuring = write.visible()
        await new Promise(requestAnimationFrame)
        return {
          before,
          writeBefore,
          moved,
          writeMoved,
          during,
          writeDuring,
          firstFrame: edit.visible(),
          writeFirstFrame: write.visible(),
          outside: getComputedStyle(outside).contentVisibility,
        }
      })
      expect(result).toEqual({
        before: true,
        writeBefore: true,
        moved: true,
        writeMoved: true,
        during: true,
        writeDuring: true,
        firstFrame: true,
        writeFirstFrame: true,
        outside: "auto",
      })
      await editLine.waitFor()
      await writeLine.waitFor()
    }),
  launchTimeout + 20_000,
)
