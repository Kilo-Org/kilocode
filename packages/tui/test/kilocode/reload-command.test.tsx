import { InputRenderable } from "@opentui/core"
import { expect, test } from "bun:test"
import { createAppFixture } from "../fixture/app"

// `/reload` is gone: a config save hot-reloads every location, so the Kilo command host shadows upstream's
// `location.reload` with a command that has no slash entry, palette entry or binding. Starting the app fixture alone
// can take longer than bun's default 5 seconds, so the test gets the 30 seconds the other app-fixture tests get.
test("the reload slash command and its palette entry are removed", async () => {
  await using app = await createAppFixture()
  await app.ready
  await app.waitForFrame((frame) => frame.includes("ctrl+p commands"))

  // Prove the completion list renders first: a dead list would also lack `/reload`.
  await app.mockInput.typeText("/conn")
  await app.waitForFrame((frame) => frame.includes("/connect"))
  app.mockInput.pressKey("u", { ctrl: true })
  // The typed text is now `/relo`; a live slash entry would add `/reload` to the frame.
  await app.mockInput.typeText("/relo")
  await app.renderOnce()
  expect(app.captureCharFrame()).not.toContain("/reload")
  // Clear the prompt before unmount. A leftover draft is restored by the next app fixture in this process, which
  // would prepend it to the next test's command.
  app.mockInput.pressEscape()
  app.mockInput.pressKey("u", { ctrl: true })

  app.mockInput.pressKey("p", { ctrl: true })
  await app.waitFor(() => app.renderer.currentFocusedEditor instanceof InputRenderable)
  await app.mockInput.typeText("Reload configuration")
  await app.waitForFrame((frame) => frame.includes("No results found"))
  app.mockInput.pressEscape()
}, 30000)
