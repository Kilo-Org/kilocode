import { createOpenRouter } from "@openrouter/ai-sdk-provider"
import { createAnthropic } from "@ai-sdk/anthropic"
import { createOpenAI } from "@ai-sdk/openai"
import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import type { KiloProvider, KiloProviderOptions } from "./types.js"
import { getApiKey } from "./auth/token.js"
import { buildKiloHeaders, getDefaultHeaders } from "./headers.js"
import { ANONYMOUS_API_KEY } from "./api/constants.js"
import { resolveKiloOpenRouterBaseUrl } from "./api/url.js"
import { transformRequestBody } from "./responses.js"
import * as GatewayMetadata from "./gateway-metadata.js"

export function buildRequestHeaders(defaultHeaders: Record<string, string>, requestHeaders?: HeadersInit): Headers {
  const headers = new Headers(defaultHeaders)
  new Headers(requestHeaders).forEach((value, key) => {
    headers.set(key, value)
  })
  return headers
}

/**
 * Create a KiloCode provider instance
 *
 * This provider wraps the OpenRouter SDK with KiloCode-specific configuration
 * including custom authentication, headers, and base URL.
 *
 * @example
 * ```typescript
 * const provider = createKilo({
 *   kilocodeToken: "your-token-here",
 *   kilocodeOrganizationId: "org-123"
 * })
 *
 * const model = provider.languageModel("anthropic/claude-sonnet-4")
 * ```
 */
export function createKilo(options: KiloProviderOptions = {}): KiloProvider {
  const apiKey = getApiKey(options)
  return createProvider(resolveKiloOpenRouterBaseUrl({ baseURL: options.baseURL, token: apiKey }), options, apiKey)
}

type GatewayFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export function createManagedKilo(options: {
  baseURL: string
  fetch: GatewayFetch
  dataCollection?: "allow" | "deny"
}) {
  return createProvider(options.baseURL, options)
}

function createProvider(
  openRouterUrl: string,
  options: Omit<KiloProviderOptions, "fetch"> & { fetch?: GatewayFetch },
  apiKey?: string,
): KiloProvider {
  // Merge custom headers with defaults
  const customHeaders = {
    ...getDefaultHeaders(),
    ...buildKiloHeaders(undefined, {
      kilocodeOrganizationId: options.kilocodeOrganizationId,
      kilocodeTesterWarningsDisabledUntil: undefined,
    }),
    ...options.headers,
  }

  // Create custom fetch wrapper to add dynamic headers
  const originalFetch = options.fetch ?? fetch
  const wrappedFetch = async (input: string | URL | Request, init?: RequestInit) => {
    const headers = buildRequestHeaders(customHeaders, init?.headers)
    const body = transformRequestBody(input, init?.body, options.dataCollection)

    // Add authorization if API key exists
    if (apiKey) {
      headers.set("Authorization", `Bearer ${apiKey}`)
    }

    return originalFetch(input, {
      ...init,
      headers,
      body,
    })
  }

  const sdkOptions = {
    baseURL: openRouterUrl,
    apiKey: apiKey ?? ANONYMOUS_API_KEY,
    headers: customHeaders,
    fetch: wrappedFetch as typeof fetch,
  }

  // Each dialect SDK is built on first use; a turn uses exactly one, so the other three must not be constructed.
  const memo = <T>(create: () => T) => {
    let value: T | undefined
    return () => (value ??= create())
  }
  const openrouter = memo(() => createOpenRouter(sdkOptions))
  const anthropic = memo(() => createAnthropic(sdkOptions))
  const openai = memo(() => createOpenAI(sdkOptions))
  const openaiCompatible = memo(() => createOpenAICompatible({ ...sdkOptions, name: "openaiCompatible" }))

  return {
    languageModel(modelId) {
      return openrouter()(modelId)
    },
    embeddingModel(modelId: string) {
      return openrouter().textEmbeddingModel(modelId)
    },
    rerankingModel(modelId: string): never {
      throw new Error(`Reranking model not supported: ${modelId}`)
    },
    imageModel(modelId) {
      return openrouter().imageModel(modelId)
    },
    anthropic(modelId) {
      return GatewayMetadata.wrap(anthropic()(modelId))
    },
    openai(modelId) {
      return GatewayMetadata.wrap(openai()(modelId))
    },
    openaiCompatible(modelId) {
      return openaiCompatible()(modelId)
    },
  }
}
