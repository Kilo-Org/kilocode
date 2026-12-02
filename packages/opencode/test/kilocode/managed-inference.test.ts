import { expect, spyOn } from "bun:test"
import { Effect, Stream } from "effect"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { Auth } from "@/auth"
import { Config } from "@/config/config"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { Provider } from "@/provider/provider"
import { Server } from "@/server/server"
import { LLM } from "@/session/llm"
import { SessionID, MessageID } from "@/session/schema"
import type { LanguageModelV3 } from "@ai-sdk/provider"
import fixtures from "../../../kilo-gateway/test/fixtures/permission-policy-v1.json"
import { TestConfig } from "../fixture/config"
import { TestInstance, testInstanceStoreLayer } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { profilePath, profile } from "./fixture/client-context"

const it = testEffect(testInstanceStoreLayer)
const org = fixtures.byok_clear.before.body.organization_id
const other = "fa973648-1258-4037-907a-d99830df96b8"
const enrollment = [{ id: org, managed: true }]
const choice = ModelV2.ID.make("team/model")
const prompt = [{ role: "user", content: [{ type: "text", text: "test" }] }] satisfies Parameters<
  LanguageModelV3["doGenerate"]
>[0]["prompt"]

const serve = (fetch: (request: Request) => Response | Promise<Response>) =>
  Effect.acquireRelease(
    Effect.sync(() => Bun.serve({ hostname: "127.0.0.1", port: 0, fetch })),
    (server) => Effect.promise(() => server.stop(true)),
  )

const environment = (values: Record<string, string | undefined>) =>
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

function config(baseURL: string, options: Record<string, unknown> = {}, env: string[] = []) {
  return {
    npm: "@ai-sdk/openai-compatible",
    env,
    options: { baseURL, ...options },
    models: {
      fixture: { name: "Fixture", limit: { context: 16000, output: 1000 } },
    },
  }
}

function reply() {
  return Response.json({
    id: "fixture",
    object: "chat.completion",
    created: 1,
    model: "fixture",
    choices: [{ index: 0, message: { role: "assistant", content: "fixture output" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  })
}

it.instance(
  "rechecks warmed SDK generate and stream handles for saved, environment, config and request credentials",
  () =>
    Effect.gen(function* () {
      const now = Date.now
      const clock = { advance: 0 }
      yield* Effect.acquireRelease(
        Effect.sync(() => spyOn(Date, "now").mockImplementation(() => now() + clock.advance)),
        (spy) => Effect.sync(() => spy.mockRestore()),
      )
      const state = { snapshot: fixtures.byok_clear.after, queries: [] as Array<string | null> }
      const calls: Array<{ path: string; authorization: string | null }> = []
      const server = yield* serve((request) => {
        const url = new URL(request.url)
        if (url.pathname + url.search === profilePath) return profile("oauth/member", enrollment)
        if (url.pathname === `/api/organizations/${org}/policy/permission`) {
          state.queries.push(request.headers.get("if-none-match"))
          return Response.json(state.snapshot.body, { headers: { etag: state.snapshot.etag } })
        }
        calls.push({ path: url.pathname, authorization: request.headers.get("authorization") })
        return reply()
      })
      yield* environment({
        KILO_API_URL: server.url.origin,
        KILO_ORG_ID: org,
        KILO_API_KEY: "member-key",
        KILO_AUTH_CONTENT: JSON.stringify({ saved: { type: "api", key: "saved-key" } }),
        MANAGED_INFERENCE_KEY: "environment-key",
      })
      const prefs: Config.Info = {
        enabled_providers: ["saved", "environment", "configured", "headers", "neutral"],
        provider: {
          saved: config(`${server.url.origin}/saved`),
          environment: config(`${server.url.origin}/env`, {}, ["MANAGED_INFERENCE_KEY"]),
          configured: config(`${server.url.origin}/config`, { apiKey: "config-key" }),
          headers: config(`${server.url.origin}/headers`, { headers: { "x-api-key": "merged-key" } }),
          neutral: config(`${server.url.origin}/neutral`),
        },
      }
      yield* Effect.gen(function* () {
        const provider = yield* Provider.Service
        const handles: LanguageModelV3[] = []
        for (const name of ["saved", "environment", "configured", "headers", "neutral"]) {
          const selected = yield* provider.getModel(ProviderV2.ID.make(name), ModelV2.ID.make("fixture"))
          const language = yield* provider.getLanguage(selected)
          yield* Effect.promise(() => language.doGenerate({ prompt }))
          handles.push(language)
        }
        expect(calls.map((call) => call.authorization)).toEqual([
          "Bearer saved-key",
          "Bearer environment-key",
          "Bearer config-key",
          null,
          null,
        ])

        state.snapshot = fixtures.byok_clear.before
        clock.advance += 301_000
        for (const language of handles.slice(0, -1)) {
          const generate = yield* Effect.tryPromise(() => language.doGenerate({ prompt })).pipe(Effect.flip)
          const stream = yield* Effect.tryPromise(() => language.doStream({ prompt })).pipe(Effect.flip)
          for (const err of [generate, stream]) expect(err.cause).toMatchObject({ reason: "byok", isRetryable: false })
        }
        const neutral = handles.at(-1)!
        const injected = yield* Effect.tryPromise(() =>
          neutral.doGenerate({ prompt, headers: { Authorization: "Bearer local" } }),
        ).pipe(Effect.flip)
        expect(injected.cause).toMatchObject({ reason: "byok", isRetryable: false })
        expect(calls).toHaveLength(5)
        yield* Effect.promise(() => neutral.doGenerate({ prompt }))
        expect(calls.at(-1)).toEqual({ path: "/neutral/chat/completions", authorization: null })

        state.snapshot = fixtures.byok_clear.after
        clock.advance += 301_000
        yield* Effect.promise(() => handles[0].doGenerate({ prompt }))
        expect(calls.at(-1)?.authorization).toBe("Bearer saved-key")
        expect(yield* Auth.Service.use((svc) => svc.get("saved"))).toMatchObject({ type: "api", key: "saved-key" })
        expect(state.queries).toEqual([null, fixtures.byok_clear.after.etag, fixtures.byok_clear.before.etag])
      }).pipe(
        Effect.provide(
          AppNodeBuilder.build(LayerNode.group([Provider.node, Auth.node]), [
            [Config.node, TestConfig.layer({ get: () => Effect.succeed(prefs) })],
          ]),
        ),
      )
    }),
  { timeout: 15_000 },
)

it.instance(
  "uses the current member catalog and refuses a cached gateway handle after account, model and organization changes",
  () =>
    Effect.gen(function* () {
      const now = Date.now
      const clock = { advance: 0 }
      yield* Effect.acquireRelease(
        Effect.sync(() => spyOn(Date, "now").mockImplementation(() => now() + clock.advance)),
        (spy) => Effect.sync(() => spy.mockRestore()),
      )
      const state = { remove: false, failed: true, redirected: 0 }
      const catalog: Array<{ path: string; bearer: string | null }> = []
      const infer: Array<{ org: string | null; bearer: string | null }> = []
      const server = yield* serve((request) => {
        const url = new URL(request.url)
        const bearer = request.headers.get("authorization")
        if (url.pathname + url.search === profilePath) {
          return profile(`oauth/${bearer?.slice(7)}`, [...enrollment, { id: other, managed: true }])
        }
        if (url.pathname.endsWith("/policy/permission")) {
          const organization_id = url.pathname.includes(org) ? org : other
          return Response.json(
            { ...fixtures.byok_clear.before.body, organization_id },
            { headers: { etag: fixtures.byok_clear.before.etag } },
          )
        }
        if (url.pathname.endsWith("/models")) {
          catalog.push({ path: url.pathname, bearer })
          if (!url.pathname.includes("/organizations/")) {
            state.redirected++
            return Response.json({ data: [{ id: "personal/model", name: "Personal", context_length: 16000 }] })
          }
          if (url.pathname.includes(other) && state.failed)
            return Response.redirect(`${url.origin}/api/gateway/v1/models`)
          const id = url.pathname.includes(other) || state.remove ? "team/replacement" : choice
          return Response.json({ data: [{ id, name: "Member model", context_length: 16000 }] })
        }
        infer.push({ org: request.headers.get("x-kilocode-organizationid"), bearer })
        return reply()
      })
      yield* environment({
        KILO_API_URL: server.url.origin,
        KILO_AI_GATEWAY_URL: undefined,
        KILO_ORG_ID: org,
        KILO_API_KEY: "member-one",
        KILO_AUTH_CONTENT: "{}",
      })
      const prefs: Config.Info = {
        enabled_providers: ["kilo"],
        provider: {
          kilo: {
            options: { baseURL: `${server.url.origin}/api/openrouter` },
            models: {
              "unadvertised/model": { name: "Unadvertised", limit: { context: 16000, output: 1000 } },
            },
          },
        },
      }
      yield* Effect.gen(function* () {
        const svc = yield* Provider.Service
        const list = () => svc.list().pipe(Effect.map((items) => Object.keys(items[ProviderV2.ID.kilo]?.models ?? {})))
        expect(yield* list()).toEqual([choice])
        const model = yield* svc.getModel(ProviderV2.ID.kilo, choice)
        const handle = yield* svc.getLanguage(model)
        yield* Effect.promise(() => handle.doGenerate({ prompt }))
        expect(infer).toEqual([{ org, bearer: "Bearer member-one" }])

        state.remove = true
        clock.advance += 301_000
        const removed = yield* Effect.tryPromise(() => handle.doGenerate({ prompt })).pipe(Effect.flip)
        expect(removed.cause).toMatchObject({ reason: "catalog", isRetryable: false })
        expect(yield* list()).toEqual(["team/replacement"])

        process.env.KILO_API_KEY = "member-two"
        const swapped = yield* Effect.tryPromise(() => handle.doGenerate({ prompt })).pipe(Effect.flip)
        expect(swapped.cause).toMatchObject({ reason: "scope", isRetryable: false })
        expect(yield* list()).toEqual(["team/replacement"])

        process.env.KILO_ORG_ID = other
        expect(yield* list()).toEqual([])
        expect(state.redirected).toBe(0)
        expect(catalog.map((call) => [call.path.split("/").at(-2), call.bearer])).toEqual([
          [org, "Bearer member-one"],
          [org, "Bearer member-one"],
          [org, "Bearer member-two"],
          [other, "Bearer member-two"],
        ])
        expect(infer).toHaveLength(1)

        state.failed = false
        clock.advance += 301_000
        expect(yield* list()).toEqual(["team/replacement"])
        const current = yield* svc.getModel(ProviderV2.ID.kilo, ModelV2.ID.make("team/replacement"))
        const language = yield* svc.getLanguage(current)
        yield* Effect.promise(() => language.doGenerate({ prompt }))
        expect(infer.at(-1)).toEqual({ org: other, bearer: "Bearer member-two" })
      }).pipe(
        Effect.provide(
          AppNodeBuilder.build(Provider.node, [[Config.node, TestConfig.layer({ get: () => Effect.succeed(prefs) })]]),
        ),
      )
    }),
  { timeout: 15_000 },
)

it.instance(
  "blocks native OpenAI before calling the native transport",
  () =>
    Effect.gen(function* () {
      const calls: string[] = []
      const server = yield* serve((request) => {
        const url = new URL(request.url)
        const path = url.pathname
        if (path + url.search === profilePath) return profile("oauth/member", enrollment)
        if (path === `/api/organizations/${org}/policy/permission`)
          return Response.json(fixtures.byok_clear.before.body, { headers: { etag: fixtures.byok_clear.before.etag } })
        calls.push(path)
        return reply()
      })
      yield* environment({
        KILO_API_URL: server.url.origin,
        KILO_ORG_ID: org,
        KILO_API_KEY: "member",
        KILO_AUTH_CONTENT: "{}",
      })
      const prefs: Config.Info = {
        enabled_providers: ["openai"],
        provider: { openai: { ...config(`${server.url.origin}/v1`, { apiKey: "local-key" }), npm: "@ai-sdk/openai" } },
      }
      yield* Effect.gen(function* () {
        const model = yield* Provider.use.getModel(ProviderV2.ID.openai, ModelV2.ID.make("fixture"))
        const llm = yield* LLM.Service
        const sessionID = SessionID.make("session-managed-native")
        const err = yield* llm
          .stream({
            sessionID,
            model,
            user: {
              id: MessageID.make("msg_managed_native"),
              sessionID,
              role: "user",
              time: { created: Date.now() },
              agent: "test",
              model: { providerID: model.providerID, modelID: model.id },
            },
            agent: { name: "test", mode: "primary", options: {}, permission: [] },
            messages: [{ role: "user", content: "test" }],
            tools: {},
            system: [],
            retries: 3,
          })
          .pipe(Stream.runDrain, Effect.flip)
        expect(err).toMatchObject({ reason: "byok", isRetryable: false })
        expect(calls).toEqual([])
      }).pipe(
        Effect.provide(
          AppNodeBuilder.build(LayerNode.group([LLM.node, Provider.node]), [
            [Config.node, TestConfig.layer({ get: () => Effect.succeed(prefs) })],
            [RuntimeFlags.node, RuntimeFlags.layer({ experimentalNativeLlm: true })],
          ]),
        ),
      )
    }),
  { timeout: 15_000 },
)

it.instance(
  "returns a policy denial before direct autocomplete can submit or retry inference",
  () =>
    Effect.gen(function* () {
      const server = yield* serve((request) => {
        const url = new URL(request.url)
        const path = url.pathname
        if (path + url.search === profilePath) return profile("oauth/member", enrollment)
        if (path === `/api/organizations/${org}/policy/permission`)
          return Response.json(fixtures.byok_clear.before.body, { headers: { etag: fixtures.byok_clear.before.etag } })
        return new Response(null, { status: 404 })
      })
      yield* environment({
        KILO_API_URL: server.url.origin,
        KILO_ORG_ID: org,
        KILO_API_KEY: "member",
        KILO_AUTH_CONTENT: JSON.stringify({ mistral: { type: "api", key: "local-key" } }),
      })
      const fetch = globalThis.fetch
      const calls: string[] = []
      const intercept = Object.assign(
        async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
          const url = new URL(input instanceof Request ? input.url : input)
          if (url.pathname.endsWith("/fim/completions")) {
            calls.push(url.pathname)
            return new Response(null, { status: 403 })
          }
          return fetch(input, init)
        },
        { preconnect: fetch.preconnect },
      )
      yield* Effect.acquireRelease(
        Effect.sync(() => spyOn(globalThis, "fetch").mockImplementation(intercept)),
        (spy) => Effect.sync(() => spy.mockRestore()),
      )
      const instance = yield* TestInstance
      const response = yield* Effect.promise(async () =>
        Server.Default().app.request("/kilo/fim", {
          method: "POST",
          headers: { "x-kilo-directory": instance.directory, "content-type": "application/json" },
          body: JSON.stringify({
            provider: "mistral",
            model: "codestral-2508",
            prefix: "const result = ",
            suffix: "\n",
          }),
        }),
      )
      expect(response.status).toBe(403)
      expect(yield* Effect.promise(() => response.text())).toContain(
        "does not allow locally supplied inference credentials",
      )
      expect(calls).toEqual([])
    }),
  { timeout: 15_000 },
)
