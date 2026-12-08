import { HEADER_FEATURE, HEADER_ORGANIZATIONID, resolveKiloGatewayBaseUrl } from "../../gateway"
import { MAX_ITEM_TOKENS } from "../constants"
import type { EmbedderInfo, EmbeddingResponse, IEmbedder } from "../interfaces/embedder"
import { EMBEDDING_MODEL_UNAVAILABLE, isAccountWideValidationError } from "../shared/validation-helpers"
import type { PolicyGuard } from "../shared/policy-guard"
import { Log } from "../../util/log"
import { OpenAICompatibleEmbedder, type EmbedderFetch } from "./openai-compatible"

const log = Log.create({ service: "embedder-kilo" })

export const KILO_INDEXING_FEATURE = "managed-indexing"

/**
 * How the embedder gets its Gateway bearer: a static key or a provider that mints a fresh one per request.
 * A managed (UTS) account's bearer lives minutes, so a long-running engine must remint at the request
 * boundary instead of holding the bearer it started with — and a failed mint fails the request rather than
 * falling back to a static key the managed account no longer owns.
 */
export type KiloTokenProvider = () => Promise<string | undefined>

/** A managed Gateway base keeps its own path; the legacy rewrite only applies to static legacy credentials. */
const pinnedBase = (baseUrl: string | undefined) =>
  baseUrl === undefined ? undefined : `${baseUrl.replace(/\/+$/, "")}/`

export class KiloEmbedder implements IEmbedder {
  private readonly embedder: OpenAICompatibleEmbedder
  private readonly model: string

  constructor(input: {
    apiKey?: string
    tokenProvider?: KiloTokenProvider
    baseUrl?: string
    organizationId?: string
    modelId?: string
    dimensions?: number
    /** The base URL is the managed Gateway base: use it verbatim, without the legacy `/api/gateway` rewrite. */
    pinned?: boolean
    /** A live organization-policy check before every outbound attempt; a client-key Kilo embedder is BYOK. */
    guard?: PolicyGuard
  }) {
    if (!input.apiKey && !input.tokenProvider) throw new Error("Kilo API key is required for embedding.")

    if (!input.modelId) throw new Error("Kilo embedding model is required.")
    this.model = input.modelId
    const headers: Record<string, string> = {
      [HEADER_FEATURE]: KILO_INDEXING_FEATURE,
      ...(input.organizationId ? { [HEADER_ORGANIZATIONID]: input.organizationId } : {}),
    }
    const provider = input.tokenProvider
    // Every managed embedding request refuses redirects: a 3xx must not replay the bearer or the source text to
    // another origin. The model probe uses the same pinned transport, so it is covered here too.
    const refusing: EmbedderFetch = (request, init) => globalThis.fetch(request, { ...init, redirect: "error" })
    // Every embedding HTTP request remints its bearer through the provider and overwrites whatever static
    // key the client was constructed with. A mint that answers nothing FAILS the request: falling back to the
    // static key would send a bearer the managed account already replaced (or a placeholder) instead.
    const reminting: EmbedderFetch | undefined = provider
      ? async (request, init) => {
          const token = await provider().catch(() => undefined)
          if (!token) throw new Error("The Kilo Gateway bearer is unavailable for this embedding request.")
          const next = new Headers(init?.headers ?? (request instanceof Request ? request.headers : undefined))
          next.set("authorization", `Bearer ${token}`)
          next.delete("api-key")
          return refusing(request, { ...init, headers: next })
        }
      : input.pinned
        ? refusing
        : undefined
    // A client-key Kilo embedder is BYOK: its own transport checks the live policy before every attempt (a
    // second batch or retry included), while the managed account's pinned transport stays exempt.
    const guard = input.guard
    const transport: EmbedderFetch | undefined = guard
      ? async (request, init) => {
          await guard()
          return (reminting ?? globalThis.fetch)(request, init)
        }
      : reminting

    this.embedder = new OpenAICompatibleEmbedder(
      (input.pinned ? pinnedBase(input.baseUrl) : undefined) ??
        resolveKiloGatewayBaseUrl({ baseURL: input.baseUrl, token: input.apiKey }),
      input.apiKey ?? "managed-account",
      this.model,
      MAX_ITEM_TOKENS,
      { headers, dimensions: input.dimensions, embedderType: "kilo", ...(transport ? { fetch: transport } : {}) },
    )
  }

  async createEmbeddings(texts: string[], model?: string): Promise<EmbeddingResponse> {
    try {
      return await this.embedder.createEmbeddings(texts, model || this.model)
    } catch (err) {
      log.error("Kilo embedder error", {
        err: err instanceof Error ? err.message : String(err),
        location: "KiloEmbedder:createEmbeddings",
      })
      throw err
    }
  }

  async validateConfiguration(): Promise<{ valid: boolean; error?: string }> {
    try {
      return await this.embedder.validateConfiguration()
    } catch (err) {
      log.error("Kilo embedder validation error", {
        err: err instanceof Error ? err.message : String(err),
        location: "KiloEmbedder:validateConfiguration",
      })
      throw err
    }
  }

  get embedderInfo(): EmbedderInfo {
    return { name: "kilo" }
  }
}

/** The result of checking whether the Gateway actually serves a catalog model. */
export type KiloEmbeddingModelProbe = {
  valid: boolean
  /** The route answered, but not with an embedding for this model: another catalog model may work. */
  modelUnavailable: boolean
  /** The account or the connection failed, so another catalog model cannot succeed. */
  accountWide: boolean
  error?: string
}

/** Check one catalog model against the Gateway, so a stale catalog default can be replaced before the engine starts. */
export async function probeKiloEmbeddingModel(input: {
  apiKey?: string
  tokenProvider?: KiloTokenProvider
  baseUrl?: string
  organizationId?: string
  modelId: string
  dimensions?: number
  pinned?: boolean
}): Promise<KiloEmbeddingModelProbe> {
  const result = await new KiloEmbedder(input)
    .validateConfiguration()
    .catch((err) => ({ valid: false, error: err instanceof Error ? err.message : String(err) }))
  return {
    ...result,
    modelUnavailable: result.error === EMBEDDING_MODEL_UNAVAILABLE,
    accountWide: isAccountWideValidationError(result.error),
  }
}
