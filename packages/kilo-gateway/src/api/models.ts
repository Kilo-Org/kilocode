import { z } from "zod"
import { getKiloUrlFromToken } from "../auth/token.js"
import { getDefaultHeaders, buildKiloHeaders } from "../headers.js"
import { resolveKiloGatewayBaseUrl, resolveKiloGatewayUrl } from "./url.js"
import { KILO_OPENROUTER_BASE, MODELS_FETCH_TIMEOUT_MS, PROMPTS, AI_SDK_PROVIDERS } from "./constants.js"

export type KiloModelsResult = {
  models: Record<string, any>
  error?: { kind: "unauthorized" | "network" | "schema" | "http"; status?: number; retryAfter?: number }
}

/**
 * OpenRouter model schema
 */
const openRouterArchitectureSchema = z.object({
  input_modalities: z.array(z.string()).nullish(),
  output_modalities: z.array(z.string()).nullish(),
  tokenizer: z.string().nullish(),
})

const openRouterPricingSchema = z.object({
  prompt: z.string().nullish(),
  completion: z.string().nullish(),
  input_cache_write: z.string().nullish(),
  input_cache_read: z.string().nullish(),
})

const openRouterModelSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  context_length: z.number(),
  max_completion_tokens: z.number().nullish(),
  pricing: openRouterPricingSchema.optional(),
  architecture: openRouterArchitectureSchema.optional(),
  top_provider: z.object({ max_completion_tokens: z.number().nullish() }).optional(),
  supported_parameters: z.array(z.string()).optional(),
  preferredIndex: z.number().optional(),
  isFree: z.boolean().optional(),
  mayTrainOnYourPrompts: z.boolean().optional(),
  hasUserByokAvailable: z.boolean().optional(),
  autoRouting: z
    .object({
      models: z.array(z.string()),
    })
    .optional()
    .catch(undefined),
  terminalBench: z
    .object({
      overallScore: z.number(),
      avgAttemptCostUsd: z.number(),
    })
    .optional()
    .catch(undefined),
  opencode: z
    .object({
      family: z.string().optional(),
      prompt: z.enum(PROMPTS).optional().catch(undefined),
      variants: z.record(z.string(), z.record(z.string(), z.any())).optional(),
      reasoning_options: z.array(z.unknown()).optional().catch(undefined),
      ai_sdk_provider: z.enum(AI_SDK_PROVIDERS).optional().catch(undefined),
    })
    .optional(),
})

const openRouterModelsResponseSchema = z.object({
  data: z.array(openRouterModelSchema),
})

type OpenRouterModel = z.infer<typeof openRouterModelSchema>

/**
 * Parse API price string to number, converting from per-token to per-million-tokens.
 * The API returns prices in $/token, but downstream cost calculation (getUsage)
 * divides by 1,000,000 expecting $/M tokens.
 */
function parseApiPrice(price: string | null | undefined): number | undefined {
  if (!price) return undefined
  const parsed = parseFloat(price)
  if (isNaN(parsed) || parsed < 0) return undefined
  return parsed * 1_000_000 // Convert $/token → $/M tokens
}

/**
 * Fetch models from Kilo API (OpenRouter-compatible endpoint)
 *
 * @param options - Configuration options
 * @returns Typed result with models and optional error info
 */
type ManagedCatalog = { baseURL: string; fetch: (url: string, init: RequestInit) => Promise<Response> }

export async function fetchKiloModels(options?: {
  kilocodeToken?: string
  kilocodeOrganizationId?: string
  baseURL?: string
  memberOnly?: boolean
  managed?: ManagedCatalog
}): Promise<KiloModelsResult> {
  const raw = options?.managed ? await fetchManagedModels(options.managed) : await fetchRawKiloModels(options)
  if (raw.error) return { models: {}, error: raw.error }

  // Transform models to ModelsDev.Model format
  const models: Record<string, any> = {}

  for (const model of raw.data) {
    // Skip models that explicitly don't support tools — Kilo requires tool calling
    if (!supportsTools(model)) continue

    const transformedModel = transformToModelDevFormat(model)
    models[model.id] = transformedModel
  }

  return { models }
}

export type KiloImageModel = {
  id: string
  name: string
  description?: string
}

export type KiloImageModelsResult = {
  models: KiloImageModel[]
  error?: { kind: "unauthorized" | "network" | "schema" | "http"; status?: number }
}

export type KiloTranscriptionModel = {
  id: string
  name: string
}

export type KiloTranscriptionModelsResult = {
  models: KiloTranscriptionModel[]
  error?: { kind: "unauthorized" | "network" | "schema" | "http"; status?: number }
}

/**
 * Fetch image-capable models from Kilo API (OpenRouter-compatible endpoint).
 * Uses the same raw fetch as {@link fetchKiloModels} but keeps only models
 * whose `output_modalities` include `"image"`.
 */
export async function fetchKiloImageModels(options?: {
  kilocodeToken?: string
  kilocodeOrganizationId?: string
  baseURL?: string
  managed?: ManagedCatalog
}): Promise<KiloImageModelsResult> {
  const raw = options?.managed ? await fetchManagedModels(options.managed) : await fetchRawKiloModels(options)
  if (raw.error) return { models: [], error: raw.error }

  const models: KiloImageModel[] = []

  for (const model of raw.data) {
    if (model.architecture?.output_modalities?.includes("image")) {
      models.push({ id: model.id, name: model.name, description: model.description })
    }
  }

  return { models }
}

export async function fetchKiloTranscriptionModels(options?: {
  kilocodeToken?: string
  kilocodeOrganizationId?: string
  baseURL?: string
  managed?: ManagedCatalog
}): Promise<KiloTranscriptionModelsResult> {
  const token = options?.kilocodeToken
  const organizationId = options?.kilocodeOrganizationId
  const url = new URL("transcription-models", resolveKiloGatewayBaseUrl({ baseURL: options?.baseURL, token }))
  const response = await (options?.managed
    ? options.managed.fetch(`${options.managed.baseURL}/transcription-models`, {
        headers: getDefaultHeaders(),
        signal: AbortSignal.timeout(MODELS_FETCH_TIMEOUT_MS),
      })
    : fetch(url, {
        headers: {
          ...getDefaultHeaders(),
          ...buildKiloHeaders(undefined, { kilocodeOrganizationId: organizationId }),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        signal: AbortSignal.timeout(MODELS_FETCH_TIMEOUT_MS),
      })
  ).catch((err: unknown) => err as Error)

  if (response instanceof Error) return { models: [], error: { kind: "network" } }
  if (!response.ok) {
    const kind = response.status === 401 || response.status === 403 ? "unauthorized" : "http"
    return { models: [], error: { kind, status: response.status } }
  }

  const json = await response.json().catch(() => null)
  if (!json || !Array.isArray(json.data)) return { models: [], error: { kind: "schema" } }

  const data: unknown[] = json.data
  const models = data.filter(isTranscriptionModel).map((model) => ({
    id: model.id,
    name: model.name,
  }))
  if (models.length === 0) return { models: [], error: { kind: "schema" } }
  return { models }
}

type TranscriptionModelResponse = {
  id: string
  name: string
}

function isTranscriptionModel(value: unknown): value is TranscriptionModelResponse {
  if (!value || typeof value !== "object") return false
  const model = value as Record<string, unknown>
  return typeof model.id === "string" && typeof model.name === "string"
}

/**
 * Shared raw fetch + validate used by both {@link fetchKiloModels} and {@link fetchKiloImageModels}.
 */
async function fetchRawKiloModels(options?: {
  kilocodeToken?: string
  kilocodeOrganizationId?: string
  baseURL?: string
  memberOnly?: boolean
}): Promise<
  { data: OpenRouterModel[]; error?: undefined } | { data?: undefined; error: NonNullable<KiloModelsResult["error"]> }
> {
  const token = options?.kilocodeToken
  const organizationId = options?.kilocodeOrganizationId
  if (options?.memberOnly && (!token || !organizationId || !options.baseURL)) return { error: { kind: "schema" } }

  // Construct base URL
  const defaultBaseURL = organizationId
    ? resolveKiloGatewayUrl(`organizations/${organizationId}`)
    : KILO_OPENROUTER_BASE

  const baseURL = options?.baseURL ?? defaultBaseURL

  // Transform URL with token if available
  const finalBaseURL = token && !options?.memberOnly ? getKiloUrlFromToken(baseURL, token) : baseURL

  // Construct models endpoint
  const modelsURL = `${finalBaseURL}/models`

  const response = await fetch(modelsURL, {
    ...(options?.memberOnly ? { redirect: "error" as const } : {}),
    headers: {
      ...getDefaultHeaders(),
      ...buildKiloHeaders(undefined, { kilocodeOrganizationId: organizationId }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    signal: AbortSignal.timeout(MODELS_FETCH_TIMEOUT_MS),
  }).catch((err: unknown) => err as Error)

  if (response instanceof Error) {
    return { error: { kind: "network" } }
  }

  return readModels(response)
}

async function fetchManagedModels({ baseURL, fetch }: ManagedCatalog) {
  return readModels(
    await fetch(`${baseURL}/models`, {
      headers: getDefaultHeaders(),
      signal: AbortSignal.timeout(MODELS_FETCH_TIMEOUT_MS),
    }),
  )
}

async function readModels(
  response: Response,
): Promise<
  { data: OpenRouterModel[]; error?: undefined } | { data?: undefined; error: NonNullable<KiloModelsResult["error"]> }
> {
  if (!response.ok) {
    const kind = response.status === 401 || response.status === 403 ? "unauthorized" : "http"
    const header = response.headers.get("retry-after")
    const seconds =
      header == null ? NaN : /^\d+$/.test(header) ? Number(header) : (Date.parse(header) - Date.now()) / 1000
    const retryAfter = Number.isFinite(seconds) ? Math.max(0, seconds) : undefined
    return { error: { kind, status: response.status, ...(retryAfter == null ? {} : { retryAfter }) } }
  }

  const json = await response.json().catch(() => null)

  if (json === null) {
    return { error: { kind: "schema" } }
  }

  // Validate response schema
  const result = openRouterModelsResponseSchema.safeParse(json)

  if (!result.success) {
    return { error: { kind: "schema" } }
  }

  return { data: result.data.data }
}

/**
 * Kilo requires tool calling, so models that explicitly omit "tools" are hidden.
 * Optimistically assume models with a missing or empty supported_parameters list
 * support tools (e.g. routers like typesafe/jev-router report an empty list).
 */
export function supportsTools(model: { supported_parameters?: string[] }): boolean {
  const params = model.supported_parameters
  if (!params || params.length === 0) return true
  return params.includes("tools")
}

/**
 * Transform OpenRouter model to ModelsDev.Model format
 */
function transformToModelDevFormat(model: OpenRouterModel): any {
  const inputModalities = model.architecture?.input_modalities || []
  const outputModalities = model.architecture?.output_modalities || []
  const supportedParameters = model.supported_parameters || []

  // Parse pricing
  const inputPrice = parseApiPrice(model.pricing?.prompt)
  const outputPrice = parseApiPrice(model.pricing?.completion)
  const cacheWritePrice = parseApiPrice(model.pricing?.input_cache_write)
  const cacheReadPrice = parseApiPrice(model.pricing?.input_cache_read)

  // Determine capabilities
  const supportsImages = inputModalities.includes("image")
  const tools = supportsTools(model)
  const supportsReasoning = supportedParameters.includes("reasoning")
  const supportsTemperature = supportedParameters.includes("temperature")

  // Calculate max output tokens
  const maxOutputTokens =
    model.top_provider?.max_completion_tokens || model.max_completion_tokens || Math.ceil(model.context_length * 0.2)

  return {
    id: model.id,
    name: model.name,
    family: model.opencode?.family ?? extractFamily(model.id),
    release_date: new Date().toISOString().split("T")[0], // Default to today
    attachment: supportsImages,
    reasoning: supportsReasoning,
    temperature: supportsTemperature,
    recommendedIndex: model.preferredIndex,
    // The gateway's `variants` are legacy; they only apply when `reasoning_options` is absent
    // (e.g. admin-authored custom LLM variants).
    variants: model.opencode?.reasoning_options
      ? legacyVariants(model.opencode.reasoning_options, model.opencode.ai_sdk_provider)
      : model.opencode?.variants,
    prompt: model.opencode?.prompt,
    ai_sdk_provider: model.opencode?.ai_sdk_provider,
    tool_call: tools,
    isFree: model.isFree,
    mayTrainOnYourPrompts: model.mayTrainOnYourPrompts,
    hasUserByokAvailable: model.hasUserByokAvailable,
    ...(model.autoRouting && { autoRouting: model.autoRouting }),
    ...(model.terminalBench && { terminalBench: model.terminalBench }),
    ...(inputPrice !== undefined &&
      outputPrice !== undefined && {
        cost: {
          input: inputPrice,
          output: outputPrice,
          ...(cacheReadPrice !== undefined && { cache_read: cacheReadPrice }),
          ...(cacheWritePrice !== undefined && { cache_write: cacheWritePrice }),
        },
      }),
    limit: {
      context: model.context_length,
      output: maxOutputTokens,
    },
    ...((inputModalities.length > 0 || outputModalities.length > 0) && {
      modalities: {
        input: mapModalities(inputModalities),
        output: mapModalities(outputModalities),
      },
    }),
    options: {
      ...(model.description && { description: model.description }),
    },
  }
}

// Mirrors `ReasoningEffortSchema` and `VerbositySchema` in Kilo-Org/cloud `packages/db/src/schema-types.ts`.
const REASONING_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"]
const VERBOSITIES = ["low", "medium", "high", "xhigh", "max"]

const reasoningOptionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("toggle") }),
  z.object({ type: z.literal("effort"), values: z.array(z.unknown()) }),
])

/**
 * Builds the OpenRouter-shaped variants from the gateway's `reasoning_options`, mirroring
 * `toLegacyVariants` in Kilo-Org/cloud `packages/web-shared/src/lib/ai-gateway/providers/legacy-variants.ts`.
 * `[]` (reasoning that is always on) keeps a single `thinking` variant, a lone toggle becomes
 * `instant`/`thinking`, and effort variants of Anthropic models also get the matching `verbosity`,
 * which the gateway maps to Anthropic's `effort`. Unknown entries (e.g. `budget_tokens`) are dropped
 * one by one.
 *
 * Models with effort variants also get an `auto` variant. Its empty body adds no override;
 * the client clears base effort defaults so the provider and model choose how much to think.
 */
function legacyVariants(
  raw: readonly unknown[],
  aiSdkProvider: NonNullable<OpenRouterModel["opencode"]>["ai_sdk_provider"],
) {
  const options = raw.flatMap((entry) => reasoningOptionSchema.safeParse(entry).data ?? [])
  const toggle = options.some((option) => option.type === "toggle")
  const efforts = [
    ...new Set(
      options.flatMap((option) =>
        option.type === "effort"
          ? option.values.filter(
              (value): value is string => typeof value === "string" && REASONING_EFFORTS.includes(value),
            )
          : [],
      ),
    ),
  ]
  const entries =
    raw.length === 0
      ? [["thinking", "high"]]
      : efforts.length === 0
        ? toggle
          ? [
              ["instant", "none"],
              ["thinking", "high"],
            ]
          : []
        : [...(toggle && !efforts.includes("none") ? ["none"] : []), ...efforts].map((effort) => [effort, effort])
  if (entries.length === 0) return undefined
  const variants = Object.fromEntries(
    entries.map(([name, effort]) => [
      name,
      {
        reasoning: { enabled: effort !== "none", effort },
        ...(aiSdkProvider === "anthropic" && name === effort && VERBOSITIES.includes(effort) && { verbosity: effort }),
      },
    ]),
  )
  if (efforts.length === 0) return variants
  // Appended so the first variant keeps its existing default meaning.
  return { ...variants, auto: {} }
}

/**
 * Extract family name from model ID
 * e.g., "anthropic/claude-3-opus" -> "claude"
 */
function extractFamily(modelId: string): string | undefined {
  const parts = modelId.split("/")
  if (parts.length < 2) return undefined

  const modelName = parts[1]

  // Try to extract family from common patterns
  if (modelName.includes("claude")) return "claude"
  if (modelName.includes("gpt")) return "gpt"
  if (modelName.includes("gemini")) return "gemini"
  if (modelName.includes("llama")) return "llama"
  if (modelName.includes("mistral")) return "mistral"

  return undefined
}

/**
 * Map OpenRouter modalities to ModelsDev modalities
 */
function mapModalities(modalities: string[]): Array<"text" | "audio" | "image" | "video" | "pdf"> {
  const result: Array<"text" | "audio" | "image" | "video" | "pdf"> = []

  for (const modality of modalities) {
    if (modality === "text") result.push("text")
    if (modality === "image") result.push("image")
    if (modality === "audio") result.push("audio")
    if (modality === "video") result.push("video")
    if (modality === "pdf") result.push("pdf")
  }

  // Always include text if not present
  if (!result.includes("text")) {
    result.unshift("text")
  }

  return result
}
