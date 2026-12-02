// kilocode_change - new file
//
// Kilo-specific provider logic extracted from packages/opencode/src/provider/provider.ts
// to minimize merge conflicts with upstream opencode.
//
// This module exports patch functions and data that the upstream provider.ts
// calls at well-defined injection points (each marked with kilocode_change).

import { createKilo, type KiloProvider, AI_SDK_PROVIDERS, PROMPTS } from "@kilocode/kilo-gateway"
import { DEFAULT_HEADERS } from "@/kilocode/const"
import { usesManagedKiloAccount } from "@opencode-ai/core/kilocode/managed-account-mode"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { optionalOmitUndefined } from "@opencode-ai/core/schema"
import { ProviderError } from "@/provider/error"
import { Effect, Schema } from "effect"
import type { LanguageModelV3 } from "@ai-sdk/provider"
import { mapValues, omit, pickBy, sortBy } from "remeda"
import { reasoningSummary } from "./reasoning-summary"
import {
  dropBlankEndpoint,
  isVertexHost,
  parseAzureResourceName,
  parseVertexLocation,
  requestHost,
  resolveVertexLocation,
  vertexEndpointDerived,
} from "@opencode-ai/core/kilocode/provider-endpoint"
import type { Provider } from "@/provider/provider"
import type { Auth } from "@/auth"
import type { Config } from "@/config/config"
import { organization, token } from "./catalog"

/** Default timeout (ms) for provider HTTP requests (connection phase). */
export const REQUEST_TIMEOUT_MS = 300_000 // 5 minutes

// ---------------------------------------------------------------------------
// Bundled providers
// ---------------------------------------------------------------------------

type BundledSDK = { languageModel(modelId: string): LanguageModelV3 }

export const KILO_BUNDLED_PROVIDERS: Record<string, () => Promise<(options: any) => BundledSDK>> = {
  "@kilocode/kilo-gateway": async () => createKilo as unknown as (options: any) => BundledSDK,
}

// ---------------------------------------------------------------------------
// Model schema extensions  (spread into Provider.Model Schema.Struct)
// ---------------------------------------------------------------------------

export const KILO_MODEL_SCHEMA_EXTENSIONS = {
  recommendedIndex: optionalOmitUndefined(Schema.Finite),
  prompt: Schema.optional(Schema.Literals(PROMPTS)),
  isFree: Schema.optional(Schema.Boolean),
  mayTrainOnYourPrompts: Schema.optional(Schema.Boolean),
  hasUserByokAvailable: Schema.optional(Schema.Boolean),
  terminalBench: optionalOmitUndefined(
    Schema.Struct({
      overallScore: Schema.Finite,
      avgAttemptCostUsd: Schema.Finite,
    }),
  ),
  autoRouting: optionalOmitUndefined(
    Schema.Struct({
      models: Schema.Array(Schema.String),
    }),
  ),
  ai_sdk_provider: Schema.optional(Schema.Literals(AI_SDK_PROVIDERS)),
}

// ---------------------------------------------------------------------------
// fromModelsDevModel patch — returns kilo-specific fields
// ---------------------------------------------------------------------------

export function patchModelsDevModel(providerID: string, source: any) {
  return {
    variants: providerID === "kilo" ? (source.variants ?? {}) : {},
    recommendedIndex: source.recommendedIndex,
    prompt: source.prompt,
    isFree: source.isFree,
    mayTrainOnYourPrompts: source.mayTrainOnYourPrompts,
    hasUserByokAvailable: source.hasUserByokAvailable,
    terminalBench: source.terminalBench,
    autoRouting: source.autoRouting,
    ai_sdk_provider: source.ai_sdk_provider,
    options: source.options ?? {},
  }
}

// ---------------------------------------------------------------------------
// Config model patch — merges kilo-specific fields from config + existing
// ---------------------------------------------------------------------------

export function patchConfigModel(cfg: any, existing: any) {
  return {
    recommendedIndex: cfg.recommendedIndex ?? existing?.recommendedIndex,
    prompt: cfg.prompt ?? existing?.prompt,
    isFree: cfg.isFree ?? existing?.isFree,
    mayTrainOnYourPrompts: cfg.mayTrainOnYourPrompts ?? existing?.mayTrainOnYourPrompts,
    hasUserByokAvailable: cfg.hasUserByokAvailable ?? existing?.hasUserByokAvailable,
    terminalBench: existing?.terminalBench,
    autoRouting: existing?.autoRouting,
    ai_sdk_provider: cfg.ai_sdk_provider ?? existing?.ai_sdk_provider,
    variants: cfg.variants
      ? mapValues(
          pickBy(cfg.variants, (v) => !!v && !v.disabled),
          (v) => omit(v, ["disabled"]),
        )
      : {},
  }
}

const CUSTOM_PROVIDER_PACKAGES = new Set(["@ai-sdk/openai-compatible", "@ai-sdk/openai", "@ai-sdk/anthropic"])
const FALLBACK_EFFORTS = ["none", "low", "medium", "high", "xhigh", "max"]
type Variants = NonNullable<Provider.Model["variants"]>
type Generate = (model: Provider.Model) => Variants

export function customProviderVariants(model: Provider.Model, npm: unknown, generate: Generate): Variants {
  if (model.variants && Object.keys(model.variants).length > 0) return model.variants

  const supported = typeof npm === "string" && CUSTOM_PROVIDER_PACKAGES.has(npm) && model.api.npm === npm
  const variants = generate(model)
  if (Object.keys(variants).length > 0) return variants
  if (!model.capabilities.reasoning || !supported) return variants

  return Object.fromEntries(
    FALLBACK_EFFORTS.map((effort) => {
      if (npm === "@ai-sdk/anthropic") {
        return [effort, effort === "none" ? { thinking: { type: "disabled" } } : { effort }]
      }
      if (npm === "@ai-sdk/openai") {
        return [
          effort,
          {
            reasoningEffort: effort,
            reasoningSummary: reasoningSummary(model),
            include: ["reasoning.encrypted_content"],
          },
        ]
      }
      return [effort, { reasoningEffort: effort }]
    }),
  )
}

// ---------------------------------------------------------------------------
// Custom loaders (new or fully-replaced loaders)
// ---------------------------------------------------------------------------

type CustomDep = {
  auth: (id: string) => Effect.Effect<any | undefined>
  config: () => Effect.Effect<any>
  env: () => Effect.Effect<Record<string, string | undefined>>
  get: (key: string) => Effect.Effect<string | undefined>
}

// Mirrors upstream's CustomLoader return type so Object.entries preserves proper typing
type CustomLoaderResult = {
  autoload: boolean
  getModel?: (sdk: any, modelID: string, options?: Record<string, any>) => Promise<any>
  vars?: (options: Record<string, any>) => Record<string, string>
  options?: Record<string, any>
  discoverModels?: () => Promise<Record<string, any>>
}

type CustomLoader = (provider: any) => Effect.Effect<CustomLoaderResult>

function shouldUseCopilotResponsesApi(modelID: string): boolean {
  const match = /^gpt-(\d+)/.exec(modelID)
  if (!match) return false
  return Number(match[1]) >= 5 && !modelID.startsWith("gpt-5-mini")
}

function useLanguageModel(sdk: any) {
  return sdk.responses === undefined && sdk.chat === undefined
}

export function patchKiloProviderPrivacy(provider: { options?: Record<string, any> } | undefined, config: any) {
  if (!provider || config.hide_prompt_training_models !== true) return
  provider.options = { ...provider.options, dataCollection: "deny" }
}

export function patchKiloProviderAuth(
  provider: Provider.Info | undefined,
  config: Config.Info,
  info: Auth.Info | undefined,
) {
  if (!provider) return
  const options = config.provider?.kilo?.options
  const key = token(options, info)
  const org = organization(options, info)
  if (key !== undefined) provider.options.kilocodeToken = key
  if (org !== undefined) provider.options.kilocodeOrganizationId = org
}

export function publicKiloProvider(provider: Provider.Info): Provider.Info {
  if (provider.id !== "kilo") return provider
  return { ...provider, key: undefined, options: omit(provider.options, ["apiKey", "kilocodeToken"]) }
}

export function kiloCustomLoaders(dep: CustomDep): Record<string, CustomLoader> {
  return {
    "github-copilot-enterprise": () =>
      Effect.succeed({
        autoload: false,
        async getModel(sdk: any, modelID: string, _options?: Record<string, any>) {
          if (useLanguageModel(sdk)) return sdk.languageModel(modelID)
          return shouldUseCopilotResponsesApi(modelID) ? sdk.responses(modelID) : sdk.chat(modelID)
        },
        options: {},
      }),

    kilo: Effect.fnUntraced(function* (input: any) {
      const env = yield* dep.env()
      const config = yield* dep.config()
      const hasKey = yield* Effect.gen(function* () {
        if (input.env.some((item: string) => env[item])) return true
        if (yield* dep.auth(input.id)) return true
        if (config.provider?.["kilo"]?.options?.apiKey) return true
        return false
      })

      const options: Record<string, string> = {}
      if (env.KILO_ORG_ID) {
        options.kilocodeOrganizationId = env.KILO_ORG_ID
      }
      if (config.hide_prompt_training_models === true) {
        options.dataCollection = "deny"
      }
      if (!hasKey) {
        options.apiKey = "anonymous"
      }

      return {
        autoload: Object.keys(input.models).length > 0,
        options,
        async getModel(sdk: KiloProvider, modelID: string) {
          const provider = input.models[modelID]?.ai_sdk_provider
          if (provider === "anthropic") return sdk.anthropic(modelID)
          if (provider === "openai") return sdk.openai(modelID)
          if (provider === "openai-compatible") return sdk.openaiCompatible(modelID)
          return sdk.languageModel(modelID)
        },
      }
    }),

    // Override opencode to prevent auto-connecting without credentials
    opencode: () =>
      Effect.succeed({
        autoload: false,
        options: { headers: DEFAULT_HEADERS },
      }),
  }
}

// ---------------------------------------------------------------------------
// Post-processing for custom loader results
// Patches options/headers for providers whose upstream loaders we don't fully
// replace but where specific values differ (headers, branding, env vars).
// ---------------------------------------------------------------------------

export function patchCustomLoaderResult(
  providerID: string,
  result: { options?: Record<string, any> },
  env: Record<string, string | undefined>,
) {
  if (!result.options) return

  switch (providerID) {
    case "openrouter":
    case "vercel":
    case "zenmux":
      result.options.headers = { ...result.options.headers, ...DEFAULT_HEADERS }
      break
    case "cerebras":
      result.options.headers = {
        ...result.options.headers,
        "X-Cerebras-3rd-Party-Integration": "kilo",
      }
      break
    case "azure": {
      // Extend env var lookup for Azure baseURL / resource name
      const url = result.options.baseURL ?? env["AZURE_OPENAI_ENDPOINT"]
      const resource = (() => {
        const name = result.options.resourceName
        if (typeof name === "string" && name.trim() !== "") return name
        return env["AZURE_RESOURCE_NAME"] ?? env["AZURE_OPENAI_RESOURCE_NAME"]
      })()
      if (url) {
        result.options.baseURL = url
        delete result.options.resourceName
      } else if (resource) {
        result.options.resourceName = resource
        delete result.options.baseURL
      }
      break
    }
    // gitlab User-Agent and cloudflare error message are patched inline
    // in provider.ts with single-line kilocode_change markers
  }
}

// ---------------------------------------------------------------------------
// getSmallModel helpers
// ---------------------------------------------------------------------------

/**
 * Validates the endpoint inputs a provider model is configured with.
 *
 * A Vertex location is validated when the request URL derives from it: an unset, blank or
 * whitespace-only URL, or a catalog template. Then the location is the option when set, otherwise
 * the environment names the region, otherwise the provider default; it must be a Google Cloud region
 * or multi-region name, and it is stored normalized. Any concrete URL, including a Vertex API host,
 * is used as given by the SDK, so its location input is not validated and is left untouched. An
 * Azure resource name must be a single DNS label unless a `baseURL` is configured. Anything else
 * raises a configuration error when the model is used.
 */
export function resolveEndpointOptions(
  providerID: string,
  modelURL: string | undefined,
  options: Record<string, any>,
  env: Record<string, string | undefined> = process.env,
) {
  dropBlankEndpoint(options)
  const url = typeof options.baseURL === "string" ? options.baseURL : modelURL
  if (providerID === "google-vertex" || providerID === "google-vertex-anthropic") {
    if (vertexEndpointDerived(url)) {
      const location = resolveVertexLocation(options.location, env, providerID)
      options.location = parseVertexLocation(location)
    }
    return
  }
  if (typeof options.baseURL === "string") return
  if (providerID === "azure" && typeof options.resourceName === "string") {
    // A blank or whitespace-only name is unset, as in the catalog transform and the Azure plugin,
    // so it reports a missing name instead of an invalid one.
    if (options.resourceName.trim() === "") delete options.resourceName
    else options.resourceName = parseAzureResourceName(options.resourceName)
  }
}

export function kiloSmallModelPriority(providerID: string): string[] | undefined {
  if (providerID.startsWith("kilo")) return ["kilo-auto/small"]
  return undefined
}

/**
 * Picks the cheapest chat-capable model from the provider's own catalog as the
 * small model for auxiliary tasks (session titles, prompt enhance, commit
 * messages, branch names). Keeps those calls on the provider the user
 * configured instead of falling through to Kilo's auto small model, which
 * draws Kilo credits in BYOK setups. Chat-capable means text in and text out;
 * tool calling is not required (e.g. Perplexity sonar and morph chat models
 * advertise tool_call false). Models with no text output (image, audio, video)
 * are skipped, and so are embedding and rerank models: they also take text in
 * and return text scores, but requests to them cannot produce titles or commit
 * messages. Missing cost data sorts as free; ties break by release date and
 * id, matching the catalog ordering in getSmallModel.
 *
 * Non-generative exclusion is a case-insensitive id/family/api-id heuristic:
 * besides the obvious embed/rerank substrings it covers common embedding
 * families (bge, gte, e5, uae, instructor, colbert, voyage,
 * sentence-similarity) whose ids carry no embed/rerank token (e.g.
 * intfloat/e5-mistral-7b-instruct, bge-m3, Qwen/Qwen3-Reranker-0.6B), plus
 * safety/classification models (guard, safeguard, moderation, shield,
 * llama-guard, shieldgemma) whose text output is a label rather than
 * generated prose. The api id is checked alongside the alias/family so an
 * alias like `vectors` pointing at `nomic-embed-text` cannot bypass the
 * exclusion.
 */
const NON_GENERATIVE_RE =
  /embed|rerank|sentence[-_ ]similarity|text-embedding|bge|gte-?(?:large|base|small)?|e5-|-e5\b|\buae\b|instructor|colbert|voyage(?![a-z])|guard|safeguard|moderation|shield|llama[-_]?guard|shieldgemma|toxic|harm|pii|nsfw/i

export function cheapestSmallModel(models: Provider.Model[]) {
  return sortBy(
    models.filter((model) => {
      if (!model.capabilities.input.text || !model.capabilities.output.text) return false
      return !NON_GENERATIVE_RE.test(`${model.family} ${model.id} ${model.api?.id ?? ""}`)
    }),
    [(model) => model.cost.input + model.cost.output, "asc"],
    [(model) => model.release_date, "desc"],
    [(model) => model.id, "desc"],
  ).at(0)
}

/**
 * Provider ids that always front a local model server (LM Studio, Ollama,
 * Atomic Chat, Anaconda Desktop). Their catalogs list every known model, but
 * the server only serves installed ones — regardless of which hostname the
 * user points them at (localhost, a LAN ip, host.docker.internal, ...).
 */
const LOCAL_SERVER_IDS = new Set(["lmstudio", "ollama", "atomic-chat", "anaconda-desktop"])

/**
 * True when the provider routes to a local server (LM Studio, Ollama, ...).
 * Local catalogs list every known model, but the server only serves installed
 * ones — the cheapest catalog entry can name a model the user never installed
 * (e.g. openai/gpt-oss-20b while the session uses Qwen). Callers fall back to
 * the session's own model when getSmallModel returns undefined, so the cheap
 * pick is skipped for local providers. A hostname check alone is not enough:
 * a local server remains local when reached over the LAN
 * (192.168.x.x, host.docker.internal, ollama.local), so known local-server
 * ids always take the safe fallback. Only an unrelated remote endpoint keeps
 * the cheap pick.
 */
export function isLoopbackProvider(provider: {
  id?: unknown
  options?: Record<string, unknown>
  models: Record<string, Provider.Model>
}) {
  if (typeof provider.id === "string" && LOCAL_SERVER_IDS.has(provider.id)) return true
  const raw = provider.options?.baseURL ?? provider.options?.baseUrl
  if (typeof raw === "string" && raw !== "") return isLoopbackURL(raw)
  const urls = Object.values(provider.models).map((model) => model.api?.url).filter(Boolean)
  if (urls.length === 0) return false
  return urls.every(isLoopbackURL)
}

function isLoopbackURL(raw: string) {
  try {
    // URL keeps IPv6 brackets, so normalize before comparing hostnames.
    const host = new URL(raw).hostname.toLowerCase().replace(/^\[|\]$/g, "")
    if (host === "localhost" || host === "0.0.0.0" || host === "::" || host === "::1") return true
    if (host === "host.docker.internal" || host.endsWith(".local") || host.endsWith(".internal")) return true
    // Private, link-local, and loopback IPv4 ranges, plus IPv6 ULA (fc00::/7)
    // and link-local (fe80::/10). Treating a company endpoint on these ranges
    // as local only skips the cheap pick: callers keep the session model, so
    // the conservative classification is safe.
    return (
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(?:1[6-9]|2\d|3[01])\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^(?:f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/.test(host)
    )
  } catch {
    return false
  }
}

/**
 * True when the user has kilo credentials: a KILO_API_KEY env var, a stored
 * auth entry, or an apiKey in the kilo provider config. Mirrors the hasKey
 * check in the kilo custom loader. The kilo provider is autoloaded with an
 * anonymous key even without credentials, so this gates the cloud
 * kilo-auto/small fallback to users who can actually reach it.
 */
export function hasKiloCredentials(
  cfg: { provider?: Record<string, { options?: { apiKey?: string } } | null> },
  auth: unknown,
  env: Record<string, string | undefined>,
) {
  if (usesManagedKiloAccount()) return false
  if (env.KILO_API_KEY) return true
  if (auth) return true
  if (cfg.provider?.["kilo"]?.options?.apiKey) return true
  return false
}

// ---------------------------------------------------------------------------
// Vertex authentication
// ---------------------------------------------------------------------------

/**
 * Wraps `fetch` so a Google Cloud access token is attached only to a Vertex API host.
 *
 * An explicit `baseURL` on another host (a proxy, or an OpenAI-compatible gateway) is forwarded
 * unchanged, so no Google credentials travel to a host that is not Vertex. `credentials` is the
 * stored service-account key, used in place of application default credentials when present.
 */
export function vertexAuthFetch(credentials: Record<string, unknown> | undefined) {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const host = requestHost(input)
    if (host === undefined || !isVertexHost(host)) return fetch(input, init)
    // Loaded on first Vertex request: a static import would pull the library into every CLI start.
    const { GoogleAuth } = await import("google-auth-library")
    const auth = new GoogleAuth({
      scopes: ["https://www.googleapis.com/auth/cloud-platform"],
      ...(credentials ? { credentials } : {}),
    })
    const client = await auth.getClient()
    const token = await client.getAccessToken()

    const headers = new Headers(init?.headers)
    headers.set("Authorization", `Bearer ${token.token}`)

    return fetch(input, { ...init, headers })
  }
}

// ---------------------------------------------------------------------------
// Fetch timeout wrappers
// Replaces AbortSignal.timeout() with a cancellable setTimeout+AbortController
// so the timer is cleared once response headers arrive, then hands the remaining
// deadline to wrapFirstByte until the body produces data. One configured
// `timeout` value bounds both phases together, so providers that accept a
// request and go silent cannot hang the agent loop, while healthy streaming
// responses are never aborted mid-stream.
// ---------------------------------------------------------------------------

/**
 * Resolves the configured request timeout in milliseconds. `timeout: false`
 * explicitly disables it (returns `undefined`); any other invalid, unset or
 * non-positive value falls back to {@link REQUEST_TIMEOUT_MS} so the wait for a
 * provider response is always bounded rather than left open-ended.
 */
export function requestTimeout(options: Record<string, any>): number | undefined {
  const ms = options["timeout"] ?? REQUEST_TIMEOUT_MS
  if (ms === false) return undefined
  if (typeof ms === "number" && Number.isFinite(ms) && ms > 0) return ms
  return REQUEST_TIMEOUT_MS
}

export function buildTimeoutSignal(options: Record<string, any>): {
  signal: AbortSignal | undefined
  clear: () => void
} {
  const ms = requestTimeout(options)
  if (ms === undefined) return { signal: undefined, clear() {} }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new DOMException("The operation timed out.", "TimeoutError")), ms)
  return {
    signal: controller.signal,
    clear() {
      clearTimeout(timer)
    },
  }
}

/**
 * Bounds the wait for the response body's first byte by `ms`.
 *
 * Response headers do not prove a live stream: a provider can answer 200 with
 * SSE headers and then never send data. The connection-phase timeout is cleared
 * as soon as headers arrive, so that state used to hang the agent loop forever
 * (the turn sits between step-finish and the next step-start with no error).
 *
 * Only the first byte is guarded. Once any data arrives the wrapper becomes a
 * passthrough, so idle gaps inside a streaming response (reasoning, buffering,
 * slow token generation) are never touched here and remain opt-in through
 * `chunkTimeout`.
 */
export function wrapFirstByte(res: Response, ms: number, ctl: AbortController) {
  if (typeof ms !== "number" || ms <= 0) return res
  if (!res.body) return res

  const reader = res.body.getReader()
  let seen = false
  const body = new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      if (seen) {
        const part = await reader.read()
        if (part.done) return ctrl.close()
        return ctrl.enqueue(part.value)
      }

      const part = await new Promise<Awaited<ReturnType<typeof reader.read>>>((resolve, reject) => {
        const id = setTimeout(() => {
          const err = new ProviderError.ResponseStreamError(`Provider sent no response data within ${ms}ms`)
          ctl.abort(err)
          void reader.cancel(err)
          reject(err)
        }, ms)

        reader.read().then(
          (part) => {
            clearTimeout(id)
            resolve(part)
          },
          (err) => {
            clearTimeout(id)
            reject(err)
          },
        )
      })

      seen = true
      if (part.done) return ctrl.close()
      ctrl.enqueue(part.value)
    },
    async cancel(reason) {
      ctl.abort(reason)
      await reader.cancel(reason)
    },
  })

  return new Response(body, {
    headers: new Headers(res.headers),
    status: res.status,
    statusText: res.statusText,
  })
}
