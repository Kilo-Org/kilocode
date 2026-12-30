import { z } from "zod"
import { resolveKiloGatewayBaseUrl } from "./url.js"

export type KiloEmbeddingModel = {
  id: string
  name: string
  dimension: number
  scoreThreshold: number
  note?: string
}

export type KiloEmbeddingModelCatalog = {
  defaultModel: string
  models: KiloEmbeddingModel[]
  aliases: Record<string, string>
}

export type KiloEmbeddingModelCatalogIssue = {
  code: "http" | "invalid-response" | "network"
  message: string
  retryAfter?: string
  status?: number
}

export const EMPTY_KILO_EMBEDDING_MODEL_CATALOG: KiloEmbeddingModelCatalog = {
  defaultModel: "",
  models: [],
  aliases: {},
}

const model = z.object({
  id: z.string(),
  name: z.string(),
  dimension: z.number().int().positive(),
  scoreThreshold: z.number(),
  note: z.string().optional(),
})

const catalog = z.object({
  defaultModel: z.string(),
  models: z.array(model),
  aliases: z.record(z.string(), z.string()),
})

type Options = {
  baseURL?: string
  managedBaseURL?: string
  /** Sends the managed catalog request with a caller's credential (for example a KILO_API_KEY transport). */
  fetch?: (url: string, init?: RequestInit) => Promise<Response>
  token?: string
  signal?: AbortSignal
  attempts?: number
  onError?: (issue: KiloEmbeddingModelCatalogIssue) => void
}

const retryable = (status: number) => status === 408 || status === 425 || status === 429 || status >= 500

function wait(ms: number, signal?: AbortSignal) {
  if (signal?.aborted) return Promise.reject(signal.reason)
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort)
      resolve()
    }, ms)
    signal?.addEventListener("abort", abort, { once: true })
  })
}

export async function fetchKiloEmbeddingModelCatalog(options: Options = {}): Promise<KiloEmbeddingModelCatalog> {
  const url = options.managedBaseURL
    ? new URL(options.managedBaseURL.replace(/\/$/, "") + "/embedding-models")
    : new URL("embedding-models", resolveKiloGatewayBaseUrl({ baseURL: options.baseURL, token: options.token }))
  const requested = options.attempts ?? 3
  const attempts = Number.isFinite(requested) ? Math.min(3, Math.max(1, Math.floor(requested))) : 3
  const issue = { current: undefined as KiloEmbeddingModelCatalogIssue | undefined }

  for (const attempt of Array.from({ length: attempts }, (_, index) => index)) {
    if (options.signal?.aborted) throw options.signal.reason
    try {
      const response = options.fetch
        ? await options.fetch(url.href, { signal: options.signal, redirect: "error" })
        : await fetch(url, { signal: options.signal, redirect: "error" })
      if (!response.ok) {
        const retryAfter = response.headers.get("Retry-After")
        issue.current = {
          code: "http",
          message: `Unable to load Kilo embedding models (HTTP ${response.status}).`,
          status: response.status,
          ...(retryAfter === null ? {} : { retryAfter }),
        }
        if (!retryable(response.status) || attempt === attempts - 1) break
        await wait(200 * 2 ** attempt, options.signal)
        continue
      }
      const body = await response.json().catch(() => undefined)
      const parsed = catalog.safeParse(body)
      if (parsed.success) return parsed.data
      issue.current = {
        code: "invalid-response",
        message: "Kilo returned an invalid embedding model catalog.",
      }
      break
    } catch {
      if (options.signal?.aborted) throw options.signal.reason
      issue.current = {
        code: "network",
        message: "Unable to connect to Kilo to load embedding models. Check your network connection and try again.",
      }
      if (attempt === attempts - 1) break
      await wait(200 * 2 ** attempt, options.signal)
    }
  }

  if (issue.current) options.onError?.(issue.current)
  return EMPTY_KILO_EMBEDDING_MODEL_CATALOG
}
