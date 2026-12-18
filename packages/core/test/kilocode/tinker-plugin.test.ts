import { afterAll, beforeAll, describe, expect } from "bun:test"
import { Effect } from "effect"
import { Model } from "@opencode-ai/schema/model"
import { Catalog } from "@opencode-ai/core/catalog"
import { EventV2 } from "@opencode-ai/core/event"
import { Integration } from "@opencode-ai/core/integration"
import { DEFAULT_BASES } from "@opencode-ai/core/kilocode/tinker/catalog"
import { applyEntry, makeTinkerPlugin } from "@opencode-ai/core/kilocode/tinker/plugin"
import { PluginV2 } from "@opencode-ai/core/plugin"
import { PluginHost } from "@opencode-ai/core/plugin/host"
import { ProviderPlugins } from "@opencode-ai/core/plugin/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "../plugin/fixture"

const it = testEffect(PluginTestLayer)
const tinker = ProviderV2.ID.make("tinker")
const CHECKPOINT =
  "thinkingmachines/Inkling-2-Small:peft:262144:serving;tinker://run-1:train:0/sampler_weights/pageling-1.3-small-sampler"

const requests: Array<{ path: string; key: string | null; auth: string | null }> = []
let server: ReturnType<typeof Bun.serve>
let origin = ""

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      requests.push({
        path: url.pathname,
        key: request.headers.get("x-api-key"),
        auth: request.headers.get("authorization"),
      })
      if (url.pathname === "/serverless.json") return Response.json([])
      if (url.pathname === "/api/v1/checkpoints/search") {
        return Response.json({
          checkpoints: [
            {
              checkpoint_id: "sampler_weights/pageling-1.3-small-sampler",
              checkpoint_type: "sampler",
              tinker_path: "tinker://run-1:train:0/sampler_weights/pageling-1.3-small-sampler",
              base_model: "thinkingmachines/Inkling-2-Small:peft:262144",
              time: "2026-12-12T04:00:00Z",
              expires_at: null,
              size_bytes: 536_870_912,
              public: false,
            },
          ],
          next_cursor: null,
        })
      }
      if (url.pathname === "/api/v1/training_runs") {
        return Response.json({
          training_runs: [{ training_run_id: "run-1:train:0", lora_rank: 32 }],
        })
      }
      if (url.pathname === "/serve/v1/models") return Response.json({ object: "list", data: [] })
      return new Response("not found", { status: 404 })
    },
  })
  origin = server.url.toString().replace(/\/+$/, "")
})

afterAll(() => {
  void server.stop(true)
})

const plugin = () =>
  makeTinkerPlugin({
    servingUrl: `${origin}/serve/v1`,
    restUrl: origin,
    serverlessUrl: `${origin}/serverless.json`,
    now: Date.UTC(2026, 11, 17),
    cache: false,
    fetch: (input, init) => fetch(input, init),
  })

const tinkerModels = Effect.fn(function* () {
  const catalog = yield* Catalog.Service
  return (yield* catalog.model.all()).filter((model) => model.providerID === tinker)
})

const checkpoint = Effect.fn(function* () {
  const catalog = yield* Catalog.Service
  return yield* catalog.model.get(tinker, ModelV2.ID.make(CHECKPOINT))
})

const addPlugin = Effect.fn(function* () {
  const host = yield* PluginHost.make(yield* PluginV2.Service)
  const events = yield* EventV2.Service
  const integration = yield* Integration.Service
  yield* plugin()
    .effect(host)
    .pipe(Effect.provideService(EventV2.Service, events), Effect.provideService(Integration.Service, integration))
})

function withEnv<A, E, R>(value: string | undefined, effect: () => Effect.Effect<A, E, R>) {
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      const previous = process.env.TINKER_API_KEY
      if (value === undefined) delete process.env.TINKER_API_KEY
      else process.env.TINKER_API_KEY = value
      return previous
    }),
    effect,
    (previous) =>
      Effect.sync(() => {
        if (previous === undefined) delete process.env.TINKER_API_KEY
        else process.env.TINKER_API_KEY = previous
      }),
  )
}

function eventually<A, R>(
  effect: Effect.Effect<A, never, R>,
  done: (value: A) => boolean,
  remaining = 2000,
): Effect.Effect<A, Error, R> {
  return Effect.gen(function* () {
    const value = yield* effect
    if (done(value)) return value
    if (remaining === 0) return yield* Effect.fail(new Error("Timed out waiting for Tinker catalog reload"))
    yield* Effect.promise(() => Bun.sleep(1))
    return yield* eventually(effect, done, remaining - 1)
  })
}

describe("Tinker v2 plugin", () => {
  it.effect("is registered with the v2 provider plugins", () =>
    Effect.sync(() => expect(ProviderPlugins.map((item) => item.id)).toContain(PluginV2.ID.make("tinker"))),
  )

  it.effect("registers key and env methods and seeds base serving models without a key or network calls", () =>
    withEnv(undefined, () =>
      Effect.gen(function* () {
        requests.length = 0
        yield* addPlugin()

        const integration = yield* Integration.Service
        const info = yield* integration.get(Integration.ID.make("tinker"))
        expect(info?.name).toBe("Tinker")
        expect(info?.methods).toEqual(
          expect.arrayContaining([{ type: "key" }, { type: "env", names: ["TINKER_API_KEY"] }]),
        )

        const catalog = yield* Catalog.Service
        const provider = yield* catalog.provider.get(tinker)
        expect(provider?.name).toBe("Tinker")
        expect(provider?.api).toMatchObject({ type: "aisdk", package: "@ai-sdk/openai-compatible" })

        const models = yield* tinkerModels()
        expect(models).toHaveLength(DEFAULT_BASES.length)
        const glm = models.find((model) => model.id === "zai-org/GLM-5.3:peft:262144:serving")
        expect(glm?.variants.map((variant) => ({ ...variant, id: String(variant.id) }))).toEqual([
          { id: "low", headers: {}, body: { reasoning_effort: "low" } },
          { id: "high", headers: {}, body: { reasoning_effort: "high" } },
          { id: "max", headers: {}, body: { reasoning_effort: "max" } },
        ])
        expect(glm?.capabilities.input).toEqual(["text"])
        expect(glm?.cost.at(0)?.cache.read).toBe(0.756)
        expect(glm?.description).toBe("Tinker Serving base model")
        expect(glm?.subtitle).toBe("Base serving model")
        expect(glm?.facts).toEqual([
          { label: "Cache read", value: "$0.76/1M" },
          { label: "Vision", value: "Text only" },
        ])
        expect(requests).toHaveLength(0)
      }),
    ),
  )

  it.effect("discovers checkpoints with TINKER_API_KEY using the configured serving URL", () =>
    withEnv("tml-env-key", () =>
      Effect.gen(function* () {
        requests.length = 0
        yield* addPlugin()

        const model = yield* checkpoint()
        expect(model?.name).toBe("pageling-1.3-small")
        expect({ ...model?.api, id: String(model?.api.id) }).toMatchObject({
          id: CHECKPOINT,
          type: "aisdk",
          package: "@ai-sdk/openai-compatible",
          url: `${origin}/serve/v1`,
        })
        expect(model?.capabilities.input).toEqual(["text", "image"])
        expect(model?.variants.map((variant) => String(variant.id))).toEqual([
          "none",
          "minimal",
          "low",
          "medium",
          "high",
          "xhigh",
          "max",
        ])
        expect(model?.limit).toEqual({ context: 262_144, output: 65_536 })
        expect(model?.description).toBe("Inkling 2 Small · Expires: Never · 2026-12-12")
        expect(model?.subtitle).toBe("Inkling 2 Small · Dec 12")
        expect(model?.facts).toEqual([
          { label: "Base model", value: "Inkling 2 Small" },
          { label: "Adapter", value: "LoRA r=32" },
          { label: "Size", value: "512 MB" },
          { label: "Expires", value: "Never" },
          { label: "Visibility", value: "Private" },
          { label: "Created", value: "2026-12-12" },
        ])
        expect(requests.find((item) => item.path === "/api/v1/checkpoints/search")?.key).toBe("tml-env-key")
        expect(requests.find((item) => item.path === "/serve/v1/models")?.auth).toBe("Bearer tml-env-key")
      }),
    ),
  )

  it.effect("never sends a config-supplied apiKey during discovery", () =>
    withEnv(undefined, () =>
      Effect.gen(function* () {
        requests.length = 0
        const catalog = yield* Catalog.Service
        yield* catalog.transform((draft) => {
          draft.provider.update(tinker, (provider) => {
            provider.request.body.apiKey = "tml-config-key"
          })
        })
        yield* addPlugin()

        expect(yield* checkpoint()).toBeUndefined()
        expect(requests).toHaveLength(0)
      }),
    ),
  )

  it.effect("reloads the catalog with checkpoints when a Tinker API key is connected", () =>
    withEnv(undefined, () =>
      Effect.gen(function* () {
        yield* addPlugin()

        expect(yield* checkpoint()).toBeUndefined()

        const integration = yield* Integration.Service
        yield* integration.connection.key({
          integrationID: Integration.ID.make("tinker"),
          label: "Tinker",
          key: "tml-stored-key",
        })

        const model = yield* eventually(checkpoint(), (value) => value !== undefined)
        expect(model?.name).toBe("pageling-1.3-small")
        expect(requests.some((item) => item.key === "tml-stored-key")).toBe(true)
      }),
    ),
  )

  it.effect("applyEntry copies facts and clears absent display metadata on reload", () =>
    Effect.sync(() => {
      expect(ModelV2.Fact).toBe(Model.Fact)
      const base = DEFAULT_BASES.at(0)
      if (!base) throw new Error("expected default Tinker base")
      const draft = {
        ...ModelV2.Info.empty(tinker, ModelV2.ID.make(base.id)),
        variants: [],
        cost: [],
        capabilities: { tools: false, input: [], output: [] },
        request: { headers: {}, body: {} },
        time: { released: 0 },
        description: "stale description",
        subtitle: "stale subtitle",
        facts: [{ label: "Stale", value: "yes" }],
      }
      const facts = [{ label: "Vision", value: "Supported" }]
      applyEntry(draft, {
        id: base.id,
        name: base.name,
        base,
        kind: "base",
        description: "Base model",
        subtitle: "Serverless",
        facts,
        releaseDate: "",
      })
      expect(draft.description).toBe("Base model")
      expect(draft.subtitle).toBe("Serverless")
      expect(draft.facts).toEqual([{ label: "Vision", value: "Supported" }])
      expect(draft.facts).not.toBe(facts)
      expect(draft.facts?.at(0)).not.toBe(facts.at(0))

      applyEntry(draft, {
        id: base.id,
        name: base.name,
        base,
        kind: "base",
        description: "",
        subtitle: "",
        facts: [],
        releaseDate: "",
      })
      expect(draft.description).toBeUndefined()
      expect(draft.subtitle).toBeUndefined()
      expect(draft.facts).toBeUndefined()
      expect("description" in draft).toBe(false)
      expect("subtitle" in draft).toBe(false)
      expect("facts" in draft).toBe(false)
    }),
  )
})
