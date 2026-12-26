import { createHash } from "node:crypto"
import { Option, Schema } from "effect"
import type { Model, Provider } from "../../models-dev"

export const PROVIDER_ID = "fluence"
export const BASE_URL = "https://api.fluence.cloud/v1"
export const API_KEYS_URL = "https://inference.fluence.cloud/app/keys"
export const DOCS_URL = "https://inference.fluence.cloud/docs"
export const ENV_KEY = "FLUENCE_API_KEY"
export const ENV_URL = "FLUENCE_BASE_URL"

const DEFAULT_CONTEXT = 128_000
const DEFAULT_OUTPUT = 16_384
const DEADLINE_MS = 5_000
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024
const DISCOVERY_CACHE_TTL_MS = 60_000
const MAX_CACHE_ENTRIES = 16
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"])

const PriceValue = Schema.Union([Schema.String, Schema.Finite])

const Pricing = Schema.Struct({
  input: Schema.optional(Schema.NullOr(PriceValue)),
  output: Schema.optional(Schema.NullOr(PriceValue)),
  cache_read: Schema.optional(Schema.NullOr(PriceValue)),
  cache_write: Schema.optional(Schema.NullOr(PriceValue)),
})

const ProtocolLimit = Schema.Struct({
  context_length: Schema.optional(Schema.NullOr(Schema.Finite)),
  max_output_tokens: Schema.optional(Schema.NullOr(Schema.Finite)),
})

const Architecture = Schema.Struct({
  input_modalities: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
})

const Modalities = Schema.Struct({
  input: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
})

export const FluenceItem = Schema.Struct({
  id: Schema.String,
  name: Schema.optional(Schema.NullOr(Schema.String)),
  owned_by: Schema.optional(Schema.NullOr(Schema.String)),
  created: Schema.optional(Schema.NullOr(Schema.Finite)),
  context_length: Schema.optional(Schema.NullOr(Schema.Finite)),
  max_output_tokens: Schema.optional(Schema.NullOr(Schema.Finite)),
  protocol_limits: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, ProtocolLimit))),
  protocols: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  pricing: Schema.optional(Schema.NullOr(Pricing)),
  tools: Schema.optional(Schema.NullOr(Schema.Boolean)),
  reasoning: Schema.optional(Schema.NullOr(Schema.Boolean)),
  structured_output: Schema.optional(Schema.NullOr(Schema.Boolean)),
  vision: Schema.optional(Schema.NullOr(Schema.Boolean)),
  architecture: Schema.optional(Schema.NullOr(Architecture)),
  modalities: Schema.optional(Schema.NullOr(Modalities)),
})
export type FluenceItem = Schema.Schema.Type<typeof FluenceItem>

export const FluenceResponse = Schema.Struct({
  data: Schema.optional(Schema.Array(Schema.Unknown)),
})
export type FluenceResponse = Schema.Schema.Type<typeof FluenceResponse>

export function isSafeId(id: string): boolean {
  return Boolean(id) && !UNSAFE_KEYS.has(id)
}

export function parsePrice(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : 0
  if (typeof value !== "string") return 0
  const trimmed = value.trim()
  if (!trimmed) return 0
  const num = Number(trimmed)
  return Number.isFinite(num) && num >= 0 ? num : 0
}

export function parseLimit(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.round(value)
  return fallback
}

function release(seconds: unknown): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return ""
  const ms = seconds > 10_000_000_000 ? seconds : seconds * 1_000
  const date = new Date(ms)
  return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10)
}

function supportsChat(item: FluenceItem): boolean {
  if (!item.protocols || item.protocols.length === 0) return true
  return item.protocols.includes("chat/completions")
}

function hasImageModality(values: readonly string[] | null | undefined): boolean {
  if (!values) return false
  return values.some((entry) => {
    const normalized = entry.trim().toLowerCase()
    return normalized === "image" || normalized.startsWith("image/")
  })
}

export function hasVision(item: FluenceItem): boolean {
  if (typeof item.vision === "boolean") return item.vision
  if (hasImageModality(item.architecture?.input_modalities)) return true
  if (hasImageModality(item.modalities?.input)) return true
  return false
}

export function toModel(item: FluenceItem): Model {
  const id = item.id.trim()
  const name = item.name?.trim() || id
  const family = item.owned_by?.trim() || id.split("/").at(0) || ""
  const chat = item.protocol_limits?.["chat/completions"]
  const context = parseLimit(chat?.context_length ?? item.context_length, DEFAULT_CONTEXT)
  const output = parseLimit(chat?.max_output_tokens ?? item.max_output_tokens, DEFAULT_OUTPUT)
  const pricing = item.pricing
  const vision = hasVision(item)

  return {
    id,
    name,
    family,
    release_date: release(item.created),
    attachment: vision,
    reasoning: item.reasoning ?? false,
    temperature: true,
    tool_call: item.tools ?? true,
    cost: {
      input: parsePrice(pricing?.input),
      output: parsePrice(pricing?.output),
      cache_read: parsePrice(pricing?.cache_read),
      cache_write: parsePrice(pricing?.cache_write),
    },
    limit: {
      context,
      output,
    },
    modalities: {
      input: vision ? ["text", "image"] : ["text"],
      output: ["text"],
    },
  }
}

export function parseModels(response: { readonly data?: readonly unknown[] }): Record<string, Model> {
  const decode = Schema.decodeUnknownOption(FluenceItem)
  const out: Record<string, Model> = Object.create(null)
  for (const raw of response.data ?? []) {
    const parsed = decode(raw)
    if (Option.isNone(parsed)) continue
    const item = parsed.value
    const id = item.id.trim()
    if (!isSafeId(id) || id.startsWith("~") || !supportsChat(item)) continue
    out[id] = toModel(item)
  }
  return { ...out }
}

// Baseline catalog used offline or before the first live /v1/models fetch completes.
export const FALLBACK_MODELS: Record<string, Model> = {
  "anthropic/claude-sonnet-4.6": {
    id: "anthropic/claude-sonnet-4.6",
    name: "Anthropic: Claude Sonnet 4.6",
    family: "Anthropic",
    release_date: "",
    attachment: true,
    reasoning: true,
    temperature: true,
    tool_call: true,
    cost: { input: 1.6668, output: 8.334, cache_read: 0.16668, cache_write: 2.0835 },
    limit: { context: 1_000_000, output: 128_000 },
    modalities: { input: ["text", "image"], output: ["text"] },
  },
  "anthropic/claude-opus-4.6": {
    id: "anthropic/claude-opus-4.6",
    name: "Anthropic: Claude Opus 4.6",
    family: "Anthropic",
    release_date: "",
    attachment: true,
    reasoning: true,
    temperature: true,
    tool_call: true,
    cost: { input: 2.778, output: 13.89, cache_read: 0.2778, cache_write: 3.4725 },
    limit: { context: 1_000_000, output: 128_000 },
    modalities: { input: ["text", "image"], output: ["text"] },
  },
  "openai/gpt-5.4": {
    id: "openai/gpt-5.4",
    name: "OpenAI: GPT-5.4",
    family: "OpenAI",
    release_date: "",
    attachment: true,
    reasoning: true,
    temperature: true,
    tool_call: true,
    cost: { input: 1.389, output: 8.334, cache_read: 0.1389, cache_write: 1.389 },
    limit: { context: 1_050_000, output: 128_000 },
    modalities: { input: ["text", "image"], output: ["text"] },
  },
  "google/gemini-3.1-pro-preview": {
    id: "google/gemini-3.1-pro-preview",
    name: "Google: Gemini 3.1 Pro Preview",
    family: "Google",
    release_date: "",
    attachment: true,
    reasoning: true,
    temperature: true,
    tool_call: true,
    cost: { input: 1.1112, output: 6.6672, cache_read: 0.11112, cache_write: 1.1112 },
    limit: { context: 1_048_576, output: 65_536 },
    modalities: { input: ["text", "image"], output: ["text"] },
  },
  "deepseek/deepseek-v3.2": {
    id: "deepseek/deepseek-v3.2",
    name: "DeepSeek: DeepSeek V3.2",
    family: "DeepSeek",
    release_date: "",
    attachment: false,
    reasoning: true,
    temperature: true,
    tool_call: true,
    cost: { input: 0.155568, output: 0.233352, cache_read: 0.0155568, cache_write: 0.155568 },
    limit: { context: 163_840, output: 65_536 },
    modalities: { input: ["text"], output: ["text"] },
  },
  "qwen/qwen3-coder": {
    id: "qwen/qwen3-coder",
    name: "Qwen: Qwen3 Coder 480B A35B",
    family: "Qwen",
    release_date: "",
    attachment: false,
    reasoning: false,
    temperature: true,
    tool_call: true,
    cost: { input: 0.16668, output: 0.5556, cache_read: 0.05556, cache_write: 0.16668 },
    limit: { context: 262_144, output: 65_536 },
    modalities: { input: ["text"], output: ["text"] },
  },
}

export function buildProvider(url?: string, models?: Record<string, Model>): Provider {
  const active = models && Object.keys(models).length > 0 ? models : FALLBACK_MODELS
  return {
    id: PROVIDER_ID,
    name: "Fluence",
    description: "Unified OpenAI-compatible inference across frontier and open-weight models.",
    env: [ENV_KEY],
    api: url?.trim() || BASE_URL,
    npm: "@ai-sdk/openai-compatible",
    models: active,
  }
}

export const CatalogProvider: Provider = buildProvider()

export function overlay(providers: Record<string, Provider>): Record<string, Provider> {
  if (providers[PROVIDER_ID]) return providers
  return { ...providers, [PROVIDER_ID]: CatalogProvider }
}

export type Fetcher = (input: string | URL, init?: RequestInit) => Promise<Response>

export type DiscoverOptions = {
  readonly apiKey?: string
  readonly baseUrl?: string
  readonly now?: number
  readonly cache?: boolean
  readonly fetch?: Fetcher
}

type CacheEntry = {
  readonly expiresAt: number
  readonly value: Record<string, Model>
}

const discoveryCache = new Map<string, CacheEntry>()
const inFlight = new Map<string, Promise<Record<string, Model>>>()

function pruneCache(now: number): void {
  for (const [key, entry] of discoveryCache) {
    if (entry.expiresAt <= now) discoveryCache.delete(key)
  }
  while (discoveryCache.size > MAX_CACHE_ENTRIES) {
    const oldest = discoveryCache.keys().next().value
    if (oldest === undefined) break
    discoveryCache.delete(oldest)
  }
}

async function readBoundedText(res: Response): Promise<string | undefined> {
  const lenHeader = res.headers.get("content-length")
  const declared = lenHeader ? Number(lenHeader) : 0
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    void res.body?.cancel().catch(() => undefined)
    return undefined
  }
  if (!res.body) {
    const text = await res.text()
    return new TextEncoder().encode(text).byteLength > MAX_RESPONSE_BYTES ? undefined : text
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const step = await reader.read()
    if (step.done) break
    total += step.value.byteLength
    if (total > MAX_RESPONSE_BYTES) {
      void reader.cancel().catch(() => undefined)
      return undefined
    }
    chunks.push(step.value)
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(merged)
}

export async function discoverModels(options?: DiscoverOptions): Promise<Record<string, Model>> {
  const baseUrl = (options?.baseUrl?.trim() || process.env[ENV_URL]?.trim() || BASE_URL).replace(/\/+$/, "")
  const apiKey = options?.apiKey?.trim() || undefined
  const now = options?.now ?? Date.now()
  const useCache = options?.cache !== false
  const fetcher: Fetcher = options?.fetch ?? ((input, init) => fetch(input, init))
  const keyHash = apiKey ? createHash("sha256").update(apiKey).digest("hex") : ""
  const cacheKey = `${baseUrl}|${keyHash}`

  if (useCache) {
    pruneCache(now)
    const hit = discoveryCache.get(cacheKey)
    if (hit && hit.expiresAt > now) return hit.value
  }

  const pending = inFlight.get(cacheKey)
  if (pending) return pending

  const run = (async () => {
    const signal = AbortSignal.timeout(DEADLINE_MS)
    const headers: Record<string, string> = { Accept: "application/json" }
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`
    const res = await fetcher(`${baseUrl}/models`, { method: "GET", headers, signal })
    if (!res.ok) {
      void res.body?.cancel().catch(() => undefined)
      throw new Error(`Fluence model catalog returned HTTP ${res.status}`)
    }
    const text = await readBoundedText(res)
    if (text === undefined) throw new Error("Fluence model catalog exceeded maximum response size")
    const raw: unknown = JSON.parse(text)
    const decoded = Schema.decodeUnknownOption(FluenceResponse)(raw)
    if (Option.isNone(decoded)) throw new Error("Fluence model catalog payload did not match expected schema")
    const models = parseModels(decoded.value)
    if (useCache && Object.keys(models).length > 0) {
      discoveryCache.set(cacheKey, { expiresAt: now + DISCOVERY_CACHE_TTL_MS, value: models })
      pruneCache(now)
    }
    return models
  })()

  inFlight.set(cacheKey, run)
  try {
    return await run
  } finally {
    if (inFlight.get(cacheKey) === run) inFlight.delete(cacheKey)
  }
}
