import { expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { managedSessions } from "../src/managed-sessions"

const connected = { id: "evt_connected", created: 0, type: "server.connected", data: {} }
const finished = {
  id: "evt_finished",
  created: 1,
  type: "session.execution.succeeded",
  data: { sessionID: "ses_owned" },
}

test("reattaches to a running session in this workspace without routing unrelated requests", async () => {
  const state = await mkdtemp(path.join(tmpdir(), "kilo-managed-sessions-"))
  const directory = process.platform === "win32" ? "C:\\project" : "/project"
  const received = Promise.withResolvers<unknown>()
  const controller = Promise.withResolvers<ReadableStreamDefaultController<string>>()
  const encode = (event: object) => `data: ${JSON.stringify(event)}\n\n`
  const info = { pid: process.pid, version: "local", urls: [], paths: { tmp: state } }
  const own = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json(info) })
  const managed = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (request.headers.get("authorization") !== "Basic " + Buffer.from("opencode:fixture").toString("base64"))
        return new Response(null, { status: 401 })
      const pathname = new URL(request.url).pathname
      if (pathname === "/api/info") return Response.json(info)
      if (pathname === "/api/session/active")
        return Response.json({ data: { ses_owned: { type: "running" }, ses_other: { type: "running" } } })
      if (pathname === "/api/event")
        return new Response(
          new ReadableStream<string>({
            start(stream) {
              stream.enqueue(encode(connected))
              controller.resolve(stream)
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        )
      const id = pathname.split("/").at(-1)
      return Response.json({ data: { id, location: { directory: id === "ses_owned" ? directory : directory + "2" } } })
    },
  })
  const selected: string[][] = []
  const sessions = managedSessions({
    state,
    directory,
    postEvent: (event) => received.resolve(event),
    postSessions: (ids) => selected.push(ids),
  })
  try {
    await writeFile(
      path.join(state, "service-local.json"),
      JSON.stringify({ ...info, url: managed.url.href, password: "fixture" }),
    )
    const window = { url: own.url.origin, authorization: "Basic window" }
    const prompt = new URL("/api/session/ses_owned/prompt", window.url)
    expect(await sessions.target(window, prompt)).toMatchObject({ url: managed.url.origin })
    expect(selected).toEqual([["ses_owned"]])
    expect(await sessions.target(window, new URL("/api/session/ses_other/prompt", window.url))).toEqual(window)
    const active = new URL("/api/session/active", window.url)
    expect(await (await sessions.response(active, Response.json({ data: {} }))).json()).toEqual({
      data: { ses_owned: { type: "running" } },
    })
    const stream = await controller.promise
    stream.enqueue(encode({ ...finished, data: { sessionID: "ses_other" } }))
    stream.enqueue(encode(finished))
    expect(await received.promise).toEqual(finished)
    expect(await (await sessions.response(active, Response.json({ data: {} }))).json()).toEqual({ data: {} })
    expect(await sessions.target(window, prompt)).toMatchObject({ url: managed.url.origin })
  } finally {
    sessions.dispose()
    await Promise.all([own.stop(true), managed.stop(true), rm(state, { recursive: true, force: true })])
  }
})
