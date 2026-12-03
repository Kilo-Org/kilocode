import { afterEach, expect, spyOn } from "bun:test"
import { createHash } from "node:crypto"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { Effect, Layer } from "effect"
import { Auth } from "../../../src/auth"
import { z } from "zod"
import { GlobalBus } from "../../../src/bus/global"
import { Config } from "../../../src/config/config"
import { KiloSessions } from "../../../src/kilo-sessions/kilo-sessions"
import { serveAccount } from "../../../src/kilocode/account/serve"
import { AccountError } from "../../../src/kilocode/account/uts"
import { Session } from "../../../src/session/session"
import { TestConfig } from "../../fixture/config"
import { TestInstance } from "../../fixture/fixture"
import { pollWithTimeout, testEffect } from "../../lib/effect"

const it = testEffect(Layer.mergeAll(AppNodeBuilder.build(CrossSpawnSpawner.node), AppNodeBuilder.build(Auth.node)))
const layer = AppNodeBuilder.build(LayerNode.group([KiloSessions.node, Session.node, SessionProjector.node]), [
  [Config.node, TestConfig.layer({})],
])

const restore: Array<() => void> = []
afterEach(() => {
  for (const reset of restore.splice(0).reverse()) reset()
})

function install() {
  for (const [key, value] of Object.entries({
    KILO_API_KEY: "legacy-fixture",
    KILO_CLI_UTS_ENVIRONMENT: "development",
    KILO_SESSION_INGEST_URL: "http://localhost:8821",
  })) {
    const original = process.env[key]
    process.env[key] = value
    restore.push(() => {
      if (original === undefined) delete process.env[key]
      else process.env[key] = original
    })
  }
  let activeOwner: string | undefined = "a".repeat(64)
  const setOwner = (owner: string | undefined) => {
    activeOwner = owner
  }
  const selection = spyOn(serveAccount, "captureSessionIngestOwner").mockImplementation(() => {
    const captured = activeOwner
    return async () => (activeOwner === captured ? captured : undefined)
  })
  restore.push(() => selection.mockRestore())
  let grantedOperations = new Set(["write", "share", "delete"])
  const setGranted = (operations: string[]) => {
    grantedOperations = new Set(operations)
  }
  const mint = spyOn(serveAccount, "sessionIngestCredential").mockImplementation(
    async (_owner, operation = "write") => {
      const owner = activeOwner
      if (!owner || !grantedOperations.has(operation)) return undefined
      return { token: `scoped-${operation}-fixture`, owner, isCurrent: () => activeOwner === owner }
    },
  )
  restore.push(() => mint.mockRestore())
  const Envelope = z.object({ sessionId: z.string().optional(), data: z.array(z.unknown()).optional() })
  const requests: Array<{
    method: string
    path: string
    authorization: string | null
    body?: z.infer<typeof Envelope>
  }> = []
  const http = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init)
        const path = new URL(request.url).pathname
        const body = request.method === "POST" ? Envelope.parse(await request.json()) : undefined
        requests.push({ method: request.method, path, authorization: request.headers.get("authorization"), body })
        if (path === "/api/session") {
          return Response.json({ id: body?.sessionId, ingestPath: `/api/session/${body?.sessionId}/ingest` })
        }
        if (path.endsWith("/share")) return Response.json({ success: true, share_token: "share-fixture" })
        return new Response(null, { status: 200 })
      },
      { preconnect: globalThis.fetch.preconnect },
    ),
  )
  restore.push(() => http.mockRestore())
  return { requests, mint, setOwner, setGranted }
}

it.instance("syncs shared worktree diff bytes with the scoped token and no client provenance", () => {
  const { requests } = install()
  return Effect.gen(function* () {
    const instance = yield* TestInstance
    const kilo = yield* KiloSessions.Service
    const sessions = yield* Session.Service
    const session = yield* sessions.create({})
    yield* kilo.init()
    yield* Effect.promise(() => KiloSessions.bootstrap(session.id))
    const diff = [{ file: "shared-worktree.ts", additions: 1, deletions: 0, patch: "+export {}" }]
    const producer = createHash("sha256").update("kilo-session-diff:fixture-subject").digest("hex")
    GlobalBus.emit("event", {
      directory: instance.directory,
      payload: { type: Session.Event.Diff.type, properties: { sessionID: session.id, diff, producer } },
    })
    const Diff = z.object({ type: z.literal("session_diff"), data: z.array(z.object({ file: z.string() })) })
    const request = yield* pollWithTimeout(
      Effect.sync(() =>
        requests.find((entry) =>
          entry.body?.data?.some((item) =>
            Diff.safeParse(item).data?.data.some((file) => file.file === "shared-worktree.ts"),
          ),
        ),
      ),
      "diff was not sent",
      "5 seconds",
    )
    expect(request.body?.data).toContainEqual({ type: "session_diff", data: diff })
    expect(request.authorization).toBe("Bearer scoped-write-fixture")
  }).pipe(Effect.provide(layer))
})

it.instance("share, unshare, title and cloud deletion each send only their own scoped request", () => {
  const { requests } = install()
  return Effect.gen(function* () {
    const kilo = yield* KiloSessions.Service
    const session = yield* (yield* Session.Service).create({})
    yield* Effect.promise(() => KiloSessions.bootstrap(session.id))
    requests.length = 0
    const base = `/api/session/${session.id}`
    const shared = yield* Effect.promise(() => KiloSessions.share(session.id))
    expect(shared.url).toBe("http://localhost:3000/s/share-fixture")
    yield* Effect.promise(() => KiloSessions.unshare(session.id))
    expect(yield* kilo.reportSessionTitle(session.id, "Updated", { generated: false })).toEqual({ ok: true })
    yield* Effect.promise(() => KiloSessions.remove(session.id))
    expect(requests).toEqual([
      { method: "POST", path: `${base}/share`, authorization: "Bearer scoped-share-fixture", body: {} },
      { method: "POST", path: `${base}/unshare`, authorization: "Bearer scoped-share-fixture", body: {} },
      {
        method: "POST",
        path: `${base}/title`,
        authorization: "Bearer scoped-write-fixture",
        body: expect.anything(),
      },
      { method: "DELETE", path: base, authorization: "Bearer scoped-delete-fixture", body: undefined },
    ])
  }).pipe(Effect.provide(layer))
})

it.instance("a grant without the operation scope sends nothing and never reports success", () => {
  const { requests, setGranted } = install()
  return Effect.gen(function* () {
    const session = yield* (yield* Session.Service).create({})
    yield* Effect.promise(() => KiloSessions.bootstrap(session.id))
    requests.length = 0
    setGranted(["write"])
    yield* Effect.promise(async () => {
      for (const operation of [KiloSessions.share, KiloSessions.unshare, KiloSessions.remove]) {
        const result = operation(session.id)
        await expect(result).rejects.toBeInstanceOf(AccountError)
        await expect(result).rejects.toMatchObject({ reason: "not_available_in_this_mode" })
      }
    })
    expect(requests).toEqual([])
  }).pipe(Effect.provide(layer))
})

it.instance("does not bootstrap another account's session or claim unbound local history", () => {
  const { requests, setOwner } = install()
  return Effect.gen(function* () {
    const sessions = yield* Session.Service
    const owned = yield* sessions.create({})
    setOwner(undefined)
    const local = yield* sessions.create({})
    setOwner("b".repeat(64))
    yield* Effect.promise(() => KiloSessions.bootstrap(owned.id))
    yield* Effect.promise(() => KiloSessions.bootstrap(local.id))
    expect(requests).toEqual([])
    setOwner("a".repeat(64))
    yield* Effect.promise(() => KiloSessions.bootstrap(owned.id))
    expect(requests).toMatchObject([{ path: "/api/session", body: { sessionId: owned.id } }])
  }).pipe(Effect.provide(layer))
})
