import type { Model } from "@kilocode/sdk/v2"
import type { Provider } from "@opencode-ai/core/models-dev"

export const PROVIDER_ID = "tinker"
export const SERVING_URL = "https://serving.thinkingmachines.dev/prod/oai/api/v1"
export const REST_URL = "https://tinker.thinkingmachines.dev/services/tinker-prod"
export const SERVERLESS_URL = "https://tinker-docs.thinkingmachines.ai/tinker/serverless.json"

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"])

export type BaseSpec = {
  readonly id: string
  readonly name: string
  readonly family: string
  readonly context: number
  readonly output: number
  readonly inputCost: number
  readonly cacheCost: number
  readonly outputCost: number
  readonly vision: boolean
  readonly efforts: readonly string[]
}

const INKLING_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const
const GLM_EFFORTS = ["low", "high", "max"] as const
const QWEN4_EFFORTS = ["low", "high", "xhigh"] as const
const QWEN38_EFFORTS = ["low", "medium", "xhigh"] as const

export const DEFAULT_BASES: readonly BaseSpec[] = [
  {
    id: "thinkingmachines/Inkling-2-Small:peft:262144:serving",
    name: "Inkling 2 Small",
    family: "inkling-2",
    context: 262_144,
    output: 65_536,
    inputCost: 0.3,
    cacheCost: 0.03,
    outputCost: 1.0,
    vision: true,
    efforts: INKLING_EFFORTS,
  },
  {
    id: "thinkingmachines/Inkling-2-Mini:peft:262144:serving",
    name: "Inkling 2 Mini",
    family: "inkling-2",
    context: 262_144,
    output: 65_536,
    inputCost: 0.15,
    cacheCost: 0.015,
    outputCost: 0.5,
    vision: true,
    efforts: INKLING_EFFORTS,
  },
  {
    id: "zai-org/GLM-5.3:peft:262144:serving",
    name: "GLM-5.3",
    family: "glm",
    context: 262_144,
    output: 65_536,
    inputCost: 3.78,
    cacheCost: 0.756,
    outputCost: 12.15,
    vision: false,
    efforts: GLM_EFFORTS,
  },
  {
    id: "zai-org/GLM-5.3-Flash:peft:262144:serving",
    name: "GLM-5.3-Flash",
    family: "glm",
    context: 262_144,
    output: 65_536,
    inputCost: 0.6,
    cacheCost: 0.12,
    outputCost: 1.4,
    vision: false,
    efforts: GLM_EFFORTS,
  },
  {
    id: "deepseek-ai/DeepSeek-V4.1-Flash-1017:peft:262144:serving",
    name: "DeepSeek-V4.1-Flash-1017",
    family: "deepseek",
    context: 262_144,
    output: 65_536,
    inputCost: 0.35,
    cacheCost: 0.035,
    outputCost: 1.4,
    vision: false,
    efforts: GLM_EFFORTS,
  },
  {
    id: "Qwen/Qwen4-35B-A3B:peft:262144:serving",
    name: "Qwen4-35B-A3B",
    family: "qwen",
    context: 262_144,
    output: 65_536,
    inputCost: 0.12,
    cacheCost: 0.012,
    outputCost: 0.96,
    vision: false,
    efforts: QWEN4_EFFORTS,
  },
  {
    id: "Qwen/Qwen3.8-27B:peft:262144:serving",
    name: "Qwen3.8-27B",
    family: "qwen",
    context: 262_144,
    output: 65_536,
    inputCost: 0.5,
    cacheCost: 0.1,
    outputCost: 3.5,
    vision: false,
    efforts: QWEN38_EFFORTS,
  },
]

export function stem(id: string): string {
  const idx = id.indexOf(":")
  return (idx >= 0 ? id.slice(0, idx) : id).trim().toLowerCase()
}

export function isSafeId(id: string): boolean {
  return Boolean(id) && !UNSAFE_KEYS.has(id)
}

export function variants(efforts: readonly string[]): Record<string, Record<string, unknown>> {
  return Object.fromEntries(efforts.map((level) => [level, { reasoningEffort: level }]))
}

export function parseContext(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.round(value)
  if (typeof value !== "string") return fallback
  const match = value.trim().match(/^(\d+(?:\.\d+)?)\s*([km])?$/i)
  if (!match) return fallback
  const num = Number(match.at(1))
  if (!Number.isFinite(num) || num <= 0) return fallback
  const unit = match.at(2)?.toLowerCase()
  if (unit === "m") return Math.round(num * 1_048_576)
  if (unit === "k") return Math.round(num * 1_024)
  return Math.round(num)
}

export function parsePrice(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value
  if (typeof value !== "string") return fallback
  const cleaned = value.replace(/[$,\s]/g, "")
  if (!cleaned) return fallback
  const num = Number(cleaned)
  return Number.isFinite(num) && num >= 0 ? num : fallback
}

function defaultSpec(id: string, name: string): BaseSpec {
  const lower = id.toLowerCase()
  const family = lower.includes("inkling")
    ? "inkling-2"
    : lower.includes("glm-")
      ? "glm"
      : lower.includes("deepseek")
        ? "deepseek"
        : lower.includes("qwen")
          ? "qwen"
          : (id.split("/").at(0)?.toLowerCase() ?? "tinker")
  // Avoid guessing unsupported effort ladders for unknown model families — Tinker 400s on invalid values.
  const efforts = lower.includes("inkling-2")
    ? INKLING_EFFORTS
    : lower.includes("glm-5.3") || lower.includes("deepseek-v4.1")
      ? GLM_EFFORTS
      : lower.includes("qwen4-")
        ? QWEN4_EFFORTS
        : lower.includes("qwen3.8-")
          ? QWEN38_EFFORTS
          : []
  return {
    id,
    name,
    family,
    context: 262_144,
    output: 65_536,
    inputCost: 0,
    cacheCost: 0,
    outputCost: 0,
    vision: lower.includes("inkling-2"),
    efforts,
  }
}

export function parseServerless(raw: unknown): { bases: BaseSpec[]; parsed: number } {
  const known = new Map(DEFAULT_BASES.map((item) => [stem(item.id), item]))
  const rows = Array.isArray(raw)
    ? raw
    : raw != null && typeof raw === "object" && "models" in raw && Array.isArray(raw.models)
      ? raw.models
      : undefined
  if (!rows || rows.length === 0) return { bases: [...DEFAULT_BASES], parsed: 0 }

  const out: BaseSpec[] = []
  const seenIds = new Set<string>()
  const seenStems = new Set<string>()
  for (const row of rows) {
    if (row == null || typeof row !== "object") continue
    const id = "tinker_id" in row && typeof row.tinker_id === "string" ? row.tinker_id.trim() : ""
    const name = "name" in row && typeof row.name === "string" ? row.name.trim() : ""
    if (!isSafeId(id) || !name) continue
    if (seenIds.has(id)) continue
    seenIds.add(id)
    const key = stem(id)
    seenStems.add(key)
    const prev = known.get(key) ?? defaultSpec(id, name)
    out.push({
      ...prev,
      id,
      name,
      context: parseContext("context" in row ? row.context : undefined, prev.context),
      inputCost: parsePrice("input" in row ? row.input : undefined, prev.inputCost),
      cacheCost: parsePrice("cached_input" in row ? row.cached_input : undefined, prev.cacheCost),
      outputCost: parsePrice("output" in row ? row.output : undefined, prev.outputCost),
    })
  }
  const parsed = out.length
  for (const item of DEFAULT_BASES) {
    if (!seenIds.has(item.id) && !seenStems.has(stem(item.id))) out.push(item)
  }
  return { bases: out, parsed }
}

export function mergeServerless(raw: unknown): BaseSpec[] {
  return parseServerless(raw).bases
}

export function buildModel(input: {
  id: string
  name: string
  base: BaseSpec
  url: string
  releaseDate?: string
  description?: string
  extra?: Record<string, unknown>
}): Model {
  const base = input.base
  return {
    id: input.id,
    providerID: PROVIDER_ID,
    api: {
      id: input.id,
      url: input.url,
      npm: "@ai-sdk/openai-compatible",
    },
    name: input.name,
    family: base.family,
    capabilities: {
      temperature: true,
      reasoning: true,
      attachment: base.vision,
      toolcall: true,
      input: {
        text: true,
        audio: false,
        image: base.vision,
        video: false,
        pdf: false,
      },
      output: {
        text: true,
        audio: false,
        image: false,
        video: false,
        pdf: false,
      },
      interleaved: {
        field: "reasoning_content",
      },
    },
    cost: {
      input: base.inputCost,
      output: base.outputCost,
      cache: {
        read: base.cacheCost,
        write: 0,
      },
    },
    limit: {
      context: base.context,
      output: base.output,
    },
    status: "active",
    options: {
      ...(input.description ? { description: input.description } : {}),
      ...input.extra,
    },
    headers: {},
    release_date: input.releaseDate ?? "",
    variants: variants(base.efforts),
  }
}

function catalogEntry(base: BaseSpec): Provider["models"][string] {
  return {
    id: base.id,
    name: base.name,
    family: base.family,
    release_date: "",
    attachment: base.vision,
    reasoning: true,
    ...(base.efforts.length > 0 ? { reasoning_options: [{ type: "effort", values: [...base.efforts] }] } : {}),
    temperature: true,
    tool_call: true,
    interleaved: {
      field: "reasoning_content",
    },
    cost: {
      input: base.inputCost,
      output: base.outputCost,
      cache_read: base.cacheCost,
    },
    limit: {
      context: base.context,
      output: base.output,
    },
    modalities: {
      input: base.vision ? ["text", "image"] : ["text"],
      output: ["text"],
    },
  }
}

export const CatalogProvider = {
  id: PROVIDER_ID,
  name: "Tinker",
  description: "Serve your Tinker fine-tuned checkpoints and serverless base models.",
  env: ["TINKER_API_KEY"],
  api: SERVING_URL,
  npm: "@ai-sdk/openai-compatible",
  models: Object.fromEntries(DEFAULT_BASES.map((base) => [base.id, catalogEntry(base)])),
} satisfies Provider

export function overlay(providers: Record<string, Provider>): Record<string, Provider> {
  return { ...providers, [PROVIDER_ID]: CatalogProvider }
}
