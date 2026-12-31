import { expect, test } from "bun:test"
import { workStyleHost } from "../src/work-style-host"

test("a failed session probe answers skipped without persisting a state", async () => {
  const messages: unknown[] = []
  const host = workStyleHost({
    context: {} as never,
    server: {
      get: async () => ({ url: "http://127.0.0.1:1", authorization: "test" }),
    } as never,
    directory: "/tmp",
    post: (message) => messages.push(message),
  })

  await host.handle({ type: "requestWorkStyle" })

  expect(messages).toContainEqual({ type: "workStyleLoaded", style: "skipped" })
})

test("a server that serves only the move to Kilo v2 is not read as a machine without sessions", async () => {
  // The gate's refusal: HTTP 503 with no session list. Before the fix it read as "no sessions" and showed the picker.
  const server = Bun.serve({
    port: 0,
    fetch: () =>
      Response.json({ _tag: "KiloMigrationRequired", code: "migration_required", state: "pending" }, { status: 503 }),
  })
  const messages: unknown[] = []
  const host = workStyleHost({
    context: {} as never,
    server: { get: async () => ({ url: `http://127.0.0.1:${server.port}`, authorization: "test" }) } as never,
    directory: "/tmp",
    post: (message) => messages.push(message),
  })

  await host.handle({ type: "requestWorkStyle" })
  server.stop(true)

  expect(messages).toEqual([{ type: "workStyleLoaded", style: "skipped" }])
})
