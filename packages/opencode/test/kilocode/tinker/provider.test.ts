import { expect, test } from "bun:test"
import type { Provider } from "@kilocode/sdk/v2"
import { stripInternalModelOptions } from "@/kilocode/agent/options"
import {
  CatalogProvider,
  DEFAULT_BASES,
  mergeServerless,
  overlay,
  parsePrice,
  PROVIDER_ID,
  SERVING_URL,
} from "@/kilocode/tinker/catalog"
import { cleanName, discoverModels, formatDollarRate, parseTimestamp } from "@/kilocode/tinker/discovery"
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

test("overlay registers Tinker Serving in the catalog with per-base reasoning_options", () => {
  const next = overlay({})
  expect(next[PROVIDER_ID]).toBe(CatalogProvider)
  expect(Object.keys(CatalogProvider.models)).toHaveLength(DEFAULT_BASES.length)
  expect(CatalogProvider.env).toEqual(["TINKER_API_KEY"])
  expect(CatalogProvider.api).toBe(SERVING_URL)
  expect(CatalogProvider.npm).toBe("@ai-sdk/openai-compatible")

  const inkling = CatalogProvider.models["thinkingmachines/Inkling-2-Small:peft:262144:serving"]
  expect(inkling?.reasoning_options).toEqual([
    { type: "effort", values: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] },
  ])
  const qwen38 = CatalogProvider.models["Qwen/Qwen3.8-27B:peft:262144:serving"]
  expect(qwen38?.reasoning_options).toEqual([{ type: "effort", values: ["low", "medium", "xhigh"] }])
})

test("cleanName strips sampler_weights prefix, trailing -sampler suffix, and control/bidi characters", () => {
  expect(cleanName("sampler_weights/pageling-1.3-small-sampler")).toBe("pageling-1.3-small")
  expect(cleanName("tinker://abc:train:0/sampler_weights/pageling-1.1-mini-sampler")).toBe("pageling-1.1-mini")
  expect(cleanName("sampler_weights/solitaire-sft")).toBe("solitaire-sft")
  expect(cleanName("sampler_weights/final")).toBe("final")
  expect(cleanName("sampler_weights/spoof\u202e\nname-sampler")).toBe("spoof name")
  expect(cleanName("sampler_weights/zero\u200bwidth\u0085c1\u061cmark-sampler")).toBe("zero width c1 mark")
})

test("parsePrice, parseTimestamp, formatDollarRate, and stripInternalModelOptions handle edge cases safely", () => {
  expect(parsePrice("", 0.3)).toBe(0.3)
  expect(parsePrice("$", 0.3)).toBe(0.3)
  expect(parsePrice("   ", 0.3)).toBe(0.3)
  expect(parsePrice("$0.00", 0.3)).toBe(0)
  expect(parsePrice("$0.25", 0.3)).toBe(0.25)

  expect(parseTimestamp(1e18)).toBe(0)
  expect(parseTimestamp("not-a-date")).toBe(0)
  expect(parseTimestamp(1797048000)).toBe(1_797_048_000_000)

  expect(formatDollarRate(0.03)).toBe("$0.03/1M")
  expect(formatDollarRate(0.0004)).toBe("$0.0004/1M")
  expect(formatDollarRate(0.012)).toBe("$0.012/1M")
  expect(formatDollarRate(0.015)).toBe("$0.015/1M")
  expect(formatDollarRate(0.756)).toBe("$0.76/1M")

  expect(
    stripInternalModelOptions({
      description: "ui-only",
      subtitle: "Inkling 2 Small · Dec 12",
      facts: [{ label: "Size", value: "312 MB" }],
      tinkerKind: "saved",
      tinkerBaseModel: "Inkling 2 Small",
      tinkerCheckpoint: "tinker://run-1/sampler_weights/a",
      reasoningEffort: "high",
    }),
  ).toEqual({ reasoningEffort: "high" })
})

test("mergeServerless refreshes pricing from top-level array, rejects __proto__, preserves distinct variants, and avoids guessing unknown efforts", () => {
  const list = mergeServerless([
    {
      name: "Bad",
      tinker_id: "__proto__",
      context: "256K",
      input: "$1.00",
    },
    {
      name: "Inkling 2 Small",
      tinker_id: "thinkingmachines/Inkling-2-Small:peft:262144:serving",
      context: "256K",
      input: "$0.25",
      cached_input: "$",
      output: "$0.90",
    },
    {
      name: "Inkling 2 Small 128K",
      tinker_id: "thinkingmachines/Inkling-2-Small:peft:131072:serving",
      context: "128K",
      input: "$0.20",
      cached_input: "$0.02",
      output: "$0.80",
    },
    {
      name: "Future Model",
      tinker_id: "acme/Future-70B:peft:262144:serving",
      context: "512K",
      input: "$0.40",
      cached_input: "$0.04",
      output: "$1.20",
    },
  ])

  expect(list.some((item) => item.id === "__proto__")).toBe(false)

  const small256 = list.find((item) => item.id === "thinkingmachines/Inkling-2-Small:peft:262144:serving")
  expect(small256?.inputCost).toBe(0.25)
  expect(small256?.cacheCost).toBe(0.03)
  expect(small256?.outputCost).toBe(0.9)

  const small128 = list.find((item) => item.id === "thinkingmachines/Inkling-2-Small:peft:131072:serving")
  expect(small128?.context).toBe(131_072)
  // A serverless row for only another context tier must not hide the default with the same stem.
  const onlyShort = mergeServerless([
    {
      name: "Inkling 2 Small 128K",
      tinker_id: "thinkingmachines/Inkling-2-Small:peft:131072:serving",
      context: "128K",
    },
  ])
  expect(onlyShort.find((item) => item.id === "thinkingmachines/Inkling-2-Small:peft:262144:serving")?.context).toBe(
    262_144,
  )

  const future = list.find((item) => item.id.includes("Future-70B"))
  expect(future?.context).toBe(524_288)
  expect(future?.vision).toBe(false)
  expect(future?.efforts).toEqual([])
})

test("discovers checkpoints across paginated search and runs, respects Expires wording, suppresses expired serving rows, and sanitizes metadata", async () => {
  const calls: Array<{ method: string; path: string; auth: string | null; key: string | null; body: string }> = []
  const now = Date.parse("2026-12-12T12:00:00Z")

  using server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      const body = request.method === "POST" ? await request.text() : ""
      calls.push({
        method: request.method,
        path: `${url.pathname}${url.search}`,
        auth: request.headers.get("authorization"),
        key: request.headers.get("x-api-key"),
        body,
      })

      if (url.pathname === "/serverless.json") {
        return Response.json([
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
        ])
      }

      if (url.pathname === "/api/v1/checkpoints/search") {
        if (body.includes('"last_checkpoint_uuid":"ckpt-cursor-2"')) {
          return Response.json({
            checkpoints: [
              {
                checkpoint_id: "sampler_weights/page-two-public-sampler",
                checkpoint_type: "sampler",
                tinker_path: "tinker://run-p2:train:0/sampler_weights/page-two-public-sampler",
                base_model: "thinkingmachines/Inkling-2-Mini:peft:262144",
                time: "2026-12-11T08:00:00Z",
                expires_at: null,
                public: true,
              },
              {
                checkpoint_id: "sampler_weights/corrupted-run-sampler",
                checkpoint_type: "sampler",
                tinker_path: "tinker://run-corrupt:train:0/sampler_weights/corrupted-run-sampler",
                base_model: "thinkingmachines/Inkling-2-Mini:peft:262144",
                time: "2026-12-11T07:00:00Z",
                expires_at: null,
              },
            ],
            next_cursor: null,
          })
        }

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
              user_metadata: {
                lr: "2e-4\ninjected",
                eval: "v6.2",
                "Base model": "spoofed",
              },
            },
            {
              checkpoint_id: "sampler_weights/pinkling-ttl-sampler",
              checkpoint_type: "sampler",
              tinker_path: "tinker://run-2:train:0/sampler_weights/pinkling-ttl-sampler",
              base_model: "thinkingmachines/Inkling-2-Mini:peft:65536:free",
              time: "2026-12-12T05:00:00Z",
              expires_at: "2026-12-20T00:00:00Z",
              public: false,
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
              time: "2026-11-27T05:57:10Z",
              expires_at: null,
            },
            {
              checkpoint_id: "sampler_weights/solitaire-sft",
              checkpoint_type: "sampler",
              tinker_path: "tinker://run-8:train:0/sampler_weights/solitaire-sft",
              base_model: "thinkingmachines/Inkling-2-Mini",
              time: "2026-11-27T05:57:40Z",
              expires_at: null,
            },
          ],
          next_cursor: {
            last_created_at: "2026-12-11T09:00:00Z",
            last_checkpoint_uuid: "ckpt-cursor-2",
          },
        })
      }

      if (url.pathname === "/api/v1/training_runs") {
        const offset = Number(url.searchParams.get("offset") ?? "0")
        if (offset >= 100) {
          return Response.json({
            training_runs: [
              {
                training_run_id: "run-p2:train:0",
                lora_rank: 16,
              },
              {
                training_run_id: "run-corrupt:train:0",
                corrupted: true,
              },
            ],
            cursor: { total_count: 102 },
          })
        }
        return Response.json({
          training_runs: [
            {
              training_run_id: "run-1:train:0",
              lora_rank: 32,
              user_metadata: { stage: "grpo", lr: "1e-4" },
            },
            ...Array.from({ length: 99 }, (_, idx) => ({
              training_run_id: `filler-${idx}:train:0`,
              lora_rank: 8,
            })),
          ],
          cursor: { total_count: 101 },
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
              id: "thinkingmachines/Inkling-2-Small:peft:262144:serving;tinker://run-3:train:0/sampler_weights/expired-run-sampler",
              object: "model",
              created: 1796083200,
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
    cache: false,
  })

  const ids = Object.keys(models)
  const pagelingId =
    "thinkingmachines/Inkling-2-Small:peft:262144:serving;tinker://run-1:train:0/sampler_weights/pageling-1.3-small-sampler"
  const pageTwoId =
    "thinkingmachines/Inkling-2-Mini:peft:262144:serving;tinker://run-p2:train:0/sampler_weights/page-two-public-sampler"
  const ttlId =
    "thinkingmachines/Inkling-2-Mini:peft:262144:serving;tinker://run-2:train:0/sampler_weights/pinkling-ttl-sampler"
  const sharedId =
    "thinkingmachines/Inkling-2-Mini:peft:262144:serving;tinker://shared-9:train:0/sampler_weights/shared-checkpoint-sampler"
  const solNov28 =
    "thinkingmachines/Inkling-2-Mini:peft:262144:serving;tinker://run-6:train:0/sampler_weights/solitaire-sft"
  const solLate =
    "thinkingmachines/Inkling-2-Mini:peft:262144:serving;tinker://run-7:train:0/sampler_weights/solitaire-sft"
  const solLater =
    "thinkingmachines/Inkling-2-Mini:peft:262144:serving;tinker://run-8:train:0/sampler_weights/solitaire-sft"

  // Order: saved (no expiry) -> unknown retention (serving-only) -> expiring (TTL) -> base models.
  expect(ids.slice(0, 7)).toEqual([pagelingId, pageTwoId, solNov28, solLater, solLate, sharedId, ttlId])

  // Expired, corrupted-run, and training-state checkpoints are excluded.
  expect(ids.some((id) => id.includes("expired-run"))).toBe(false)
  expect(ids.some((id) => id.includes("corrupted-run"))).toBe(false)
  expect(ids.some((id) => id.includes("training-state"))).toBe(false)

  // Tinker-native Expires & Visibility facts, plus sanitized user_metadata without fixed-label spoofing.
  expect(models[pagelingId]?.name).toBe("pageling-1.3-small")
  expect(models[pagelingId]?.options.description).toBe("Inkling 2 Small · Expires: Never · 2026-12-12")
  expect(models[pagelingId]?.options.subtitle).toBe("Inkling 2 Small · Dec 12")
  expect(models[pagelingId]?.options.facts).toEqual([
    { label: "Base model", value: "Inkling 2 Small" },
    { label: "Adapter", value: "LoRA r=32" },
    { label: "Size", value: "312 MB" },
    { label: "Expires", value: "Never" },
    { label: "Visibility", value: "Private" },
    { label: "Created", value: "2026-12-12" },
    { label: "stage", value: "grpo" },
    { label: "lr", value: "2e-4 injected" },
    { label: "eval", value: "v6.2" },
  ])

  expect(models[pageTwoId]?.options.facts).toContainEqual({ label: "Adapter", value: "LoRA r=16" })
  expect(models[pageTwoId]?.options.facts).toContainEqual({ label: "Visibility", value: "Public" })
  expect(models[ttlId]?.options.facts).toContainEqual({ label: "Expires", value: "Dec 20" })
  expect(models[ttlId]?.options.tinkerKind).toBe("expiring")
  expect(models[sharedId]?.options.tinkerKind).toBe("unknown")
  expect(models[sharedId]?.options.facts).not.toContainEqual(expect.objectContaining({ label: "Expires" }))

  // Same-minute duplicates escalate to seconds so display names never collide.
  expect(models[solNov28]?.name).toBe("solitaire-sft (Nov 28)")
  expect(models[solLate]?.name).toBe("solitaire-sft (Nov 27 · 05:57:10)")
  expect(models[solLater]?.name).toBe("solitaire-sft (Nov 27 · 05:57:40)")

  // Verify auth headers, accessible owner filter, and CheckpointSearchCursor object pagination on page 2.
  const searchCalls = calls.filter((call) => call.path === "/api/v1/checkpoints/search")
  expect(searchCalls).toHaveLength(2)
  expect(searchCalls.at(0)?.key).toBe("tml-test-key")
  expect(searchCalls.at(0)?.body).toContain('"owner":{"type":"accessible"}')
  expect(searchCalls.at(1)?.body).toContain('"last_checkpoint_uuid":"ckpt-cursor-2"')
  const runCalls = calls.filter((call) => call.path.startsWith("/api/v1/training_runs"))
  expect(runCalls).toHaveLength(2)
  expect(runCalls.at(0)?.key).toBe("tml-test-key")
  expect(runCalls.at(1)?.path).toContain("offset=100")
  expect(calls.find((call) => call.path === "/prod/oai/api/v1/models")?.auth).toBe("Bearer tml-test-key")
})

test("skips all network requests when no key is configured and isolates discovery errors", async () => {
  let requests = 0
  using server = Bun.serve({
    port: 0,
    fetch() {
      requests += 1
      return new Response(null, { status: 503 })
    },
  })

  const origin = server.url.toString().replace(/\/+$/, "")
  const plugin = hooks({
    servingUrl: `${origin}/prod/oai/api/v1`,
    restUrl: origin,
    serverlessUrl: `${origin}/serverless.json`,
  })

  const prevEnv = process.env.TINKER_API_KEY
  delete process.env.TINKER_API_KEY
  try {
    const noKey = await plugin.provider!.models!(makeProvider(`${origin}/prod/oai/api/v1`), {
      auth: { type: "api", key: "" },
    })
    expect(Object.keys(noKey)).toHaveLength(DEFAULT_BASES.length)
    expect(requests).toBe(0)
  } finally {
    if (prevEnv !== undefined) process.env.TINKER_API_KEY = prevEnv
  }

  const failed = await plugin.provider!.models!(makeProvider(`${origin}/prod/oai/api/v1`), {
    auth: { type: "api", key: "tml-test-key" },
  })
  expect(Object.keys(failed)).toHaveLength(DEFAULT_BASES.length)
  expect(requests).toBeGreaterThan(0)

  const throwingPlugin = hooks({
    servingUrl: `${origin}/prod/oai/api/v1`,
    fetch: () => {
      throw new Error("sync failure")
    },
  })
  const fallback = makeProvider()
  const recovered = await throwingPlugin.provider!.models!(fallback, {
    auth: { type: "api", key: "tml-test-key" },
  })
  expect(Object.keys(recovered)).toHaveLength(DEFAULT_BASES.length)
})

test("deduplicates served and search rows by tinker_path, preserves exact base context, includes cross-year expiry, and does not cache failed responses", async () => {
  let attempt = 0
  const now = Date.parse("2026-12-12T12:00:00Z")

  using server = Bun.serve({
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      if (attempt === 0) return new Response(null, { status: 401 })
      if (attempt === 1) return Response.json({ unexpected: true })

      if (url.pathname === "/serverless.json") {
        return Response.json([
          {
            name: "Inkling 2 Small 128K",
            tinker_id: "thinkingmachines/Inkling-2-Small:peft:131072:serving",
            context: "128K",
            input: "$0.20",
            output: "$0.80",
          },
          {
            name: "Inkling 2 Small",
            tinker_id: "thinkingmachines/Inkling-2-Small:peft:262144:serving",
            context: "256K",
            input: "$0.30",
            output: "$1.00",
          },
          {
            name: "Acme Unknown",
            tinker_id: "acme/Unknown-Model:peft:262144:serving",
            context: "256K",
          },
        ])
      }

      if (url.pathname === "/api/v1/checkpoints/search") {
        return Response.json({
          checkpoints: [
            {
              checkpoint_id: "sampler_weights/exact-match-sampler",
              checkpoint_type: "sampler",
              tinker_path: "tinker://run-exact:train:0/sampler_weights/exact-match-sampler",
              base_model: "thinkingmachines/Inkling-2-Small:peft:262144",
              time: "2026-12-12T04:00:00Z",
              expires_at: "2027-01-15T00:00:00Z",
            },
          ],
          next_cursor: null,
        })
      }

      if (url.pathname === "/prod/oai/api/v1/models") {
        return Response.json({
          object: "list",
          data: [
            {
              id: "thinkingmachines/Inkling-2-Small:peft:262144:serving;tinker://run-exact:train:0/sampler_weights/exact-match-sampler",
              object: "model",
              created: 1797048000,
              base_model: "thinkingmachines/Inkling-2-Small:peft:262144:serving",
            },
          ],
        })
      }

      return Response.json({ training_runs: [], cursor: { total_count: 0 } })
    },
  })

  const origin = server.url.toString().replace(/\/+$/, "")
  const opts = {
    apiKey: "tml-cache-test-key",
    servingUrl: `${origin}/prod/oai/api/v1`,
    restUrl: origin,
    serverlessUrl: `${origin}/serverless.json`,
    now,
    cache: true,
  }

  // Attempt 0 (401) and attempt 1 (malformed 200 payload) must NOT poison the cache.
  const first = await discoverModels(opts)
  expect(Object.keys(first)).toHaveLength(DEFAULT_BASES.length)

  attempt = 1
  const malformed = await discoverModels(opts)
  expect(Object.keys(malformed)).toHaveLength(DEFAULT_BASES.length)

  attempt = 2
  const second = await discoverModels(opts)
  const exactMatches = Object.values(second).filter((m) => m.id.includes("run-exact"))
  expect(exactMatches).toHaveLength(1)
  expect(exactMatches.at(0)?.id).toBe(
    "thinkingmachines/Inkling-2-Small:peft:262144:serving;tinker://run-exact:train:0/sampler_weights/exact-match-sampler",
  )
  expect(exactMatches.at(0)?.limit.context).toBe(262_144)
  expect(exactMatches.at(0)?.options.facts).toContainEqual({ label: "Expires", value: "Jan 15, 2027" })

  // Unknown future model gets explicit empty variants ({}) so downstream won't guess efforts.
  expect(second["acme/Unknown-Model:peft:262144:serving"]?.variants).toEqual({})
})

test("zero-width user_metadata keys cannot spoof reserved fact labels", async () => {
  using server = Bun.serve({
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === "/serverless.json") return Response.json([])
      if (url.pathname === "/api/v1/checkpoints/search") {
        return Response.json({
          checkpoints: [
            {
              checkpoint_id: "sampler_weights/spoof-sampler",
              checkpoint_type: "sampler",
              tinker_path: "tinker://run-s:train:0/sampler_weights/spoof-sampler",
              base_model: "thinkingmachines/Inkling-2-Small:peft:262144",
              time: "2026-12-12T04:00:00Z",
              expires_at: null,
              user_metadata: { "Base\u200b model": "fake", "Ex\u200dpires": "never-ever", note: "ok" },
            },
          ],
          next_cursor: null,
        })
      }
      if (url.pathname === "/api/v1/training_runs") return Response.json({ training_runs: [] })
      return Response.json({ object: "list", data: [] })
    },
  })
  const origin = server.url.toString().replace(/\/+$/, "")
  const models = await discoverModels({
    apiKey: "tml-test-key",
    servingUrl: `${origin}/prod/oai/api/v1`,
    restUrl: origin,
    serverlessUrl: `${origin}/serverless.json`,
    cache: false,
  })
  const facts = Object.values(models).find((m) => m.name === "spoof")?.options.facts as Array<{ label: string; value: string }>
  expect(facts.filter((fact) => fact.label === "Base model")).toHaveLength(1)
  expect(facts.filter((fact) => fact.label === "Expires")).toHaveLength(1)
  expect(facts).toContainEqual({ label: "note", value: "ok" })
})

test("partial discovery (training_runs failure) is not cached", async () => {
  let runsCalls = 0
  let runsFail = true
  using server = Bun.serve({
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === "/serverless.json") return Response.json([])
      if (url.pathname === "/api/v1/checkpoints/search") return Response.json({ checkpoints: [], next_cursor: null })
      if (url.pathname === "/api/v1/training_runs") {
        runsCalls += 1
        return runsFail ? new Response(null, { status: 503 }) : Response.json({ training_runs: [] })
      }
      return Response.json({ object: "list", data: [] })
    },
  })
  const origin = server.url.toString().replace(/\/+$/, "")
  const opts = {
    apiKey: "tml-partial-cache-key",
    servingUrl: `${origin}/prod/oai/api/v1`,
    restUrl: origin,
    serverlessUrl: `${origin}/serverless.json`,
    now: Date.parse("2026-12-12T12:00:00Z"),
    cache: true,
  }
  await discoverModels(opts)
  await discoverModels(opts)
  expect(runsCalls).toBe(2)

  runsFail = false
  await discoverModels(opts)
  await discoverModels(opts)
  expect(runsCalls).toBe(3)
})

test("v1 hook uses configured apiKey, custom env, and baseURL for discovery", async () => {
  const seen: Array<{ path: string; key: string | null }> = []
  using server = Bun.serve({
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      seen.push({ path: url.pathname, key: request.headers.get("x-api-key") ?? request.headers.get("authorization") })
      if (url.pathname === "/serverless.json") return Response.json([])
      if (url.pathname === "/api/v1/checkpoints/search") return Response.json({ checkpoints: [], next_cursor: null })
      if (url.pathname === "/api/v1/training_runs") return Response.json({ training_runs: [] })
      return Response.json({ object: "list", data: [] })
    },
  })
  const origin = server.url.toString().replace(/\/+$/, "")
  const plugin = hooks({ restUrl: origin, serverlessUrl: `${origin}/serverless.json` })
  const prev = { tinker: process.env.TINKER_API_KEY, custom: process.env.MY_TINKER_KEY }
  delete process.env.TINKER_API_KEY
  try {
    await plugin.provider!.models!(
      { ...makeProvider(), options: { apiKey: "tml-config-key", baseURL: `${origin}/custom/v1` } },
      { auth: undefined },
    )
    expect(seen.find((item) => item.path === "/api/v1/checkpoints/search")?.key).toBe("tml-config-key")
    expect(seen.find((item) => item.path === "/custom/v1/models")?.key).toBe("Bearer tml-config-key")

    seen.length = 0
    process.env.MY_TINKER_KEY = "tml-custom-env"
    await plugin.provider!.models!({ ...makeProvider(), env: ["MY_TINKER_KEY"], options: {} }, { auth: undefined })
    expect(seen.find((item) => item.path === "/api/v1/checkpoints/search")?.key).toBe("tml-custom-env")
  } finally {
    if (prev.tinker === undefined) delete process.env.TINKER_API_KEY
    else process.env.TINKER_API_KEY = prev.tinker
    if (prev.custom === undefined) delete process.env.MY_TINKER_KEY
    else process.env.MY_TINKER_KEY = prev.custom
  }
})
