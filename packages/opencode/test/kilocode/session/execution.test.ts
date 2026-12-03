import { KiloSessionPromptQueue } from "@/kilocode/session/prompt-queue"
import * as Visibility from "@/kilocode/session/visibility"
import { MessageID, SessionID } from "@/session/schema"
import { Storage } from "@/storage/storage"
import { Database } from "@opencode-ai/core/database/database"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import * as AccountMode from "@opencode-ai/core/kilocode/managed-account-mode"
import { expect, spyOn } from "bun:test"
import { sql } from "drizzle-orm"
import { Deferred, Effect, Fiber, Layer, Schema } from "effect"
import path from "node:path"
import { TestInstance } from "../../fixture/fixture"
import { pollWithTimeout, testEffect } from "../../lib/effect"
import { httpApiLayer, requestInDirectory } from "../../server/httpapi-layer"
import { profile, profilePath } from "../fixture/client-context"

const it = testEffect(Layer.mergeAll(httpApiLayer, LayerNode.compile(LayerNode.group([Database.node, Storage.node]))))
const org = "3b359483-18de-4a46-adcf-ae11a609810c"
const other = "fa973648-1258-4037-907a-d99830df96b8"

const check = () =>
  Effect.gen(function* () {
    const instance = yield* TestInstance
    // These profile fixtures exercise billing pins with the legacy account protocol.
    yield* Effect.acquireRelease(
      Effect.sync(() => spyOn(AccountMode, "usesManagedKiloAccount").mockReturnValue(false)),
      (mode) => Effect.sync(() => mode.mockRestore()),
    )
    const server = yield* Effect.acquireRelease(
      Effect.sync(() =>
        Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(request) {
            const url = new URL(request.url)
            const bearer = request.headers.get("authorization")
            if (url.pathname + url.search === profilePath) {
              if (bearer === "Bearer blocked") {
                return Response.json({
                  user: { id: "oauth/first", email: "first@example.test" },
                  hasPersonalAccount: true,
                  clientContext: {
                    status: "available",
                    lockedOrganizationId: org,
                    lockedOrganization: { name: "Locked", status: "available" },
                    organizations: [
                      { id: org, managed: true },
                      { id: other, managed: false },
                    ],
                  },
                })
              }
              return profile(bearer === "Bearer second" ? "oauth/second" : "oauth/first", [
                { id: org, managed: false },
                { id: other, managed: false },
              ])
            }
            const match = /^\/api\/organizations\/([^/]+)\/policy\/permission$/.exec(url.pathname)
            if (!match?.[1]) return new Response(null, { status: 404 })
            return Response.json(
              {
                schema_version: 1,
                organization_id: match[1],
                revision: 1,
                max_age_seconds: 300,
                managed: false,
              },
              { headers: { etag: '"disabled"' } },
            )
          },
        }),
      ),
      (server) => Effect.promise(() => server.stop(true)),
    )
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const values = {
          KILO_API_URL: server.url.origin,
          KILO_API_KEY: "first",
          KILO_ORG_ID: org,
          KILO_AUTH_CONTENT: "{}",
          KILO_DISABLE_CODEBASE_INDEXING: "vscode-no-workspace",
        }
        const previous = Object.entries(values).map(([key, value]) => {
          const old = process.env[key]
          process.env[key] = value
          return [key, old] as const
        })
        return previous
      }),
      (previous) =>
        Effect.sync(() => {
          for (const [key, value] of previous) {
            if (value === undefined) delete process.env[key]
            else process.env[key] = value
          }
        }),
    )
    const request = (route: string, body?: object) =>
      requestInDirectory(route, instance.directory, {
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
      })
    const create = (route = "/session", body = {}) =>
      request(route, body).pipe(
        Effect.flatMap((res) =>
          Effect.gen(function* () {
            expect(res.status).toBe(200)
            return Schema.decodeUnknownSync(Schema.Struct({ id: SessionID }))(yield* res.json).id
          }),
        ),
      )
    const deny = (route: string, body: object, reason: string) =>
      request(route, body).pipe(
        Effect.flatMap((res) =>
          Effect.gen(function* () {
            expect(res.status).toBe(409)
            expect(yield* res.json).toMatchObject({ reason, message: expect.any(String) })
          }),
        ),
      )

    const source = yield* create()
    const fresh = yield* create()
    const fork = yield* create(`/session/${source}/fork`)
    const child = yield* create("/session", { parentID: source })
    const file = Bun.file(path.join(instance.directory, "unexpected-shell"))
    const prompt = { noReply: true, parts: [{ type: "text", text: "store without inference" }] }
    expect((yield* request(`/session/${source}/message`, prompt)).status).toBe(200)

    process.env.KILO_API_KEY = "second"
    for (const id of [source, fork, child]) {
      yield* deny(`/session/${id}/message`, prompt, "session_scope_changed")
    }
    yield* deny(`/session/${source}/prompt_async`, prompt, "session_scope_changed")
    yield* deny(`/session/${source}/command`, { command: "not-a-real-command", arguments: "" }, "session_scope_changed")
    yield* deny(
      `/session/${source}/shell`,
      { agent: "code", command: "touch unexpected-shell" },
      "session_scope_changed",
    )
    expect(yield* Effect.promise(() => file.exists())).toBe(false)

    process.env.KILO_API_KEY = "blocked"
    process.env.KILO_ORG_ID = other
    yield* deny(`/session/${fresh}/prompt_async`, prompt, "organization_locked")
    for (const id of [fresh, fork, child]) {
      const response = yield* request(`/session/${id}/message`)
      expect(yield* response.json).toEqual([])
    }
    const response = yield* request(`/session/${source}/message`)
    expect(yield* response.json).toHaveLength(1)

    // A different organization does not repoint the original account's session.
    process.env.KILO_API_KEY = "first"
    yield* deny(`/session/${source}/message`, prompt, "session_scope_changed")
    expect((yield* request(`/session/${fresh}/message`, prompt)).status).toBe(200)
    process.env.KILO_ORG_ID = org
    expect((yield* request(`/session/${source}/message`, prompt)).status).toBe(200)

    const id = SessionID.make(source)
    const ready = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()
    const active = yield* KiloSessionPromptQueue.enqueue(
      id,
      MessageID.ascending(),
      Deferred.await(release),
      Effect.void,
      Deferred.succeed(ready, undefined).pipe(Effect.asVoid),
    ).pipe(Effect.forkChild)
    yield* Deferred.await(ready)
    const queued = yield* deny(
      `/session/${source}/message`,
      {
        parts: [{ type: "text", text: "queued before the switch" }],
      },
      "session_scope_changed",
    ).pipe(Effect.forkChild)
    yield* pollWithTimeout(
      Effect.sync(() => (KiloSessionPromptQueue.snapshot(id).length ? true : undefined)),
      "prompt did not reach the queue",
    )
    process.env.KILO_API_KEY = "second"
    yield* Deferred.succeed(release, undefined)
    yield* Fiber.join(active)
    yield* Fiber.join(queued)
    const messages = yield* request(`/session/${source}/message`)
    const history = yield* messages.json
    expect(history).toHaveLength(3)
    expect(JSON.stringify(history)).toContain("queued before the switch")

    const known = yield* create()
    const unknown = yield* create()
    const personal = yield* create()
    // Simulate sessions saved before execution billing existed; only cost visibility survived.
    const db = yield* Database.Service
    const storage = yield* Storage.Service
    for (const id of [known, unknown, personal]) {
      yield* db.db.run(sql`DELETE FROM kilo_session_billing WHERE id = ${id}`)
    }
    yield* Visibility.remember(storage, known, org)
    yield* Visibility.forget(storage, unknown)
    yield* Visibility.remember(storage, personal, null)
    process.env.KILO_ORG_ID = other
    yield* deny(`/session/${known}/message`, prompt, "session_scope_changed")
    yield* deny(`/session/${unknown}/message`, prompt, "session_scope_unknown")
    delete process.env.KILO_ORG_ID
    yield* deny(`/session/${personal}/message`, prompt, "session_scope_unknown")
    process.env.KILO_ORG_ID = org
    expect((yield* request(`/session/${known}/message`, prompt)).status).toBe(200)
    yield* Visibility.remember(storage, known, other)
    expect((yield* request(`/session/${known}/message`, prompt)).status).toBe(200)
    process.env.KILO_ORG_ID = other
    yield* deny(`/session/${known}/message`, prompt, "session_scope_changed")
  })

it.instance("guards fresh and resumed local execution and keeps fork and child billing immutable", check, {
  // Persisted prompts need model metadata even though this test never requests inference.
  config: {
    model: "test/model",
    enabled_providers: ["test"],
    provider: {
      test: {
        npm: "@ai-sdk/openai-compatible",
        options: { baseURL: "http://127.0.0.1:0", apiKey: "test-key" },
        models: { model: { name: "Test", limit: { context: 100000, output: 10000 } } },
      },
    },
  },
})
