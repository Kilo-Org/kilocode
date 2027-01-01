import { createHash } from "node:crypto"
import * as Log from "../../util/log"
import { API_URL, DEFAULT_MODELS, parseModelsPayload, type NeuroRoutersModel } from "./catalog"

const log = Log.create({ service: "neurorouters-provider" })
const REQUEST_TIMEOUT_MS = 5_000
const CACHE_TTL_MS = 60_000
const MAX_CACHE_ENTRIES = 32
const MAX_BODY_BYTES = 4 * 1024 * 1024

export type Fetcher = (input: string | URL, init?: RequestInit) => Promise<Response>

export type DiscoverOptions = {
  readonly apiKey?: string
  readonly apiUrl?: string
  readonly now?: number
  readonly cache?: boolean
  readonly fetch?: Fetcher
}

type CacheRecord = {
  readonly expiresAt: number
  readonly models: readonly NeuroRoutersModel[]
}

const catalogCache = new Map<string, CacheRecord>()
const pendingRequests = new Map<string, Promise<readonly NeuroRoutersModel[]>>()

function buildCacheKey(apiUrl: string, apiKey: string): string {
  return createHash("sha256").update(`${apiUrl}\0${apiKey}`).digest("hex")
}

function evictExpired(now: number): void {
  for (const [key, entry] of catalogCache) {
    if (entry.expiresAt <= now) catalogCache.delete(key)
  }
  while (catalogCache.size > MAX_CACHE_ENTRIES) {
    const first = catalogCache.keys().next().value
    if (first === undefined) break
    catalogCache.delete(first)
  }
}

async function readBoundedText(response: Response): Promise<string> {
  const lenHeader = response.headers.get("content-length")
  const declared = lenHeader ? Number(lenHeader) : 0
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`NeuroRouters /models response exceeds ${MAX_BODY_BYTES} bytes`)
  }
  if (!response.body) {
    const text = await response.text()
    if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) {
      throw new Error(`NeuroRouters /models response exceeds ${MAX_BODY_BYTES} bytes`)
    }
    return text
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const step = await reader.read()
      if (step.done) break
      total += step.value.byteLength
      if (total > MAX_BODY_BYTES) {
        throw new Error(`NeuroRouters /models response exceeds ${MAX_BODY_BYTES} bytes`)
      }
      chunks.push(step.value)
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    throw error
  } finally {
    reader.releaseLock()
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(merged)
}

async function readJsonWithCap(response: Response): Promise<unknown> {
  const text = await readBoundedText(response)
  return JSON.parse(text)
}

async function fetchLiveModels(apiUrl: string, apiKey: string, fetcher: Fetcher): Promise<NeuroRoutersModel[] | null> {
  const endpoint = `${apiUrl.replace(/\/+$/, "")}/models`
  const response = await fetcher(endpoint, {
    method: "GET",
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (!response.ok) {
    log.warn("NeuroRouters /models returned non-2xx status", { status: response.status })
    await response.body?.cancel().catch(() => undefined)
    return null
  }
  const payload = await readJsonWithCap(response)
  const parsed = parseModelsPayload(payload)
  if (parsed.length === 0) {
    log.warn("NeuroRouters /models returned no valid models; keeping defaults")
    return null
  }
  return parsed
}

/**
 * Discovers live NeuroRouters models when an API key is available.
 * With no API key, returns DEFAULT_MODELS immediately without network traffic.
 */
export async function discoverModels(opts: DiscoverOptions = {}): Promise<readonly NeuroRoutersModel[]> {
  const apiKey = opts.apiKey?.trim()
  if (!apiKey) return DEFAULT_MODELS

  const apiUrl = (opts.apiUrl ?? API_URL).replace(/\/+$/, "")
  const useCache = opts.cache !== false
  const now = opts.now ?? Date.now()
  const fetcher: Fetcher = opts.fetch ?? ((input, init) => fetch(input, init))

  if (!useCache) {
    try {
      const live = await fetchLiveModels(apiUrl, apiKey, fetcher)
      return live ?? DEFAULT_MODELS
    } catch (error) {
      log.warn("NeuroRouters model discovery failed; falling back to defaults", { error: String(error) })
      return DEFAULT_MODELS
    }
  }

  evictExpired(now)
  const cacheKey = buildCacheKey(apiUrl, apiKey)
  const cached = catalogCache.get(cacheKey)
  if (cached && cached.expiresAt > now) return cached.models

  const existing = pendingRequests.get(cacheKey)
  if (existing) return existing

  const work = (async (): Promise<readonly NeuroRoutersModel[]> => {
    try {
      const live = await fetchLiveModels(apiUrl, apiKey, fetcher)
      if (!live) return DEFAULT_MODELS
      evictExpired(now)
      catalogCache.set(cacheKey, { expiresAt: now + CACHE_TTL_MS, models: live })
      return live
    } catch (error) {
      log.warn("NeuroRouters model discovery failed; falling back to defaults", { error: String(error) })
      return DEFAULT_MODELS
    } finally {
      pendingRequests.delete(cacheKey)
    }
  })()

  pendingRequests.set(cacheKey, work)
  return work
}

export function clearDiscoveryCache(): void {
  catalogCache.clear()
  pendingRequests.clear()
}
