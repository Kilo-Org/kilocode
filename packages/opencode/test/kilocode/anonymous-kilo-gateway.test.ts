import { afterEach, expect, spyOn } from "bun:test"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { Flag } from "@opencode-ai/core/flag/flag"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { Effect } from "effect"
import { z } from "zod"
import { serveAccount } from "../../src/kilocode/account/serve"
import { invalidateCatalog } from "../../src/kilocode/provider/uts-gateway"
import { Provider } from "../../src/provider/provider"
import { Server } from "../../src/server/server"
import { disposeAllInstances, TestInstance } from "../fixture/fixture"
import { resetDatabase } from "../fixture/db"
import { testEffectShared } from "../lib/effect"

const it = testEffectShared(AppNodeBuilder.build(Provider.node))

const ProviderPayload = z.object({
  all: z.array(z.object({ id: z.string(), models: z.record(z.string(), z.unknown()) })),
  connected: z.array(z.string()),
  failed: z.array(z.string()),
  failures: z.array(z.object({ providerID: z.string(), kind: z.string(), status: z.number().optional() })),
})

const SessionPayload = z.object({ id: z.string() })

function request(path: string, dir: string, init?: RequestInit) {
  return Effect.promise(async () => {
    const headers = new Headers(init?.headers)
    headers.set("x-kilo-directory", dir)
    const res = await Server.Default().app.request(path, {
      ...init,
      headers,
    })
    const text = await res.text()
    return { status: res.status, text, body: JSON.parse(text) as unknown }
  })
}

function gatewayEnv(url: string) {
  return Effect.acquireRelease(
    Effect.sync(() => {
      const prior = {
        env: process.env.KILO_CLI_UTS_ENVIRONMENT,
        gateway: process.env.KILO_CLI_UTS_DEV_GATEWAY,
        flag: Flag.KILO_DISABLE_MODELS_FETCH,
      }
      process.env.KILO_CLI_UTS_ENVIRONMENT = "development"
      process.env.KILO_CLI_UTS_DEV_GATEWAY = url
      Flag.KILO_DISABLE_MODELS_FETCH = true
      invalidateCatalog()
      return prior
    }),
    (prior) =>
      Effect.sync(() => {
        invalidateCatalog()
        if (prior.env === undefined) delete process.env.KILO_CLI_UTS_ENVIRONMENT
        else process.env.KILO_CLI_UTS_ENVIRONMENT = prior.env
        if (prior.gateway === undefined) delete process.env.KILO_CLI_UTS_DEV_GATEWAY
        else process.env.KILO_CLI_UTS_DEV_GATEWAY = prior.gateway
        Flag.KILO_DISABLE_MODELS_FETCH = prior.flag
      }),
  )
}

afterEach(async () => {
  invalidateCatalog()
  await disposeAllInstances()
  await resetDatabase()
})

it.instance(
  "signed-out /provider exposes live anonymous kilo-auto/free and serves an end-to-end anonymous turn",
  () =>
    Effect.gen(function* () {
      const dir = (yield* TestInstance).directory
      const hits: Array<{ path: string; auth: string | null; org: string | null }> = []
      const server = yield* Effect.acquireRelease(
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
              })
              if (path === "/api/v1/models") {
                return Response.json({
                  data: [
                    {
                      id: "kilo-auto/free",
                      name: "Auto Free",
                      context_length: 128_000,
                      max_completion_tokens: 4096,
                      supported_parameters: ["tools"],
                      isFree: true,
                    },
                  ],
                })
              }
              if (path === "/api/v1/chat/completions") {
                const body = [
                  'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"kilo-auto/free","choices":[{"index":0,"delta":{"role":"assistant","content":"hello from auto free"},"finish_reason":null}]}\n\n',
                  'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"kilo-auto/free","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":4,"total_tokens":7}}\n\n',
                  "data: [DONE]\n\n",
                ].join("")
                return new Response(body, { headers: { "content-type": "text/event-stream" } })
              }
              return new Response(null, { status: 404 })
            },
          }),
        ),
        (s) => Effect.promise(() => s.stop(true)),
      )
      yield* gatewayEnv(new URL("/api/v1", server.url).href)
      yield* Effect.acquireRelease(
        Effect.sync(() => spyOn(serveAccount, "read").mockResolvedValue({ state: { state: "signed_out" } })),
        (spy) => Effect.sync(() => spy.mockRestore()),
      )

      const res = yield* request("/provider", dir)
      expect(res.status).toBe(200)
      const payload = ProviderPayload.parse(res.body)
      expect(payload.connected).toContain("kilo")
      expect(payload.failed).not.toContain("kilo")
      const kilo = payload.all.find((item) => item.id === "kilo")
      expect(kilo).toBeDefined()
      expect(Object.keys(kilo?.models ?? {})).toEqual(["kilo-auto/free"])

      const created = yield* request("/session", dir, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      })
      expect(created.status).toBe(200)
      const sid = SessionPayload.parse(created.body).id
      const reply = yield* request(`/session/${sid}/message`, dir, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: { providerID: "kilo", modelID: "kilo-auto/free" },
          parts: [{ type: "text", text: "Say hi" }],
        }),
      })
      expect(reply.status).toBe(200)
      expect(reply.text).toContain("hello from auto free")
      expect(reply.text).not.toContain("Model not found")
      expect(reply.text).not.toContain("kimi-code-plan-global")
      const chat = hits.find((hit) => hit.path === "/api/v1/chat/completions")
      expect(chat).toEqual({ path: "/api/v1/chat/completions", auth: "Bearer anonymous", org: null })
    }),
  { config: { formatter: false, lsp: false } },
)

it.instance(
  "unavailable Kilo catalog leaks no raw models.dev models and never suggests unrelated providers",
  () =>
    Effect.gen(function* () {
      const dir = (yield* TestInstance).directory
      const server = yield* Effect.acquireRelease(
        Effect.sync(() =>
          Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            fetch() {
              return new Response(null, { status: 503 })
            },
          }),
        ),
        (s) => Effect.promise(() => s.stop(true)),
      )
      yield* gatewayEnv(new URL("/api/v1", server.url).href)
      const spy = yield* Effect.acquireRelease(
        Effect.sync(() => spyOn(serveAccount, "read").mockResolvedValue({ state: { state: "signed_out" } })),
        (s) => Effect.sync(() => s.mockRestore()),
      )

      // 503 from Gateway while signed out: /provider reports failure and empty models (no models.dev leak).
      const outage = yield* request("/provider", dir)
      expect(outage.status).toBe(200)
      const outageBody = ProviderPayload.parse(outage.body)
      expect(outageBody.connected).not.toContain("kilo")
      expect(outageBody.failed).toContain("kilo")
      expect(outageBody.failures).toContainEqual({ providerID: "kilo", kind: "http", status: 503 })
      expect(outageBody.all.find((item) => item.id === "kilo")?.models).toEqual({})

      // Inactive account: never falls back to anonymous, reports unauthenticated, and getModel gives no unrelated provider typo hint.
      invalidateCatalog()
      spy.mockResolvedValue({ state: { state: "failed", reason: "inactive" } })
      const inactive = yield* request("/provider", dir)
      expect(inactive.status).toBe(200)
      const inactiveBody = ProviderPayload.parse(inactive.body)
      expect(inactiveBody.connected).not.toContain("kilo")
      expect(inactiveBody.failed).toContain("kilo")
      expect(inactiveBody.failures).toContainEqual({ providerID: "kilo", kind: "unauthenticated" })
      expect(inactiveBody.all.find((item) => item.id === "kilo")?.models).toEqual({})

      const err = yield* Provider.use
        .getModel(ProviderV2.ID.kilo, ModelV2.ID.make("kilo-auto/free"))
        .pipe(Effect.flip)
      expect(err.suggestions).toEqual([])
      expect(err.message).not.toContain("kimi-code-plan-global")
      expect(err.message).toContain("inactive")
    }),
  { config: { formatter: false, lsp: false } },
)
