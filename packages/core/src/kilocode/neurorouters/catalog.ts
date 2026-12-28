export const PROVIDER_ID = "neurorouters"
export const PROVIDER_NAME = "NeuroRouters"
export const API_URL = "https://neurorouters.com/api/v1"
export const ENV_VAR = "NEUROROUTERS_API_KEY"
export const API_KEYS_URL = "https://neurorouters.com/billing?activeTab=api_keys"

const FORBIDDEN_IDS = new Set(["__proto__", "constructor", "prototype"])

export type NeuroRoutersModel = {
  readonly id: string
  readonly name: string
  readonly family: string
  readonly context: number
  readonly output: number
  readonly inputCost: number
  readonly cacheReadCost: number
  readonly outputCost: number
  readonly vision: boolean
  readonly reasoning: boolean
  readonly tools: boolean
}

export const DEFAULT_MODELS: readonly NeuroRoutersModel[] = [
  {
    id: "anthropic/claude-sonnet-4.5",
    name: "Claude Sonnet 4.5",
    family: "claude",
    context: 1_000_000,
    output: 64_000,
    inputCost: 3.0,
    cacheReadCost: 0,
    outputCost: 15.0,
    vision: true,
    reasoning: true,
    tools: true,
  },
  {
    id: "openai/gpt-4o",
    name: "GPT-4o",
    family: "gpt-4o",
    context: 128_000,
    output: 16_384,
    inputCost: 2.5,
    cacheReadCost: 0,
    outputCost: 10.0,
    vision: true,
    reasoning: false,
    tools: true,
  },
  {
    id: "deepseek/deepseek-v3.2",
    name: "DeepSeek V3.2",
    family: "deepseek",
    context: 163_840,
    output: 65_536,
    inputCost: 0.26,
    cacheReadCost: 0,
    outputCost: 0.38,
    vision: false,
    reasoning: true,
    tools: true,
  },
  {
    id: "deepseek/deepseek-chat-v3-0324",
    name: "DeepSeek V3 0324",
    family: "deepseek",
    context: 163_840,
    output: 16_384,
    inputCost: 0.25,
    cacheReadCost: 0,
    outputCost: 1.0,
    vision: false,
    reasoning: false,
    tools: true,
  },
  {
    id: "google/gemini-2.5-flash-lite",
    name: "Gemini 2.5 Flash Lite",
    family: "gemini",
    context: 1_048_576,
    output: 65_536,
    inputCost: 0.1,
    cacheReadCost: 0,
    outputCost: 0.4,
    vision: true,
    reasoning: true,
    tools: true,
  },
  {
    id: "qwen/qwen3-235b-a22b-2507",
    name: "Qwen3 235B A22B",
    family: "qwen",
    context: 262_144,
    output: 32_768,
    inputCost: 0.14,
    cacheReadCost: 0,
    outputCost: 0.8,
    vision: false,
    reasoning: false,
    tools: true,
  },
  {
    id: "qwen/qwen3-30b-a3b-instruct-2507",
    name: "Qwen3 30B A3B Instruct",
    family: "qwen",
    context: 262_144,
    output: 32_768,
    inputCost: 0.09,
    cacheReadCost: 0,
    outputCost: 0.3,
    vision: false,
    reasoning: false,
    tools: true,
  },
  {
    id: "qwen/qwen3-vl-8b-instruct",
    name: "Qwen3 VL 8B Instruct",
    family: "qwen",
    context: 262_144,
    output: 32_768,
    inputCost: 0.18,
    cacheReadCost: 0,
    outputCost: 0.54,
    vision: true,
    reasoning: true,
    tools: true,
  },
]

export const DEFAULT_BY_ID: ReadonlyMap<string, NeuroRoutersModel> = new Map(
  DEFAULT_MODELS.map((model) => [model.id, model]),
)

export function isValidModelId(id: string): boolean {
  return id.length > 0 && !FORBIDDEN_IDS.has(id)
}

export function deriveFamily(id: string, ownedBy?: string): string {
  const vendor = id.includes("/") ? id.split("/")[0]?.trim().toLowerCase() : undefined
  if (vendor) return vendor
  const owner = ownedBy?.trim().toLowerCase()
  return owner || PROVIDER_ID
}

export function parsePerTokenPriceToPerMillion(value: unknown, fallback: number): number {
  if (value === undefined || value === null || value === "") return fallback
  const num = typeof value === "number" ? value : typeof value === "string" ? Number(value.trim()) : Number.NaN
  if (!Number.isFinite(num) || num < 0) return fallback
  return Number((num * 1_000_000).toFixed(6))
}

export function parsePositiveInt(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return fallback
  return Math.round(value)
}

function isObject(value: unknown): value is object {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function prop(obj: unknown, key: string): unknown {
  if (!isObject(obj)) return undefined
  return Reflect.get(obj, key)
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const items = value.filter((item): item is string => typeof item === "string").map((item) => item.toLowerCase())
  return items.length > 0 ? items : undefined
}

export function parseModelsPayload(raw: unknown): NeuroRoutersModel[] {
  const rows = prop(raw, "data")
  if (!Array.isArray(rows)) return []

  const results: NeuroRoutersModel[] = []
  const seen = new Set<string>()

  for (const item of rows) {
    if (!isObject(item)) continue
    const rawId = prop(item, "id")
    const id = typeof rawId === "string" ? rawId.trim() : ""
    if (!isValidModelId(id) || seen.has(id)) continue
    seen.add(id)

    const known = DEFAULT_BY_ID.get(id)
    const pricing = prop(item, "pricing")
    const architecture = prop(item, "architecture")
    const topProvider = prop(item, "top_provider")
    const modalities = stringList(prop(architecture, "input_modalities")) ?? stringList(prop(item, "input_modalities"))
    const supportedParams = stringList(prop(item, "supported_parameters"))
    const rawOwnedBy = prop(item, "owned_by")
    const ownedBy = typeof rawOwnedBy === "string" ? rawOwnedBy.trim() : undefined
    const rawNameVal = prop(item, "name")
    const rawName = typeof rawNameVal === "string" && rawNameVal.trim() ? rawNameVal.trim() : undefined

    const context = parsePositiveInt(
      prop(item, "context_length") ?? prop(topProvider, "context_length"),
      known?.context ?? 128_000,
    )
    const output = parsePositiveInt(
      prop(item, "max_output_length") ?? prop(topProvider, "max_completion_tokens"),
      known?.output ?? 16_384,
    )

    results.push({
      id,
      name: rawName ?? known?.name ?? id,
      family: known?.family ?? deriveFamily(id, ownedBy),
      context,
      output,
      inputCost: parsePerTokenPriceToPerMillion(prop(pricing, "prompt"), known?.inputCost ?? 0),
      cacheReadCost: parsePerTokenPriceToPerMillion(
        prop(pricing, "input_cache_read") ?? prop(pricing, "cache_read"),
        known?.cacheReadCost ?? 0,
      ),
      outputCost: parsePerTokenPriceToPerMillion(prop(pricing, "completion"), known?.outputCost ?? 0),
      vision: modalities ? modalities.includes("image") : (known?.vision ?? false),
      reasoning: supportedParams
        ? supportedParams.includes("reasoning") || supportedParams.includes("include_reasoning")
        : (known?.reasoning ?? false),
      tools: supportedParams ? supportedParams.includes("tools") : (known?.tools ?? true),
    })
  }

  return results
}
