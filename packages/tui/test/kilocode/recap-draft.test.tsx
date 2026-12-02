import { expect, test } from "bun:test"
import { saveDraft, takeDraft } from "../../src/component/prompt/draft-stash"
import { emptyPrompt } from "../../src/prompt/history"
import { createAppFixture } from "../fixture/app"
import { session } from "../fixture/local"
import { json } from "../fixture/tui-client"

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
        if (url.pathname === "/api/rpc/kilocode.recap/get") return json({ output: checks ? recap : null })
        if (url.pathname === "/api/rpc/kilocode.recap/check") {
          checks++
          return json({ output: recap })
        }
      },
    })
    await app.ready
    await app.waitForFrame((frame) => frame.includes(draft || "Automatic recap"))
    expect(app.renderer.currentFocusedEditor?.plainText).toBe(draft)
    expect(checks).toBe(draft ? 0 : 1)
  } finally {
    takeDraft(sessionID)
  }
})
