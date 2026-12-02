import { AppNodeBuilderV1 } from "@/effect/app-node-builder-v1"
import { InstanceStore } from "@/project/instance-store"
import { Session } from "@/session/session"
import { MessageID, PartID, SessionID } from "@/session/schema"
import * as Server from "@/server/routes/instance/httpapi/server"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { memoMap } from "@opencode-ai/core/effect/memo-map"
import { showsDollars } from "@opencode-ai/core/kilocode/session-visibility"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { afterEach, expect, test } from "bun:test"
import { Effect, Layer, Schema, Scope } from "effect"
import { disposeAllInstances, provideInstance, tmpdir } from "../../fixture/fixture"
import { profilePath, profile } from "../fixture/client-context"

const org = "3b359483-18de-4a46-adcf-ae11a609810c"
const other = "fa973648-1258-4037-907a-d99830df96b8"
const tokens = { input: 29, output: 17, reasoning: 2, cache: { read: 5, write: 3 } }
const cost = 12.75
const provider = ProviderV2.ID.make("test")
const model = ModelV2.ID.make("test")
const layer = AppNodeBuilderV1.build(LayerNode.group([Session.node, InstanceStore.node]))

// Seed fixture history through the same service instances as the in-process HTTP routes.
function run<A, E>(dir: string, effect: Effect.Effect<A, E, Session.Service>) {
  return Effect.runPromise(
    Effect.gen(function* () {
      const ctx = yield* Layer.buildWithMemoMap(layer, memoMap, yield* Scope.Scope)
      return yield* provideInstance(dir)(effect).pipe(Effect.provide(ctx))
    }).pipe(Effect.scoped),
  )
}

function request(dir: string, path: string, body?: unknown) {
  return Server.webHandler().handler(
    new Request(`http://localhost${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "x-kilo-directory": dir, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    Server.context,
  )
}

async function create(dir: string, body: unknown) {
  const response = await request(dir, "/session", body)
  expect(response.status).toBe(200)
  const { id } = Schema.decodeUnknownSync(Schema.Struct({ id: SessionID }))(await response.json())
  return id
}

async function visibility(dir: string, id: SessionID) {
  const response = await request(dir, `/session/${id}/visibility`)
  expect(response.status).toBe(200)
  expect(response.headers.get("cache-control")).toBe("no-store")
  return response.json()
}

afterEach(disposeAllInstances)

test("uses the stored organization, keeps neutral and personal sessions visible, and preserves raw usage", async () => {
  await using dir = await tmpdir({ git: true, config: { disabled_providers: ["kilo", "apertis"] } })
  const paths: string[] = []
  const cloud = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      const path = url.pathname
      const bearer = request.headers.get("authorization")
      paths.push(path)
      if (path + url.search === profilePath)
        return profile(`oauth/${bearer?.slice(7)}`, [
          { id: org, managed: true },
          { id: other, managed: true },
        ])
      if (bearer === "Bearer denied") return new Response(null, { status: 403 })
      if (path === "/api/trpc/cliSessionsV2.get") {
        const input = Schema.decodeUnknownSync(Schema.Struct({ session_id: Schema.String }))(
          JSON.parse(url.searchParams.get("input") ?? "null"),
        )
        return Response.json({
          result: {
            data: {
              session_id: input.session_id === "bad_scope" ? "different_session" : input.session_id,
              organization_id: input.session_id === "cloud_personal" ? null : org,
            },
          },
        })
      }
      const id = path.split("/").at(3)
      if (id !== org && id !== other) return new Response(null, { status: 404 })
      return Response.json(
        {
          schema_version: 1,
          organization_id: id,
          revision: 1,
          max_age_seconds: 300,
          managed: true,
          policy: id === org ? { client_configuration: { hide_session_dollar_values: true } } : {},
        },
        { headers: { etag: '"viewer-scope"' } },
      )
    },
  })
  const prior = Object.fromEntries(
    ["KILO_API_URL", "KILO_ORG_ID", "KILO_API_KEY", "KILO_AUTH_CONTENT"].map((key) => [key, process.env[key]]),
  )
  try {
    process.env.KILO_API_URL = cloud.url.origin
    process.env.KILO_AUTH_CONTENT = "{}"
    delete process.env.KILO_ORG_ID
    process.env.KILO_API_KEY = "viewer"
    const personal = await create(dir.path, { metadata: { orgId: org } })
    expect(await visibility(dir.path, personal)).toEqual({ status: "visible" })

    process.env.KILO_ORG_ID = org
    const restricted = await create(dir.path, { metadata: { orgId: other } })
    await run(
      dir.path,
      Session.Service.use((svc) =>
        Effect.gen(function* () {
          const user = yield* svc.updateMessage({
            id: MessageID.ascending(),
            sessionID: restricted,
            role: "user",
            agent: "build",
            model: { providerID: provider, modelID: model },
            time: { created: Date.now() },
          })
          const assistant = yield* svc.updateMessage({
            id: MessageID.ascending(),
            sessionID: restricted,
            role: "assistant",
            parentID: user.id,
            modelID: model,
            providerID: provider,
            mode: "build",
            agent: "build",
            path: { cwd: dir.path, root: dir.path },
            time: { created: Date.now() },
            cost,
            tokens,
          })
          yield* svc.updatePart({
            id: PartID.ascending(),
            messageID: assistant.id,
            sessionID: restricted,
            type: "step-finish",
            reason: "stop",
            cost,
            tokens,
          })
        }),
      ),
    )

    // A different picked org and a conflicting public metadata field do not rebind history.
    process.env.KILO_ORG_ID = other
    const neutral = await create(dir.path, {})
    expect(await visibility(dir.path, neutral)).toMatchObject({ status: "visible", expiresAt: expect.any(Number) })
    expect(await visibility(dir.path, restricted)).toEqual({ status: "restricted" })
    expect(await visibility(dir.path, personal)).toEqual({ status: "visible" })
    const hosted = (id: string) =>
      request(dir.path, `/kilocode/session-visibility/cloud/${id}`).then((res) => res.json())
    expect(await hosted("cloud_org")).toEqual({ status: "unavailable" })
    process.env.KILO_AUTH_CONTENT = JSON.stringify({ kilo: { type: "api", key: "viewer" } })
    expect(await hosted("cloud_org")).toEqual({ status: "restricted" })
    expect(await hosted("cloud_personal")).toEqual({ status: "visible" })
    expect(await hosted("bad_scope")).toEqual({ status: "unavailable" })
    const child = await create(dir.path, { parentID: restricted })
    expect(await visibility(dir.path, child)).toEqual({ status: "restricted" })
    expect(await (await request(dir.path, `/session/${restricted}`)).json()).toMatchObject({
      cost,
      tokens: { input: tokens.input, output: tokens.output },
      metadata: { orgId: other },
    })
    expect(await (await request(dir.path, `/session/${restricted}/message`)).json()).toMatchObject([
      { info: { role: "user" }, parts: [] },
      { info: { cost, tokens }, parts: [{ type: "step-finish", cost, tokens }] },
    ])

    process.env.KILO_API_KEY = "denied"
    expect(await visibility(dir.path, restricted)).toEqual({ status: "unavailable" })
    process.env.KILO_AUTH_CONTENT = JSON.stringify({ kilo: { type: "api", key: "denied" } })
    expect(await hosted("cloud_personal")).toEqual({ status: "unavailable" })
    expect(paths).toContain(`/api/organizations/${org}/policy/permission`)

    process.env.KILO_API_KEY = "viewer"
    process.env.KILO_AUTH_CONTENT = "{}"
    await run(
      dir.path,
      Session.Service.use((svc) => svc.observeUsageScope(personal)),
    )
    expect(await visibility(dir.path, personal)).toEqual({ status: "unavailable" })
    expect((await request(dir.path, "/session/ses_missing/visibility")).status).toBe(404)
  } finally {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await cloud.stop(true)
  }
}, 30_000)

test("a cached presentation never renders dollars after its policy lease expires", () => {
  const decision = { status: "visible", expiresAt: 100 } as const
  expect(showsDollars(decision, 99)).toBe(true)
  expect(showsDollars(decision, 100)).toBe(false)
  expect(showsDollars({ status: "restricted" }, 100)).toBe(false)
  expect(showsDollars({ status: "unavailable" }, 100)).toBe(false)
  expect(showsDollars({ status: "visible" }, 100)).toBe(true)
})
