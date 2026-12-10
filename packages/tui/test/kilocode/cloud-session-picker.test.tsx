import { afterEach, beforeEach, expect, test } from "bun:test"
import { createAppFixture } from "../fixture/app"
import { json } from "../fixture/tui-client"

const originalHost = process.env.OPENCODE_APP_DIR_NAME
beforeEach(() => {
  process.env.OPENCODE_APP_DIR_NAME = "kilo2"
})
afterEach(() => {
  if (originalHost === undefined) delete process.env.OPENCODE_APP_DIR_NAME
  else process.env.OPENCODE_APP_DIR_NAME = originalHost
})

async function openCloud(app: Awaited<ReturnType<typeof createAppFixture>>) {
  await app.ready
  await app.waitForFrame((frame) => frame.includes("ctrl+p commands"))
  await app.mockInput.typeText("/sessions")
  await app.waitForFrame((frame) => frame.includes("Switch session"))
  app.mockInput.pressEnter()
  await app.waitForFrame((frame) => frame.includes("Cloud ctrl+g"))
  app.mockInput.pressKey("g", { ctrl: true })
}

test("the session picker pages cloud history, previews without pulling, and opens the continued ID", async () => {
  const methods: string[] = []
  const sessionID = "ses_history"
  const title = "A cloud-only session"
  const directory = process.cwd()
  let routed = false
  await using app = await createAppFixture({
    fetch: async (url, request) => {
      if (url.pathname === `/api/session/${sessionID}/inbox` || url.pathname === `/api/session/${sessionID}/message`)
        return json({ data: [], cursor: {} })
      if (url.pathname === `/api/session/${sessionID}`) {
        routed = true
        return json({
          data: {
            id: sessionID,
            title,
            projectID: "proj_test",
            location: { directory },
            time: { created: 1, updated: 2 },
            cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          },
        })
      }
      if (!url.pathname.startsWith("/api/rpc/kilocode.session-history/")) return
      const method = url.pathname.split("/").at(-1)!
      methods.push(method)
      const { input } = await request.json()
      expect(input.directory).toBe(url.searchParams.get("location[directory]"))
      if (method === "list" && !input.cursor)
        return json({
          output: {
            scope: "personal",
            nextCursor: "two",
            sessions: [{ sessionID: "ses_first", title: "First page", updatedAt: 1 }],
          },
        })
      if (method === "list") {
        expect(input).toMatchObject({ scope: "personal", cursor: "two" })
        return json({ output: { scope: "personal", sessions: [{ sessionID, title, updatedAt: 2 }] } })
      }
      expect(input).toMatchObject({ scope: "personal", sessionID })
      if (method === "preview") return json({ output: { messages: [{ role: "user", text: "Read-only transcript" }] } })
      return json({ output: { sessionID } })
    },
  })
  await openCloud(app)
  await app.waitForFrame((frame) => frame.includes("First page"))
  app.mockInput.pressKey("r", { ctrl: true })
  await app.waitForFrame((frame) => frame.includes(title) && frame.includes("First page"))
  await app.mockInput.typeText("cloud-only")
  await app.waitForFrame((frame) => !frame.includes("First page"))
  app.mockInput.pressEnter()
  await app.waitForFrame((frame) => frame.includes("Read-only transcript"))
  expect(methods).toEqual(["list", "list", "preview"])
  expect(routed).toBe(false)
  app.mockInput.pressEnter()
  await app.waitFor(() => routed)
  expect(methods).toEqual(["list", "list", "preview", "continueLocal"])
}, 30000)

test("an account switch dismisses the cloud picker and ignores an outstanding preview", async () => {
  const started = Promise.withResolvers<void>()
  const preview = Promise.withResolvers<Response>()
  await using app = await createAppFixture({
    fetch: (url) => {
      if (url.pathname === "/api/rpc/kilocode.session-history/list")
        return json({
          output: { scope: "old", sessions: [{ sessionID: "ses_old", title: "Old account", updatedAt: 1 }] },
        })
      if (url.pathname === "/api/rpc/kilocode.session-history/preview") {
        started.resolve()
        return preview.promise
      }
    },
  })
  await openCloud(app)
  await app.waitForFrame((frame) => frame.includes("Old account"))
  app.mockInput.pressEnter()
  await started.promise
  app.events.emit({
    id: "evt_org",
    created: 1,
    location: { directory: process.cwd() },
    type: "rpc.kilocode.gateway.organization",
    data: { organizationID: "other" },
  })
  try {
    await app.waitForFrame((frame) => frame.includes("Cloud ctrl+g") && !frame.includes("Old account"))
  } finally {
    preview.resolve(json({ output: { messages: [{ role: "assistant", text: "Obsolete transcript" }] } }))
  }
  await app.renderOnce()
  expect(app.captureCharFrame()).not.toContain("Obsolete transcript")
}, 30000)

test("a failed cloud read leaves local history accessible and can be retried", async () => {
  let requests = 0
  await using app = await createAppFixture({
    fetch: (url) => {
      if (url.pathname !== "/api/rpc/kilocode.session-history/list") return
      requests++
      if (requests === 1)
        return json(
          { _tag: "RpcError", type: "failed", message: "Sign in to browse cloud history" },
          { status: 400 },
        )
      return json({ output: { scope: "new", sessions: [] } })
    },
  })
  await openCloud(app)
  await app.waitForFrame((frame) => frame.includes("Sign in to browse cloud history") && frame.includes("Retry"))
  app.mockInput.pressKey("r", { ctrl: true })
  await app.waitForFrame((frame) => frame.includes("No items found"))
  app.mockInput.pressEscape()
  await app.waitForFrame((frame) => frame.includes("Cloud ctrl+g") && frame.includes("Sessions"))
  expect(requests).toBe(2)
}, 30000)

test("the cloud picker refreshes after a cold location registers its plugin", async () => {
  let ready = false
  let directory = ""
  await using app = await createAppFixture({
    fetch: (url) => {
      if (url.pathname !== "/api/rpc/kilocode.session-history/list") return
      directory = url.searchParams.get("location[directory]")!
      return ready
        ? json({ output: { scope: "personal", sessions: [{ sessionID: "ses_later", title: "Now available", updatedAt: 1 }] } })
        : json({ _tag: "RpcError", type: "rpc.unavailable", message: "Starting plugin" }, { status: 400 })
    },
  })
  await openCloud(app)
  await app.waitForFrame((frame) => frame.includes("Starting plugin"))
  ready = true
  app.events.emit({ id: "evt_ready", type: "plugin.updated", location: { directory }, created: 1, data: {} })
  await app.waitForFrame((frame) => frame.includes("Now available"))
}, 30000)
