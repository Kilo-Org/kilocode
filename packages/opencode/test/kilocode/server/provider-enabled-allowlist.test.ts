import { afterEach, expect } from "bun:test"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Effect, Layer } from "effect"
import fixtures from "../../../../kilo-gateway/test/fixtures/permission-policy-v1.json"
import { Auth } from "../../../src/auth"
import { ModelCache } from "../../../src/provider/model-cache"
import { Server } from "../../../src/server/server"
import { disposeAllInstances, tmpdir } from "../../fixture/fixture"
import { resetDatabase } from "../../fixture/db"
import { testEffectShared } from "../../lib/effect"
import { profilePath, profile } from "../fixture/client-context"

const it = testEffectShared(Layer.merge(AppNodeBuilder.build(ModelCache.node), AppNodeBuilder.build(Auth.node)))
const org = fixtures.disabled.organization_id
const policy = `/api/organizations/${org}/policy/permission`
const catalog = `/api/gateway/v1/organizations/${org}/models`

function request(path: string, dir: string) {
  return Effect.promise(async () => {
    const result = await Server.Default().app.request(path, { headers: { "x-kilo-directory": dir } })
    const text = await result.text()
    return { status: result.status, text, body: JSON.parse(text) as unknown }
  })
}

function ids(body: unknown, key: "all" | "providers") {
  if (typeof body !== "object" || body === null) return []
  const list = (body as Record<string, unknown>)[key]
  if (!Array.isArray(list)) return []
  return list.map((item) => (typeof item === "object" && item !== null ? (item as { id?: string }).id : undefined))
}

const config = (enabled: string[]) => ({
  formatter: false,
  lsp: false,
  enabled_providers: enabled,
  provider: {
    ...(enabled.includes("kilo")
      ? { kilo: { models: { "configured-only": { name: "Configured", limit: { context: 32000, output: 1000 } } } } }
      : {}),
    external: {
      npm: "@ai-sdk/openai-compatible",
      options: { apiKey: "external-test-key" },
      models: { independent: { name: "Independent", limit: { context: 128000, output: 4096 } } },
    },
  },
})

const stagedAuth = Effect.fnUntraced(function* () {
  const paths: string[] = []
  const server = yield* Effect.acquireRelease(
    Effect.sync(() =>
      Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(request) {
          const url = new URL(request.url)
          const path = url.pathname + url.search
          paths.push(path)
          if (request.headers.get("authorization") !== "Bearer staged-token") return new Response(null, { status: 401 })
          if (path === profilePath) return profile("oauth/staged", [{ id: org, managed: true }])
          if (url.pathname === policy) return new Response(null, { status: 503 })
          if (path === catalog)
            return Response.json({ data: [{ id: "member/smoke", name: "Smoke", context_length: 32000 }] })
          return new Response(null, { status: 404 })
        },
      }),
    ),
    (server) => Effect.promise(() => server.stop(true)),
  )
  const env = {
    KILO_AUTH_CONTENT: JSON.stringify({
      kilo: { type: "oauth", access: "staged-token", refresh: "staged-refresh", expires: 0, accountId: org },
    }),
    KILO_API_URL: server.url.origin,
    KILO_AI_GATEWAY_URL: undefined,
    KILO_API_KEY: undefined,
    KILO_ORG_ID: undefined,
  }
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]))
      for (const [key, value] of Object.entries(env)) {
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
  return paths
})

function offline() {
  return Effect.acquireRelease(
    Effect.sync(() => {
      const previous = { flag: Flag.KILO_DISABLE_MODELS_FETCH, fetch: globalThis.fetch }
      Flag.KILO_DISABLE_MODELS_FETCH = true
      globalThis.fetch = Object.assign(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)
          if (url.hostname.endsWith("kilo.ai") || url.hostname.endsWith("apertis.ai"))
            return new Response(null, { status: 401 })
          return previous.fetch(input, init)
        },
        { preconnect: previous.fetch.preconnect },
      )
      return previous
    }),
    (previous) =>
      Effect.sync(() => {
        Flag.KILO_DISABLE_MODELS_FETCH = previous.flag
        globalThis.fetch = previous.fetch
      }),
  )
}

function workspace(enabled: string[]) {
  return Effect.acquireRelease(
    Effect.promise(() => tmpdir({ config: config(enabled) })),
    (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
  )
}

it.live("excludes Kilo while staged Kilo auth exists", () =>
  Effect.gen(function* () {
    const paths = yield* stagedAuth()
    yield* offline()
    const tmp = yield* workspace(["external"])
    const all = yield* request("/provider", tmp.path)
    const connected = yield* request("/config/providers", tmp.path)
    expect(all.status).toBe(200)
    expect(connected.status).toBe(200)
    expect(ids(all.body, "all").sort()).toEqual(["external"])
    expect(ids(connected.body, "providers").sort()).toEqual(["external"])
    expect(all.text).not.toContain("staged-token")
    expect(connected.text).not.toContain("staged-token")
    expect(paths).toEqual([])
  }),
)

it.live("loads enabled Kilo with staged Kilo auth without consulting permission policy", () =>
  Effect.gen(function* () {
    const paths = yield* stagedAuth()
    yield* ModelCache.Service.use((cache) => cache.clear("kilo"))
    yield* offline()
    const tmp = yield* workspace(["external", "kilo"])
    const all = yield* request("/provider", tmp.path)
    const connected = yield* request("/config/providers", tmp.path)
    expect(all.status).toBe(200)
    expect(connected.status).toBe(200)
    expect(ids(all.body, "all").sort()).toEqual(["external", "kilo"])
    expect(ids(connected.body, "providers").sort()).toEqual(["external", "kilo"])
    expect(all.text).not.toContain("staged-token")
    expect(connected.text).not.toContain("staged-token")
    expect(all.text).toContain("member/smoke")
    expect(connected.text).toContain("member/smoke")
    expect(all.text).not.toContain("configured-only")
    expect(connected.text).not.toContain("configured-only")
    expect(paths.filter((path) => !path.endsWith("/defaults"))).toEqual([profilePath, catalog])
  }),
)

afterEach(async () => {
  await disposeAllInstances()
  await resetDatabase()
})
