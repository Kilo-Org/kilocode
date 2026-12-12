import { expect, test } from "bun:test"
import type { Provider } from "@kilocode/sdk/v2"
import {
  CatalogProvider,
  DEFAULT_BASES,
  mergeServerless,
  overlay,
  PROVIDER_ID,
  SERVING_URL,
} from "@/kilocode/tinker/catalog"
import { cleanName, discoverModels } from "@/kilocode/tinker/discovery"
import { hooks } from "@/kilocode/tinker/provider"

function makeProvider(baseURL = SERVING_URL): Provider {
  return {
    id: PROVIDER_ID,
    name: "Tinker",
    source: "api",
    env: ["TINKER_API_KEY"],
    options: { baseURL },
    models: {},
  }
}

test("overlay registers Tinker Serving in the catalog with all 7 beta base models", () => {
  const next = overlay({})
  expect(next[PROVIDER_ID]).toBe(CatalogProvider)
  expect(Object.keys(CatalogProvider.models)).toHaveLength(DEFAULT_BASES.length)
  expect(CatalogProvider.env).toEqual(["TINKER_API_KEY"])
  expect(CatalogProvider.api).toBe(SERVING_URL)
  expect(CatalogProvider.npm).toBe("@ai-sdk/openai-compatible")
})

test("cleanName strips sampler_weights prefix and trailing -sampler suffix", () => {
  expect(cleanName("sampler_weights/pageling-1.3-small-sampler")).toBe("pageling-1.3-small")
  expect(cleanName("tinker://abc:train:0/sampler_weights/pageling-1.1-mini-sampler")).toBe("pageling-1.1-mini")
  expect(cleanName("sampler_weights/solitaire-sft")).toBe("solitaire-sft")
  expect(cleanName("sampler_weights/final")).toBe("final")
})

test("mergeServerless refreshes pricing and adds new serving base models while preserving known capabilities", () => {
  const list = mergeServerless({
    models: [
      {
        name: "Inkling 2 Small",
        tinker_id: "thinkingmachines/Inkling-2-Small:peft:262144:serving",
        context: "256K",
        input: "$0.25",
        cached_input: "$0.025",
        output: "$0.90",
      },
      {
        name: "Inkling 3 Preview",
        tinker_id: "thinkingmachines/Inkling-3-Preview:peft:524288:serving",
        context: "512K",
        input: "$0.40",
        cached_input: "$0.04",
        output: "$1.20",
      },
    ],
  })

  const small = list.find((item) => item.id.includes("Inkling-2-Small"))
  expect(small?.inputCost).toBe(0.25)
  expect(small?.outputCost).toBe(0.9)
  expect(small?.vision).toBe(true)
  expect(small?.efforts).toContain("minimal")

  const preview = list.find((item) => item.id.includes("Inkling-3-Preview"))
  expect(preview?.context).toBe(524_288)
  expect(preview?.vision).toBe(true)
  expect(list.length).toBe(DEFAULT_BASES.length + 1)
})

test("discovers permanent and TTL checkpoints, filters expired and unsupported models, and disambiguates duplicates", async () => {
  const calls: Array<{ method: string; path: string; auth: string | null; key: string | null }> = []
  const now = Date.parse("2026-12-12T12:00:00Z")

  using server = Bun.serve({
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      calls.push({
        method: request.method,
        path: url.pathname,
        auth: request.headers.get("authorization"),
        key: request.headers.get("x-api-key"),
      })

      if (url.pathname === "/serverless.json") {
        return Response.json({
          models: [
            {
              name: "Inkling 2 Small",
              tinker_id: "thinkingmachines/Inkling-2-Small:peft:262144:serving",
              context: "256K",
              input: "$0.30",
              cached_input: "$0.03",
              output: "$1.00",
            },
            {
              name: "Inkling 2 Mini",
              tinker_id: "thinkingmachines/Inkling-2-Mini:peft:262144:serving",
              context: "256K",
              input: "$0.15",
              cached_input: "$0.015",
              output: "$0.50",
            },
          ],
        })
      }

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
              size_bytes: 326_880_055,
              public: false,
              user_metadata: { lr: "2e-4", eval: "v6.2" },
            },
            {
              checkpoint_id: "sampler_weights/pinkling-ttl-sampler",
              checkpoint_type: "sampler",
              tinker_path: "tinker://run-2:train:0/sampler_weights/pinkling-ttl-sampler",
              base_model: "thinkingmachines/Inkling-2-Mini:peft:65536:free",
              time: "2026-12-12T05:00:00Z",
              expires_at: "2026-12-20T00:00:00Z",
            },
            {
              checkpoint_id: "sampler_weights/expired-run-sampler",
              checkpoint_type: "sampler",
              tinker_path: "tinker://run-3:train:0/sampler_weights/expired-run-sampler",
              base_model: "thinkingmachines/Inkling-2-Small:peft:262144",
              time: "2026-12-01T00:00:00Z",
              expires_at: "2026-12-10T00:00:00Z",
            },
            {
              checkpoint_id: "weights/training-state",
              checkpoint_type: "training",
              tinker_path: "tinker://run-4:train:0/weights/training-state",
              base_model: "thinkingmachines/Inkling-2-Small:peft:262144",
              time: "2026-12-12T00:00:00Z",
              expires_at: null,
            },
            {
              checkpoint_id: "sampler_weights/unsupported-base",
              checkpoint_type: "sampler",
              tinker_path: "tinker://run-5:train:0/sampler_weights/unsupported-base",
              base_model: "meta-llama/Llama-3.1-8B",
              time: "2026-12-12T00:00:00Z",
              expires_at: null,
            },
            {
              checkpoint_id: "sampler_weights/solitaire-sft",
              checkpoint_type: "sampler",
              tinker_path: "tinker://run-6:train:0/sampler_weights/solitaire-sft",
              base_model: "thinkingmachines/Inkling-2-Mini",
              time: "2026-11-28T03:00:00Z",
              expires_at: null,
            },
            {
              checkpoint_id: "sampler_weights/solitaire-sft",
              checkpoint_type: "sampler",
              tinker_path: "tinker://run-7:train:0/sampler_weights/solitaire-sft",
              base_model: "thinkingmachines/Inkling-2-Mini",
              time: "2026-11-27T05:57:00Z",
              expires_at: null,
            },
            {
              checkpoint_id: "sampler_weights/solitaire-sft",
              checkpoint_type: "sampler",
              tinker_path: "tinker://run-8:train:0/sampler_weights/solitaire-sft",
              base_model: "thinkingmachines/Inkling-2-Mini",
              time: "2026-11-27T04:10:00Z",
              expires_at: null,
            },
          ],
          next_cursor: null,
        })
      }

      if (url.pathname === "/api/v1/training_runs") {
        return Response.json({
          training_runs: [
            {
              training_run_id: "run-1:train:0",
              lora_rank: 32,
              user_metadata: { stage: "grpo", lr: "1e-4" },
            },
          ],
        })
      }

      if (url.pathname === "/prod/oai/api/v1/models") {
        return Response.json({
          object: "list",
          data: [
            {
              id: "thinkingmachines/Inkling-2-Small:peft:262144:serving;tinker://run-1:train:0/sampler_weights/pageling-1.3-small-sampler",
              object: "model",
              created: 1797048000,
              base_model: "thinkingmachines/Inkling-2-Small:peft:262144:serving",
            },
            {
              id: "thinkingmachines/Inkling-2-Mini:peft:262144:serving;tinker://shared-9:train:0/sampler_weights/shared-checkpoint-sampler",
              object: "model",
              created: 1797050000,
              base_model: "thinkingmachines/Inkling-2-Mini:peft:262144:serving",
            },
          ],
        })
      }

      return new Response("not found", { status: 404 })
    },
  })

  const origin = server.url.toString().replace(/\/+$/, "")
  const models = await discoverModels({
    apiKey: "tml-test-key",
    servingUrl: `${origin}/prod/oai/api/v1`,
    restUrl: origin,
    serverlessUrl: `${origin}/serverless.json`,
    now,
  })

  const ids = Object.keys(models)
  const pagelingId =
    "thinkingmachines/Inkling-2-Small:peft:262144:serving;tinker://run-1:train:0/sampler_weights/pageling-1.3-small-sampler"
  const ttlId =
    "thinkingmachines/Inkling-2-Mini:peft:262144:serving;tinker://run-2:train:0/sampler_weights/pinkling-ttl-sampler"
  const sharedId =
    "thinkingmachines/Inkling-2-Mini:peft:262144:serving;tinker://shared-9:train:0/sampler_weights/shared-checkpoint-sampler"
  const solNov28 =
    "thinkingmachines/Inkling-2-Mini:peft:262144:serving;tinker://run-6:train:0/sampler_weights/solitaire-sft"
  const solNov27Late =
    "thinkingmachines/Inkling-2-Mini:peft:262144:serving;tinker://run-7:train:0/sampler_weights/solitaire-sft"
  const solNov27Early =
    "thinkingmachines/Inkling-2-Mini:peft:262144:serving;tinker://run-8:train:0/sampler_weights/solitaire-sft"

  // Permanent checkpoints appear before TTL checkpoints, which appear before base models.
  expect(ids.slice(0, 6)).toEqual([pagelingId, solNov28, solNov27Late, solNov27Early, ttlId, sharedId])

  // Expired, training-only, and non-serving-base checkpoints are excluded.
  expect(ids.some((id) => id.includes("expired-run"))).toBe(false)
  expect(ids.some((id) => id.includes("training-state"))).toBe(false)
  expect(ids.some((id) => id.includes("unsupported-base"))).toBe(false)

  // Naming cleanup, subtitle, structured facts, and duplicate disambiguation.
  expect(models[pagelingId]?.name).toBe("pageling-1.3-small")
  expect(models[pagelingId]?.options.description).toBe("Inkling 2 Small · Permanent · 2026-12-12")
  expect(models[pagelingId]?.options.subtitle).toBe("Inkling 2 Small · Dec 12")
  expect(models[pagelingId]?.options.facts).toEqual([
    { label: "Base model", value: "Inkling 2 Small" },
    { label: "Adapter", value: "LoRA r=32" },
    { label: "Size", value: "312 MB" },
    { label: "Retention", value: "Permanent · Private" },
    { label: "Saved", value: "2026-12-12" },
    { label: "stage", value: "grpo" },
    { label: "lr", value: "2e-4" },
    { label: "eval", value: "v6.2" },
  ])
  expect(models[pagelingId]?.options.tinkerKind).toBe("permanent")
  expect(models[ttlId]?.name).toBe("pinkling-ttl")
  expect(models[ttlId]?.options.tinkerKind).toBe("ttl")
  expect(models[sharedId]?.name).toBe("shared-checkpoint")
  expect(models[solNov28]?.name).toBe("solitaire-sft (Nov 28)")
  expect(models[solNov27Late]?.name).toBe("solitaire-sft (Nov 27 · 05:57)")
  expect(models[solNov27Early]?.name).toBe("solitaire-sft (Nov 27 · 04:10)")

  // Inherited base model capabilities and reasoning effort variants.
  expect(models[pagelingId]?.capabilities.input.image).toBe(true)
  expect(models[pagelingId]?.capabilities.interleaved).toEqual({ field: "reasoning_content" })
  expect(Object.keys(models[pagelingId]?.variants ?? {})).toEqual([
    "none",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
  ])

  const glm = models["zai-org/GLM-5.3:peft:262144:serving"]
  expect(glm?.capabilities.input.image).toBe(false)
  expect(Object.keys(glm?.variants ?? {})).toEqual(["low", "high", "max"])

  const qwen38 = models["Qwen/Qwen3.8-27B:peft:262144:serving"]
  expect(Object.keys(qwen38?.variants ?? {})).toEqual(["low", "medium", "xhigh"])

  // Verify auth headers sent to each endpoint.
  expect(calls.find((call) => call.path === "/api/v1/checkpoints/search")?.key).toBe("tml-test-key")
  expect(calls.find((call) => call.path === "/prod/oai/api/v1/models")?.auth).toBe("Bearer tml-test-key")
})

test("falls back to base serving models when API endpoints fail or credentials are missing", async () => {
  using server = Bun.serve({
    port: 0,
    fetch() {
      return new Response(null, { status: 503 })
    },
  })

  const origin = server.url.toString().replace(/\/+$/, "")
  const plugin = hooks({
    restUrl: origin,
    serverlessUrl: `${origin}/serverless.json`,
  })

  const failed = await plugin.provider!.models!(makeProvider(`${origin}/prod/oai/api/v1`), {
    auth: { type: "api", key: "tml-test-key" },
  })
  expect(Object.keys(failed)).toHaveLength(DEFAULT_BASES.length)

  const noKey = await plugin.provider!.models!(makeProvider(`${origin}/prod/oai/api/v1`), {
    auth: { type: "api", key: "" },
  })
  expect(Object.keys(noKey)).toHaveLength(DEFAULT_BASES.length)
})
