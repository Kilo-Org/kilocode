import { expect, spyOn, test } from "bun:test"
import { OpenCode } from "@opencode/client"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { createEmbeddedRoutes } from "@opencode/server/routes"
import { Context, Effect, Layer, References } from "effect"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { accountLocation } from "../src/account/location"
import { drainAccountMaintenance, withAccountStore } from "../src/account/store"
import { KiloHost } from "../src/host"
import { loadPlugins } from "./lib/plugins"

const auto = { providerID: "kilo", id: "kilo-auto/frontier", variant: "default" }
const issuer = "http://localhost:8800"
const profileURL = "http://localhost:3000/api/profile"
const gatewayURL = "http://localhost:3010"
const profile = { id: "fixture-subject", email: "usage@example.test", name: "Usage Fixture" }
const steps = [
  {
    route: "anthropic/route-tool",
    cost: 0.125,
    usage: { cost: 0.125, is_byok: false, cost_details: { upstream_inference_cost: 0.9 } },
    tool: true,
  },
  { route: "openai/route-answer", cost: 0.25, usage: { cost: 0.25, is_byok: false } },
  { route: "google/route-free", cost: 0, usage: { cost: 0, is_byok: false } },
  {
    route: "deepseek/route-byok",
    cost: 0.0625,
    usage: { cost: 0, is_byok: true, cost_details: { upstream_inference_cost: 0.0625 } },
  },
  { route: "mistral/route-fallback", cost: 0.0116 },
]
const title = {
  route: "openai/route-title",
  cost: 0.375,
  usage: { cost: 0.375, is_byok: false },
  text: "Gateway usage fixture",
}
const compaction = {
  route: "anthropic/route-summary",
  cost: 0.0625,
  usage: { cost: 0.0625, is_byok: false, cost_details: { upstream_inference_cost: 5 } },
  text: "## Objective\nVerify Gateway usage.\n\n## Next Move\n1. Continue testing.",
}

// Only the HTTP peer is controlled. The host, plugin interceptors, protocol parser, Session execution,
// projections, and statistics use their real implementations, including after the file database is reopened.
test("settles Gateway usage per routed step without changing Auto, and retains it after a server restart", async () => {
  using backend = gateway()
  await isolated(backend.url, async (directory) => {
    await Bun.write(path.join(directory, "fixture.txt"), "Known tool result\n")
    const database = path.join(directory, "session.sqlite")
    const saved = await server(directory, database, async (client) => {
      const rpc = client.rpc(KiloGatewayRpc.Definition)
      const options = { location: { directory } }
      expect(await rpc.authStatus({}, options)).toMatchObject({
        authenticated: true,
        organizationID: null,
        server: "uts",
        uts: { state: "signed_in", displayName: profile.name },
      })
      expect(await rpc.profile({}, options)).toMatchObject({
        email: profile.email,
        name: profile.name,
        organizations: [],
        organizationID: null,
        hasPersonalAccount: true,
      })
      const session = await client.session.create({ title: "Usage integration", location: { directory }, model: auto })
      for (const text of [
        "Read fixture.txt, then answer.",
        "Use a free route.",
        "Use a BYOK route.",
        "Use token pricing.",
      ]) {
        await client.session.prompt({ sessionID: session.id, text })
        await client.session.wait({ sessionID: session.id })
      }
      const messages = await client.session.context({ sessionID: session.id })
      const assistants = messages.filter((message) => message.type === "assistant")
      expect(assistants).toHaveLength(steps.length)
      expect(messages.filter((message) => message.type === "user")).toHaveLength(4)
      assistants.forEach((message, index) => {
        expect(message.error).toBeUndefined()
        expect(message.model).toEqual(auto)
        expect(message.cost).toBeCloseTo(steps[index]!.cost, 10)
        expect(message.native).toMatchObject({
          kilo: { routedModelID: steps[index]!.route, vercelID: `fixture-${index}` },
        })
        expect(message.native?.kilo).not.toHaveProperty("gateway")
        expect(message.tokens).toEqual({
          input: 1000,
          output: 60,
          reasoning: 20,
          cache: { read: 0, write: 0 },
        })
      })
      expect(assistants[0]!.content).toContainEqual(
        expect.objectContaining({ type: "reasoning", text: "Inspect the fixture." }),
      )
      expect(assistants[0]!.content).toContainEqual(
        expect.objectContaining({
          type: "tool",
          name: "read",
          state: expect.objectContaining({ status: "completed" }),
        }),
      )
      expect(assistants[1]!.content).toContainEqual({ type: "text", text: "Answer 1" })
      expect(backend.requests).toHaveLength(steps.length)
      expect(
        backend.requests.every((request) => request.model === auto.id && request.sessionID === session.id),
      ).toBeTrue()
      expect(backend.requests[1]!.messages).toContainEqual(
        expect.objectContaining({ role: "tool", content: expect.stringContaining("Known tool result") }),
      )
      await verifySession(
        client,
        session.id,
        steps.reduce((sum, step) => sum + step.cost, 0),
      )

      // Regenerating a title is a real auxiliary call, not another assistant step.
      await client.session.update({ sessionID: session.id, title: "" })
      expect((await client.session.get({ sessionID: session.id })).title).toBe(title.text)
      await verifySession(
        client,
        session.id,
        steps.reduce((sum, step) => sum + step.cost, title.cost),
      )
      await client.session.compact({ sessionID: session.id })
      await client.session.wait({ sessionID: session.id })
      const exported = await client.session.export({ sessionID: session.id })
      expect(exported.messages.filter((message) => message.type === "assistant")).toEqual(assistants)
      expect(exported.messages).toContainEqual(
        expect.objectContaining({ type: "compaction", status: "completed", cost: compaction.cost }),
      )
      expect(backend.requests).toHaveLength(steps.length + 2)
      await verifySession(
        client,
        session.id,
        steps.reduce((sum, step) => sum + step.cost, title.cost + compaction.cost),
      )
      return { sessionID: session.id, messages: exported.messages }
    })

    // Closing the first graph disposes its database, execution state, and plugin metadata cache.
    await server(directory, database, async (client) => {
      const sessionID = saved.sessionID
      await verifySession(
        client,
        sessionID,
        steps.reduce((sum, step) => sum + step.cost, title.cost + compaction.cost),
      )
      const exported = await client.session.export({ sessionID })
      expect(exported.messages).toEqual(saved.messages)
      expect(backend.requests).toHaveLength(steps.length + 2)
      const session = await client.session.get({ sessionID })
      const stats = await client.session.stats({ project: session.projectID })
      expect(stats.steps).toBe(steps.length)
      expect(stats.models).toHaveLength(steps.length)
      for (const step of steps) {
        expect(stats.models).toContainEqual(
          expect.objectContaining({
            model: expect.objectContaining({ providerID: "kilo", id: step.route }),
            steps: 1,
            cost: expect.closeTo(step.cost, 10),
          }),
        )
      }
      expect(stats.models.some((model) => model.model.id === auto.id)).toBeFalse()
    })
  })
}, 60_000)

test.each(["anthropic", "openai"] as const)(
  "settles native %s Gateway responses and counts child usage exactly once",
  async (dialect) => {
    const replies = [
      { route: `${dialect}/charge`, cost: 0.1875, usage: { cost: 0.1875, is_byok: false } },
      {
        route: `${dialect}/byok`,
        cost: 0.0625,
        usage: { cost: 0, is_byok: true, cost_details: { upstream_inference_cost: 0.0625 } },
      },
      { route: `${dialect}/child`, cost: 0.03125, usage: { cost: 0.03125, is_byok: false } },
    ]
    using backend = gateway(dialect, replies)
    await isolated(backend.url, async (directory) => {
      await server(directory, ":memory:", async (client) => {
        const parent = await client.session.create({ title: "Native usage", location: { directory }, model: auto })
        for (const text of ["Use the Kilo charge.", "Use a BYOK route."]) {
          await client.session.prompt({ sessionID: parent.id, text })
          await client.session.wait({ sessionID: parent.id })
        }
        await verifySession(client, parent.id, 0.25)
        const child = await client.session.create({ parentID: parent.id, title: "Child usage", model: auto })
        await client.session.prompt({ sessionID: child.id, text: "One child step." })
        await client.session.wait({ sessionID: child.id })
        expect((await client.session.get({ sessionID: child.id })).parentID).toBe(parent.id)
        await verifySession(client, parent.id, 0.25)
        await verifySession(client, child.id, 0.03125)
        const messages = [
          ...(await client.session.context({ sessionID: parent.id })),
          ...(await client.session.context({ sessionID: child.id })),
        ].filter((message) => message.type === "assistant")
        expect(messages).toHaveLength(replies.length)
        messages.forEach((message, index) => {
          expect(message.error).toBeUndefined()
          expect(message.model).toEqual(auto)
          expect(message.cost).toBeCloseTo(replies[index]!.cost, 10)
          expect(message.native?.kilo).toMatchObject({
            routedModelID: replies[index]!.route,
            vercelID: `fixture-${index}`,
            responseID: `native-${index}`,
            generationID: `generation-${index}`,
          })
          expect(message.content).toContainEqual(expect.objectContaining({ type: "text", text: `Answer ${index}` }))
          expect(message.tokens).toEqual({ input: 1000, output: 60, reasoning: 20, cache: { read: 0, write: 0 } })
        })
        expect(backend.requests.map((request) => request.sessionID)).toEqual([parent.id, parent.id, child.id])
        expect(backend.requests.every((request) => request.model === auto.id)).toBeTrue()
        expect(backend.requests.map((request) => request.pathname)).toEqual(
          replies.map(() => `/api/v1/${dialect === "anthropic" ? "messages" : "responses"}`),
        )
        const stats = await client.session.stats({ project: parent.projectID })
        expect(stats).toMatchObject({ sessions: 1, subagents: 1, prompts: 2, steps: 3 })
        expect(stats.cost).toBeCloseTo(0.28125, 10)
        expect(stats.models).toHaveLength(replies.length)
        replies.forEach((reply) => {
          expect(stats.models).toContainEqual(
            expect.objectContaining({
              model: expect.objectContaining({ providerID: "kilo", id: reply.route }),
              steps: 1,
              cost: reply.cost,
            }),
          )
        })
      })
    })
  },
  30_000,
)

test("serves google models over Gemini generateContent with the Kilo bearer and charge", async () => {
  const replies = [
    { route: auto.id, cost: 0.1875, usage: { cost: 0.1875, is_byok: false } },
    { route: auto.id, cost: 0.0625, usage: { cost: 0.0625, is_byok: false } },
  ]
  using backend = gateway("google", replies)
  await isolated(backend.url, async (directory) => {
    await server(directory, ":memory:", async (client) => {
      const session = await client.session.create({ title: "Gemini dialect", location: { directory }, model: auto })
      for (const text of ["First question.", "Second question."]) {
        await client.session.prompt({ sessionID: session.id, text })
        await client.session.wait({ sessionID: session.id })
      }
      await verifySession(client, session.id, 0.25)
      const messages = (await client.session.context({ sessionID: session.id })).filter(
        (message) => message.type === "assistant",
      )
      expect(messages).toHaveLength(replies.length)
      messages.forEach((message, index) => {
        expect(message.error).toBeUndefined()
        expect(message.cost).toBeCloseTo(replies[index]!.cost, 10)
        expect(message.content).toContainEqual(expect.objectContaining({ type: "text", text: `Answer ${index}` }))
        expect(message.tokens).toEqual({ input: 1000, output: 60, reasoning: 20, cache: { read: 0, write: 0 } })
      })
      expect(backend.requests).toHaveLength(replies.length)
      for (const request of backend.requests) {
        expect(request.pathname).toBe(`/api/v1/models/${auto.id}:streamGenerateContent`)
        expect(request.search).toBe("?alt=sse")
        expect(request.authorization?.startsWith("Bearer ")).toBeTrue()
        expect(request.googleKey).toBeNull()
        expect(request.sessionID).toBe(session.id)
        expect(request.userAgent?.startsWith("Kilo-Code/v2/")).toBeTrue()
        expect(request.opencodeHeaders).toEqual([])
        expect(request.body).not.toHaveProperty("model")
        expect(request.body).not.toHaveProperty("cachedContent")
      }
      // Gemini requires the thought signature back on the model's parts in the next request.
      expect(backend.requests[1]!.body.contents).toContainEqual({
        role: "model",
        parts: [{ text: "Answer 0", thoughtSignature: "signature-0" }],
      })
    })
  })
}, 30_000)

test.each([
  [
    "Gateway",
    { error: "Invalid request", error_type: "invalid_request", message: "Gemini rejected the request body" },
    "Gemini rejected the request body",
  ],
  [
    "Google",
    { error: { code: 400, message: "Invalid value at 'generation_config'", status: "INVALID_ARGUMENT" } },
    "Invalid value at 'generation_config'",
  ],
] as const)("shows the message of a %s-shaped Gemini error", async (_shape, body, message) => {
  using backend = gateway("google", [{ route: auto.id, cost: 0, error: { status: 400, body } }])
  await isolated(backend.url, async (directory) => {
    await server(directory, ":memory:", async (client) => {
      const session = await client.session.create({ title: "Gemini error", location: { directory }, model: auto })
      await client.session.prompt({ sessionID: session.id, text: "Say hello." })
      await client.session.wait({ sessionID: session.id })
      const assistant = (await client.session.context({ sessionID: session.id })).find(
        (item) => item.type === "assistant",
      )
      expect(assistant?.error?.message).toContain(message)
      expect(backend.requests).toHaveLength(1)
    })
  })
}, 30_000)

// One server serves several clients. Each root session carries its client product in the session metadata, and a
// child session uses the product of its root, also when its own metadata is different.
test("sets X-KILOCODE-FEATURE from the root session platform, else the process feature", async () => {
  using backend = gateway(
    "openrouter",
    Array.from({ length: 8 }, (_, index) => ({ route: `route/${index}`, cost: 0 })),
  )
  await isolated(backend.url, async (directory) => {
    // The process value, which `isolated` restores afterwards.
    process.env.KILOCODE_FEATURE = "cloud-agent"
    await server(directory, ":memory:", async (client) => {
      const platform = (value: string) => ({ [KiloGatewayRpc.PLATFORM_METADATA_KEY]: value })
      const vscode = await client.session.create({ location: { directory }, model: auto, metadata: platform("vscode") })
      const manager = await client.session.create({
        location: { directory },
        model: auto,
        metadata: platform("agent-manager"),
      })
      const plain = await client.session.create({ location: { directory }, model: auto })
      const child = await client.session.create({ parentID: vscode.id, model: auto, metadata: platform("cli") })
      for (const session of [vscode, manager, plain, child]) {
        await client.session.prompt({ sessionID: session.id, text: "Say hello." })
        await client.session.wait({ sessionID: session.id })
      }
      expect(Object.fromEntries(backend.requests.map((request) => [request.sessionID, request.feature]))).toEqual({
        [vscode.id]: "vscode-extension",
        [manager.id]: "agent-manager",
        [plain.id]: "cloud-agent",
        [child.id]: "vscode-extension",
      })
      // Root sessions also send a title request, which carries the same feature as the step.
      expect(
        backend.requests.every(
          (request) =>
            request.feature === backend.requests.find((item) => item.sessionID === request.sessionID)?.feature,
        ),
      ).toBeTrue()
    })
  })
}, 30_000)

// The Gateway tells the v2 line from v1 by the inference User-Agent, and the v1 attribution set arrives without the
// upstream OpenCode request identity, on every dialect.
test.each(["openrouter", "anthropic", "openai"] as const)(
  "identifies the Kilo line in the %s User-Agent and keeps the v1 request identity",
  async (dialect) => {
    using backend = gateway(dialect)
    await isolated(backend.url, async (directory) => {
      await server(directory, ":memory:", async (client) => {
        const session = await client.session.create({ location: { directory }, model: auto })
        await client.session.prompt({ sessionID: session.id, text: "Say hello." })
        await client.session.wait({ sessionID: session.id })
        expect(backend.requests.length).toBeGreaterThan(0)
        for (const request of backend.requests) {
          expect(request.userAgent?.startsWith("Kilo-Code/v2/")).toBeTrue()
          expect(request.opencodeHeaders).toEqual([])
          expect(request.sessionID).toBe(session.id)
        }
      })
    })
  },
  30_000,
)

const refusal = { code: "PAID_MODEL_AUTH_REQUIRED", message: "Fixture model refused" }
test.each([
  ["Responses terminal frame", { type: "response.failed", response: { error: refusal } }],
  ["bare error frame", refusal],
] as const)("the managed Gateway reports a %s as a refusal without retrying", async (_kind, frame) => {
  using backend = gateway("openrouter", [{ route: auto.id, cost: 0, errorFrame: frame }])
  await isolated(backend.url, async (directory) => {
    await server(directory, ":memory:", async (client) => {
      const session = await client.session.create({ title: "Refusal fixture", location: { directory }, model: auto })
      await client.session.prompt({ sessionID: session.id, text: "Say hello." })
      await client.session.wait({ sessionID: session.id })
      const assistant = (await client.session.context({ sessionID: session.id })).find((message) =>
        message.type === "assistant",
      )
      expect(assistant?.error?.message).toContain("You need to sign in")
      expect(assistant?.error?.response?.body).toContain(refusal.code)
      expect(backend.requests.map((request) => request.sessionID)).toEqual([session.id])
    })
  })
}, 30_000)

// Windows can hold the SQLite store handle for a moment after shutdown: Bun's finalizer runs on a later
// collection, so force one between attempts instead of failing the test's cleanup with EBUSY.
async function removeDirectory(directory: string, retries = 30): Promise<void> {
  try {
    await rm(directory, { recursive: true, force: true })
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? error.code : undefined
    if (retries === 0 || (code !== "EBUSY" && code !== "EPERM")) throw error
    Bun.gc(true)
    await Bun.sleep(50)
    return removeDirectory(directory, retries - 1)
  }
}

async function isolated(url: string, body: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "kilo-gateway-usage-"))
  const variables = {
    HOME: directory,
    LOCALAPPDATA: directory,
    USERPROFILE: directory,
    XDG_DATA_HOME: path.join(directory, "data"),
    KILO_API_URL: url,
    KILO_API_KEY: undefined,
    // The old extension token never authenticates the managed Gateway.
    KILOCODE_TOKEN: "legacy-fixture-token",
    KILO_AUTH_CONTENT: undefined,
    KILO_ORG_ID: undefined,
    KILO_AI_GATEWAY_URL: `${url}/legacy`,
    KILO_CLI_UTS_ENVIRONMENT: "development",
    KILO_PLATFORM: undefined,
    KILOCODE_FEATURE: undefined,
    KILOCODE_VERSION: undefined,
  }
  const previous = Object.fromEntries(Object.keys(variables).map((key) => [key, process.env[key]]))
  apply(variables)
  const transport = fetch
  const sid = randomUUID()
  const refresh =
    "kilo_rt_" + Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") + randomBytes(32).toString("base64url")
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
  const grant = {
    sub: profile.id,
    sid,
    refresh,
    key: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64url"),
  }
  const token = (aud: string, scope: string) => {
    const claims = {
      iss: issuer,
      env: "development",
      client_id: "kilo-cli",
      sub: profile.id,
      sid,
      aud,
      scope,
      exp: Math.floor(Date.now() / 1000) + 600,
    }
    return `eyJ9.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.c2ln`
  }
  const profileScope = "kilo-api:profile.read"
  const gatewayScope = "kilo-gateway:inference"
  const profileBearer = token("kilo-api", profileScope)
  const gatewayBearer = token("kilo-gateway", gatewayScope)
  // Substitute only the pinned development endpoints, with an ephemeral loopback port for Gateway wire assertions.
  async function fetchFixture(input: string | URL | Request, init?: RequestInit) {
    const request = new Request(input, init)
    if (request.url === `${issuer}/token`) {
      const form = new URLSearchParams(await request.text())
      expect(request.headers.has("DPoP")).toBe(true)
      expect(form.get("refresh_token") === refresh).toBe(true)
      const scope = form.get("scope")
      const audiences: Record<string, string> = {
        [profileScope]: "kilo-api",
        [gatewayScope]: "kilo-gateway",
        "kilo-api:permission-policy.read": "kilo-api",
        "kilo-api:auto-routing.read": "kilo-api",
        "kilo-api:auto-routing.write": "kilo-api",
        "auto-routing:custom-router.decide": "auto-routing",
        "auto-routing:custom-router.eval-plan": "auto-routing",
        "auto-routing:custom-router.eval-case": "auto-routing",
        "auto-routing:custom-router.eval-result": "auto-routing",
      }
      const audience = scope ? audiences[scope] : undefined
      if (!scope || !audience) throw new Error("Unexpected fixture scope")
      const access = {
        access_token:
          scope === profileScope ? profileBearer : scope === gatewayScope ? gatewayBearer : token(audience, scope),
        scope,
        expires_in: 600,
        token_type: "Bearer",
      }
      return Response.json({ ...access, issued_tokens: [{ ...access, audience }] })
    }
    if (request.url === `${profileURL}?client_context=v1`) {
      expect(request.headers.get("authorization") === `Bearer ${profileBearer}`).toBe(true)
      return Response.json({
        user: profile,
        organizations: [],
        selectedOrganizationId: null,
        hasPersonalAccount: true,
        clientContext: { status: "available", organizations: [], lockedOrganizationId: null },
      })
    }
    if (request.url === profileURL) {
      expect(request.headers.get("authorization") === `Bearer ${profileBearer}`).toBe(true)
      return Response.json({ user: profile })
    }
    const target = new URL(request.url)
    if (target.origin !== gatewayURL || !target.pathname.startsWith("/api/v1/"))
      throw new Error(`Unexpected outbound fixture destination: ${target.origin}${target.pathname}`)
    expect(request.headers.get("authorization") === `Bearer ${gatewayBearer}`).toBe(true)
    expect(request.headers.has("x-api-key")).toBe(false)
    if (target.pathname !== "/api/v1/models") {
      // The route's chunk timeout, not Bun's shorter default idle timeout, governs a reasoning stream.
      expect(init && "timeout" in init ? init.timeout : undefined).toBe(false)
    }
    return transport(new Request(new URL(target.pathname + target.search, url), request))
  }
  const intercept = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(fetchFixture, { preconnect: transport.preconnect }),
  )
  try {
    const { dir, env } = accountLocation()
    if (!dir.startsWith(directory + path.sep)) throw new Error("Managed account fixture is outside the isolated home")
    await withAccountStore(dir, env, (store) => store.write({ phase: "active", grant }), undefined, "file")
    await body(directory)
  } finally {
    intercept.mockRestore()
    apply(previous)
    await drainAccountMaintenance()
    await removeDirectory(directory)
  }
}

async function verifySession(client: ReturnType<typeof OpenCode.make>, sessionID: string, cost: number) {
  const session = await client.session.get({ sessionID })
  expect(session.model).toEqual(auto)
  expect(session.cost).toBeCloseTo(cost, 10)
}

// Embedded routes opt this in-process harness into local account trust; the network fence is proven in the server package.
function server<A>(
  directory: string,
  database: string,
  body: (client: ReturnType<typeof OpenCode.make>) => Promise<A>,
) {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(
          createEmbeddedRoutes(
            {
              database: { path: database },
              models: { fetch: false },
              fs: { filewatcher: false },
              config: { directory, project: false },
            },
            KiloHost.overrides,
          ).pipe(Layer.provide(HttpServer.layerServices)),
        )
        yield* loadPlugins(context, directory)
        const handler = Context.get(context, HttpRouter.HttpRouter)
          .asHttpEffect()
          .pipe(HttpEffect.toWebHandlerWith(context))
        const client = OpenCode.make({
          baseUrl: "http://kilo.local",
          fetch: Object.assign(
            async (input: string | URL | Request, init?: RequestInit) =>
              handler(input instanceof Request ? input : new Request(input, init)),
            { preconnect: fetch.preconnect },
          ),
        })
        // Wait for the same catalog activation that a real client uses before submitting a prompt.
        const models = yield* Effect.promise(() =>
          client.rpc(KiloGatewayRpc.Definition).models({}, { location: { directory } }),
        )
        expect(models.map((model) => model.id)).toContain(auto.id)
        return yield* Effect.promise(() => body(client))
      }),
    ).pipe(Effect.provideService(References.MinimumLogLevel, "Warn")),
  )
}

function gateway(
  dialect: "openrouter" | "anthropic" | "openai" | "google" = "openrouter",
  responses: {
    route: string
    cost: number
    usage?: object
    tool?: boolean
    text?: string
    errorFrame?: object
    error?: { status: number; body: object }
  }[] = [...steps, title, compaction],
) {
  const requests: {
    model: string
    messages: { role: string; content: unknown }[]
    sessionID: string | null
    feature: string | null
    userAgent: string | null
    opencodeHeaders: string[]
    pathname: string
    search: string
    authorization: string | null
    googleKey: string | null
    body: Record<string, unknown>
  }[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const pathname = new URL(request.url).pathname
      if (pathname === "/api/v1/models")
        return Response.json({
          data: [
            {
              id: auto.id,
              name: "Kilo Auto Frontier",
              context_length: 200000,
              max_completion_tokens: 32000,
              supported_parameters: ["tools", "reasoning"],
              pricing: { prompt: "0.00001", completion: "0.00002" },
              isFree: false,
              opencode: { ai_sdk_provider: dialect },
            },
          ],
        })
      const generateContent = /^\/api\/v1\/models\/(.+):streamGenerateContent$/.exec(pathname)?.[1]
      if (!generateContent && !/^\/api\/v1\/(chat\/completions|messages|responses)$/.test(pathname))
        return new Response(null, { status: 404 })
      const index = requests.length
      const body = (await request.json()) as { model: string; messages: { role: string; content: unknown }[] }
      requests.push({
        ...body,
        model: generateContent ?? body.model,
        body,
        pathname,
        search: new URL(request.url).search,
        authorization: request.headers.get("authorization"),
        googleKey: request.headers.get("x-goog-api-key"),
        sessionID: request.headers.get("x-kilocode-taskid"),
        feature: request.headers.get("x-kilocode-feature"),
        userAgent: request.headers.get("user-agent"),
        opencodeHeaders: [...request.headers.keys()].filter((name) => name.startsWith("x-opencode-")),
      })
      const response = responses[index]
      if (!response) return new Response("Unexpected model request", { status: 500 })
      if (response.error) return Response.json(response.error.body, { status: response.error.status })
      if (response.errorFrame)
        return new Response(`data: ${JSON.stringify(response.errorFrame)}\n\n`, {
          headers: { "content-type": "text/event-stream" },
        })
      const native = {
        id: `native-${index}`,
        model: "transport/alias",
        provider_metadata: {
          gateway: {
            routing: { canonicalSlug: response.route },
            generationId: `generation-${index}`,
          },
        },
      }
      const text = response.text ?? `Answer ${index}`
      const frames =
        dialect === "anthropic"
          ? [
              {
                type: "message_start",
                message: {
                  ...native,
                  type: "message",
                  role: "assistant",
                  content: [],
                  usage: { input_tokens: 1000, output_tokens: 0 },
                },
              },
              { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
              { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
              { type: "content_block_stop", index: 0 },
              {
                type: "message_delta",
                delta: { stop_reason: "end_turn" },
                usage: { output_tokens: 80, output_tokens_details: { thinking_tokens: 20 }, ...response.usage },
              },
              { type: "message_stop" },
            ]
          : dialect === "openai"
            ? [
                { type: "response.created", response: { ...native, status: "in_progress" } },
                {
                  type: "response.output_item.added",
                  output_index: 0,
                  item: { id: `text-${index}`, type: "message", role: "assistant", content: [] },
                },
                {
                  type: "response.output_text.delta",
                  item_id: `text-${index}`,
                  output_index: 0,
                  content_index: 0,
                  delta: text,
                },
                {
                  type: "response.output_item.done",
                  output_index: 0,
                  item: {
                    id: `text-${index}`,
                    type: "message",
                    role: "assistant",
                    content: [{ type: "output_text", text, annotations: [] }],
                  },
                },
                {
                  type: "response.completed",
                  response: {
                    id: native.id,
                    model: native.model,
                    status: "completed",
                    output: [],
                    usage: {
                      input_tokens: 1000,
                      output_tokens: 80,
                      output_tokens_details: { reasoning_tokens: 20 },
                      total_tokens: 1080,
                      ...response.usage,
                    },
                  },
                },
              ]
            : undefined
      if (dialect === "google") {
        const chunk = (value: object) => ({ responseId: `usage-${index}`, modelVersion: auto.id, ...value })
        // Gemini streams bare `data:` events and simply ends, without a [DONE] sentinel.
        const events = [
          chunk({ candidates: [{ content: { role: "model", parts: [{ text, thoughtSignature: `signature-${index}` }] } }] }),
          chunk({
            candidates: [{ content: { role: "model", parts: [{ text: "" }] }, finishReason: "STOP" }],
            usageMetadata: {
              promptTokenCount: 1000,
              candidatesTokenCount: 60,
              thoughtsTokenCount: 20,
              totalTokenCount: 1080,
              ...response.usage,
            },
          }),
        ]
        return new Response(events.map((event) => `data: ${JSON.stringify(event)}\r\n\r\n`).join(""), {
          headers: { "content-type": "text/event-stream" },
        })
      }
      if (frames)
        return new Response(
          frames.map((frame) => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join(""),
          {
            headers: { "content-type": "text/event-stream", "x-vercel-id": `fixture-${index}` },
          },
        )
      const chunks = [
        // Routing arrives before usage, and may differ from the transport's model field.
        {
          model: "transport/alias",
          provider_metadata: { gateway: { routing: { canonicalSlug: response.route } } },
          choices: [],
        },
        ...(response.tool
          ? [
              { choices: [{ delta: { reasoning: "Inspect the fixture." } }] },
              {
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: "fixture-read",
                          type: "function",
                          function: {
                            name: "read",
                            arguments: JSON.stringify({ path: "fixture.txt" }),
                          },
                        },
                      ],
                    },
                  },
                ],
              },
            ]
          : [{ choices: [{ delta: { content: response.text ?? `Answer ${index}` } }] }]),
        { choices: [{ delta: {}, finish_reason: response.tool ? "tool_calls" : "stop" }] },
        // The usage frame deliberately has no model or provider_metadata of its own.
        {
          choices: [],
          usage: {
            prompt_tokens: 1000,
            completion_tokens: 80,
            total_tokens: 1080,
            completion_tokens_details: { reasoning_tokens: 20 },
            ...response.usage,
          },
        },
      ]
      return new Response(`${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream", "x-vercel-id": `fixture-${index}` },
      })
    },
  })
  return { requests, url: server.url.origin, [Symbol.dispose]: () => server.stop(true) }
}

function apply(variables: Record<string, string | undefined>) {
  Object.entries(variables).forEach(([key, value]) => {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  })
}
