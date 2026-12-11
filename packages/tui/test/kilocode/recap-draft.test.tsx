import { expect, test } from "bun:test"
import { appendToSessionPrompt, saveDraft, takeDraft } from "../../src/component/prompt/draft-stash"
import { emptyPrompt } from "../../src/prompt/history"
import { createAppFixture } from "../fixture/app"
import { session } from "../fixture/local"
import { json } from "../fixture/tui-client"

test("a cold first open restores the saved recap when the server plugin activates", async () => {
  const sessionID = "ses_recap_cold"
  const recap = { sessionID, status: "ready", source: "auto", text: "Test the kiosk receipts.", updatedAt: 1 }
  const unavailable = Promise.withResolvers<void>()
  let active = false
  let hidden = false
  let checks = 0
  await using app = await createAppFixture({
    args: { sessionID },
    fetch(url) {
      if (url.pathname === `/api/session/${sessionID}`) return json({ data: session(sessionID) })
      if (url.pathname.endsWith("/message") || url.pathname.endsWith("/inbox")) return json({ data: [], cursor: {} })
      if (url.pathname === "/api/rpc/kilocode.recap/check") {
        checks++
        return json({ output: null })
      }
      if (url.pathname === "/api/rpc/kilocode.recap/get") {
        if (hidden) return json({ output: null })
        if (active) return json({ output: recap })
        unavailable.resolve()
        return json({ _tag: "RpcError", type: "rpc.unavailable", message: "RPC is unavailable" }, { status: 400 })
      }
    },
  })
  await app.ready
  await unavailable.promise
  await app.waitForFrame(() => !!app.renderer.currentFocusedEditor && checks === 1)
  expect(app.captureCharFrame()).not.toContain(recap.text)

  active = true
  app.events.emit({ id: "evt_recap_activated", created: 1, type: "plugin.updated", data: {} })
  await app.waitForFrame((frame) => frame.includes(recap.text))
  expect(checks).toBe(1)

  hidden = true
  app.events.emit({ id: "evt_recap_disabled", created: 2, type: "config.updated", data: {} })
  await app.waitForFrame((frame) => !frame.includes(recap.text))
  expect(checks).toBe(1)
})

test.each(["draft text", ""])("opening a session checks for a recap only without a draft: %j", async (draft) => {
  const sessionID = "ses_recap_draft"
  if (draft) saveDraft(sessionID, { prompt: { ...emptyPrompt(), text: draft }, cursor: draft.length })
  let checks = 0
  const recap = { sessionID, status: "ready", source: "auto", text: "Automatic recap", updatedAt: 1 }
  try {
    await using app = await createAppFixture({
      args: { sessionID },
      fetch(url) {
        if (url.pathname === `/api/session/${sessionID}`) return json({ data: session(sessionID) })
        if (url.pathname.endsWith("/message") || url.pathname.endsWith("/inbox")) return json({ data: [], cursor: {} })
        if (url.pathname === "/api/rpc/kilocode.recap/get") return json({ output: recap })
        if (url.pathname === "/api/rpc/kilocode.recap/check") {
          checks++
          return json({ output: recap })
        }
      },
    })
    await app.ready
    const frame = await app.waitForFrame((frame) => frame.includes(draft || recap.text))
    expect(app.renderer.currentFocusedEditor?.plainText).toBe(draft)
    expect(checks).toBe(draft ? 0 : 1)
    if (draft) {
      expect(frame).not.toContain(recap.text)
      for (const _ of draft) app.mockInput.pressBackspace()
      await app.waitForFrame((frame) => frame.includes(recap.text))
      expect(checks).toBe(0)
    }
  } finally {
    takeDraft(sessionID)
  }
})

test.each(["typed", "restored"])("a %s draft hides the automatic recap after a composer remount", async (source) => {
  const sessionID = `ses_recap_${source}`
  const recap = { sessionID, status: "ready", source: "auto", text: "Automatic recap", updatedAt: 1 }
  try {
    await using app = await createAppFixture({
      args: { sessionID },
      config: { keybinds: { "session.child.first": "f7" } },
      fetch(url) {
        if (url.pathname === `/api/session/${sessionID}`) return json({ data: session(sessionID) })
        if (url.pathname.endsWith("/message") || url.pathname.endsWith("/inbox")) return json({ data: [], cursor: {} })
        if (url.pathname.startsWith("/api/rpc/kilocode.recap/")) return json({ output: recap })
      },
    })
    await app.ready
    await app.waitForFrame((frame) => frame.includes(recap.text))
    app.mockInput.pressKey("F7")
    await app.waitForFrame((frame) => frame.includes("No active subagents"))
    if (source === "restored") {
      expect(appendToSessionPrompt(sessionID, { ...emptyPrompt(), text: "hello" }, "wcwidth")).toBeUndefined()
    }
    app.mockInput.pressEscape()
    await app.waitForFrame(() => !!app.renderer.currentFocusedEditor)
    if (source === "typed") await app.mockInput.typeText("hello")
    const frame = await app.waitForFrame((frame) => frame.includes("hello"))
    expect(frame).not.toContain(recap.text)
  } finally {
    takeDraft(sessionID)
  }
})
