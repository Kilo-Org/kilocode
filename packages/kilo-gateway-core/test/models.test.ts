import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { KiloDefaults, KiloModels } from "../src/index.js"
import { fixture } from "../src/testing.js"

describe("KiloModels", () => {
  test("distinguishes a decoded catalog with no chat model from malformed catalog rows", () => {
    const onlyMedia = { id: "fixture/image", name: "Fixture", context_length: 8192, supported_parameters: ["temperature"], architecture: { output_modalities: ["image"] } }
    const catalog = KiloModels.catalogDecode({ data: [onlyMedia, { id: 9 }] })
    expect(catalog).toMatchObject({ models: [], decoded: 1 })
    expect(catalog.images.map((model) => model.id)).toEqual([onlyMedia.id])
    expect(KiloModels.catalogDecode({ data: [{ id: 9 }] })).toEqual({ models: [], images: [], decoded: 0 })
  })

  test("fetches personal models with pricing, variants, dialect, prompt, autoRouting, and terminalBench", async () => {
    using backend = fixture()
    const result = await Effect.runPromise(KiloModels.get({ server: backend.url, token: "token" }))
    expect(result.anonymous).toBe(false)
    expect(result.models.map((model) => model.id)).toEqual([
      "kilo-auto/free",
      "kilo-auto/frontier",
      "kilo-auto/small",
    ])
    const frontier = result.models.find((model) => model.id === "kilo-auto/frontier")
    expect(frontier).toMatchObject({
      id: "kilo-auto/frontier",
      name: "Kilo Auto Frontier",
      description: "Frontier router model",
      family: "claude",
      aiSDKProvider: "openrouter",
      prompt: "anthropic",
      free: false,
      recommendedIndex: 0,
      hasUserByokAvailable: true,
      mayTrainOnYourPrompts: false,
      autoRouting: { models: ["anthropic/claude-sonnet-4.6", "openai/gpt-5.4"] },
      terminalBench: { overallScore: 0.72, avgAttemptCostUsd: 0.45 },
      reasoning: true,
      temperature: true,
      limit: { context: 200000, output: 32000 },
      cost: { input: 3, output: 15, cacheRead: 0.3 },
      reasoningOptions: [{ type: "effort", values: ["high"] }],
    })
    const small = result.models.find((model) => model.id === "kilo-auto/small")
    expect(small?.family).toBe("gpt-luna")
    expect(result.models.find((model) => model.id === "kilo-auto/free")?.reasoningOptions).toEqual([])
    expect(KiloModels.entries(result.models)).toContainEqual({
      id: "kilo-auto/frontier",
      name: "Kilo Auto Frontier",
      isFree: false,
      recommendedIndex: 0,
      hasUserByokAvailable: true,
      mayTrainOnYourPrompts: false,
      autoRouting: { models: ["anthropic/claude-sonnet-4.6", "openai/gpt-5.4"] },
      terminalBench: { overallScore: 0.72, avgAttemptCostUsd: 0.45 },
      description: "Frontier router model",
      reasoning: true,
      family: "claude",
      aiSDKProvider: "openrouter",
    })
  })

  test("lists image-output models apart from the chat catalog", async () => {
    using backend = fixture()
    const result = await Effect.runPromise(KiloModels.get({ server: backend.url, token: "token" }))
    expect(result.models.map((model) => model.id)).not.toContain("google/gemini-2.5-flash-image")
    expect(result.imageModels.map((model) => model.id)).toEqual(["google/gemini-2.5-flash-image"])
    expect(result.imageModels[0]).toMatchObject({
      id: "google/gemini-2.5-flash-image",
      name: "Gemini 2.5 Flash Image",
      description: "Image generation model",
      capabilities: { input: ["text", "image"], output: ["text", "image"] },
      limit: { context: 64000 },
    })
  })

  test("keeps paid models in the anonymous catalog so signed-out users can discover them", async () => {
    using backend = fixture()
    const result = await Effect.runPromise(KiloModels.get({ server: backend.url }))
    expect(result.anonymous).toBe(true)
    expect(result.models.map((model) => [model.id, model.free])).toEqual([
      ["kilo-auto/free", true],
      ["kilo-auto/frontier", false],
      ["kilo-auto/small", true],
    ])
    expect(result.imageModels.map((model) => model.id)).toEqual(["google/gemini-2.5-flash-image"])
  })

  test("retains an explicit empty token and sends no authorization", async () => {
    using backend = fixture()
    const result = await Effect.runPromise(KiloModels.get({ server: backend.url, token: "" }))
    expect(result.anonymous).toBe(false)
    expect(result.models.map((model) => model.id)).toEqual(["kilo-auto/free", "kilo-auto/frontier", "kilo-auto/small"])
    expect(backend.requests).toEqual([
      { method: "GET", path: "/api/openrouter/models", authorization: null },
    ])
  })

  for (const token of [undefined, ""]) {
    test(`does not retry a team 401 against public models with token ${String(token)}`, async () => {
      using backend = fixture()
      backend.state.teamModelsStatus = 401
      expect(await Effect.runPromise(
        KiloModels.get({ server: backend.url, token, organizationID: "selected" }).pipe(Effect.flip),
      )).toEqual({ kind: "unauthorized", status: 401 })
      expect(backend.requests).toEqual([
        { method: "GET", path: "/api/organizations/selected/models", authorization: null, organizationID: "selected" },
      ])
    })
  }

  test("fetches the team catalog from /api/organizations/:id/models and sends the team header", async () => {
    using backend = fixture()
    const result = await Effect.runPromise(
      KiloModels.get({ server: backend.url, token: "token", organizationID: "selected" }),
    )
    expect(result.anonymous).toBe(false)
    expect(result.models.map((model) => model.id)).toEqual(["anthropic/claude-sonnet-4.6", "kilo-auto/small"])
    expect(result.models[0]?.reasoningOptions).toEqual([
      { type: "effort", values: ["low", "medium", "high", "max"] },
    ])
    expect(backend.requests.at(-1)).toEqual({
      method: "GET",
      path: "/api/organizations/selected/models",
      authorization: "Bearer token",
      organizationID: "selected",
    })
  })

  test("falls back to the anonymous catalog on a personal 401, but never on a team 401", async () => {
    using backend = fixture()
    let calls = 0
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        calls++
        if (request.headers.get("authorization")) return new Response("Unauthorized", { status: 401 })
        return Response.json(backend.state.models)
      },
    })
    try {
      const personal = await Effect.runPromise(KiloModels.get({ server: server.url.origin, token: "expired" }))
      expect(calls).toBe(2)
      expect(personal.anonymous).toBe(true)
      expect(personal.models.map((model) => model.id)).toEqual(["kilo-auto/free", "kilo-auto/frontier", "kilo-auto/small"])

      backend.state.teamModelsStatus = 401
      expect(
        await Effect.runPromise(
          KiloModels.get({ server: backend.url, token: "expired", organizationID: "selected" }).pipe(Effect.flip),
        ),
      ).toEqual({ kind: "unauthorized", status: 401 })
    } finally {
      server.stop(true)
    }
  })

  test("drops models that explicitly omit tools or have malformed fields, keeps empty supported_parameters, and ignores negative pricing", () => {
    const models = KiloModels.catalogModels(
      {
        data: [
          {
            id: "test/malformed-context",
            name: "Malformed Context",
            context_length: 0,
          },
          {
            id: "test/no-tools",
            name: "No Tools",
            context_length: 128000,
            supported_parameters: ["temperature"],
          },
          {
            id: "typesafe/jev-router",
            name: "Jev Router",
            context_length: 128000,
            supported_parameters: [],
            pricing: { prompt: "-1", completion: "-1" },
            terminalBench: { overallScore: 0.5 },
            autoRouting: { models: "invalid" },
            opencode: { ai_sdk_provider: "unknown", prompt: "unknown" },
          },
        ],
      },
    )
    expect(models.map((model) => model.id)).toEqual(["typesafe/jev-router"])
    expect(models[0]?.cost).toBeUndefined()
    expect(models[0]?.terminalBench).toBeUndefined()
    expect(models[0]?.autoRouting).toBeUndefined()
    expect(models[0]?.aiSDKProvider).toBeUndefined()
    expect(models[0]?.prompt).toBeUndefined()
    expect(models[0]?.limit).toEqual({ context: 128000, output: 25600 })
  })

  test("decodes every known ai_sdk_provider and drops unknown ones", () => {
    const providers = ["anthropic", "google", "openai", "openai-compatible", "openrouter", "vertex", 7]
    const models = KiloModels.catalogModels(
      {
        data: providers.map((provider, index) => ({
          id: `test/dialect-${index}`,
          name: "Dialect",
          context_length: 128000,
          opencode: { ai_sdk_provider: provider },
        })),
      },
    )
    expect(models.map((model) => model.aiSDKProvider)).toEqual([
      "anthropic",
      "google",
      "openai",
      "openai-compatible",
      "openrouter",
      undefined,
      undefined,
    ])
  })

  test("preserves supported prompt selectors and flat explicit variants from the HTTP catalog", async () => {
    using backend = fixture()
    const prompts = [
      "codex",
      "gemini",
      "beast",
      "anthropic",
      "trinity",
      "anthropic_without_todo",
      "ling",
      "gpt55",
    ] satisfies KiloModels.Prompt[]
    const variants = {
      "team-custom": { reasoning: { enabled: true, effort: "high" }, verbosity: "low", custom: { enabled: true } },
      quiet: { thinking: { type: "disabled" }, effort: "medium" },
    }
    backend.state.models = {
      data: prompts.map((prompt) => ({
        id: `test/${prompt}`,
        name: prompt,
        context_length: 128000,
        supported_parameters: ["tools"],
        opencode: { prompt, variants, reasoning_options: [{ type: "effort", values: ["low"] }] },
      })),
    }
    const result = await Effect.runPromise(KiloModels.get({ server: backend.url, token: "token" }))
    expect(result.models.map((model) => model.prompt)).toEqual(prompts)
    for (const model of result.models) {
      expect(model.reasoning).toBe(false)
      expect(model.variants).toEqual(variants)
      expect(model.reasoningOptions).toEqual([{ type: "effort", values: ["low"] }])
    }
  })

  test("ignores malformed variants without dropping the model or a valid prompt", () => {
    const models = KiloModels.catalogModels(
      {
        data: [null, [], "high", { high: null }, { high: [] }, {}].map((variants, index) => ({
          id: `test/variants-${index}`,
          name: `Variants ${index}`,
          context_length: 128000,
          opencode: { prompt: "codex", variants },
        })),
      },
    )
    expect(models).toHaveLength(6)
    expect(models.every((model) => model.prompt === "codex")).toBe(true)
    expect(models.slice(0, 5).every((model) => model.variants === undefined)).toBe(true)
    expect(models[5]?.variants).toEqual({})
  })

  test("parses Retry-After and computes catalog recovery backoff", async () => {
    using backend = fixture()
    backend.state.teamModelsStatus = 503
    backend.state.modelsRetryAfter = "90"
    const failure = await Effect.runPromise(
      KiloModels.get({ server: backend.url, token: "token", organizationID: "selected" }).pipe(Effect.flip),
    )
    expect(failure).toEqual({ kind: "http", status: 503, retryAfter: 90 })
    expect(KiloModels.retryable(failure)).toBe(true)
    expect(KiloModels.retryDelayMs(0, failure.retryAfter)).toBe(90_000)
    expect(KiloModels.retryDelayMs(0)).toBe(30_000)
    expect(KiloModels.retryDelayMs(10)).toBe(300_000)
  })
})

describe("KiloModels.embeddingModels", () => {
  test("reads the embedding catalog from the Gateway without a token", async () => {
    using backend = fixture()
    expect(await Effect.runPromise(KiloModels.embeddingModels({ server: backend.url }))).toEqual({
      defaultModel: "mistralai/mistral-embed-2312",
      models: [
        {
          id: "mistralai/codestral-embed-2505",
          name: "Codestral Embed 2505",
          dimension: 1536,
          scoreThreshold: 0.35,
          note: "code",
        },
        { id: "mistralai/mistral-embed-2312", name: "Mistral Embed 2312", dimension: 1024, scoreThreshold: 0.35 },
      ],
      aliases: { "codestral-embed": "mistralai/codestral-embed-2505" },
    })
    expect(backend.requests.at(-1)).toEqual({
      method: "GET",
      path: "/api/gateway/embedding-models",
      authorization: null,
    })
  })

  test("retries transient failures and stops after 3 attempts", async () => {
    using backend = fixture()
    const statuses = [503, 425]
    const flaky = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        const status = statuses.shift()
        return status ? new Response(null, { status }) : Response.json(backend.state.embeddingModels)
      },
    })
    try {
      const catalog = await Effect.runPromise(KiloModels.embeddingModels({ server: flaky.url.origin }))
      expect(catalog.models).toHaveLength(2)
      expect(statuses).toEqual([])

      backend.state.embeddingModelsStatus = 500
      const failure = await Effect.runPromise(KiloModels.embeddingModels({ server: backend.url }).pipe(Effect.flip))
      expect(failure).toEqual({ kind: "http", status: 500 })
      expect(backend.requests.filter((request) => request.path.endsWith("/embedding-models"))).toHaveLength(3)
    } finally {
      flaky.stop(true)
    }
  })

  test("does not retry client errors, refuses redirects, and rejects an invalid catalog", async () => {
    using backend = fixture()
    backend.state.embeddingModelsStatus = 404
    expect(await Effect.runPromise(KiloModels.embeddingModels({ server: backend.url }).pipe(Effect.flip))).toEqual({
      kind: "http",
      status: 404,
    })
    expect(backend.requests).toHaveLength(1)

    backend.state.embeddingModelsStatus = 200
    backend.state.embeddingModels = { defaultModel: "a", models: [{ id: "a", name: "A", dimension: 0 }], aliases: {} }
    expect(await Effect.runPromise(KiloModels.embeddingModels({ server: backend.url }).pipe(Effect.flip))).toEqual({
      kind: "schema",
    })

    const redirect = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => Response.redirect(`${backend.url}/api/gateway/embedding-models`, 302),
    })
    try {
      const before = backend.requests.length
      expect(
        await Effect.runPromise(KiloModels.embeddingModels({ server: redirect.url.origin }).pipe(Effect.flip)),
      ).toEqual({ kind: "network" })
      expect(backend.requests).toHaveLength(before)
    } finally {
      redirect.stop(true)
    }
  })
})

describe("KiloDefaults", () => {
  test("reads personal, team, and anonymous defaults and strips optional kilo/ prefix", async () => {
    using backend = fixture()
    expect(await Effect.runPromise(KiloDefaults.get({ server: backend.url }))).toBe("kilo-auto/free")
    expect(await Effect.runPromise(KiloDefaults.get({ server: backend.url, token: "token" }))).toBe(
      "kilo-auto/frontier",
    )
    expect(
      await Effect.runPromise(
        KiloDefaults.get({ server: backend.url, token: "token", organizationID: "selected" }),
      ),
    ).toBe("anthropic/claude-sonnet-4.6")
    backend.state.defaultsStatus = 500
    expect(await Effect.runPromise(KiloDefaults.get({ server: backend.url }))).toBe("kilo-auto/free")
    // v1 `api/constants.ts`: the signed-in fallback is the free router too.
    expect(await Effect.runPromise(KiloDefaults.get({ server: backend.url, token: "token" }))).toBe("kilo-auto/free")
  })

  for (const defaults of [
    { name: "empty", status: 200, body: {} },
    { name: "null", status: 200, body: { defaultModel: null } },
    { name: "malformed", status: 200, body: { defaultModel: 123 } },
    { name: "unavailable", status: 503, body: {} },
  ]) {
    test(`leaves an ${defaults.name} team default unset instead of selecting the personal fallback`, async () => {
      using backend = fixture()
      backend.state.teamDefaults = defaults.body
      backend.state.teamDefaultsStatus = defaults.status
      expect(
        await Effect.runPromise(KiloDefaults.get({ server: backend.url, token: "token", organizationID: "selected" })),
      ).toBeUndefined()
      expect(backend.requests.at(-1)).toMatchObject({
        path: "/api/organizations/selected/defaults",
        authorization: "Bearer token",
      })
    })
  }
})
