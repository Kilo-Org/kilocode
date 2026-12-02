import { afterEach, expect, spyOn } from "bun:test"
import { Effect, Layer } from "effect"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { Flag } from "@opencode-ai/core/flag/flag"
import fixtures from "../../../../kilo-gateway/test/fixtures/permission-policy-v1.json"
import { Auth } from "../../../src/auth"
import { ModelCache } from "../../../src/provider/model-cache"
import { Server } from "../../../src/server/server"
import * as Log from "@opencode-ai/core/util/log"
import { disposeAllInstances, tmpdir } from "../../fixture/fixture"
import { resetDatabase } from "../../fixture/db"
import { testEffectShared } from "../../lib/effect"
import { profilePath, profile } from "../fixture/client-context"

const it = testEffectShared(Layer.merge(AppNodeBuilder.build(ModelCache.node), AppNodeBuilder.build(Auth.node)))

void Log.init({ print: false })

const org = fixtures.disabled.organization_id
const defaults = `/api/organizations/${org}/defaults`
const catalog = `/api/gateway/v1/organizations/${org}/models`
const response = {
  data: [
    {
      id: "test/training",
      name: "Training",
      context_length: 128000,
      max_completion_tokens: 4096,
      architecture: { input_modalities: ["text"], output_modalities: ["text"] },
      supported_parameters: ["tools", "temperature"],
      mayTrainOnYourPrompts: true,
    },
    {
      id: "test/private",
      name: "Private",
      context_length: 128000,
      max_completion_tokens: 4096,
      architecture: { input_modalities: ["text"], output_modalities: ["text"] },
      supported_parameters: ["tools", "temperature"],
      mayTrainOnYourPrompts: false,
    },
  ],
}

for (const scenario of [
  "valid",
  "missing",
  "empty-default",
  "disallowed",
  "default-error",
  "default-redirect",
  "empty",
  "error",
  "unauthorized",
  "bound-url-valid",
  "bound-url-unauthorized",
  "filtered",
  "conflicting-org",
] as const) {
  it.live(`keeps Org catalogs and recommendations safe: ${scenario}`, () =>
    Effect.gen(function* () {
      const bound = scenario === "bound-url-unauthorized" || scenario === "bound-url-valid"
      const recommended = scenario === "valid" || scenario === "bound-url-valid"
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const previous = Flag.KILO_DISABLE_MODELS_FETCH
          Flag.KILO_DISABLE_MODELS_FETCH = true
          return previous
        }),
        (previous) =>
          Effect.sync(() => {
            Flag.KILO_DISABLE_MODELS_FETCH = previous
          }),
      )
      const cache = yield* ModelCache.Service
      yield* cache.clear("kilo")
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
              if (request.headers.get("authorization") !== "Bearer test-token")
                return new Response(null, { status: 401 })
              if (path === profilePath) return profile("oauth/prompt-filter", [{ id: org, managed: false }])
              if (path === defaults) {
                if (scenario === "default-error") return new Response(null, { status: 500 })
                if (scenario === "default-redirect") return Response.redirect(new URL("/api/defaults", request.url))
                return Response.json({
                  defaultModel: recommended
                    ? "test/z-last"
                    : scenario === "disallowed"
                      ? "test/training"
                      : scenario === "empty-default"
                        ? ""
                        : undefined,
                })
              }
              if (path === "/api/defaults") return Response.json({ defaultModel: "test/z-last" })
              if (path === catalog) {
                if (scenario === "unauthorized" || scenario === "bound-url-unauthorized")
                  return new Response(null, { status: 401 })
                if (scenario === "error") return new Response(null, { status: 500 })
                if (scenario === "empty") return Response.json({ data: [] })
                return Response.json({
                  data: [
                    ...response.data,
                    { ...response.data.at(1), id: "test/z-last", name: "Last", preferredIndex: 0 },
                  ],
                })
              }
              return Response.json({ data: [{ ...response.data.at(1), id: "public/leak" }] })
            },
          }),
        ),
        (server) => Effect.promise(() => server.stop(true)),
      )
      const env = {
        KILO_AUTH_CONTENT: process.env.KILO_AUTH_CONTENT,
        KILO_API_URL: process.env.KILO_API_URL,
        KILO_AI_GATEWAY_URL: process.env.KILO_AI_GATEWAY_URL,
        KILO_API_KEY: process.env.KILO_API_KEY,
        KILO_ORG_ID: process.env.KILO_ORG_ID,
      }
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          process.env.KILO_AUTH_CONTENT = JSON.stringify({
            kilo: {
              type: "oauth",
              access: "test-token",
              refresh: "test-refresh",
              expires: 0,
            },
          })
          process.env.KILO_API_URL = server.url.origin
          delete process.env.KILO_AI_GATEWAY_URL
          delete process.env.KILO_API_KEY
          if (bound) delete process.env.KILO_ORG_ID
          else process.env.KILO_ORG_ID = org
        }),
        () =>
          Effect.sync(() => {
            for (const [key, value] of Object.entries(env)) {
              if (value === undefined) delete process.env[key]
              else process.env[key] = value
            }
          }),
      )
      const tmp = yield* Effect.acquireRelease(
        Effect.promise(() =>
          tmpdir({
            config: {
              formatter: false,
              lsp: false,
              enabled_providers: ["kilo", "external"],
              hide_prompt_training_models: true,
              provider: {
                kilo: {
                  ...(bound
                    ? { api: `${server.url.origin}/api/gateway/v1/organizations/${org}` }
                    : {
                        options: {
                          kilocodeOrganizationId:
                            scenario === "conflicting-org" ? "fa973648-1258-4037-907a-d99830df96b8" : org,
                        },
                      }),
                  ...(scenario === "filtered" ? { whitelist: ["test/training"] } : {}),
                },
                external: {
                  npm: "@ai-sdk/openai-compatible",
                  options: { apiKey: "external-test-key" },
                  models: { independent: { name: "Independent", limit: { context: 128000, output: 4096 } } },
                },
              },
            },
          }),
        ),
        (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
      )
      const all = yield* request("/provider", tmp.path)
      const connected = yield* request("/config/providers", tmp.path)
      expect(yield* request("/kilo/auth-status", tmp.path)).toMatchObject({
        authenticated: true,
        type: "oauth",
        organizationId: org,
        clientContext: {
          status: "available",
          lockedOrganizationId: null,
          hasPersonalAccount: true,
          organizations: [{ id: org, managed: false }],
        },
        ...(scenario === "conflicting-org" ? { workDenied: { reason: "credential_scope_mismatch" } } : {}),
      })
      const unavailable = [
        "empty",
        "error",
        "unauthorized",
        "bound-url-unauthorized",
        "filtered",
        "conflicting-org",
      ].includes(scenario)
      expect(models(all, "all")).toEqual(unavailable ? [] : ["test/private", "test/z-last"])
      expect(models(connected, "providers")).toEqual(unavailable ? [] : ["test/private", "test/z-last"])
      expect(connected.default.kilo).toBe(unavailable ? undefined : recommended ? "test/z-last" : "test/private")
      expect(all.default.kilo).toBe(connected.default.kilo)
      expect(connected.default.external).toBe("independent")
      expect(all.default.external).toBe("independent")
      expect(all.connected).toContain("external")
      expect(paths).toEqual(
        scenario === "conflicting-org"
          ? [profilePath]
          : [profilePath, catalog, ...(unavailable ? [] : [defaults, defaults])],
      )
      if (scenario === "valid") {
        const auth = yield* Auth.Service
        const get = auth.get.bind(auth)
        yield* Effect.acquireUseRelease(
          Effect.sync(() =>
            spyOn(auth, "get").mockImplementation((id) =>
              id === "kilo"
                ? Effect.fail(new Auth.AuthError({ message: "Cannot read credentials after provider initialization" }))
                : get(id),
            ),
          ),
          () =>
            Effect.gen(function* () {
              const failed = yield* request("/provider", tmp.path)
              const configured = yield* request("/config/providers", tmp.path)
              expect(models(failed, "all")).toEqual([])
              expect(models(configured, "providers")).toEqual([])
              expect(failed.connected).toEqual(["external"])
              expect(failed.failed).toEqual(["kilo"])
              expect(failed.failures).toEqual([{ providerID: "kilo", kind: "unauthenticated" }])
              expect(failed.default).toEqual({ external: "independent" })
              expect(configured.default).toEqual(failed.default)
              expect(paths).toEqual([profilePath, catalog, defaults, defaults])
            }),
          (spy) => Effect.sync(() => spy.mockRestore()),
        )
        const recovered = yield* request("/provider", tmp.path)
        const configured = yield* request("/config/providers", tmp.path)
        expect(models(recovered, "all")).toEqual(["test/private", "test/z-last"])
        expect(models(configured, "providers")).toEqual(["test/private", "test/z-last"])
        expect(recovered.default.kilo).toBe("test/z-last")
        expect(configured.default.kilo).toBe(recovered.default.kilo)
        expect(recovered.failed).toEqual([])
        expect(paths).toEqual([profilePath, catalog, defaults, defaults, profilePath, defaults, defaults])
      }
    }),
  )
}

function record(input: unknown): input is Record<string, unknown> {
  return typeof input === "object" && input !== null && !Array.isArray(input)
}

function models(input: unknown, key: "all" | "providers") {
  if (!record(input) || !Array.isArray(input[key])) return []
  const kilo = input[key].find((provider) => record(provider) && provider.id === "kilo")
  if (!record(kilo) || !record(kilo.models)) return []
  return Object.keys(kilo.models)
}

function request(path: string, dir: string) {
  return Effect.promise(async () => {
    const result = await Server.Default().app.request(path, { headers: { "x-kilo-directory": dir } })
    expect(result.status).toBe(200)
    return result.json()
  })
}

afterEach(async () => {
  await disposeAllInstances()
  await resetDatabase()
})

it.live(
  "filters prompt-training models from both provider catalogs",
  Effect.gen(function* () {
    const cache = yield* ModelCache.Service
    yield* cache.clear("kilo")
    const server = yield* Effect.acquireRelease(
      Effect.sync(() =>
        Bun.serve({
          port: 0,
          fetch(request) {
            const url = new URL(request.url)
            if (url.pathname + url.search === profilePath) return profile("oauth/prompt-filter-personal")
            if (url.pathname === "/api/openrouter/models") return Response.json(response)
            return new Response(null, { status: 404 })
          },
        }),
      ),
      (server) => Effect.sync(() => server.stop(true)),
    )
    const baseURL = `http://127.0.0.1:${server.port}`
    const tmp = yield* Effect.acquireRelease(
      Effect.promise(() =>
        tmpdir({
          config: {
            formatter: false,
            lsp: false,
            enabled_providers: ["kilo"],
            hide_prompt_training_models: true,
            provider: { kilo: { options: { baseURL } } },
          },
        }),
      ),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    )
    const env = {
      KILO_API_URL: process.env.KILO_API_URL,
      KILO_API_KEY: process.env.KILO_API_KEY,
      KILO_ORG_ID: process.env.KILO_ORG_ID,
      KILO_AUTH_CONTENT: process.env.KILO_AUTH_CONTENT,
    }
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        process.env.KILO_API_URL = baseURL
        process.env.KILO_API_KEY = "test-key"
        delete process.env.KILO_ORG_ID
        process.env.KILO_AUTH_CONTENT = "{}"
      }),
      () =>
        Effect.sync(() => {
          for (const [key, value] of Object.entries(env)) {
            if (value === undefined) delete process.env[key]
            else process.env[key] = value
          }
        }),
    )

    const all = yield* request("/provider", tmp.path)
    const connected = yield* request("/config/providers", tmp.path)

    expect(models(all, "all")).toEqual(["test/private"])
    expect(models(connected, "providers")).toEqual(["test/private"])
  }),
)
