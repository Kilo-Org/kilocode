import { afterEach, expect, spyOn } from "bun:test"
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
import { invalidateCatalog, languageModel } from "../../src/kilocode/provider/uts-gateway"
import * as ManagedContext from "../../src/kilocode/permission/managed-context"
import * as SessionBilling from "../../src/kilocode/session/execution"
import * as Visibility from "../../src/kilocode/session/visibility"
import { Provider } from "../../src/provider/provider"
import { Server } from "../../src/server/server"
import { SessionID } from "../../src/session/schema"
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

const ProviderPayload = z.object({
  all: z.array(z.object({ id: z.string(), models: z.record(z.string(), z.unknown()) })),
  default: z.record(z.string(), z.string()),
  connected: z.array(z.string()),
  failed: z.array(z.string()),
  failures: z.array(z.object({ providerID: z.string(), kind: z.string(), status: z.number().optional() })),
})

const ConfigProvidersPayload = z.object({
  providers: z.array(z.object({ id: z.string(), models: z.record(z.string(), z.unknown()) })),
  default: z.record(z.string(), z.string()),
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

function gatewayEnv(url: string, extra: Record<string, string | undefined> = {}) {
  return Effect.acquireRelease(
    Effect.sync(() => {
      const prior = {
        env: process.env.KILO_CLI_UTS_ENVIRONMENT,
        gateway: process.env.KILO_CLI_UTS_DEV_GATEWAY,
        org: process.env.KILO_ORG_ID,
        flag: Flag.KILO_DISABLE_MODELS_FETCH,
        extra: Object.fromEntries(Object.keys(extra).map((key) => [key, process.env[key]])),
      }
      process.env.KILO_CLI_UTS_ENVIRONMENT = "development"
      process.env.KILO_CLI_UTS_DEV_GATEWAY = url
      delete process.env.KILO_ORG_ID
      for (const [key, value] of Object.entries(extra)) {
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
        if (prior.env === undefined) delete process.env.KILO_CLI_UTS_ENVIRONMENT
        else process.env.KILO_CLI_UTS_ENVIRONMENT = prior.env
        if (prior.gateway === undefined) delete process.env.KILO_CLI_UTS_DEV_GATEWAY
        else process.env.KILO_CLI_UTS_DEV_GATEWAY = prior.gateway
        if (prior.org === undefined) delete process.env.KILO_ORG_ID
        else process.env.KILO_ORG_ID = prior.org
        for (const [key, value] of Object.entries(prior.extra)) {
          if (value === undefined) delete process.env[key]
          else process.env[key] = value
        }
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
  "signed-out /provider exposes live anonymous kilo-auto/free, defaults to it over paid models, and serves an end-to-end anonymous turn",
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
                      id: "kilo-auto/frontier",
                      name: "Auto Frontier",
                      context_length: 128_000,
                      max_completion_tokens: 4096,
                      supported_parameters: ["tools"],
                      pricing: { prompt: "0.000003", completion: "0.000015" },
                      isFree: false,
                    },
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
      expect(Object.keys(kilo?.models ?? {}).sort()).toEqual(["kilo-auto/free", "kilo-auto/frontier"])
      // Both /provider and /config/providers must advertise kilo-auto/free as the anonymous default.
      expect(payload.default.kilo).toBe("kilo-auto/free")
      const cfgRes = yield* request("/config/providers", dir)
      expect(cfgRes.status).toBe(200)
      expect(ConfigProvidersPayload.parse(cfgRes.body).default.kilo).toBe("kilo-auto/free")

      // Implicit signed-out default model must prefer kilo-auto/free over paid kilo-auto/frontier.
      const fallback = yield* Provider.use.defaultModel()
      expect(String(fallback.providerID)).toBe("kilo")
      expect(String(fallback.modelID)).toBe("kilo-auto/free")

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
  "unavailable Kilo catalog leaks no raw models.dev models and never suggests confusable providers",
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

      // Inactive account: never falls back to anonymous, reports unauthenticated, and never suggests kimi-code-plan-global.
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
  {
    config: {
      formatter: false,
      lsp: false,
      provider: {
        "kimi-code-plan-global": {
          npm: "@ai-sdk/openai-compatible",
          options: { apiKey: "confusable-key" },
          models: { k2: { name: "K2", limit: { context: 128_000, output: 4096 } } },
        },
      },
    },
  },
)

it.instance(
  "unrelated non-Kilo lookups do not hit the anonymous Kilo Gateway",
  () =>
    Effect.gen(function* () {
      let calls = 0
      const server = yield* Effect.acquireRelease(
        Effect.sync(() =>
          Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            fetch() {
              calls++
              return new Response(null, { status: 503 })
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

      const model = yield* Provider.use.getModel(ProviderV2.ID.make("local-byok"), ModelV2.ID.make("custom"))
      expect(String(model.id)).toBe("custom")
      expect(calls).toBe(0)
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
  "privacy-filtered anonymous models are not suggested, direct getLanguage enforces org constraints, and retained org sessions refuse anonymous reuse after logout",
  () =>
    Effect.gen(function* () {
      let chatCalls = 0
      const server = yield* Effect.acquireRelease(
        Effect.sync(() =>
          Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            fetch(req) {
              const path = new URL(req.url).pathname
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
                      mayTrainOnYourPrompts: false,
                    },
                    {
                      id: "training/model:free",
                      name: "Training Free",
                      context_length: 128_000,
                      max_completion_tokens: 4096,
                      supported_parameters: ["tools"],
                      isFree: true,
                      mayTrainOnYourPrompts: true,
                    },
                  ],
                })
              }
              chatCalls++
              return Response.json({
                id: "chatcmpl-1",
                object: "chat.completion",
                created: 1,
                model: "kilo-auto/free",
                choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
              })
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

      // Filtered training model must not be suggested back as "Did you mean: training/model:free?".
      const filteredErr = yield* Provider.use
        .getModel(ProviderV2.ID.kilo, ModelV2.ID.make("training/model:free"))
        .pipe(Effect.flip)
      expect(filteredErr.suggestions ?? []).not.toContain("training/model:free")
      expect(filteredErr.message).toContain("hidden")

      // Direct Provider.getLanguage and direct UtsGateway.languageModel consumers must fail closed when KILO_ORG_ID is set while signed out.
      const free = yield* Provider.use.getModel(ProviderV2.ID.kilo, ModelV2.ID.make("kilo-auto/free"))
      const lang = yield* Provider.use.getLanguage(free)
      const directLang = languageModel(free, false)
      process.env.KILO_ORG_ID = crypto.randomUUID()
      const orgErr = yield* Effect.promise(() =>
        Promise.resolve(
          lang.doGenerate({ prompt: [{ role: "user", content: [{ type: "text", text: "draft" }] }] }),
        ).catch((err: unknown) => err),
      )
      expect(orgErr).toBeInstanceOf(Error)
      const directOrgErr = yield* Effect.promise(() =>
        Promise.resolve(
          directLang.doGenerate({ prompt: [{ role: "user", content: [{ type: "text", text: "draft" }] }] }),
        ).catch((err: unknown) => err),
      )
      expect(directOrgErr).toBeInstanceOf(Error)
      expect(directOrgErr instanceof Error ? directOrgErr.message : "").toContain(
        "Sign in to Kilo to use the configured organization.",
      )
      delete process.env.KILO_ORG_ID

      // Provider-configured organization options also refuse direct anonymous languageModel dispatch.
      const optionScopedLang = languageModel(free, false, { kilocodeOrganizationId: crypto.randomUUID() })
      const optionOrgErr = yield* Effect.promise(() =>
        Promise.resolve(
          optionScopedLang.doGenerate({ prompt: [{ role: "user", content: [{ type: "text", text: "draft" }] }] }),
        ).catch((err: unknown) => err),
      )
      expect(optionOrgErr).toBeInstanceOf(Error)
      expect(optionOrgErr instanceof Error ? optionOrgErr.message : "").toContain(
        "Sign in to Kilo to use the configured organization.",
      )
      expect(chatCalls).toBe(0)

      // Retained org-scoped session must refuse anonymous continuation after logout,
      // while a personal/anonymous null-pinned session stays usable.
      const db = (yield* Database.Service).db
      const storage = yield* Storage.Service
      const auth = yield* Auth.Service
      const config = yield* Config.Service
      const billing = yield* SessionBilling.make(db, storage, auth, config)
      const orgSession = SessionID.make("ses_org_retained_after_logout")
      yield* Visibility.remember(storage, orgSession, crypto.randomUUID())
      yield* billing.create(orgSession)
      const scopeErr = yield* billing.check(orgSession).pipe(Effect.flip)
      expect(scopeErr.reason).toBe("session_scope_changed")

      const personalSession = SessionID.make("ses_personal_null_pin")
      yield* Visibility.remember(storage, personalSession, null)
      yield* billing.create(personalSession)
      expect(yield* billing.check(personalSession)).toBeNull()
      expect(yield* billing.check(personalSession)).toBeNull()

      // Legacy v7.9.0 org session pinned with { binding: null } remains refused after logout.
      const legacyOrgId = crypto.randomUUID()
      const legacyOrg = SessionID.make("ses_legacy_null_pin_org")
      yield* Visibility.remember(storage, legacyOrg, legacyOrgId)
      yield* db.run(
        `INSERT INTO kilo_session_billing (id, history, pin) VALUES ('${legacyOrg}', '{"fresh":true}', '{"binding":null}')`,
      )
      const legacyErr = yield* billing.check(legacyOrg).pipe(Effect.flip)
      expect(legacyErr.reason).toBe("session_scope_changed")

      // Legacy v7.9.0 null-pinned session with recorded org history remains refused even if visibility was cleared.
      const legacyHistoryOrg = SessionID.make("ses_legacy_null_pin_history_org")
      yield* db.run(
        `INSERT INTO kilo_session_billing (id, history, pin) VALUES ('${legacyHistoryOrg}', '{"organization":"${legacyOrgId}"}', '{"binding":null}')`,
      )
      const legacyHistoryErr = yield* billing.check(legacyHistoryOrg).pipe(Effect.flip)
      expect(legacyHistoryErr.reason).toBe("session_scope_changed")

      // Pre-upgrade null-pinned session with cleared/missing visibility stays admitted for signed-in/BYOK work
      // without stranding, but returns { anonymous: false } so anonymous Kilo Gateway refuses retained history.
      const legacyMixed = SessionID.make("ses_legacy_null_pin_mixed_no_vis")
      yield* db.run(
        `INSERT INTO kilo_session_billing (id, history, pin) VALUES ('${legacyMixed}', '{"fresh":true}', '{"binding":null}')`,
      )
      const legacyMixedBinding = yield* billing.check(legacyMixed)
      expect(legacyMixedBinding).toEqual({ anonymous: false })
      const legacyMixedLang = yield* Provider.use
        .getLanguage(free)
        .pipe(Effect.provideService(ManagedContext.Current, legacyMixedBinding))
      const legacyMixedErr = yield* Effect.promise(() =>
        Promise.resolve(
          legacyMixedLang.doGenerate({
            prompt: [{ role: "user", content: [{ type: "text", text: "retained legacy mixed history" }] }],
          }),
        ).catch((err: unknown) => err),
      )
      expect(legacyMixedErr).toBeInstanceOf(Error)
      expect(legacyMixedErr instanceof Error ? legacyMixedErr.message : "").toContain("billing scope")

      // Imported or historical session with no billing row and no trusted visibility is also not stamped verified Personal,
      // whether first touched by V1 admission or V2 assertUnbound reservation.
      const importedSession = SessionID.make("ses_imported_no_billing_row")
      expect(yield* billing.check(importedSession)).toEqual({ anonymous: false })
      expect(yield* billing.check(importedSession)).toEqual({ anonymous: false })

      const v2ImportedSession = SessionID.make("ses_v2_imported_no_billing_row")
      yield* SessionBilling.assertUnbound(db, storage, v2ImportedSession, true)
      expect(yield* billing.check(v2ImportedSession)).toEqual({ anonymous: false })
      expect(chatCalls).toBe(0)

      // A verified Personal null pin keeps anonymous access even if visibility is later cleared.
      const verifiedPersonal = SessionID.make("ses_verified_personal_no_vis")
      yield* Visibility.remember(storage, verifiedPersonal, null)
      yield* billing.create(verifiedPersonal)
      expect(yield* billing.check(verifiedPersonal)).toBeNull()
      yield* Visibility.remember(storage, verifiedPersonal, undefined)
      expect(yield* billing.check(verifiedPersonal)).toBeNull()

      // Transient local store failure returns retryable execution_unavailable for org-visible sessions
      // and { anonymous: false } for ambiguous unverified legacy null pins.
      const admitSpy = spyOn(ManagedContext, "admit")
      try {
        admitSpy.mockReturnValueOnce(
          Effect.succeed({ status: "unavailable", organization: "unknown", reason: "unavailable", local: true } as const),
        )
        const transientErr = yield* billing.check(legacyOrg).pipe(Effect.flip)
        expect(transientErr.reason).toBe("execution_unavailable")

        admitSpy.mockReturnValueOnce(
          Effect.succeed({ status: "unavailable", organization: "unknown", reason: "unavailable", local: true } as const),
        )
        expect(yield* billing.check(legacyMixed)).toEqual({ anonymous: false })

        // Mixed-scope Personal -> Org promotion: once a Personal session runs under Org A and Visibility is
        // cleared, logging out must still refuse anonymous continuation via the promoted durable org pin.
        const orgState = {
          status: "disabled" as const,
          organization: legacyOrgId,
          scope: "org-scope",
          stamp: "org-stamp",
          unrestricted: true,
          expiresAt: Date.now() + 60_000,
          matchesBearer: () => false,
          locked: false,
        }
        const attrSpy = spyOn(ManagedContext, "attribution").mockReturnValue({
          origin: "development",
          account: "acct-1",
          current: () => true,
        })
        let promotedBinding: ManagedContext.SessionBinding | null = null
        try {
          // Pre-upgrade null-pinned org session is accepted under its matching org and returns its durable org binding.
          admitSpy.mockReturnValueOnce(Effect.succeed(orgState))
          expect(yield* billing.check(legacyOrg)).toEqual({
            origin: "development",
            account: "acct-1",
            organization: legacyOrgId,
            locked: false,
          })

          // Personal null-pinned session promotes to Org A; after SessionVisibility.observe clears mixed-scope
          // visibility to undefined, it stays usable under Org A and refuses anonymous after logout.
          admitSpy.mockReturnValueOnce(Effect.succeed(orgState))
          promotedBinding = yield* billing.check(personalSession)
          expect(promotedBinding).toEqual({
            origin: "development",
            account: "acct-1",
            organization: legacyOrgId,
            locked: false,
          })
          yield* Visibility.remember(storage, personalSession, undefined)
          admitSpy.mockReturnValueOnce(Effect.succeed(orgState))
          expect(yield* billing.check(personalSession)).toEqual(promotedBinding)
        } finally {
          attrSpy.mockRestore()
        }
        const postLogoutErr = yield* billing.check(personalSession).pipe(Effect.flip)
        expect(postLogoutErr.reason).toBe("session_scope_changed")

        // An anonymous model retained on an organization-pinned turn must fail closed both while the
        // organization is still active (before a later logout) and after logout completes.
        const orgTurnLang = yield* Provider.use
          .getLanguage(free)
          .pipe(Effect.provideService(ManagedContext.Current, promotedBinding))
        const activeAttrSpy = spyOn(ManagedContext, "attribution").mockReturnValue({
          origin: "development",
          account: "acct-1",
          current: () => true,
        })
        const resolveSpy = spyOn(ManagedContext, "resolve")
        try {
          resolveSpy.mockReturnValueOnce(Effect.succeed(orgState))
          const activeOrgErr = yield* Effect.promise(() =>
            Promise.resolve(
              orgTurnLang.doGenerate({
                prompt: [{ role: "user", content: [{ type: "text", text: "retained org history while active" }] }],
              }),
            ).catch((err: unknown) => err),
          )
          expect(activeOrgErr).toBeInstanceOf(Error)
          expect(activeOrgErr instanceof Error ? activeOrgErr.message : "").toContain("organization or account changed")
        } finally {
          resolveSpy.mockRestore()
          activeAttrSpy.mockRestore()
        }
        const midTurnErr = yield* Effect.promise(() =>
          Promise.resolve(
            orgTurnLang.doGenerate({ prompt: [{ role: "user", content: [{ type: "text", text: "retained org history" }] }] }),
          ).catch((err: unknown) => err),
        )
        expect(midTurnErr).toBeInstanceOf(Error)
        expect(midTurnErr instanceof Error ? midTurnErr.message : "").toContain(
          "session's Kilo account or billing organization changed",
        )
        expect(chatCalls).toBe(0)
      } finally {
        admitSpy.mockRestore()
      }
    }),
  { config: { formatter: false, lsp: false, hide_prompt_training_models: true } },
)

it.instance(
  "hiding every Kilo model via privacy settings suppresses catalog suggestions and reports a clear error",
  () =>
    Effect.gen(function* () {
      const server = yield* Effect.acquireRelease(
        Effect.sync(() =>
          Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            fetch() {
              return Response.json({
                data: [
                  {
                    id: "only/training:free",
                    name: "Only Training",
                    context_length: 128_000,
                    max_completion_tokens: 4096,
                    supported_parameters: ["tools"],
                    isFree: true,
                    mayTrainOnYourPrompts: true,
                  },
                ],
              })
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

      const err = yield* Provider.use
        .getModel(ProviderV2.ID.kilo, ModelV2.ID.make("only/training:free"))
        .pipe(Effect.flip)
      expect(err.suggestions).toEqual([])
      expect(err.message).not.toContain("Did you mean:")
      expect(err.message).toContain("hidden")
    }),
  { config: { formatter: false, lsp: false, hide_prompt_training_models: true } },
)
