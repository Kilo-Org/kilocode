// KILO_API_KEY end to end: the real host, account wrapper, Gateway plugin, policy plugin and session runner. Only the
// Gateway is a local HTTP server; the managed controller and its account store are the real ones in the test home.
import { OpenCode } from "@opencode/client"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { createEmbeddedRoutes } from "@opencode/server/routes"
import { organizationPolicySnapshot } from "@kilocode/kilo-plugin/gateway/organization-policy"
import { expect, test } from "bun:test"
import { Context, Effect, Layer, References } from "effect"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import { randomBytes, randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { accountLocation } from "../src/account/location"
import { drainAccountMaintenance, withAccountStore } from "../src/account/store"
import { KiloHost } from "../src/host"
import { loadPlugins } from "./lib/plugins"

const PAT = "kilo_pat_SECRETsecretSECRETsecretKW4w"
const LEGACY = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl"
const ENV = [
  "KILO_API_KEY",
  "KILO_AI_GATEWAY_URL",
  "KILO_API_URL",
  "KILO_ORG_ID",
  "KILO_CLI_UTS_ENVIRONMENT",
  "KILO_CLI_UTS_DEV_GATEWAY",
] as const

type Seen = { path: string; authorization: string | null; apiKey: string | null; organization: string | null }
type Gateway = { seen: Seen[]; models: () => Response; respond: () => Response }

const free = { providerID: "kilo", id: "kilo-auto/free" }
const claude = { providerID: "kilo", id: "anthropic/claude-fixture" }
const catalog = () =>
  Response.json({
    data: [
      { id: free.id, name: "Free", context_length: 200000, isFree: true },
      { id: claude.id, name: "Claude", context_length: 200000, opencode: { ai_sdk_provider: "anthropic" } },
    ],
  })
const answer = () =>
  new Response(
    [
      { choices: [{ index: 0, delta: { role: "assistant", content: "pong" } }] },
      { choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } },
    ]
      .map((frame) => `data: ${JSON.stringify({ id: "fixture", model: free.id, ...frame })}\n\n`)
      .join("") + "data: [DONE]\n\n",
    { headers: { "content-type": "text/event-stream" } },
  )
const anthropicAnswer = () =>
  new Response(
    [
      { type: "message_start", message: { id: "m", type: "message", role: "assistant", model: claude.id, content: [], usage: { input_tokens: 1, output_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "pong" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
      { type: "message_stop" },
    ]
      .map((frame) => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`)
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  )

type Client = ReturnType<typeof OpenCode.make>

/** Runs `body` against a host started with `env`; the Gateway is at `${origin}/api/v1`. */
async function run(
  env: (origin: string) => Partial<Record<(typeof ENV)[number], string>>,
  body: (client: Client, gateway: Gateway, directory: string) => Promise<void>,
  // The catalog answer from the start, before the plugin's startup warm-up reads it.
  models: () => Response = catalog,
) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "kilo-static-key-"))
  const gateway: Gateway = { seen: [], models, respond: answer }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      gateway.seen.push({
        path: url.pathname,
        authorization: request.headers.get("authorization"),
        apiKey: request.headers.get("x-api-key"),
        organization: request.headers.get("x-kilocode-organizationid"),
      })
      return url.pathname === "/api/v1/models" ? gateway.models() : gateway.respond()
    },
  })
  const saved = Object.fromEntries(ENV.map((name) => [name, process.env[name]]))
  for (const name of ENV) delete process.env[name]
  Object.assign(process.env, env(server.url.origin))
  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(
            createEmbeddedRoutes(
              {
                database: { path: path.join(directory, "sessions.sqlite") },
                models: { fetch: false },
                fs: { filewatcher: false },
                config: { directory, project: false },
              },
              KiloHost.overrides,
            ).pipe(Layer.provide(HttpServer.layerServices)),
          )
          yield* loadPlugins(context, directory)
          const handler = Context.get(context, HttpRouter.HttpRouter).asHttpEffect().pipe(HttpEffect.toWebHandlerWith(context))
          const client = OpenCode.make({
            baseUrl: "http://kilo.local",
            fetch: Object.assign(
              async (input: string | URL | Request, init?: RequestInit) =>
                handler(input instanceof Request ? input : new Request(input, init)),
              { preconnect: fetch.preconnect },
            ),
          })
          yield* Effect.promise(() => body(client, gateway, directory))
        }),
      ).pipe(Effect.provideService(References.MinimumLogLevel, "Fatal")),
    )
  } finally {
    for (const name of ENV) {
      if (saved[name] === undefined) delete process.env[name]
      else process.env[name] = saved[name]
    }
    server.stop(true)
    await drainAccountMaintenance()
    await rm(directory, { recursive: true, force: true })
  }
}

const rpc = (client: Client, directory: string) => client.rpc(KiloGatewayRpc.Definition)
const opts = (directory: string) => ({ location: { directory } })

async function listed(client: Client, directory: string) {
  const ids = async () =>
    (await client.model.list(opts(directory))).data.filter((model) => model.providerID === "kilo").map((model) => model.id)
  for (let i = 0; i < 200 && (await ids()).length === 0; i++) await Bun.sleep(25)
  return ids()
}

async function turn(client: Client, directory: string, model: { providerID: string; id: string }) {
  const session = await client.session.create({ title: "Key", location: { directory }, model })
  await client.session.prompt({ sessionID: session.id, text: "say pong" })
  await client.session.wait({ sessionID: session.id })
  return JSON.stringify(await client.session.context({ sessionID: session.id }))
}

async function catalogError(client: Client, directory: string) {
  return rpc(client, directory)
    .models({}, opts(directory))
    .then(
      () => undefined,
      (error: { type?: string; message?: string; data?: KiloGatewayRpc.CatalogFailure }) => error,
    )
}

// The development stack checks the prefix against its own (local) gateway, as production does against Kilo's.
const development = (origin: string) => ({
  KILO_CLI_UTS_ENVIRONMENT: "development",
  KILO_CLI_UTS_DEV_GATEWAY: `${origin}/api/v1`,
})

test("a personal access token is the only credential for the catalog and a turn, on both API dialects", async () => {
  await run(
    (origin) => ({ ...development(origin), KILO_API_KEY: PAT }),
    async (client, gateway, directory) => {
      expect(await listed(client, directory)).toEqual([free.id, claude.id])
      expect(await turn(client, directory, free)).toContain("pong")
      gateway.respond = anthropicAnswer
      expect(await turn(client, directory, claude)).toContain("pong")
      const paths = gateway.seen.map((item) => item.path)
      expect(paths).toContain("/api/v1/models")
      expect(paths).toContain("/api/v1/chat/completions")
      expect(paths).toContain("/api/v1/messages")
      // Every request carried the key and nothing else: no organization, and no `x-api-key` (the v2 transport does not
      // forward one; static-key-account.test.ts proves the wrapper removes it if a caller sets it).
      for (const item of gateway.seen) expect(item).toEqual({ path: item.path, authorization: `Bearer ${PAT}`, apiKey: null, organization: null })
      expect(existsSync(accountLocation().dir)).toBe(false)
    },
  )
}, 60_000)

test("KILO_ORG_ID, trimmed, is the only organization header on a key run", async () => {
  await run(
    (origin) => ({ ...development(origin), KILO_API_KEY: PAT, KILO_ORG_ID: "  org-from-env  " }),
    async (client, gateway, directory) => {
      await listed(client, directory)
      expect(await turn(client, directory, free)).toContain("pong")
      expect(gateway.seen.length).toBeGreaterThanOrEqual(2)
      expect(new Set(gateway.seen.map((item) => item.organization))).toEqual(new Set(["org-from-env"]))
    },
  )
}, 60_000)

test("with the Gateway URL pointing at another host, any value is sent unchanged as the bearer", async () => {
  await run(
    (origin) => ({ KILO_CLI_UTS_ENVIRONMENT: "production", KILO_AI_GATEWAY_URL: `${origin}/api/v1`, KILO_API_KEY: "placeholder-123" }),
    async (client, gateway, directory) => {
      expect(await listed(client, directory)).toEqual([free.id, claude.id])
      expect(await turn(client, directory, free)).toContain("pong")
      expect(gateway.seen.length).toBeGreaterThanOrEqual(2)
      expect(new Set(gateway.seen.map((item) => item.authorization))).toEqual(new Set(["Bearer placeholder-123"]))
    },
  )
}, 60_000)

for (const [kind, value, message] of [
  ["legacy", LEGACY, "KILO_API_KEY holds a legacy Kilo API key"],
  ["invalid", "sk-not-a-kilo-key-1234", "KILO_API_KEY is not a Kilo personal access token"],
] as const)
  test(`a ${kind} key is refused before any request, naming the key`, async () => {
    await run(
      (origin) => ({ ...development(origin), KILO_API_KEY: value }),
      async (client, gateway, directory) => {
        const error = await catalogError(client, directory)
        expect(error).toMatchObject({ type: "failed", data: { kind: "unauthenticated", credential: "key" } })
        expect(error?.message).toStartWith(message)
        expect(await rpc(client, directory)["catalog.status"]({}, opts(directory))).toEqual({
          failure: { kind: "unauthenticated", credential: "key" },
        })
        expect(gateway.seen).toEqual([])
      },
    )
  }, 60_000)

for (const [kind, value, message, models] of [
  ["legacy", LEGACY, "KILO_API_KEY holds a legacy Kilo API key", catalog],
  [
    "rejected",
    PAT,
    "Kilo API key from KILO_API_KEY (kilo_pat_…KW4w) was rejected",
    () => Response.json({ error: { code: "INVALID_TOKEN", message: "Token revoked" } }, { status: 401 }),
  ],
] as const)
  test(`a turn on a ${kind} key names the key instead of the generic catalog failure`, async () => {
    await run(
      (origin) => ({ ...development(origin), KILO_API_KEY: value }),
      async (client, _gateway, directory) => {
        const context = await turn(client, directory, free)
        expect(context).toContain(message)
        expect(context).not.toContain("Sign in to load")
        expect(context).not.toContain("Check your connection and credentials")
      },
      models,
    )
  }, 60_000)

test("a key the Gateway rejects fails the catalog with its reason and never falls back", async () => {
  await run(
    (origin) => ({ ...development(origin), KILO_API_KEY: PAT }),
    async (client, gateway, directory) => {
      const error = await catalogError(client, directory)
      expect(error).toMatchObject({ type: "failed", data: { kind: "unauthorized", status: 401, credential: "key" } })
      expect(error?.message).toBe(
        "Kilo API key from KILO_API_KEY (kilo_pat_…KW4w) was rejected: Token kilo_pat_…KW4w revoked. Create a new token at https://app.kilo.ai/profile and set KILO_API_KEY, or unset KILO_API_KEY to use your signed-in Kilo account (kilo account login).",
      )
      expect(gateway.seen.length).toBeGreaterThan(0)
      expect(new Set(gateway.seen.map((item) => item.authorization))).toEqual(new Set([`Bearer ${PAT}`]))
    },
    () => Response.json({ error: { code: "INVALID_TOKEN", message: `Token ${PAT} revoked` } }, { status: 401 }),
  )
}, 60_000)

test("a turn the Gateway rejects ends with one message about the key, not a sign-in prompt", async () => {
  await run(
    (origin) => ({ ...development(origin), KILO_API_KEY: PAT }),
    async (client, gateway, directory) => {
      await listed(client, directory)
      gateway.respond = () => Response.json({ error: { code: "INVALID_TOKEN", message: "Token revoked" } }, { status: 401 })
      const context = await turn(client, directory, free)
      expect(context).toContain("Kilo API key from KILO_API_KEY (kilo_pat_…KW4w) was rejected: Token revoked.")
      expect(context).not.toContain("signed out of Kilo")
      expect(gateway.seen.filter((item) => item.path === "/api/v1/chat/completions")).toHaveLength(1)
    },
  )
}, 60_000)

test("a rejected turn whose error body stalls can still be cancelled", async () => {
  await run(
    (origin) => ({ ...development(origin), KILO_API_KEY: PAT }),
    async (client, gateway, directory) => {
      await listed(client, directory)
      const started = Promise.withResolvers<void>()
      gateway.respond = () => {
        started.resolve()
        return new Response(new ReadableStream({ start: () => {} }), { status: 401 })
      }
      const session = await client.session.create({ title: "Stall", location: { directory }, model: free })
      await client.session.prompt({ sessionID: session.id, text: "say pong" })
      await started.promise
      const cancelled = Date.now()
      await client.session.interrupt({ sessionID: session.id })
      await client.session.wait({ sessionID: session.id })
      expect(Date.now() - cancelled).toBeLessThan(5_000)
    },
  )
}, 60_000)

test("another Gateway action on a key run says to check the key instead of signing in", async () => {
  await run(
    (origin) => ({ ...development(origin), KILO_API_KEY: PAT }),
    async (client, gateway, directory) => {
      await listed(client, directory)
      gateway.respond = () =>
        Response.json({ error: { code: "PAID_MODEL_AUTH_REQUIRED", message: "Sign in" } }, { status: 402 })
      const context = await turn(client, directory, free)
      expect(context).toContain(
        "You need to sign in to use this model. Check KILO_API_KEY, or unset it to use your signed-in Kilo account (kilo account login).",
      )
    },
  )
}, 60_000)

test("a managed login with an organization on the machine neither blocks nor applies to a key run", async () => {
  const { dir, env } = accountLocation(process.platform, { ...process.env, KILO_CLI_UTS_ENVIRONMENT: "development" })
  const grant = () => {
    const sid = randomUUID()
    const refresh =
      "kilo_rt_" + Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") + randomBytes(32).toString("base64url")
    return { sub: "fixture-subject", sid, key: "fixture-device-key", refresh }
  }
  const primary = grant()
  const org = randomUUID()
  await withAccountStore(
    dir,
    env,
    (store) => store.write({ phase: "active", grant: primary, policy: { ...grant(), key: primary.key, org } }),
    undefined,
    "file",
  )
  try {
    await run(
      (origin) => ({ ...development(origin), KILO_API_KEY: PAT }),
      async (client, gateway, directory) => {
        expect(await listed(client, directory)).toEqual([free.id, claude.id])
        expect(organizationPolicySnapshot(directory)).toEqual({ state: "personal" })
        expect(await turn(client, directory, free)).toContain("pong")
        expect(gateway.seen.length).toBeGreaterThan(0)
        for (const item of gateway.seen) expect(item.organization).toBeNull()
      },
    )
  } finally {
    await drainAccountMaintenance()
    await rm(dir, { recursive: true, force: true })
  }
}, 60_000)

test("the full key is never written to disk under the test home", async () => {
  await run(
    (origin) => ({ ...development(origin), KILO_API_KEY: PAT }),
    async (client, _gateway, directory) => {
      await listed(client, directory)
      expect(await turn(client, directory, free)).toContain("pong")
      const files = [
        ...(await readdir(process.env.OPENCODE_TEST_HOME!, { recursive: true, withFileTypes: true })),
        ...(await readdir(directory, { recursive: true, withFileTypes: true })),
      ].filter((entry) => entry.isFile())
      expect(files.length).toBeGreaterThan(0)
      for (const file of files) {
        const content = await readFile(path.join(file.parentPath, file.name)).catch(() => Buffer.alloc(0))
        expect({ file: file.name, leaked: content.includes(PAT) }).toEqual({ file: file.name, leaked: false })
      }
    },
  )
}, 60_000)
