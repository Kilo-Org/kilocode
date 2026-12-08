import type { EmbedderProvider } from "./interfaces/manager"
import type { CodeIndexConfig, PreviousConfigSnapshot } from "./interfaces/config"
import { DEFAULT_SEARCH_MIN_SCORE, DEFAULT_MAX_SEARCH_RESULTS, DEFAULT_VECTOR_STORE } from "./constants"
import { getDefaultModelId, getModelDimension, getModelScoreThreshold } from "./model-registry"
import { requiresIndexingRestart } from "./restart-policy"
import { resolveFileExtensions } from "./shared/supported-extensions"

/**
 * Raw input fed to CodeIndexConfigManager from the host environment.
 * The host (CLI, extension, tests) builds this object and passes it in;
 * the config manager never reads storage or secrets directly.
 */
export interface IndexingConfigInput {
  enabled: boolean
  embedderProvider: EmbedderProvider
  vectorStoreProvider?: "lancedb" | "qdrant"
  lancedbVectorStoreDirectory?: string
  modelId?: string
  modelDimension?: number
  qdrantUrl?: string
  qdrantApiKey?: string
  searchMinScore?: number
  searchMaxResults?: number
  embeddingBatchSize?: number
  scannerMaxBatchRetries?: number
  fileExtensions?: string[]
  kiloApiKey?: string
  /** Mints a fresh Kilo Gateway bearer per embedding request; set in-process by the host, never serialized. */
  kiloTokenProvider?: () => Promise<string | undefined>
  /** A live organization-policy check before each embedding dispatch; set in-process by the host, never serialized. */
  verifyByok?: () => Promise<void>
  /** The host can answer a live organization-policy check, so the worker asks before each embedding dispatch. */
  policyCheck?: boolean
  /** The static `kiloApiKey` came from the managed account, so the host must remint it per request. */
  kiloRemint?: boolean
  /** The managed Gateway base URL is authoritative: use it verbatim instead of the legacy `/api/gateway` rewrite. */
  kiloPinned?: boolean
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
}

function kiloOptionsOf(input: IndexingConfigInput) {
  if (!input.kiloApiKey && !input.kiloTokenProvider) return undefined
  return {
    apiKey: input.kiloApiKey,
    tokenProvider: input.kiloTokenProvider,
    baseUrl: input.kiloBaseUrl,
    organizationId: input.kiloOrganizationId,
    pinned: input.kiloPinned,
  }
}

/**
 * Manages configuration state and validation for the code indexing feature.
 *
 * RATIONALE: Replaced the legacy ContextProxy/getGlobalState/getSecret approach
 * with a plain IndexingConfigInput object supplied by the host. The manager
 * owns no storage; it only validates and projects the input into the shapes the
 * rest of the indexing engine expects.
 */
export class CodeIndexConfigManager {
  private static readonly embedderRequirements = new Map(
    Object.entries({
      // Kilo needs a dimension to index, even though its embedder can be constructed without one.
      kilo: (cfg) =>
        !!((cfg.kiloOptions?.apiKey || cfg.kiloOptions?.tokenProvider) && cfg.modelId && cfg.currentModelDimension),
      openai: (cfg) => !!cfg.openAiOptions?.apiKey,
      ollama: (cfg) => !!cfg.ollamaOptions?.baseUrl,
      "openai-compatible": (cfg) => !!cfg.openAiCompatibleOptions?.baseUrl,
      gemini: (cfg) => !!cfg.geminiOptions?.apiKey,
      mistral: (cfg) => !!cfg.mistralOptions?.apiKey,
      "vercel-ai-gateway": (cfg) => !!cfg.vercelAiGatewayOptions?.apiKey,
      bedrock: (cfg) => !!cfg.bedrockOptions?.region,
      openrouter: (cfg) => !!cfg.openRouterOptions?.apiKey,
      voyage: (cfg) => !!cfg.voyageOptions?.apiKey,
    } satisfies Record<EmbedderProvider, (config: CodeIndexConfigManager) => boolean>),
  )

  private enabled = false
  private embedderProvider: EmbedderProvider = "openai"
  private vectorStoreProvider: "lancedb" | "qdrant" = DEFAULT_VECTOR_STORE
  private lancedbVectorStoreDirectory?: string
  private modelId?: string
  private modelDimension?: number
  private kiloOptions?: {
    apiKey?: string
    tokenProvider?: () => Promise<string | undefined>
    baseUrl?: string
    organizationId?: string
    pinned?: boolean
  }
  private openAiOptions?: { apiKey: string }
  private ollamaOptions?: { baseUrl: string; modelId?: string }
  private openAiCompatibleOptions?: { baseUrl: string; apiKey?: string }
  private geminiOptions?: { apiKey: string }
  private mistralOptions?: { apiKey: string }
  private vercelAiGatewayOptions?: { apiKey: string }
  private bedrockOptions?: { region: string; profile?: string }
  private openRouterOptions?: { apiKey: string; specificProvider?: string }
  private voyageOptions?: { apiKey: string }
  private verifyByok?: () => Promise<void>
  private qdrantUrl?: string = "http://localhost:6333"
  private qdrantApiKey?: string
  private searchMinScore?: number
  private searchMaxResults?: number
  private embeddingBatchSize?: number
  private scannerMaxBatchRetries?: number
  private fileExtensions: string[] = resolveFileExtensions(undefined)

  constructor(input: IndexingConfigInput) {
    this.applyInput(input)
  }

  /**
   * Applies new configuration input. Returns whether a restart is needed.
   */
  public loadConfiguration(input: IndexingConfigInput): { requiresRestart: boolean } {
    const snapshot = this.captureSnapshot()
    this.applyInput(input)
    const requiresRestart = this.doesConfigChangeRequireRestart(snapshot)
    return { requiresRestart }
  }

  private applyInput(input: IndexingConfigInput): void {
    this.enabled = input.enabled
    this.embedderProvider = input.embedderProvider
    this.vectorStoreProvider = input.vectorStoreProvider ?? DEFAULT_VECTOR_STORE
    this.lancedbVectorStoreDirectory = input.lancedbVectorStoreDirectory
    this.qdrantUrl = input.qdrantUrl ?? "http://localhost:6333"
    this.qdrantApiKey = input.qdrantApiKey
    this.searchMinScore = input.searchMinScore
    this.searchMaxResults = input.searchMaxResults
    this.embeddingBatchSize = input.embeddingBatchSize
    this.scannerMaxBatchRetries = input.scannerMaxBatchRetries
    this.fileExtensions = resolveFileExtensions(input.fileExtensions)
    this.modelId = input.modelId

    // Validate and set model dimension
    if (input.modelDimension !== undefined && input.modelDimension !== null) {
      const dimension = Number(input.modelDimension)
      this.modelDimension = !isNaN(dimension) && dimension > 0 ? dimension : undefined
    } else {
      this.modelDimension = undefined
    }

    this.kiloOptions = kiloOptionsOf(input)
    this.openAiOptions = input.openAiKey ? { apiKey: input.openAiKey } : undefined
    const url = input.ollamaBaseUrl ?? (input.embedderProvider === "ollama" ? "http://localhost:11434" : undefined)
    this.ollamaOptions = url ? { baseUrl: url, modelId: input.modelId } : undefined
    this.openAiCompatibleOptions = input.openAiCompatibleBaseUrl
      ? { baseUrl: input.openAiCompatibleBaseUrl, apiKey: input.openAiCompatibleApiKey?.trim() || undefined }
      : undefined
    this.geminiOptions = input.geminiApiKey ? { apiKey: input.geminiApiKey } : undefined
    this.mistralOptions = input.mistralApiKey ? { apiKey: input.mistralApiKey } : undefined
    this.vercelAiGatewayOptions = input.vercelAiGatewayApiKey ? { apiKey: input.vercelAiGatewayApiKey } : undefined
    this.bedrockOptions = input.bedrockRegion
      ? { region: input.bedrockRegion, profile: input.bedrockProfile }
      : undefined
    this.openRouterOptions = input.openRouterApiKey
      ? { apiKey: input.openRouterApiKey, specificProvider: input.openRouterSpecificProvider }
      : undefined
    this.voyageOptions = input.voyageApiKey ? { apiKey: input.voyageApiKey } : undefined
    this.verifyByok = input.verifyByok
  }

  private captureSnapshot(): PreviousConfigSnapshot {
    return {
      enabled: this.enabled,
      configured: this.isConfigured(),
      embedderProvider: this.embedderProvider,
      vectorStoreProvider: this.vectorStoreProvider,
      lancedbVectorStoreDirectory: this.lancedbVectorStoreDirectory,
      modelId: this.modelId,
      modelDimension: this.modelDimension,
      kiloApiKey: this.kiloOptions?.apiKey,
      kiloBaseUrl: this.kiloOptions?.baseUrl,
      kiloOrganizationId: this.kiloOptions?.organizationId,
      openAiKey: this.openAiOptions?.apiKey,
      ollamaBaseUrl: this.ollamaOptions?.baseUrl,
      openAiCompatibleBaseUrl: this.openAiCompatibleOptions?.baseUrl,
      openAiCompatibleApiKey: this.openAiCompatibleOptions?.apiKey,
      geminiApiKey: this.geminiOptions?.apiKey,
      mistralApiKey: this.mistralOptions?.apiKey,
      vercelAiGatewayApiKey: this.vercelAiGatewayOptions?.apiKey,
      bedrockRegion: this.bedrockOptions?.region,
      bedrockProfile: this.bedrockOptions?.profile,
      openRouterApiKey: this.openRouterOptions?.apiKey,
      openRouterSpecificProvider: this.openRouterOptions?.specificProvider,
      voyageApiKey: this.voyageOptions?.apiKey,
      qdrantUrl: this.qdrantUrl,
      qdrantApiKey: this.qdrantApiKey,
      fileExtensions: [...this.fileExtensions],
    }
  }

  public isConfigured(): boolean {
    const hasStore = this.vectorStoreProvider === "lancedb" || !!this.qdrantUrl
    const meetsRequirements = CodeIndexConfigManager.embedderRequirements.get(this.embedderProvider)
    return meetsRequirements?.(this) === true && hasStore
  }

  doesConfigChangeRequireRestart(prev: PreviousConfigSnapshot): boolean {
    return requiresIndexingRestart(prev, this.captureSnapshot())
  }

  public getConfig(): CodeIndexConfig {
    return {
      isConfigured: this.isConfigured(),
      embedderProvider: this.embedderProvider,
      vectorStoreProvider: this.vectorStoreProvider,
      lancedbVectorStoreDirectoryPlaceholder: this.lancedbVectorStoreDirectory,
      modelId: this.modelId,
      modelDimension: this.modelDimension,
      kiloOptions: this.kiloOptions,
      openAiOptions: this.openAiOptions,
      ollamaOptions: this.ollamaOptions,
      openAiCompatibleOptions: this.openAiCompatibleOptions,
      geminiOptions: this.geminiOptions,
      mistralOptions: this.mistralOptions,
      vercelAiGatewayOptions: this.vercelAiGatewayOptions,
      bedrockOptions: this.bedrockOptions,
      openRouterOptions: this.openRouterOptions,
      voyageOptions: this.voyageOptions,
      verifyByok: this.verifyByok,
      qdrantUrl: this.qdrantUrl,
      qdrantApiKey: this.qdrantApiKey,
      searchMinScore: this.currentSearchMinScore,
      searchMaxResults: this.currentSearchMaxResults,
      embeddingBatchSize: this.currentEmbeddingBatchSize,
      scannerMaxBatchRetries: this.currentScannerMaxBatchRetries,
      fileExtensions: [...this.fileExtensions],
    }
  }

  public get isFeatureEnabled(): boolean {
    return this.enabled
  }

  public get isFeatureConfigured(): boolean {
    return this.isConfigured()
  }

  public get currentEmbedderProvider(): EmbedderProvider {
    return this.embedderProvider
  }

  public get qdrantConfig(): { url?: string; apiKey?: string } {
    return { url: this.qdrantUrl, apiKey: this.qdrantApiKey }
  }

  public get currentModelId(): string | undefined {
    return this.modelId
  }

  public get currentModelDimension(): number | undefined {
    if (this.modelDimension && this.modelDimension > 0) return this.modelDimension
    const id = this.modelId ?? getDefaultModelId(this.embedderProvider)
    return getModelDimension(this.embedderProvider, id)
  }

  public get currentSearchMinScore(): number {
    if (this.searchMinScore !== undefined) return this.searchMinScore
    const id = this.modelId ?? getDefaultModelId(this.embedderProvider)
    return getModelScoreThreshold(this.embedderProvider, id) ?? DEFAULT_SEARCH_MIN_SCORE
  }

  public get currentSearchMaxResults(): number {
    return this.searchMaxResults ?? DEFAULT_MAX_SEARCH_RESULTS
  }

  public get currentEmbeddingBatchSize(): number | undefined {
    return this.embeddingBatchSize
  }

  public get currentScannerMaxBatchRetries(): number | undefined {
    return this.scannerMaxBatchRetries
  }
}
