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
import { bindIngestOwner } from "../../../src/kilocode/session/ingest-owner"
import { KiloSessionClose } from "../../../src/kilocode/session/close"
import { MessageID, SessionID } from "../../../src/session/schema"
import { Storage } from "../../../src/storage/storage"
import { Session } from "../../../src/session/session"
import { TestConfig } from "../../fixture/config"
import { TestInstance } from "../../fixture/fixture"
import { pollWithTimeout, testEffect } from "../../lib/effect"

const it = testEffect(Layer.mergeAll(AppNodeBuilder.build(CrossSpawnSpawner.node), AppNodeBuilder.build(Auth.node)))
const layer = AppNodeBuilder.build(
  LayerNode.group([KiloSessions.node, Session.node, SessionProjector.node, Storage.node]),
  [[Config.node, TestConfig.layer({})]],
)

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
  const mint = spyOn(serveAccount, "sessionIngestCredential").mockImplementation(async () => {
    const owner = activeOwner
    return owner ? { token: "scoped-uts-fixture", owner, isCurrent: () => activeOwner === owner } : undefined
  })
  restore.push(() => mint.mockRestore())
  const Envelope = z.object({ sessionId: z.string().optional(), data: z.array(z.unknown()).optional() })
  const requests: Array<{ path: string; authorization: string | null; body?: z.infer<typeof Envelope> }> = []
  const http = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init)
        const path = new URL(request.url).pathname
        const body = request.method === "POST" ? Envelope.parse(await request.json()) : undefined
        requests.push({ path, authorization: request.headers.get("authorization"), body })
        if (path === "/api/session") {
          return Response.json({ id: body?.sessionId, ingestPath: `/api/session/${body?.sessionId}/ingest` })
        }
        return new Response(null, { status: 200 })
      },
      { preconnect: globalThis.fetch.preconnect },
    ),
  )
  restore.push(() => http.mockRestore())
  return { requests, mint, setOwner }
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
    expect(request.authorization).toBe("Bearer scoped-uts-fixture")
  }).pipe(Effect.provide(layer))
})

it.instance("maps turn identity into session_close ingest payloads", () => {
  const { requests } = install()
  return Effect.gen(function* () {
    const instance = yield* TestInstance
    const kilo = yield* KiloSessions.Service
    const session = yield* (yield* Session.Service).create({})
    yield* kilo.init()
    yield* Effect.promise(() => KiloSessions.bootstrap(session.id))

    const identity = {
      turnId: MessageID.make("msg_A"),
      requestedModel: { providerID: "anthropic", modelID: "claude-sonnet-4.5", variant: "high" },
      isAuto: false,
      continuationIds: [MessageID.make("msg_B")],
    }
    const Close = z.object({ type: z.literal("session_close"), data: z.unknown() })
    // A tracker that observed 65 distinct continuations drops the list, and the close is still uploaded.
    const overflow = KiloSessionClose.track()
    const start = {
      turnId: MessageID.ascending(),
      requestedModel: { providerID: "kilo", modelID: "kilo-auto/free" },
    }
    overflow.observe({ id: start.turnId, model: start.requestedModel })
    for (const id of Array.from({ length: 65 }, () => MessageID.ascending())) {
      overflow.observe({ id, model: start.requestedModel })
    }
    const invalid = {
      reason: "interrupted",
      turnId: MessageID.make("msg_" + "a".repeat(100)),
      requestedModel: { providerID: "openai", modelID: "gpt-test", variant: "x\u0000y" },
      isAuto: false,
      continuationIds: Array.from({ length: 65 }, () => MessageID.ascending()),
    }
    const cases = [
      [
        { reason: "completed", ...identity },
        { reason: "completed", ...identity },
      ],
      [{ reason: "completed" }, { reason: "completed" }],
      [
        invalid,
        { reason: "interrupted", requestedModel: { providerID: "openai", modelID: "gpt-test" }, isAuto: false },
      ],
      [
        { reason: "completed", isAuto: "yes", turnId: 42, continuationIds: "msg_a", requestedModel: "kilo" },
        { reason: "completed" },
      ],
      [
        {
          reason: "error",
          turnId: "msg_" + "a".repeat(10_000),
          requestedModel: { providerID: 1, modelID: ["m"] },
          continuationIds: Array.from({ length: 1000 }, () => ({})),
        },
        { reason: "error" },
      ],
      [
        {
          reason: "completed",
          parentID: session.id,
          x: "extra",
          turnId: "msg_t",
          // eslint-disable-next-line no-sparse-arrays
          continuationIds: ["msg_a", , "msg_b"],
          requestedModel: { providerID: "kilo" },
          isAuto: null,
        },
        { reason: "completed", turnId: "msg_t" },
      ],
      [
        { reason: "completed", ...overflow.snapshot() },
        { reason: "completed", ...start, isAuto: true },
      ],
    ] as const
    for (const [index, [data, expected]] of cases.entries()) {
      GlobalBus.emit("event", {
        directory: instance.directory,
        payload: { type: Session.Event.TurnClose.type, properties: { sessionID: session.id, ...data } },
      })
      const payload = yield* pollWithTimeout(
        Effect.sync(() =>
          requests
            .filter((request) => request.path === `/api/session/${session.id}/ingest`)
            .flatMap((request) => request.body?.data ?? [])
            .filter((item) => Close.safeParse(item).success)
            .at(index),
        ),
        "session_close was not sent",
        "5 seconds",
      )
      expect(payload).toStrictEqual({ type: "session_close", data: expected })
    }

    // A close without a valid session ID or reason is dropped, so the next valid close keeps the next slot.
    // The invalid reason has its own turn ID, so a forwarded copy would not share the valid close's queue key.
    const rejected = MessageID.ascending()
    for (const properties of [
      { sessionID: 42, reason: "completed" },
      { sessionID: session.id, reason: "done", turnId: rejected },
      "x",
      null,
      [session.id, "completed"],
    ]) {
      GlobalBus.emit("event", {
        directory: instance.directory,
        payload: { type: Session.Event.TurnClose.type, properties },
      })
    }
    GlobalBus.emit("event", {
      directory: instance.directory,
      payload: { type: Session.Event.TurnClose.type, properties: { sessionID: session.id, reason: "superseded" } },
    })
    const closes = () =>
      requests
        .filter((request) => request.path.endsWith("/ingest"))
        .flatMap((request) => request.body?.data ?? [])
        .filter((item) => Close.safeParse(item).success)
    const last = yield* pollWithTimeout(
      Effect.sync(() => closes().at(cases.length)),
      "session_close was not sent",
      "5 seconds",
    )
    expect(last).toStrictEqual({ type: "session_close", data: { reason: "superseded" } })
    expect(closes()).toHaveLength(cases.length + 1)
    expect(JSON.stringify(requests)).not.toContain(rejected)
  }).pipe(Effect.provide(layer))
})

it.instance("skips the close upload for a session ID the ingest route rejects and keeps the local event", () => {
  const { requests } = install()
  return Effect.gen(function* () {
    const instance = yield* TestInstance
    const kilo = yield* KiloSessions.Service
    const session = yield* (yield* Session.Service).create({})
    yield* kilo.init()
    yield* Effect.promise(() => KiloSessions.bootstrap(session.id))

    // Valid under the SessionID schema with an ingest owner, as an imported session can be, but too long for the ingest route.
    const imported = SessionID.make("ses_" + "x".repeat(80))
    yield* Storage.Service.use((storage) => bindIngestOwner(storage, imported, undefined, async () => "a".repeat(64)))
    const seen: unknown[] = []
    const listener = (event: { payload: { type?: string; properties?: unknown } }) => {
      if (event.payload.type === Session.Event.TurnClose.type) seen.push(event.payload.properties)
    }
    GlobalBus.on("event", listener)
    yield* Effect.addFinalizer(() => Effect.sync(() => GlobalBus.off("event", listener)))
    for (const sessionID of [imported, session.id]) {
      GlobalBus.emit("event", {
        directory: instance.directory,
        payload: { type: Session.Event.TurnClose.type, properties: { sessionID, reason: "completed" } },
      })
    }
    const Close = z.object({ type: z.literal("session_close"), data: z.unknown() })
    const payload = yield* pollWithTimeout(
      Effect.sync(() =>
        requests
          .filter((request) => request.path === `/api/session/${session.id}/ingest`)
          .flatMap((request) => request.body?.data ?? [])
          .find((item) => Close.safeParse(item).success),
      ),
      "session_close was not sent",
      "5 seconds",
    )
    expect(payload).toStrictEqual({ type: "session_close", data: { reason: "completed" } })
    expect(requests.filter((request) => request.path.includes(imported))).toEqual([])
    expect(seen).toStrictEqual([
      { sessionID: imported, reason: "completed" },
      { sessionID: session.id, reason: "completed" },
    ])
  }).pipe(Effect.provide(layer))
})

it.instance("share, unshare, title reporting and cloud deletion refuse before minting an upload token", () => {
  const { requests, mint } = install()
  return Effect.gen(function* () {
    const kilo = yield* KiloSessions.Service
    const session = yield* (yield* Session.Service).create({})
    yield* Effect.promise(() => KiloSessions.bootstrap(session.id))
    requests.length = 0
    mint.mockClear()
    yield* Effect.promise(async () => {
      for (const operation of [KiloSessions.share, KiloSessions.unshare, KiloSessions.remove]) {
        const result = operation(session.id)
        await expect(result).rejects.toBeInstanceOf(AccountError)
        await expect(result).rejects.toMatchObject({ reason: "not_available_in_this_mode" })
      }
    })
    expect(yield* kilo.reportSessionTitle(session.id, "Updated", { generated: false })).toEqual({
      ok: false,
      reason: "not_available_in_this_mode",
    })
    expect(mint).not.toHaveBeenCalled()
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
