import { expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import type { OpenCodeEvent } from "@opencode/client"
import { managedSessions, type ManagedSessionState } from "../src/managed-sessions"

const connected = { id: "evt_connected", created: 0, type: "server.connected", data: {} }
const finished = {
  id: "evt_finished",
  created: 1,
  type: "session.execution.succeeded",
  durable: { aggregateID: "ses_owned", seq: 1, version: 1 },
  data: { sessionID: "ses_owned" },
} as const satisfies OpenCodeEvent
const started = { ...finished, id: "evt_started", type: "session.execution.started" } as const satisfies OpenCodeEvent
const encode = (event: object) => `data: ${JSON.stringify(event)}\n\n`
const info = { pid: process.pid, version: "local", urls: [], paths: { tmp: tmpdir() } }
const authorization = "Basic " + Buffer.from("opencode:fixture").toString("base64")

async function waitFor(check: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 3_000
  while (Date.now() < deadline) {
    if (await check()) return
    await Bun.sleep(10)
  }
  throw new Error("Timed out waiting for managed sessions")
}

async function fixture(retry = 1_000) {
  const state = await mkdtemp(path.join(tmpdir(), "kilo-managed-sessions-"))
  const directory = path.join(state, "project")
  const outside = path.join(state, "other-project")
  await Promise.all([mkdir(directory), mkdir(outside)])
  const owned = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json(info) })
  const servers = [owned]
  const window = { url: owned.url.origin, authorization: "Basic window" }
  const snapshots: ManagedSessionState[] = []
  const events: OpenCodeEvent[] = []
  const sessions = managedSessions({
    state,
    directory,
    retry,
    postEvent: (event) => events.push(event),
    postSessions: (snapshot) => snapshots.push(snapshot),
  })

  return {
    state,
    directory,
    outside,
    window,
    snapshots,
    events,
    route: (pathname: string) => sessions.target(window, new URL(pathname, window.url)),
    active: async () =>
      (await sessions.response(new URL("/api/session/active", window.url), Response.json({ data: {} }))).json(),
    async service(name: string, active: Record<string, string>, hostname = "127.0.0.1") {
      const stream = Promise.withResolvers<ReadableStreamDefaultController<string>>()
      const server = Bun.serve({
        hostname,
        port: 0,
        fetch(request) {
          if (request.headers.get("authorization") !== authorization) return new Response(null, { status: 401 })
          const pathname = new URL(request.url).pathname
          if (pathname === "/api/info") return Response.json(info)
          if (pathname === "/api/session/active")
            return Response.json({
              data: Object.fromEntries(Object.keys(active).map((id) => [id, { type: "running" }])),
            })
          if (pathname === "/api/event")
            return new Response(
              new ReadableStream<string>({
                start(controller) {
                  controller.enqueue(encode(connected))
                  stream.resolve(controller)
                },
              }),
              { headers: { "content-type": "text/event-stream" } },
            )
          const id = pathname.split("/").at(-1) ?? ""
          return Response.json({ data: { id, location: { directory: active[id] } } })
        },
      })
      servers.push(server)
      const origin = `http://${hostname}:${server.port}`
      await writeFile(path.join(state, name), JSON.stringify({ ...info, url: origin, password: "fixture" }))
      return { origin, stream: stream.promise }
    },
    async dispose() {
      sessions.dispose()
      await Promise.all(servers.map((server) => server.stop(true)))
      await rm(state, { recursive: true, force: true })
    },
  }
}

const prompt = "/api/session/ses_owned/prompt"

test("finds the localhost owner after a healthy registration for a different workspace", async () => {
  const env = await fixture()
  try {
    await env.service("service-first.json", { ses_other: env.outside })
    const alias = path.join(env.state, "workspace-alias")
    await symlink(env.directory, alias, process.platform === "win32" ? "junction" : "dir")
    const owner = await env.service("service-local.json", { ses_owned: alias, ses_other: env.outside }, "localhost")
    expect(await env.route(prompt)).toMatchObject({ url: owner.origin })
    expect(env.snapshots).toEqual([{ ids: ["ses_owned"], running: ["ses_owned"], connected: true }])
    expect(await env.route("/api/session/ses_other/prompt")).toEqual(env.window)
    expect(await env.active()).toEqual({ data: { ses_owned: { type: "running" } } })

    const stream = await owner.stream
    stream.enqueue(encode({ ...finished, data: { sessionID: "ses_other" } }))
    stream.enqueue(encode(finished))
    await waitFor(() => env.events.length > 0)
    expect(env.events).toEqual([finished])
    expect(await env.active()).toEqual({ data: {} })
    expect(await env.route(prompt)).toMatchObject({ url: owner.origin })
  } finally {
    await env.dispose()
  }
})

test("retries an empty discovery on demand after the cooldown", async () => {
  const env = await fixture(25)
  try {
    await env.service("service-first.json", {})
    expect(await env.route(prompt)).toEqual(env.window)
    expect(env.snapshots).toEqual([])
    const owner = await env.service("service-local.json", { ses_owned: env.directory })
    await waitFor(async () => (await env.route(prompt)).url === owner.origin)
  } finally {
    await env.dispose()
  }
})

test("clears stale activity and follows the replacement service after the stream ends", async () => {
  const env = await fixture(25)
  try {
    const name = "service-local.json"
    const first = await env.service(name, { ses_owned: env.directory })
    expect(await env.route(prompt)).toMatchObject({ url: first.origin })
    await rm(path.join(env.state, name))
    const stream = await first.stream
    stream.close()

    await waitFor(() => env.snapshots.at(-1)?.connected === false)
    expect(env.snapshots.at(-1)).toEqual({ ids: ["ses_owned"], running: [], connected: false })
    expect(await env.active()).toEqual({ data: {} })
    await expect(env.route(prompt)).rejects.toThrow()
    expect(await env.route("/api/session/ses_other/prompt")).toEqual(env.window)

    const replacement = await env.service(name, {})
    await waitFor(() => env.snapshots.at(-1)?.connected === true)
    expect(env.snapshots.at(-1)).toEqual({ ids: ["ses_owned"], running: [], connected: true })
    expect(await env.route(prompt)).toMatchObject({ url: replacement.origin })
    const resumed = await replacement.stream
    resumed.enqueue(encode(started))
    await waitFor(() => env.events.length > 0)
    expect(env.events).toEqual([started])
    expect(await env.active()).toEqual({ data: { ses_owned: { type: "running" } } })
  } finally {
    await env.dispose()
  }
})
