import { Database as Sqlite } from "bun:sqlite"
import { expect, spyOn } from "bun:test"
import { ConfigProvider, Effect, Layer, Schema } from "effect"
import path from "node:path"
import { Database } from "@opencode-ai/core/database/database"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import * as AccountMode from "@opencode-ai/core/kilocode/managed-account-mode"
import { SessionInput } from "@opencode-ai/core/session/input"
import { SessionMessage } from "@opencode-ai/core/session/message"
import * as LocalAccount from "@/kilocode/account/local"
import { serveAccount } from "@/kilocode/account/serve"
import { accountStoreVersion, withAccountStore } from "@/kilocode/account/store"
import { Session } from "@/session/session"
import { SessionID } from "@/session/schema"
import { TestInstance, tmpdirScoped } from "../../fixture/fixture"
import { testEffect } from "../../lib/effect"
import { httpApiLayer, requestInDirectory } from "../../server/httpapi-layer"

const it = testEffect(
  Layer.mergeAll(httpApiLayer, LayerNode.compile(LayerNode.group([Database.node, Session.node]))).pipe(
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ KILO_SERVER_PASSWORD: "" }))),
  ),
)

const env = (values: Record<string, string | undefined>) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]))
      for (const [key, value] of Object.entries(values)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      return previous
    }),
    (previous) =>
      Effect.sync(() => {
        for (const [key, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[key]
          else process.env[key] = value
        }
      }),
  )

const setup = Effect.gen(function* () {
  yield* env({
    KILO_API_KEY: undefined,
    KILO_ORG_ID: undefined,
    KILO_AUTH_CONTENT: "{}",
  })
  const instance = yield* TestInstance
  const create = yield* requestInDirectory("/api/session", instance.directory, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: { providerID: "openai", id: "gpt-4o" } }),
  })
  expect(create.status).toBe(200)
  const body = yield* Schema.decodeUnknownEffect(Schema.Struct({ data: Schema.Struct({ id: Schema.String }) }))(
    yield* create.json,
  )
  const id = SessionID.make(body.data.id)
  const prompt = (key: string, resume?: boolean, session = id) =>
    requestInDirectory(`/api/session/${session}/prompt`, instance.directory, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: SessionMessage.ID.make(key), prompt: { text: "hello" }, resume }),
    })
  const input = (key: string) => Database.Service.use(({ db }) => SessionInput.find(db, SessionMessage.ID.make(key)))
  return { id, prompt, input }
})

it.instance("preserves signed-out enqueue and refuses a new or resumed prompt with a Kilo account", () =>
  Effect.gen(function* () {
    // Legacy profile and billing-pin coverage is independent of the managed transport guard below.
    yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(AccountMode, "usesManagedKiloAccount").mockReturnValue(false)),
      (mode) => Effect.sync(() => mode.mockRestore()),
    )
    const org = "3b359483-18de-4a46-adcf-ae11a609810c"
    const calls: string[] = []
    const server = yield* Effect.acquireRelease(
      Effect.sync(() =>
        Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(request) {
            const url = new URL(request.url)
            calls.push(url.pathname)
            if (url.pathname !== "/api/profile") return new Response(null, { status: 404 })
            if (request.headers.get("authorization") === "Bearer v2-lock-fixture") {
              return Response.json({
                user: { id: "oauth/v2-lock-fixture" },
                hasPersonalAccount: false,
                clientContext: { status: "locked_elsewhere" },
              })
            }
            expect(request.headers.get("authorization")).toBe("Bearer v2-fixture")
            return Response.json({
              user: { id: "oauth/v2-fixture", email: "fixture@example.test" },
              hasPersonalAccount: true,
              organizations: [{ id: org, name: "Fixture", role: "member" }],
              clientContext: {
                status: "available",
                lockedOrganizationId: null,
                organizations: [{ id: org, managed: false }],
              },
            })
          },
        }),
      ),
      (server) => Effect.promise(() => server.stop(true)),
    )
    const test = yield* setup
    const fresh = yield* setup
    yield* env({ KILO_API_URL: server.url.origin })
    const queued = yield* test.prompt("msg_v2_signedout", false)
    expect(queued.status).toBe(200)
    const sessions = yield* Session.Service
    const historical = yield* sessions.create({ title: "account history" })
    const deferred = yield* test.prompt("msg_v2_deferred", false, historical.id)
    expect(deferred.status).toBe(200)

    process.env.KILO_API_KEY = "v2-fixture"
    const instance = yield* TestInstance
    const continueV1 = () =>
      requestInDirectory(`/session/${fresh.id}/message`, instance.directory, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ noReply: true, parts: [{ type: "text", text: "Continue an untouched V2 session" }] }),
      })
    expect((yield* continueV1()).status).toBe(200)
    process.env.KILO_ORG_ID = org
    const switched = yield* continueV1()
    expect(switched.status).toBe(409)
    expect(yield* switched.json).toMatchObject({ reason: "session_scope_changed" })
    delete process.env.KILO_ORG_ID
    const resumed = yield* test.prompt("msg_v2_signedout", true)
    const blocked = yield* test.prompt("msg_v2_blocked", false)
    for (const response of [resumed, blocked]) {
      expect(response.status).toBe(409)
      expect(yield* response.json).toMatchObject({
        _tag: "KiloPromptAccountContextError",
        reason: "execution_unavailable",
      })
    }
    expect((yield* test.input("msg_v2_signedout"))?.promotedSeq).toBeUndefined()
    expect(yield* test.input("msg_v2_blocked")).toBeUndefined()

    process.env.KILO_API_KEY = "v2-lock-fixture"
    const locked = yield* test.prompt("msg_v2_locked")
    expect(locked.status).toBe(409)
    expect(yield* locked.json).toMatchObject({
      _tag: "KiloPromptAccountContextError",
      reason: "locked_elsewhere",
      context: { status: "locked_elsewhere" },
    })
    expect(yield* test.input("msg_v2_locked")).toBeUndefined()

    // Reusing the V1 history pin closes the signed-out path to account-owned sessions.
    process.env.KILO_API_KEY = "v2-fixture"
    yield* sessions.admit(historical.id)
    delete process.env.KILO_API_KEY
    const history = yield* test.prompt("msg_v2_history", true, historical.id)
    expect(history.status).toBe(409)
    expect(yield* history.json).toMatchObject({ reason: "session_scope_changed" })
    expect(yield* test.input("msg_v2_history")).toBeUndefined()
    expect(calls.length).toBeGreaterThanOrEqual(2)
    // V1 may load the authenticated catalog, but neither path should call inference.
    expect(
      calls.every((route) => route === "/api/profile" || route === `/api/gateway/v1/organizations/${org}/models`),
    ).toBe(true)
  }),
)

it.instance("allows signed-out third-party enqueue but blocks a UTS pointer without minting a bearer", () =>
  Effect.gen(function* () {
    const tmp = yield* tmpdirScoped()
    const dir = path.join(tmp, "kilo-uts")
    yield* Effect.promise(() => withAccountStore(dir, "development", async () => undefined))
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        spyOn(LocalAccount, "localAccountVersion").mockImplementation(() => accountStoreVersion(dir, "development")),
      ),
      (version) => Effect.sync(() => version.mockRestore()),
    )
    const gateway = yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(serveAccount, "gateway").mockRejectedValue(new Error("Unexpected UTS gateway request"))),
      (gateway) => Effect.sync(() => gateway.mockRestore()),
    )
    const test = yield* setup
    const queued = yield* test.prompt("msg_v2_third_party", false)
    expect(queued.status).toBe(200)
    expect(yield* test.input("msg_v2_third_party")).toBeDefined()

    // Publish only a local metadata pointer. Admission must not need a stored grant.
    yield* Effect.sync(() => {
      using db = new Sqlite(path.join(dir, "development.keyring.sqlite"))
      db.run("UPDATE account SET handle = ? WHERE id = 1", ["596b9169-8d7a-479c-9768-e73b922d3851"])
    })
    const resumed = yield* test.prompt("msg_v2_third_party", true)
    const blocked = yield* test.prompt("msg_v2_delegated", false)
    for (const response of [resumed, blocked]) {
      expect(response.status).toBe(409)
      expect(yield* response.json).toMatchObject({
        _tag: "KiloPromptAccountContextError",
        reason: "execution_unavailable",
      })
    }
    expect((yield* test.input("msg_v2_third_party"))?.promotedSeq).toBeUndefined()
    expect(yield* test.input("msg_v2_delegated")).toBeUndefined()
    expect(gateway).not.toHaveBeenCalled()
  }),
)
