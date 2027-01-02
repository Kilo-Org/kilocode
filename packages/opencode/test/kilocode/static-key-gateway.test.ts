import { afterEach, expect, setSystemTime, spyOn } from "bun:test"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { Database } from "@opencode-ai/core/database/database"
import { Flag } from "@opencode-ai/core/flag/flag"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { Effect, Layer } from "effect"
import { z } from "zod"
import { Auth } from "../../src/auth"
import { Config } from "../../src/config/config"
import { serveAccount } from "../../src/kilocode/account/serve"
import {
  invalidateCatalog,
  languageModel,
  readCatalog,
  readManagedCatalog,
} from "../../src/kilocode/provider/uts-gateway"
import * as Log from "@opencode-ai/core/util/log"
import { Provider } from "../../src/provider/provider"
import { Server } from "../../src/server/server"
import { Storage } from "../../src/storage/storage"
import { disposeAllInstances, TestInstance } from "../fixture/fixture"
import { resetDatabase } from "../fixture/db"
import { testEffectShared } from "../lib/effect"

const it = testEffectShared(
  Layer.mergeAll(
    AppNodeBuilder.build(Provider.node),
    AppNodeBuilder.build(Database.node),
    AppNodeBuilder.build(Storage.node),
    AppNodeBuilder.build(Auth.node),
    AppNodeBuilder.build(Config.node),
  ),
)

const PAT = "kilo_pat_SECRETsecretSECRETsecretKW4w"
const MASKED = "kilo_pat_…KW4w"
const ProviderPayload = z.object({
  all: z.array(z.object({ id: z.string(), models: z.record(z.string(), z.unknown()) })),
  connected: z.array(z.string()),
  failed: z.array(z.string()),
  failures: z
    .array(
      z.object({
        providerID: z.string(),
        kind: z.string(),
        status: z.number().optional(),
        credential: z.string().optional(),
      }),
    )
    .optional(),
})
const SessionPayload = z.object({ id: z.string() })

type Hit = { path: string; auth: string | null; org: string | null; key?: string | null }

const MODELS = {
  data: [
    {
      id: "kilo-auto/free",
      name: "Auto Free",
      context_length: 128_000,
      max_completion_tokens: 4096,
      supported_parameters: ["tools"],
      pricing: { prompt: "0", completion: "0" },
      isFree: true,
    },
  ],
}

const STREAM = [
  'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"kilo-auto/free","choices":[{"index":0,"delta":{"role":"assistant","content":"pong from key"},"finish_reason":null}]}\n\n',
  'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"kilo-auto/free","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":3,"total_tokens":6}}\n\n',
  "data: [DONE]\n\n",
].join("")

/** A local stand-in for the Kilo gateway: records every request and answers by path. */
function gateway(hits: Hit[], answer: (path: string) => Response | undefined = () => undefined) {
  return Effect.acquireRelease(
    Effect.sync(() =>
      Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(req) {
          const path = new URL(req.url).pathname
          hits.push({
            path,
            auth: req.headers.get("authorization"),
            org: req.headers.get("x-kilocode-organizationid"),
            key: req.headers.get("x-api-key"),
          })
          const custom = answer(path)
          if (custom) return custom
          if (path.endsWith("/models")) return Response.json(MODELS)
          if (path.endsWith("/chat/completions"))
            return new Response(STREAM, { headers: { "content-type": "text/event-stream" } })
          return new Response(null, { status: 404 })
        },
      }),
    ),
    (server) => Effect.promise(() => server.stop(true)),
  )
}

const KEYS = [
  "KILO_API_KEY",
  "KILO_AI_GATEWAY_URL",
  "KILO_API_URL",
  "KILO_CLI_UTS_ENVIRONMENT",
  "KILO_CLI_UTS_DEV_GATEWAY",
  "KILO_ORG_ID",
] as const

function env(values: Partial<Record<(typeof KEYS)[number], string>>) {
  return Effect.acquireRelease(
    Effect.sync(() => {
      const prior = {
        flag: Flag.KILO_DISABLE_MODELS_FETCH,
        env: Object.fromEntries(KEYS.map((k) => [k, process.env[k]])),
      }
      for (const key of KEYS) {
        const value = values[key]
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      Flag.KILO_DISABLE_MODELS_FETCH = true
      invalidateCatalog()
      return prior
    }),
    (prior) =>
      Effect.sync(() => {
        invalidateCatalog()
        for (const key of KEYS) {
          const value = prior.env[key]
          if (value === undefined) delete process.env[key]
          else process.env[key] = value
        }
        Flag.KILO_DISABLE_MODELS_FETCH = prior.flag
      }),
  )
}

/** The official-URL path, pointed at the loopback development gateway the CLI already supports. */
function official(url: string, key: string, extra: Partial<Record<(typeof KEYS)[number], string>> = {}) {
  return env({
    KILO_CLI_UTS_ENVIRONMENT: "development",
    KILO_CLI_UTS_DEV_GATEWAY: new URL("/api/v1", url).href,
    KILO_API_KEY: key,
    ...extra,
  })
}

function request(path: string, dir: string, init?: RequestInit) {
  return Effect.promise(async () => {
    const headers = new Headers(init?.headers)
    headers.set("x-kilo-directory", dir)
    const res = await Server.Default().app.request(path, { ...init, headers })
    const text = await res.text()
    return { status: res.status, text, body: JSON.parse(text) as unknown }
  })
}

function prompt(dir: string, text: string) {
  return Effect.gen(function* () {
    const created = yield* request("/session", dir, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    })
    const sid = SessionPayload.parse(created.body).id
    return yield* request(`/session/${sid}/message`, dir, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: { providerID: "kilo", modelID: "kilo-auto/free" },
        parts: [{ type: "text", text }],
      }),
    })
  })
}

afterEach(async () => {
  invalidateCatalog()
  await disposeAllInstances()
  await resetDatabase()
})

const cfg = { config: { formatter: false, lsp: false } }

it.instance(
  "a personal access token serves the catalog and a turn with the key as bearer, without the managed login",
  () =>
    Effect.gen(function* () {
      const dir = (yield* TestInstance).directory
      const hits: Hit[] = []
      const server = yield* gateway(hits)
      yield* official(server.url.href, PAT)
      // The managed account state is not consulted for the kilo provider while a key is set (call-through spy).
      const read = yield* Effect.acquireRelease(
        Effect.sync(() => spyOn(serveAccount, "read")),
        (spy) => Effect.sync(() => spy.mockRestore()),
      )

      const res = yield* request("/provider", dir)
      const payload = ProviderPayload.parse(res.body)
      expect(payload.connected).toContain("kilo")
      expect(Object.keys(payload.all.find((item) => item.id === "kilo")?.models ?? {})).toEqual(["kilo-auto/free"])

      const reply = yield* prompt(dir, "say pong")
      expect(reply.status).toBe(200)
      expect(reply.text).toContain("pong from key")
      expect(hits.map((hit) => hit.path)).toEqual(["/api/v1/models", "/api/v1/chat/completions"])
      for (const hit of hits) expect(hit.auth).toBe(`Bearer ${PAT}`)
      expect(read).not.toHaveBeenCalled()
    }),
  cfg,
)

it.instance(
  "KILO_ORG_ID is passed through with a key",
  () =>
    Effect.gen(function* () {
      const dir = (yield* TestInstance).directory
      const hits: Hit[] = []
      const server = yield* gateway(hits)
      const org = crypto.randomUUID()
      yield* official(server.url.href, "kilo_bot_SECRETsecretSECRETsecretZZ9z", { KILO_ORG_ID: org })
      const reply = yield* prompt(dir, "say pong")
      expect(reply.text).toContain("pong from key")
      expect(hits.map((hit) => hit.org)).toEqual([org, org])
    }),
  cfg,
)

it.instance(
  "a legacy key is refused before any request, with the legacy message",
  () =>
    Effect.gen(function* () {
      const hits: Hit[] = []
      const server = yield* gateway(hits)
      yield* official(server.url.href, "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl")
      const err = yield* Provider.use.getModel(ProviderV2.ID.kilo, ModelV2.ID.make("kilo-auto/free")).pipe(Effect.flip)
      expect(err.message).toContain("KILO_API_KEY holds a legacy Kilo API key")
      expect(err.message).toContain("https://app.kilo.ai/profile")
      expect(hits).toEqual([])
    }),
  cfg,
)

it.instance(
  "a value that is not a Kilo key is refused on official URLs before any request",
  () =>
    Effect.gen(function* () {
      const hits: Hit[] = []
      const server = yield* gateway(hits)
      yield* official(server.url.href, "sk-not-a-kilo-key-1234")
      const err = yield* Provider.use.getModel(ProviderV2.ID.kilo, ModelV2.ID.make("kilo-auto/free")).pipe(Effect.flip)
      expect(err.message).toContain("KILO_API_KEY is not a Kilo personal access token")
      expect(hits).toEqual([])
    }),
  cfg,
)

for (const status of [401, 403]) {
  it.instance(
    `a ${status} on the catalog reports the rejection with the server's reason and never falls back`,
    () =>
      Effect.gen(function* () {
        const hits: Hit[] = []
        const server = yield* gateway(hits, () => Response.json({ error: "invalid_token", success: false }, { status }))
        yield* official(server.url.href, PAT)
        const err = yield* Provider.use
          .getModel(ProviderV2.ID.kilo, ModelV2.ID.make("kilo-auto/free"))
          .pipe(Effect.flip)
        expect(err.message).toContain(`Kilo API key from KILO_API_KEY (${MASKED}) was rejected: invalid_token.`)
        expect(err.message).not.toContain(PAT)
        expect(hits.every((hit) => hit.auth === `Bearer ${PAT}`)).toBe(true)
      }),
    cfg,
  )
}

it.instance(
  "a rejection on inference surfaces as the session error with the masked key",
  () =>
    Effect.gen(function* () {
      const dir = (yield* TestInstance).directory
      const hits: Hit[] = []
      const server = yield* gateway(hits, (path) =>
        path.endsWith("/chat/completions")
          ? Response.json({ error: { code: "INVALID_TOKEN", message: "Token has been revoked" } }, { status: 401 })
          : undefined,
      )
      yield* official(server.url.href, PAT)
      const reply = yield* prompt(dir, "say pong")
      expect(reply.text).toContain(`Kilo API key from KILO_API_KEY (${MASKED}) was rejected: Token has been revoked.`)
      expect(reply.text).not.toContain(PAT)
    }),
  cfg,
)

it.instance(
  "an overridden gateway URL receives any key unchanged",
  () =>
    Effect.gen(function* () {
      const dir = (yield* TestInstance).directory
      const hits: Hit[] = []
      const server = yield* gateway(hits)
      yield* env({ KILO_AI_GATEWAY_URL: new URL("/api/v1", server.url).href, KILO_API_KEY: "placeholder-123" })
      const reply = yield* prompt(dir, "say pong")
      expect(reply.text).toContain("pong from key")
      expect(hits.map((hit) => hit.path)).toEqual(["/api/v1/models", "/api/v1/chat/completions"])
      for (const hit of hits) expect(hit.auth).toBe("Bearer placeholder-123")
    }),
  cfg,
)

it.instance(
  "a changed key refetches the catalog under the new key",
  () =>
    Effect.gen(function* () {
      const dir = (yield* TestInstance).directory
      const hits: Hit[] = []
      const server = yield* gateway(hits)
      yield* official(server.url.href, PAT)
      yield* request("/provider", dir)
      process.env.KILO_API_KEY = "kilo_pat_OTHERotherOTHERotherAAAA"
      yield* request("/provider", dir)
      expect(hits.map((hit) => hit.auth)).toEqual([`Bearer ${PAT}`, "Bearer kilo_pat_OTHERotherOTHERotherAAAA"])
    }),
  cfg,
)

it.instance(
  "the full key never appears in logs across the catalog and inference paths",
  () =>
    Effect.gen(function* () {
      const dir = (yield* TestInstance).directory
      const lines: string[] = []
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
            lines.push(String(chunk))
            return true
          }),
        ),
        (spy) => Effect.sync(() => spy.mockRestore()),
      )
      yield* Effect.acquireRelease(
        Effect.promise(() => Log.init({ print: true, level: "DEBUG" })),
        // Back to the preload's state: INFO, printing to stderr, no file stream left open.
        () => Effect.promise(() => Log.init({ print: true, level: "INFO" })),
      )
      const hits: Hit[] = []
      const server = yield* gateway(hits, (path) =>
        path.endsWith("/chat/completions")
          ? Response.json({ error: "invalid_token", success: false }, { status: 401 })
          : undefined,
      )
      yield* official(server.url.href, PAT)
      const reply = yield* prompt(dir, "say pong")
      expect(lines.length).toBeGreaterThan(0)
      expect(lines.join("")).not.toContain(PAT)
      expect(reply.text).not.toContain(PAT)
    }),
  cfg,
)

it.instance(
  "a non-Kilo provider falls back to kilo-auto/small only while a key is set",
  () =>
    Effect.gen(function* () {
      const hits: Hit[] = []
      const small = {
        id: "kilo-auto/small",
        name: "Auto Small",
        context_length: 128_000,
        max_completion_tokens: 4096,
        supported_parameters: ["tools"],
      }
      const server = yield* gateway(hits, (path) =>
        path.endsWith("/models") ? Response.json({ data: [...MODELS.data, small] }) : undefined,
      )
      yield* official(server.url.href, PAT)
      const keyed = yield* Provider.use.getSmallModel(ProviderV2.ID.make("local-byok"))
      expect(keyed ? `${keyed.providerID}/${keyed.id}` : undefined).toBe("kilo/kilo-auto/small")

      delete process.env.KILO_API_KEY
      invalidateCatalog()
      hits.length = 0
      expect(yield* Provider.use.getSmallModel(ProviderV2.ID.make("local-byok"))).toBeUndefined()
      expect(hits).toEqual([])
    }),
  {
    config: {
      formatter: false,
      lsp: false,
      provider: {
        "local-byok": {
          npm: "@ai-sdk/openai-compatible",
          options: { apiKey: "local-key" },
          models: { custom: { name: "Custom", limit: { context: 32_000, output: 4096 } } },
        },
      },
    },
  },
)

it.instance(
  "an Anthropic-dialect model carries only the key: no anonymous x-api-key",
  () =>
    Effect.gen(function* () {
      const hits: Hit[] = []
      const server = yield* gateway(hits, (path) =>
        path.endsWith("/models")
          ? Response.json({
              data: [{ ...MODELS.data[0], id: "anthropic/claude", opencode: { ai_sdk_provider: "anthropic" } }],
            })
          : path.includes("messages")
            ? Response.json({
                id: "m1",
                type: "message",
                role: "assistant",
                model: "anthropic/claude",
                content: [{ type: "text", text: "hi" }],
                stop_reason: "end_turn",
                usage: { input_tokens: 1, output_tokens: 1 },
              })
            : undefined,
      )
      yield* official(server.url.href, PAT)
      const model = yield* Provider.use.getModel(ProviderV2.ID.kilo, ModelV2.ID.make("anthropic/claude"))
      const lang = yield* Provider.use.getLanguage(model)
      yield* Effect.promise(() =>
        lang.doGenerate({ prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }] }),
      )
      const call = hits.find((hit) => hit.path.includes("messages"))
      expect(call).toMatchObject({ auth: `Bearer ${PAT}`, key: null, org: null })
    }),
  cfg,
)

it.instance(
  "changing KILO_ORG_ID after a model was selected refuses the request before it is sent",
  () =>
    Effect.gen(function* () {
      const hits: Hit[] = []
      const server = yield* gateway(hits)
      yield* official(server.url.href, PAT)
      const model = yield* Provider.use.getModel(ProviderV2.ID.kilo, ModelV2.ID.make("kilo-auto/free"))
      const lang = yield* Provider.use.getLanguage(model)
      process.env.KILO_ORG_ID = crypto.randomUUID()
      const err = yield* Effect.promise(() =>
        Promise.resolve(lang.doGenerate({ prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }] })).catch(
          (cause: unknown) => cause,
        ),
      )
      expect(err instanceof Error ? err.message : "").toContain(
        "KILO_API_KEY or KILO_ORG_ID changed since this model was selected",
      )
      expect(hits.filter((hit) => hit.path.endsWith("/chat/completions"))).toEqual([])
    }),
  cfg,
)

it.instance(
  "a rejection whose body stalls is bounded by the request timeout",
  () =>
    Effect.gen(function* () {
      const hits: Hit[] = []
      const server = yield* gateway(hits, (path) =>
        path.endsWith("/chat/completions")
          ? new Response(new ReadableStream({ start() {} }), { status: 401 })
          : undefined,
      )
      yield* official(server.url.href, PAT)
      const model = yield* Provider.use.getModel(ProviderV2.ID.kilo, ModelV2.ID.make("kilo-auto/free"))
      const lang = languageModel(model, false, { timeout: 500 })
      const started = Date.now()
      const err = yield* Effect.promise(() =>
        Promise.resolve(lang.doGenerate({ prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }] })).catch(
          (cause: unknown) => cause,
        ),
      )
      expect(err).toBeInstanceOf(Error)
      expect(Date.now() - started).toBeLessThan(5_000)
    }),
  cfg,
)

for (const [name, value, answer, expected] of [
  [
    "a refused key",
    "sk-not-a-kilo-key-1234",
    undefined,
    { providerID: "kilo", kind: "unauthenticated", credential: "key" },
  ],
  [
    "a rejected key",
    PAT,
    () => Response.json({ error: "invalid_token" }, { status: 401 }),
    { providerID: "kilo", kind: "unauthorized", status: 401, credential: "key" },
  ],
] as const) {
  it.instance(
    `the provider list marks ${name} as a KILO_API_KEY failure`,
    () =>
      Effect.gen(function* () {
        const dir = (yield* TestInstance).directory
        const hits: Hit[] = []
        const server = yield* gateway(hits, answer)
        yield* official(server.url.href, value)
        const payload = ProviderPayload.parse((yield* request("/provider", dir)).body)
        expect(payload.failed).toContain("kilo")
        expect(payload.failures).toContainEqual(expected)
      }),
    cfg,
  )
}

it.instance(
  "a signed-out failure without a key carries no credential marker",
  () =>
    Effect.gen(function* () {
      const dir = (yield* TestInstance).directory
      const hits: Hit[] = []
      const server = yield* gateway(hits, () => Response.json({ error: "invalid_token" }, { status: 401 }))
      yield* env({
        KILO_CLI_UTS_ENVIRONMENT: "development",
        KILO_CLI_UTS_DEV_GATEWAY: new URL("/api/v1", server.url).href,
      })
      const payload = ProviderPayload.parse((yield* request("/provider", dir)).body)
      expect(payload.failed).toContain("kilo")
      expect(payload.failures?.find((item) => item.providerID === "kilo")).toEqual({
        providerID: "kilo",
        kind: "unauthorized",
        status: 401,
      })
    }),
  cfg,
)

it.instance(
  "a 403 org mismatch with KILO_ORG_ID set points at the organization, not a new token",
  () =>
    Effect.gen(function* () {
      const hits: Hit[] = []
      const server = yield* gateway(hits, () =>
        Response.json({ success: false, error: "org_mismatch" }, { status: 403 }),
      )
      yield* official(server.url.href, PAT, { KILO_ORG_ID: crypto.randomUUID() })
      const err = yield* Provider.use.getModel(ProviderV2.ID.kilo, ModelV2.ID.make("kilo-auto/free")).pipe(Effect.flip)
      expect(err.message).toContain("was rejected: org_mismatch.")
      expect(err.message).toContain("KILO_ORG_ID")
      expect(err.message).not.toContain("Create a new token")
    }),
  cfg,
)

it.instance(
  "a transient catalog failure keeps the last valid key catalog; a rejection does not",
  () =>
    Effect.gen(function* () {
      const hits: Hit[] = []
      const mode = { status: 200 }
      const server = yield* gateway(hits, (path) =>
        path.endsWith("/models") && mode.status !== 200
          ? Response.json({ error: "x" }, { status: mode.status })
          : undefined,
      )
      yield* official(server.url.href, PAT)
      const first = yield* Effect.promise(() => readCatalog())
      expect(first?.status).toBe("managed")

      // Past the 60 s catalog TTL: the next read refreshes from the gateway.
      const start = Date.now()
      yield* Effect.acquireRelease(
        Effect.sync(() => setSystemTime(new Date(start + 61_000))),
        () => Effect.sync(() => setSystemTime()),
      )
      mode.status = 503
      const kept = yield* Effect.promise(() => readCatalog())
      expect(kept?.status).toBe("managed")
      expect(kept?.status === "managed" ? Object.keys(kept.models) : []).toEqual(["kilo-auto/free"])

      setSystemTime(new Date(start + 400_000))
      mode.status = 401
      const refused = yield* Effect.promise(() => readCatalog())
      expect(refused?.status).toBe("unavailable")
    }),
  cfg,
)

it.instance(
  "a 401 whose body cannot be read is still a refusal, never the last valid catalog",
  () =>
    Effect.gen(function* () {
      const hits: Hit[] = []
      const mode = { broken: false }
      const server = yield* gateway(hits, (path) =>
        path.endsWith("/models") && mode.broken
          ? // The 401 headers arrive, then the connection resets mid-body.
            new Response(
              new ReadableStream({
                async pull(controller) {
                  controller.enqueue(new TextEncoder().encode("{"))
                  await Bun.sleep(20)
                  controller.error(new Error("connection reset"))
                },
              }),
              { status: 401 },
            )
          : undefined,
      )
      yield* official(server.url.href, PAT)
      expect((yield* Effect.promise(() => readCatalog()))?.status).toBe("managed")
      const start = Date.now()
      yield* Effect.acquireRelease(
        Effect.sync(() => setSystemTime(new Date(start + 61_000))),
        () => Effect.sync(() => setSystemTime()),
      )
      mode.broken = true
      const refused = yield* Effect.promise(() => readCatalog())
      expect(refused?.status).toBe("unavailable")
      expect(refused?.status === "unavailable" ? refused.message : "").toContain("was rejected")
    }),
  cfg,
)

it.instance(
  "reading the signed-in catalog for Cloud Agents leaves the key run's catalog intact",
  () =>
    Effect.gen(function* () {
      const hits: Hit[] = []
      const server = yield* gateway(hits)
      yield* official(server.url.href, PAT)
      expect((yield* Effect.promise(() => readCatalog()))?.status).toBe("managed")
      hits.length = 0
      const managed = yield* Effect.promise(() => readManagedCatalog())
      // Signed out: the account's own answer, built without the key.
      expect(managed?.status === "managed" && managed.stamp.startsWith("static:")).toBe(false)
      expect(hits.some((hit) => hit.auth === `Bearer ${PAT}`)).toBe(false)
      // The key catalog is still cached: no new request with the key.
      expect((yield* Effect.promise(() => readCatalog()))?.status).toBe("managed")
      expect(hits.filter((hit) => hit.auth === `Bearer ${PAT}`)).toEqual([])
    }),
  cfg,
)
