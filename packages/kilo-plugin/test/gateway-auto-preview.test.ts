import { describe, expect, test } from "bun:test"
import { KiloAutoPreview } from "@kilocode/gateway-core"
import type { RpcCallContext } from "@opencode/plugin/effect/rpc"
import type { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import type { Model } from "@opencode/schema/model"
import { Deferred, Effect, Exit, Fiber } from "effect"
import { GatewayAutoPreview } from "../src/gateway/auto-preview.js"

type PreviewContext = RpcCallContext<(typeof KiloGatewayRpc.Definition.methods)["autoModel.preview"]>

const context = {
  error: (code: string, message: string) => ({ code, message }),
} as unknown as PreviewContext

const LIVE_GATEWAY_FIXTURE: KiloAutoPreview.GatewayPreviewResponse = {
  model: "google/gemini-2.5-flash-lite",
  taskType: "implementation",
  subtaskType: "feature_development",
  classifierAttributes: {
    contextComplexity: "medium",
    reasoningComplexity: "medium",
    riskLevel: "low",
    executionMode: "code_change",
    requiresTools: true,
  },
}

const sampleResult = (profile: KiloAutoPreview.Profile, model: string | null = LIVE_GATEWAY_FIXTURE.model) =>
  KiloAutoPreview.mapGatewayResponse({
    profile,
    gateway: { ...LIVE_GATEWAY_FIXTURE, model },
    resolveModelName: (id) => (id === "google/gemini-2.5-flash-lite" ? "Gemini 2.5 Flash Lite" : undefined),
  })

describe("GatewayAutoPreview live gateway & caching", () => {
  test("calls live POST /auto-routing/preview, enriches catalog model name, and caches repeated calls", async () => {
    const requests: Array<{ url: string; body: unknown; headers: Record<string, string> }> = []
    const models = [{ providerID: "kilo", id: "google/gemini-2.5-flash-lite", name: "Gemini 2.5 Flash Lite" }] as unknown as Model.Info[]

    const { "autoModel.preview": preview } = GatewayAutoPreview.handlers({
      models: Effect.succeed(models),
      target: () =>
        Effect.succeed({
          scope: "managed:https://ai-gateway.kilo.ai/api/v1:v1:org-1",
          url: "https://ai-gateway.kilo.ai/api/v1/auto-routing/preview",
          headers: { "X-KILOCODE-FEATURE": "vscode" },
          fetch: async (url, init) => {
            const headers = Object.fromEntries(new Headers(init.headers).entries())
            requests.push({ url, body: JSON.parse(String(init.body)), headers })
            return Response.json(LIVE_GATEWAY_FIXTURE)
          },
        }),
    })

    const first = await Effect.runPromise(
      preview(
        {
          prompt: "Add a live preview button",
          agent: "code",
          currentModel: { providerID: "kilo", id: "anthropic/claude-opus-4.6", name: "Claude Opus 4.6" },
        },
        context,
      ),
    )

    expect(first).toEqual({
      profile: "efficient",
      task: {
        category: "Implementation · Feature Development",
        summary: "Adding user-facing or system-facing behavior with product or runtime impact.",
      },
      attributes: {
        contextComplexity: "Medium",
        reasoningComplexity: "Medium",
        risk: { level: "low" },
        executionMode: "Code change",
        toolsRequired: true,
      },
      selection: {
        modelID: "google/gemini-2.5-flash-lite",
        modelName: "Gemini 2.5 Flash Lite",
        rationale: null,
      },
      candidates: [],
      recommendation: null,
      illustrative: false,
    })

    // Switching from explicit model to Auto Efficient for the same prompt hits the same (scope, prompt, profile) cache entry.
    const second = await Effect.runPromise(
      preview({ prompt: "  Add a live preview button  ", profile: "efficient" }, context),
    )
    expect(second).toBe(first)
    expect(requests).toHaveLength(1)
    expect(requests[0]?.url).toBe("https://ai-gateway.kilo.ai/api/v1/auto-routing/preview")
    expect(requests[0]?.body).toEqual({ prompt: "Add a live preview button", profile: "efficient" })
  })

  test("maps managedTarget signed-out, unavailable mode, and live gatewayFetch responses (including model: null)", async () => {
    let signedIn = false
    let org: string | null = null
    let gatewayResponse: () => Promise<Response> = async () =>
      Response.json({ ...LIVE_GATEWAY_FIXTURE, model: null })

    const { "autoModel.preview": preview } = GatewayAutoPreview.handlers({
      models: Effect.succeed([]),
      target: () =>
        GatewayAutoPreview.managedTarget({
          baseURL: "https://ai-gateway.kilo.ai/api/v1",
          headers: { "X-KILOCODE-FEATURE": "vscode" },
          gatewayFetch: async (_version, _url, _init) => gatewayResponse(),
          readStatusWithOrg: Effect.sync(() => ({
            status: signedIn ? { state: "signed_in", version: "v1" } : { state: "signed_out", version: null },
            organizationID: org,
          })),
          usablePersonal: () => Effect.succeed(true),
          readFailure: (err) => (err instanceof Error && err.message === "inactive" ? "unauthorized" : "failed"),
        }),
    })

    // Signed out -> unauthorized RPC error.
    const signedOutExit = await Effect.runPromiseExit(preview({ prompt: "Refactor auth" }, context))
    expect(Exit.isFailure(signedOutExit)).toBe(true)
    if (Exit.isFailure(signedOutExit)) {
      const fail = signedOutExit.cause.reasons.find((reason) => reason._tag === "Fail")
      expect(fail?._tag === "Fail" ? fail.error : undefined).toMatchObject({ code: "unauthorized" })
    }

    // Signed in with model: null -> returns selection: null while preserving classification/attributes.
    signedIn = true
    org = "org-1"
    const unavailable = await Effect.runPromise(preview({ prompt: "Refactor auth", profile: "frontier" }, context))
    expect(unavailable.selection).toBeNull()
    expect(unavailable.task.category).toBe("Implementation · Feature Development")
    expect(unavailable.illustrative).toBe(false)

    // Gateway 429 -> failed RPC error with rate-limit message (and not cached).
    gatewayResponse = async () => Response.json({ error: "preview_rate_limited" }, { status: 429 })
    const limitedExit = await Effect.runPromiseExit(preview({ prompt: "Another prompt" }, context))
    expect(Exit.isFailure(limitedExit)).toBe(true)
    if (Exit.isFailure(limitedExit)) {
      const fail = limitedExit.cause.reasons.find((reason) => reason._tag === "Fail")
      expect(fail?._tag === "Fail" ? fail.error : undefined).toMatchObject({
        code: "failed",
        message: "Preview rate limit reached. Try again in a moment.",
      })
    }
  })

  test("serves repeated identical prompts from cache even when invoked a dozen times", async () => {
    let calls = 0
    const { "autoModel.preview": preview } = GatewayAutoPreview.handlers({
      models: Effect.succeed([]),
      compute: (input) =>
        Effect.sync(() => {
          calls++
          return sampleResult(input.profile)
        }),
    })

    const results = await Effect.runPromise(
      Effect.forEach(
        Array.from({ length: 12 }, (_, idx) => (idx % 2 === 0 ? "Refactor auth helper" : "  Refactor auth helper \n")),
        (prompt) => preview({ prompt, agent: "code", profile: "efficient" }, context),
      ),
    )

    expect(calls).toBe(1)
    expect(results).toHaveLength(12)
    expect(results.every((item) => item === results[0])).toBe(true)
  })

  test("keys cache entries by normalized prompt and resolved profile", async () => {
    let calls = 0
    const { "autoModel.preview": preview } = GatewayAutoPreview.handlers({
      models: Effect.succeed([]),
      compute: (input) =>
        Effect.sync(() => {
          calls++
          return sampleResult(input.profile)
        }),
    })

    await Effect.runPromise(preview({ prompt: "Refactor auth helper", profile: "efficient" }, context))
    await Effect.runPromise(preview({ prompt: "Refactor auth helper", profile: "frontier" }, context))
    await Effect.runPromise(preview({ prompt: "Different prompt", profile: "efficient" }, context))
    // Repeating any of the above hits the cache (including explicit model defaulting to efficient).
    await Effect.runPromise(preview({ prompt: "Refactor auth helper", profile: "frontier" }, context))
    await Effect.runPromise(
      preview(
        {
          prompt: "Refactor auth helper",
          currentModel: { providerID: "kilo", id: "anthropic/claude-opus-4.6", name: "Claude Opus 4.6" },
        },
        context,
      ),
    )

    expect(calls).toBe(3)
  })

  test("expires cached entries after TTL", async () => {
    let now = 1_000
    let calls = 0
    const { "autoModel.preview": preview } = GatewayAutoPreview.handlers({
      models: Effect.succeed([]),
      ttlMs: 5_000,
      now: () => now,
      compute: (input) =>
        Effect.sync(() => {
          calls++
          return sampleResult(input.profile)
        }),
    })

    await Effect.runPromise(preview({ prompt: "Fix login crash" }, context))
    now += 4_999
    await Effect.runPromise(preview({ prompt: "Fix login crash" }, context))
    expect(calls).toBe(1)

    now += 1
    await Effect.runPromise(preview({ prompt: "Fix login crash" }, context))
    expect(calls).toBe(2)
  })

  test("evicts least-recently-used entries when maxEntries is exceeded", async () => {
    let calls = 0
    const { "autoModel.preview": preview } = GatewayAutoPreview.handlers({
      models: Effect.succeed([]),
      maxEntries: 2,
      compute: (input) =>
        Effect.sync(() => {
          calls++
          return sampleResult(input.profile)
        }),
    })

    await Effect.runPromise(preview({ prompt: "Prompt A" }, context))
    await Effect.runPromise(preview({ prompt: "Prompt B" }, context))
    // Touch Prompt A so Prompt B becomes least recently used.
    await Effect.runPromise(preview({ prompt: "Prompt A" }, context))
    expect(calls).toBe(2)

    // Inserting Prompt C evicts Prompt B, keeping Prompt A cached.
    await Effect.runPromise(preview({ prompt: "Prompt C" }, context))
    expect(calls).toBe(3)

    await Effect.runPromise(preview({ prompt: "Prompt A" }, context))
    expect(calls).toBe(3)

    await Effect.runPromise(preview({ prompt: "Prompt B" }, context))
    expect(calls).toBe(4)
  })

  test("clears cached entries when the Gateway account/catalog scope changes", async () => {
    let scope = "managed:https://ai-gateway.kilo.ai/api/v1:v1:"
    let calls = 0
    const { "autoModel.preview": preview } = GatewayAutoPreview.handlers({
      models: Effect.succeed([]),
      scope: () => scope,
      compute: (input) =>
        Effect.sync(() => {
          calls++
          return sampleResult(input.profile)
        }),
    })

    await Effect.runPromise(preview({ prompt: "Refactor auth helper" }, context))
    await Effect.runPromise(preview({ prompt: "Refactor auth helper" }, context))
    expect(calls).toBe(1)

    scope = "managed:https://ai-gateway.kilo.ai/api/v1:v2:org-1"
    await Effect.runPromise(preview({ prompt: "Refactor auth helper" }, context))
    expect(calls).toBe(2)
  })

  test("does not cache failed computations so retries recover cleanly", async () => {
    let calls = 0
    const { "autoModel.preview": preview } = GatewayAutoPreview.handlers({
      models: Effect.succeed([]),
      compute: (input) =>
        Effect.suspend(() => {
          calls++
          if (calls === 1) return Effect.fail(new Error("Upstream timeout"))
          return Effect.succeed(sampleResult(input.profile))
        }),
    })

    const first = await Effect.runPromiseExit(preview({ prompt: "Debug flaky test" }, context))
    expect(Exit.isFailure(first)).toBe(true)

    const second = await Effect.runPromise(preview({ prompt: "Debug flaky test" }, context))
    expect(second.selection?.modelName).toBe("Gemini 2.5 Flash Lite")

    const third = await Effect.runPromise(preview({ prompt: "Debug flaky test" }, context))
    expect(third).toBe(second)
    expect(calls).toBe(2)
  })

  test("coalesces concurrent identical requests into a single in-flight computation", async () => {
    let calls = 0
    const gate = Deferred.makeUnsafe<void>()
    const started = Deferred.makeUnsafe<void>()
    const { "autoModel.preview": preview } = GatewayAutoPreview.handlers({
      models: Effect.succeed([]),
      compute: (input) =>
        Effect.gen(function* () {
          calls++
          yield* Deferred.succeed(started, undefined)
          yield* Deferred.await(gate)
          return sampleResult(input.profile)
        }),
    })

    const results = await Effect.runPromise(
      Effect.gen(function* () {
        const first = yield* Effect.forkChild(preview({ prompt: "Explain this architecture" }, context))
        yield* Deferred.await(started)
        const followers = yield* Effect.forEach(
          [1, 2, 3, 4],
          () => Effect.forkChild(preview({ prompt: "Explain this architecture" }, context)),
        )
        yield* Effect.yieldNow
        yield* Deferred.succeed(gate, undefined)
        const head = yield* Fiber.join(first)
        const tail = yield* Effect.forEach(followers, Fiber.join)
        return [head, ...tail]
      }),
    )

    expect(calls).toBe(1)
    expect(results).toHaveLength(5)
    expect(results.every((item) => item === results[0])).toBe(true)
  })
})
