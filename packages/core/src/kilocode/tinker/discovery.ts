import { createHash } from "node:crypto"
import * as Log from "../../util/log"
import {
  DEFAULT_BASES,
  isSafeId,
  parseServerless,
  REST_URL,
  SERVERLESS_URL,
  SERVING_URL,
  stem,
  type BaseSpec,
} from "./catalog"

const log = Log.create({ service: "tinker-provider" })
const DEADLINE_MS = 5_000
const SEARCH_LIMIT = 200
const RUNS_LIMIT = 100
const MAX_PAGES = 2
const MAX_RUN_PAGES = 4
const MAX_METADATA_FACTS = 4
const MAX_NAME_LEN = 96
const MAX_LABEL_LEN = 32
const MAX_VALUE_LEN = 64
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024
const MAX_DATE_MS = 8.64e15
const BASES_CACHE_TTL_MS = 10 * 60_000
const DISCOVERY_CACHE_TTL_MS = 60_000
const MAX_CACHE_ENTRIES = 32

const RESERVED_FACT_LABELS = new Set([
  "input",
  "output",
  "avg. attempt",
  "context",
  "max output",
  "billing",
  "prompt training",
  "base model",
  "adapter",
  "size",
  "expires",
  "visibility",
  "created",
  "saved",
  "cache read",
  "vision",
])

export type CheckpointRetention = "saved" | "expiring" | "unknown"

export type ModelFact = {
  readonly label: string
  readonly value: string
}

/**
 * Runtime-neutral description of one servable Tinker model. Both the v1 provider
 * (`packages/opencode`) and the v2 catalog plugin (`packages/core`) project this
 * into their own model shapes, so discovery, naming, and facts live in one place.
 */
export type TinkerEntry = {
  readonly id: string
  readonly name: string
  readonly base: BaseSpec
  readonly kind: CheckpointRetention | "base"
  readonly description: string
  readonly subtitle: string
  readonly facts: readonly ModelFact[]
  readonly releaseDate: string
  readonly checkpoint?: string
}

type RunMeta = {
  readonly loraRank?: number
  readonly corrupted?: boolean
  readonly userMetadata?: Readonly<Record<string, unknown>>
}

type RawCheckpoint = {
  readonly servedId?: string
  readonly path: string
  readonly rawName: string
  readonly baseRaw: string
  readonly createdMs: number
  readonly expiresMs?: number
  readonly retention: CheckpointRetention
  readonly sizeBytes?: number
  readonly isPublic?: boolean
  readonly userMetadata?: Readonly<Record<string, unknown>>
}

type Candidate = {
  readonly id: string
  readonly path: string
  readonly rawName: string
  readonly base: BaseSpec
  readonly createdMs: number
  readonly expiresMs?: number
  readonly retention: CheckpointRetention
  readonly sizeBytes?: number
  readonly isPublic?: boolean
  readonly userMetadata?: Readonly<Record<string, unknown>>
}

export type Fetcher = (input: string | URL, init?: RequestInit) => Promise<Response>

export type DiscoverOptions = {
  readonly apiKey?: string
  readonly servingUrl?: string
  readonly restUrl?: string
  readonly serverlessUrl?: string
  readonly now?: number
  readonly cache?: boolean
  readonly fetch?: Fetcher
}

type CacheEntry<T> = {
  readonly expiresAt: number
  readonly value: T
}

const basesCache = new Map<string, CacheEntry<BaseSpec[]>>()
const discoveryCache = new Map<string, CacheEntry<TinkerEntry[]>>()
const inFlight = new Map<string, Promise<TinkerEntry[]>>()

function hashKey(value: string): string {
  return createHash("sha256").update(value).digest("hex")
}

function pruneCache<T>(cache: Map<string, CacheEntry<T>>, now: number): void {
  for (const [k, entry] of cache) {
    if (entry.expiresAt <= now) cache.delete(k)
  }
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

type BaseIndex = {
  readonly bases: readonly BaseSpec[]
  readonly byId: ReadonlyMap<string, BaseSpec>
  readonly byStem: ReadonlyMap<string, BaseSpec>
}

function indexBases(bases: readonly BaseSpec[]): BaseIndex {
  const byId = new Map<string, BaseSpec>()
  const byStem = new Map<string, BaseSpec>()
  for (const base of bases) {
    if (!byId.has(base.id)) byId.set(base.id, base)
    const key = stem(base.id)
    if (!byStem.has(key)) byStem.set(key, base)
  }
  return { bases, byId, byStem }
}

function matchBase(index: BaseIndex, raw: string): BaseSpec | undefined {
  const exact = index.byId.get(raw)
  if (exact) return exact
  const withServing = index.byId.get(`${raw}:serving`)
  if (withServing) return withServing
  const prefix = `${raw}:`.toLowerCase()
  let best: BaseSpec | undefined
  for (const base of index.bases) {
    if (!base.id.toLowerCase().startsWith(prefix)) continue
    if (!best || base.id.length > best.id.length) best = base
  }
  return best ?? index.byStem.get(stem(raw))
}

function normalizeUrl(url: string): string {
  return url.replace(/\/+$/, "")
}

function sanitizeText(raw: string, maxLen: number): string {
  // Strip control (Cc, incl. C1) and format (Cf: zero-width, bidi marks/overrides) chars so names
  // and user_metadata labels can't render as spoofed reserved facts.
  const cleaned = raw
    .replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned
}

export function cleanName(raw: string): string {
  const tail = raw.includes("/") ? (raw.split("/").at(-1) ?? raw) : raw
  const stripped = sanitizeText(tail.replace(/-sampler$/i, ""), MAX_NAME_LEN)
  return stripped || sanitizeText(tail, MAX_NAME_LEN) || sanitizeText(raw, MAX_NAME_LEN)
}

function validDate(ms: number): Date | undefined {
  if (!Number.isFinite(ms) || ms <= 0 || ms > MAX_DATE_MS) return undefined
  const date = new Date(ms)
  return Number.isNaN(date.getTime()) ? undefined : date
}

function isoDate(ms: number): string {
  const date = validDate(ms)
  return date ? date.toISOString().slice(0, 10) : ""
}

function shortDate(ms: number, refNow?: number): string {
  const date = validDate(ms)
  if (!date) return ""
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
  const base = `${months.at(date.getUTCMonth()) ?? ""} ${date.getUTCDate()}`
  const ref = refNow !== undefined ? validDate(refNow) : undefined
  return ref && date.getUTCFullYear() !== ref.getUTCFullYear() ? `${base}, ${date.getUTCFullYear()}` : base
}

function shortTime(ms: number, withSeconds = false): string {
  const date = validDate(ms)
  return date ? date.toISOString().slice(11, withSeconds ? 19 : 16) : ""
}

export function parseTimestamp(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    const ms = value > 10_000_000_000 ? value : value * 1_000
    return ms <= MAX_DATE_MS ? ms : 0
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed) && parsed > 0 && parsed <= MAX_DATE_MS) return parsed
  }
  return 0
}

function isExpired(expires: unknown, now: number): boolean {
  if (expires == null) return false
  const ms = parseTimestamp(expires)
  return ms > 0 && ms <= now
}

function runIdFromPath(path: string): string | undefined {
  if (!path.startsWith("tinker://")) return undefined
  const body = path.slice("tinker://".length)
  const slash = body.indexOf("/")
  const id = (slash >= 0 ? body.slice(0, slash) : body).trim()
  return id || undefined
}

function formatBytes(bytes: number): string {
  if (bytes >= 1_073_741_824) return `${(bytes / 1_073_741_824).toFixed(1)} GB`
  if (bytes >= 1_048_576) return `${Math.round(bytes / 1_048_576)} MB`
  if (bytes >= 1_024) return `${Math.round(bytes / 1_024)} KB`
  return `${bytes} B`
}

export function formatDollarRate(value: number): string {
  if (value <= 0) return "$0.00/1M"
  if (value >= 0.1) return `$${value.toFixed(2)}/1M`
  return `$${Number(value.toPrecision(2)).toString()}/1M`
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function metadataFacts(
  runMeta: Readonly<Record<string, unknown>> | undefined,
  ckptMeta: Readonly<Record<string, unknown>> | undefined,
): ModelFact[] {
  const merged = { ...runMeta, ...ckptMeta }
  const seen = new Set(RESERVED_FACT_LABELS)
  const out: ModelFact[] = []
  for (const [key, val] of Object.entries(merged)) {
    if (out.length >= MAX_METADATA_FACTS) break
    const label = sanitizeText(key, MAX_LABEL_LEN)
    if (!label || seen.has(label.toLowerCase())) continue
    const formatted =
      typeof val === "string"
        ? sanitizeText(val, MAX_VALUE_LEN)
        : typeof val === "number" && Number.isFinite(val)
          ? String(val)
          : typeof val === "boolean"
            ? val
              ? "Yes"
              : "No"
            : ""
    if (!formatted) continue
    seen.add(label.toLowerCase())
    out.push({ label, value: formatted })
  }
  return out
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

async function fetchJson(
  fetcher: Fetcher,
  url: string,
  init: RequestInit,
  signal: AbortSignal,
): Promise<{ ok: boolean; data: unknown }> {
  if (signal.aborted) return { ok: false, data: undefined }
  const res = await Promise.resolve()
    .then(() => fetcher(url, { ...init, signal }))
    .catch((err) => {
      log.warn("Tinker request failed", { url, error: err instanceof Error ? err.message : String(err) })
      return undefined
    })
  if (!res) return { ok: false, data: undefined }
  if (!res.ok) {
    log.warn("Tinker request returned non-OK status", { url, status: res.status })
    void res.body?.cancel().catch(() => undefined)
    return { ok: false, data: undefined }
  }
  const text = await readBoundedText(res).catch((err) => {
    log.warn("Tinker response read failed", { url, error: err instanceof Error ? err.message : String(err) })
    return undefined
  })
  if (text === undefined) return { ok: false, data: undefined }
  try {
    return { ok: true, data: JSON.parse(text) }
  } catch (err) {
    log.warn("Tinker response JSON parse failed", { url, error: err instanceof Error ? err.message : String(err) })
    return { ok: false, data: undefined }
  }
}

async function fetchBases(
  fetcher: Fetcher,
  url: string,
  now: number,
  useCache: boolean,
  signal: AbortSignal,
): Promise<BaseSpec[]> {
  if (useCache) {
    pruneCache(basesCache, now)
    const cached = basesCache.get(url)
    if (cached && cached.expiresAt > now) return cached.value
  }
  const res = await fetchJson(fetcher, url, { method: "GET" }, signal)
  if (!res.ok || res.data == null) return [...DEFAULT_BASES]
  const { bases, parsed } = parseServerless(res.data)
  if (parsed === 0) {
    log.warn("Tinker serverless.json returned no valid base models; using built-in defaults", { url })
    return bases
  }
  if (useCache) {
    basesCache.set(url, { expiresAt: now + BASES_CACHE_TTL_MS, value: bases })
    pruneCache(basesCache, now)
  }
  return bases
}

async function fetchTrainingRuns(
  fetcher: Fetcher,
  restUrl: string,
  apiKey: string,
  signal: AbortSignal,
): Promise<{ ok: boolean; runs: Map<string, RunMeta> }> {
  const runs = new Map<string, RunMeta>()
  let ok = false

  async function page(offset: number, depth: number): Promise<void> {
    if (signal.aborted) {
      ok = false
      return
    }
    if (depth >= MAX_RUN_PAGES) return
    const url = `${normalizeUrl(restUrl)}/api/v1/training_runs?limit=${RUNS_LIMIT}&offset=${offset}`
    const res = await fetchJson(
      fetcher,
      url,
      {
        method: "GET",
        headers: {
          "X-API-Key": apiKey,
        },
      },
      signal,
    )
    if (!res.ok) {
      ok = false
      return
    }
    const data = res.data
    if (data == null || typeof data !== "object" || !("training_runs" in data) || !Array.isArray(data.training_runs)) {
      ok = false
      return
    }
    if (depth === 0) ok = true
    for (const row of data.training_runs) {
      if (row == null || typeof row !== "object") continue
      const id = "training_run_id" in row && typeof row.training_run_id === "string" ? row.training_run_id.trim() : ""
      if (!id) continue
      const rank =
        "lora_rank" in row && typeof row.lora_rank === "number" && Number.isFinite(row.lora_rank) && row.lora_rank > 0
          ? Math.round(row.lora_rank)
          : undefined
      const corrupted = "corrupted" in row && row.corrupted === true ? true : undefined
      const meta = "user_metadata" in row ? asRecord(row.user_metadata) : undefined
      runs.set(id, {
        ...(rank !== undefined ? { loraRank: rank } : {}),
        ...(corrupted ? { corrupted } : {}),
        ...(meta ? { userMetadata: meta } : {}),
      })
    }
    const cursor = "cursor" in data ? asRecord(data.cursor) : undefined
    const total = cursor && typeof cursor.total_count === "number" ? cursor.total_count : 0
    const nextOffset = offset + data.training_runs.length
    if (data.training_runs.length >= RUNS_LIMIT && (total === 0 || nextOffset < total)) {
      await page(nextOffset, depth + 1)
    }
  }

  await page(0, 0)
  return { ok, runs }
}

async function fetchServingModels(
  fetcher: Fetcher,
  servingUrl: string,
  apiKey: string,
  signal: AbortSignal,
): Promise<{ ok: boolean; items: RawCheckpoint[] }> {
  const res = await fetchJson(
    fetcher,
    `${normalizeUrl(servingUrl)}/models`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
    },
    signal,
  )
  if (!res.ok) return { ok: false, items: [] }
  const data = res.data
  if (data == null || typeof data !== "object" || !("data" in data) || !Array.isArray(data.data)) {
    return { ok: false, items: [] }
  }
  const items: RawCheckpoint[] = []
  for (const row of data.data) {
    if (row == null || typeof row !== "object") continue
    const id = "id" in row && typeof row.id === "string" ? row.id.trim() : ""
    const semi = id.indexOf(";")
    if (semi <= 0 || !isSafeId(id)) continue
    const basePart =
      "base_model" in row && typeof row.base_model === "string" && row.base_model.trim()
        ? row.base_model.trim()
        : id.slice(0, semi)
    const path = id.slice(semi + 1).trim()
    if (!path.startsWith("tinker://")) continue
    items.push({
      servedId: id,
      path,
      rawName: cleanName(path),
      baseRaw: basePart,
      createdMs: parseTimestamp("created" in row ? row.created : undefined),
      retention: "unknown",
    })
  }
  return { ok: true, items }
}

type SearchResult = {
  readonly ok: boolean
  readonly items: RawCheckpoint[]
  readonly expiredPaths: Set<string>
}

async function fetchSearchCheckpoints(
  fetcher: Fetcher,
  restUrl: string,
  apiKey: string,
  now: number,
  signal: AbortSignal,
): Promise<SearchResult> {
  const items: RawCheckpoint[] = []
  const expiredPaths = new Set<string>()
  const endpoint = `${normalizeUrl(restUrl)}/api/v1/checkpoints/search`
  let ok = false

  async function page(cursor: unknown, depth: number): Promise<void> {
    if (signal.aborted) {
      ok = false
      return
    }
    if (depth >= MAX_PAGES) return
    const payload = {
      checkpoint_type: "sampler",
      owner: { type: "accessible" },
      limit: SEARCH_LIMIT,
      ...(cursor != null ? { cursor } : {}),
    }
    const res = await fetchJson(
      fetcher,
      endpoint,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-API-Key": apiKey,
        },
        body: JSON.stringify(payload),
      },
      signal,
    )
    if (!res.ok) {
      ok = false
      return
    }
    const data = res.data
    if (data == null || typeof data !== "object" || !("checkpoints" in data) || !Array.isArray(data.checkpoints)) {
      ok = false
      return
    }
    if (depth === 0) ok = true
    for (const row of data.checkpoints) {
      if (row == null || typeof row !== "object") continue
      const type = "checkpoint_type" in row && typeof row.checkpoint_type === "string" ? row.checkpoint_type : ""
      if (type && type !== "sampler") continue
      const path = "tinker_path" in row && typeof row.tinker_path === "string" ? row.tinker_path.trim() : ""
      if (!path.startsWith("tinker://")) continue
      const hasExpires = "expires_at" in row
      const expiresRaw = hasExpires ? row.expires_at : undefined
      if (isExpired(expiresRaw, now)) {
        expiredPaths.add(path)
        continue
      }
      const baseRaw = "base_model" in row && typeof row.base_model === "string" ? row.base_model.trim() : ""
      if (!baseRaw) continue
      const rawId =
        "checkpoint_id" in row && typeof row.checkpoint_id === "string" && row.checkpoint_id.trim()
          ? row.checkpoint_id.trim()
          : path
      const parsedExpiry = expiresRaw == null ? 0 : parseTimestamp(expiresRaw)
      const retention: CheckpointRetention =
        hasExpires && expiresRaw === null ? "saved" : parsedExpiry > 0 ? "expiring" : "unknown"
      const sizeBytes =
        "size_bytes" in row &&
        typeof row.size_bytes === "number" &&
        Number.isFinite(row.size_bytes) &&
        row.size_bytes > 0
          ? Math.round(row.size_bytes)
          : undefined
      const isPublic = "public" in row && typeof row.public === "boolean" ? row.public : undefined
      const userMetadata = "user_metadata" in row ? asRecord(row.user_metadata) : undefined
      items.push({
        path,
        rawName: cleanName(rawId),
        baseRaw,
        createdMs: parseTimestamp("time" in row ? row.time : undefined),
        ...(parsedExpiry > 0 ? { expiresMs: parsedExpiry } : {}),
        retention,
        ...(sizeBytes !== undefined ? { sizeBytes } : {}),
        ...(isPublic !== undefined ? { isPublic } : {}),
        ...(userMetadata ? { userMetadata } : {}),
      })
    }
    const next = "next_cursor" in data ? data.next_cursor : undefined
    if (next != null && (typeof next === "object" || (typeof next === "string" && next.length > 0))) {
      await page(next, depth + 1)
    }
  }

  await page(undefined, 0)
  return { ok, items, expiredPaths }
}

function disambiguateNames(items: readonly Candidate[], now: number): Map<string, string> {
  const byName = new Map<string, Candidate[]>()
  for (const item of items) {
    const group = byName.get(item.rawName) ?? []
    group.push(item)
    byName.set(item.rawName, group)
  }

  const names = new Map<string, string>()
  for (const [raw, group] of byName) {
    if (group.length === 1) {
      const only = group.at(0)
      if (only) names.set(only.id, raw)
      continue
    }

    const dayCounts = new Map<string, number>()
    const minuteCounts = new Map<string, number>()
    const secondCounts = new Map<string, number>()
    for (const item of group) {
      const day = isoDate(item.createdMs)
      const min = `${day} ${shortTime(item.createdMs, false)}`
      const sec = `${day} ${shortTime(item.createdMs, true)}`
      dayCounts.set(day, (dayCounts.get(day) ?? 0) + 1)
      minuteCounts.set(min, (minuteCounts.get(min) ?? 0) + 1)
      secondCounts.set(sec, (secondCounts.get(sec) ?? 0) + 1)
    }

    const used = new Set<string>()
    for (const item of group) {
      const iso = isoDate(item.createdMs)
      const day = shortDate(item.createdMs, now)
      const minKey = `${iso} ${shortTime(item.createdMs, false)}`
      const secKey = `${iso} ${shortTime(item.createdMs, true)}`
      const runTag = runIdFromPath(item.path)?.slice(0, 8) ?? item.path.slice(-8)
      const baseSuffix = !day
        ? runTag
        : (dayCounts.get(iso) ?? 0) === 1
          ? day
          : (minuteCounts.get(minKey) ?? 0) === 1
            ? `${day} · ${shortTime(item.createdMs, false)}`
            : (secondCounts.get(secKey) ?? 0) === 1
              ? `${day} · ${shortTime(item.createdMs, true)}`
              : `${day} · ${shortTime(item.createdMs, true)} · ${runTag}`
      let label = `${raw} (${baseSuffix})`
      let ordinal = 2
      while (used.has(label)) {
        label = `${raw} (${baseSuffix} #${ordinal})`
        ordinal += 1
      }
      used.add(label)
      names.set(item.id, label)
    }
  }
  return names
}

function checkpointDescription(item: Candidate, now: number): string {
  const expiry =
    item.retention === "saved"
      ? "Expires: Never"
      : item.retention === "expiring" && item.expiresMs
        ? `Expires: ${shortDate(item.expiresMs, now)}`
        : undefined
  return [item.base.name, expiry, isoDate(item.createdMs)].filter(Boolean).join(" · ")
}

function checkpointSubtitle(item: Candidate, now: number): string {
  const day = shortDate(item.createdMs, now)
  return day ? `${item.base.name} · ${day}` : item.base.name
}

function checkpointFacts(item: Candidate, run: RunMeta | undefined, now: number): ModelFact[] {
  const created = isoDate(item.createdMs)
  const facts: ModelFact[] = [{ label: "Base model", value: item.base.name }]
  if (run?.loraRank !== undefined) {
    facts.push({ label: "Adapter", value: `LoRA r=${run.loraRank}` })
  }
  if (item.sizeBytes !== undefined) {
    facts.push({ label: "Size", value: formatBytes(item.sizeBytes) })
  }
  if (item.retention === "saved") {
    facts.push({ label: "Expires", value: "Never" })
  } else if (item.retention === "expiring" && item.expiresMs) {
    facts.push({ label: "Expires", value: shortDate(item.expiresMs, now) })
  }
  if (item.isPublic !== undefined) {
    facts.push({ label: "Visibility", value: item.isPublic ? "Public" : "Private" })
  }
  if (created) {
    facts.push({ label: "Created", value: created })
  }
  facts.push(...metadataFacts(run?.userMetadata, item.userMetadata))
  return facts
}

function baseFacts(base: BaseSpec): ModelFact[] {
  const facts: ModelFact[] = []
  if (base.cacheCost > 0) {
    facts.push({ label: "Cache read", value: formatDollarRate(base.cacheCost) })
  }
  facts.push({ label: "Vision", value: base.vision ? "Supported" : "Text only" })
  return facts
}

export function baseEntries(bases: readonly BaseSpec[]): TinkerEntry[] {
  return bases.map((base) => ({
    id: base.id,
    name: base.name,
    base,
    kind: "base",
    description: "Tinker Serving base model",
    subtitle: "Base serving model",
    facts: baseFacts(base),
    releaseDate: "",
  }))
}

function retentionRank(retention: CheckpointRetention): number {
  if (retention === "saved") return 0
  if (retention === "unknown") return 1
  return 2
}

async function runDiscovery(opts: {
  apiKey: string
  servingUrl: string
  restUrl: string
  serverlessUrl: string
  now: number
  useCache: boolean
  fetcher: Fetcher
}): Promise<{ ok: boolean; entries: TinkerEntry[] }> {
  // Single overall deadline bounds total Provider.list() startup latency across all Tinker calls.
  const signal = AbortSignal.timeout(DEADLINE_MS)
  const [bases, search, served, runsRes] = await Promise.all([
    fetchBases(opts.fetcher, opts.serverlessUrl, opts.now, opts.useCache, signal),
    fetchSearchCheckpoints(opts.fetcher, opts.restUrl, opts.apiKey, opts.now, signal),
    fetchServingModels(opts.fetcher, opts.servingUrl, opts.apiKey, signal),
    fetchTrainingRuns(opts.fetcher, opts.restUrl, opts.apiKey, signal),
  ])

  const index = indexBases(bases)
  const byPath = new Map<string, Candidate>()

  // Seed with server-verified /v1/models rows first so their exact served model ID wins.
  for (const raw of served.items) {
    if (search.expiredPaths.has(raw.path)) continue
    const base = matchBase(index, raw.baseRaw)
    if (!base) continue
    const id = raw.servedId ?? `${base.id};${raw.path}`
    if (!isSafeId(id)) continue
    byPath.set(raw.path, {
      id,
      path: raw.path,
      rawName: raw.rawName,
      base,
      createdMs: raw.createdMs,
      retention: raw.retention,
    })
  }

  // Overlay search rows by tinker_path so metadata enriches served rows without duplicating checkpoints.
  for (const raw of search.items) {
    const existing = byPath.get(raw.path)
    const base = existing?.base ?? matchBase(index, raw.baseRaw)
    if (!base) continue
    const id = existing?.id ?? `${base.id};${raw.path}`
    if (!isSafeId(id)) continue
    byPath.set(raw.path, {
      id,
      path: raw.path,
      rawName: raw.rawName || existing?.rawName || cleanName(raw.path),
      base,
      createdMs: raw.createdMs || existing?.createdMs || 0,
      ...(raw.expiresMs ? { expiresMs: raw.expiresMs } : {}),
      retention: raw.retention,
      ...(raw.sizeBytes !== undefined ? { sizeBytes: raw.sizeBytes } : {}),
      ...(raw.isPublic !== undefined ? { isPublic: raw.isPublic } : {}),
      ...(raw.userMetadata ? { userMetadata: raw.userMetadata } : {}),
    })
  }

  const ordered = [...byPath.values()].sort((a, b) => {
    const rankDiff = retentionRank(a.retention) - retentionRank(b.retention)
    if (rankDiff !== 0) return rankDiff
    if (a.createdMs !== b.createdMs) return b.createdMs - a.createdMs
    return a.rawName.localeCompare(b.rawName)
  })

  const labels = disambiguateNames(ordered, opts.now)
  const entries: TinkerEntry[] = []

  for (const item of ordered) {
    const runId = runIdFromPath(item.path)
    const run = runId ? runsRes.runs.get(runId) : undefined
    if (run?.corrupted) continue
    entries.push({
      id: item.id,
      name: labels.get(item.id) ?? item.rawName,
      base: item.base,
      kind: item.retention,
      description: checkpointDescription(item, opts.now),
      subtitle: checkpointSubtitle(item, opts.now),
      facts: checkpointFacts(item, run, opts.now),
      releaseDate: isoDate(item.createdMs),
      checkpoint: item.path,
    })
  }

  return {
    ok: search.ok && served.ok && runsRes.ok,
    entries: [...entries, ...baseEntries(bases)],
  }
}

export async function discoverEntries(opts: DiscoverOptions): Promise<TinkerEntry[]> {
  const servingUrl = normalizeUrl(opts.servingUrl ?? SERVING_URL)
  const key = opts.apiKey?.trim() ?? ""

  // Avoid network calls during Provider.list() when the user has not configured a Tinker key.
  if (!key) return baseEntries(DEFAULT_BASES)

  const fetcher = opts.fetch ?? globalThis.fetch
  const restUrl = normalizeUrl(opts.restUrl ?? REST_URL)
  const serverlessUrl = opts.serverlessUrl ?? SERVERLESS_URL
  const now = opts.now ?? Date.now()
  const useCache = opts.cache ?? opts.fetch === undefined
  const cacheKey = hashKey(`${key}\0${servingUrl}\0${restUrl}\0${serverlessUrl}`)

  if (useCache) {
    pruneCache(discoveryCache, now)
    const cached = discoveryCache.get(cacheKey)
    if (cached && cached.expiresAt > now) return cached.value
    const pending = inFlight.get(cacheKey)
    if (pending) return pending
  }

  const task = runDiscovery({
    apiKey: key,
    servingUrl,
    restUrl,
    serverlessUrl,
    now,
    useCache,
    fetcher,
  })

  if (!useCache) return (await task).entries

  const shared = task.then((res) => {
    // Only cache when at least one authenticated endpoint succeeded; never poison cache on 401/503.
    if (res.ok) {
      discoveryCache.set(cacheKey, { expiresAt: now + DISCOVERY_CACHE_TTL_MS, value: res.entries })
      pruneCache(discoveryCache, now)
    }
    return res.entries
  })

  inFlight.set(cacheKey, shared)
  try {
    return await shared
  } finally {
    inFlight.delete(cacheKey)
  }
}
