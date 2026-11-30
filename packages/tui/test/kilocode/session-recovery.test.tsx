import { expect, test } from "bun:test"
import { InputRenderable } from "@opentui/core"
import { createAppFixture } from "../fixture/app"
import { directory, json } from "../fixture/tui-client"

test("recovering a session accepts a directory that is not in the worktree list", async () => {
  const previous = process.env.OPENCODE_APP_DIR_NAME
  process.env.OPENCODE_APP_DIR_NAME = "kilo2"
  try {
    const original = `${directory}/original`
    const moved = `${directory}/moved folder`
    const move = Promise.withResolvers<unknown>()
    await using app = await createAppFixture({
      args: { sessionID: "ses_recovery" },
      async fetch(url, request) {
        if (url.pathname === "/api/location" && url.searchParams.get("location[directory]") === original) {
          return json(
            { _tag: "LocationNotFoundError", location: { directory: original }, message: "Location not found" },
            { status: 404 },
          )
        }
        if (url.pathname === "/api/session/ses_recovery") {
          return json({
            data: {
              id: "ses_recovery",
              projectID: "proj_test",
              location: { directory: original },
              cost: 0,
              tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              time: { created: 1, updated: 1 },
            },
          })
        }
        if (url.pathname === "/api/worktree") return json([])
        if (url.pathname === "/api/session/ses_recovery/inbox") return json({ data: [] })
        if (url.pathname === "/api/session/ses_recovery/message") return json({ data: [], cursor: {} })
        if (url.pathname === "/api/session/ses_recovery/move") {
          move.resolve(await request.json())
          return new Response(null, { status: 204 })
        }
      },
    })
    await app.ready
    await app.waitForFrame(
      (frame) => frame.includes("Session location unavailable") && frame.includes("Choose directory"),
    )
    app.mockInput.pressEnter()
    await app.waitFor(() => app.renderer.currentFocusedEditor instanceof InputRenderable)
    await app.mockInput.typeText(moved)
    await app.waitForFrame((frame) => frame.split(moved).length === 3)
    app.mockInput.pressEnter()
    expect(await move.promise).toEqual({ directory: moved })
  } finally {
    if (previous === undefined) delete process.env.OPENCODE_APP_DIR_NAME
    if (previous !== undefined) process.env.OPENCODE_APP_DIR_NAME = previous
  }
})
