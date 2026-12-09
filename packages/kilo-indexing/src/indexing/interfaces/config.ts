import type { EmbedderProvider } from "./manager"

/**
 * Configuration state for the code indexing feature.
 *
 * RATIONALE: Replaced the legacy ApiHandlerOptions / ContextProxy types with
 * indexing-local option shapes so the package does not depend on the
 * extension's configuration plumbing.
 */
export interface CodeIndexConfig {
  isConfigured: boolean
  embedderProvider: EmbedderProvider
  vectorStoreProvider?: "lancedb" | "qdrant"
  lancedbVectorStoreDirectoryPlaceholder?: string
  modelId?: string
  modelDimension?: number
  /** A live organization-policy check before each embedding dispatch; a rejection fails the dispatch. */
  verifyByok?: () => Promise<void>
  kiloOptions?: {
    apiKey?: string
    /** Mints a fresh Gateway bearer per embedding request (a managed account); wins over the static key. */
    tokenProvider?: () => Promise<string | undefined>
    baseUrl?: string
    organizationId?: string
    /** Use `baseUrl` verbatim: the managed Gateway base, not the legacy `/api/gateway` rewrite. */
    pinned?: boolean
  }
  openAiOptions?: { apiKey: string }
  ollamaOptions?: { baseUrl: string; modelId?: string }
  openAiCompatibleOptions?: { baseUrl: string; apiKey?: string }
  geminiOptions?: { apiKey: string }
  mistralOptions?: { apiKey: string }
  vercelAiGatewayOptions?: { apiKey: string }
  bedrockOptions?: { region: string; profile?: string }
  openRouterOptions?: { apiKey: string; specificProvider?: string }
  voyageOptions?: { apiKey: string }
  qdrantUrl?: string
  qdrantApiKey?: string
  searchMinScore?: number
  searchMaxResults?: number
  embeddingBatchSize?: number
  scannerMaxBatchRetries?: number
  fileExtensions: string[]
}

export type PreviousConfigSnapshot = {
  enabled: boolean
  configured: boolean
  embedderProvider: EmbedderProvider
  vectorStoreProvider?: "lancedb" | "qdrant"
  lancedbVectorStoreDirectory?: string
  modelId?: string
  modelDimension?: number
  kiloApiKey?: string
  kiloBaseUrl?: string
  kiloOrganizationId?: string
  openAiKey?: string
  ollamaBaseUrl?: string
  openAiCompatibleBaseUrl?: string
  openAiCompatibleApiKey?: string
  geminiApiKey?: string
  mistralApiKey?: string
  vercelAiGatewayApiKey?: string
  bedrockRegion?: string
  bedrockProfile?: string
  openRouterApiKey?: string
  openRouterSpecificProvider?: string
  voyageApiKey?: string
  qdrantUrl?: string
  qdrantApiKey?: string
  fileExtensions: string[]
}
