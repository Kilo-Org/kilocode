import type { Model } from "@kilocode/sdk/v2"
import * as Log from "@opencode-ai/core/util/log"
import {
  buildModel,
  DEFAULT_BASES,
  mergeServerless,
  REST_URL,
  SERVERLESS_URL,
  SERVING_URL,
  stem,
  type BaseSpec,
} from "./catalog"

const log = Log.create({ service: "tinker-provider" })
const TIMEOUT_MS = 5_000
const SEARCH_LIMIT = 200
const RUNS_LIMIT = 100
const MAX_PAGES = 2
const MAX_METADATA_FACTS = 4

export type CheckpointKind = "permanent" | "ttl"

export type ModelFact = {
  readonly label: string
  readonly value: string
}

type RunMeta = {
  readonly loraRank?: number
  readonly userMetadata?: Readonly<Record<string, unknown>>
}

type Candidate = {
  readonly id: string
  readonly path: string
  readonly rawName: string
  readonly base: BaseSpec
  readonly createdMs: number
  readonly expiresMs?: number
  readonly kind: CheckpointKind
  readonly sizeBytes?: number
  readonly isPublic?: boolean
  readonly userMetadata?: Readonly<Record<string, unknown>>
}

export type DiscoverOptions = {
  readonly apiKey?: string
  readonly servingUrl?: string
  readonly restUrl?: string
  readonly serverlessUrl?: string
  readonly now?: number
  readonly fetch?: typeof globalThis.fetch
}

function normalizeUrl(url: string): string {
  return url.replace(/\/+$/, "")
}

export function cleanName(raw: string): string {
  const tail = raw.includes("/") ? (raw.split("/").at(-1) ?? raw) : raw
  const stripped = tail.replace(/-sampler$/i, "").trim()
  return stripped || tail.trim() || raw
}

function isoDate(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return ""
  return new Date(ms).toISOString().slice(0, 10)
}

function shortDate(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return ""
  const date = new Date(ms)
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
  return `${months.at(date.getUTCMonth()) ?? ""} ${date.getUTCDate()}`
}

function shortTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return ""
  return new Date(ms).toISOString().slice(11, 16)
}

function parseTimestamp(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value > 10_000_000_000 ? value : value * 1_000
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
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

function formatDollarRate(value: number): string {
  const digits = value > 0 && value < 0.01 ? 3 : 2
  return `$${value.toFixed(digits)}/1M`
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
  const out: ModelFact[] = []
  for (const [key, val] of Object.entries(merged)) {
    if (out.length >= MAX_METADATA_FACTS) break
    const label = key.trim()
    if (!label) continue
    if (typeof val === "string" && val.trim()) {
      out.push({ label, value: val.trim() })
      continue
    }
    if (typeof val === "number" && Number.isFinite(val)) {
      out.push({ label, value: String(val) })
      continue
    }
    if (typeof val === "boolean") {
      out.push({ label, value: val ? "Yes" : "No" })
    }
  }
  return out
}

async function fetchJson(fetcher: typeof globalThis.fetch, url: string, init: RequestInit): Promise<unknown> {
  const signal = AbortSignal.timeout(TIMEOUT_MS)
  const res = await fetcher(url, { ...init, signal }).catch((err) => {
    log.warn("Tinker request failed", { url, error: err instanceof Error ? err.message : String(err) })
    return undefined
  })
  if (!res || !res.ok) {
    if (res) log.warn("Tinker request returned non-OK status", { url, status: res.status })
    return undefined
  }
  return res.json().catch((err) => {
    log.warn("Tinker response JSON parse failed", { url, error: err instanceof Error ? err.message : String(err) })
    return undefined
  })
}

async function fetchBases(fetcher: typeof globalThis.fetch, url: string): Promise<BaseSpec[]> {
  const data = await fetchJson(fetcher, url, { method: "GET" })
  return data == null ? [...DEFAULT_BASES] : mergeServerless(data)
}

async function fetchTrainingRuns(
  fetcher: typeof globalThis.fetch,
  restUrl: string,
  apiKey: string,
): Promise<Map<string, RunMeta>> {
  const data = await fetchJson(fetcher, `${normalizeUrl(restUrl)}/api/v1/training_runs?limit=${RUNS_LIMIT}`, {
    method: "GET",
    headers: {
      "X-API-Key": apiKey,
    },
  })
  const map = new Map<string, RunMeta>()
  if (data == null || typeof data !== "object" || !("training_runs" in data) || !Array.isArray(data.training_runs)) {
    return map
  }
  for (const row of data.training_runs) {
    if (row == null || typeof row !== "object") continue
    const id = "training_run_id" in row && typeof row.training_run_id === "string" ? row.training_run_id.trim() : ""
    if (!id) continue
    const rank =
      "lora_rank" in row && typeof row.lora_rank === "number" && Number.isFinite(row.lora_rank) && row.lora_rank > 0
        ? Math.round(row.lora_rank)
        : undefined
    const meta = "user_metadata" in row ? asRecord(row.user_metadata) : undefined
    map.set(id, {
      ...(rank !== undefined ? { loraRank: rank } : {}),
      ...(meta ? { userMetadata: meta } : {}),
    })
  }
  return map
}

async function fetchServingModels(
  fetcher: typeof globalThis.fetch,
  servingUrl: string,
  apiKey: string,
  byStem: ReadonlyMap<string, BaseSpec>,
): Promise<Candidate[]> {
  const data = await fetchJson(fetcher, `${normalizeUrl(servingUrl)}/models`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
  })
  if (data == null || typeof data !== "object" || !("data" in data) || !Array.isArray(data.data)) {
    return []
  }
  const out: Candidate[] = []
  for (const row of data.data) {
    if (row == null || typeof row !== "object") continue
    const id = "id" in row && typeof row.id === "string" ? row.id.trim() : ""
    const semi = id.indexOf(";")
    if (semi <= 0) continue
    const basePart =
      "base_model" in row && typeof row.base_model === "string" && row.base_model.trim()
        ? row.base_model.trim()
        : id.slice(0, semi)
    const path = id.slice(semi + 1).trim()
    if (!path.startsWith("tinker://")) continue
    const base = byStem.get(stem(basePart))
    if (!base) continue
    out.push({
      id: `${base.id};${path}`,
      path,
      rawName: cleanName(path),
      base,
      createdMs: parseTimestamp("created" in row ? row.created : undefined),
      kind: "ttl",
    })
  }
  return out
}

async function fetchSearchCheckpoints(
  fetcher: typeof globalThis.fetch,
  restUrl: string,
  apiKey: string,
  byStem: ReadonlyMap<string, BaseSpec>,
  now: number,
): Promise<Candidate[]> {
  const out: Candidate[] = []
  const endpoint = `${normalizeUrl(restUrl)}/api/v1/checkpoints/search`

  async function page(cursor: string | undefined, depth: number): Promise<void> {
    if (depth >= MAX_PAGES) return
    const payload = {
      checkpoint_type: "sampler",
      limit: SEARCH_LIMIT,
      ...(cursor ? { cursor } : {}),
    }
    const data = await fetchJson(fetcher, endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": apiKey,
      },
      body: JSON.stringify(payload),
    })
    if (data == null || typeof data !== "object" || !("checkpoints" in data) || !Array.isArray(data.checkpoints)) {
      return
    }
    for (const row of data.checkpoints) {
      if (row == null || typeof row !== "object") continue
      const type = "checkpoint_type" in row && typeof row.checkpoint_type === "string" ? row.checkpoint_type : ""
      if (type && type !== "sampler") continue
      const expiresRaw = "expires_at" in row ? row.expires_at : undefined
      if (isExpired(expiresRaw, now)) continue
      const path = "tinker_path" in row && typeof row.tinker_path === "string" ? row.tinker_path.trim() : ""
      if (!path.startsWith("tinker://")) continue
      const baseRaw = "base_model" in row && typeof row.base_model === "string" ? row.base_model.trim() : ""
      const base = byStem.get(stem(baseRaw))
      if (!base) continue
      const rawId =
        "checkpoint_id" in row && typeof row.checkpoint_id === "string" && row.checkpoint_id.trim()
          ? row.checkpoint_id.trim()
          : path
      const permanent = expiresRaw == null
      const expiresMs = permanent ? undefined : parseTimestamp(expiresRaw)
      const sizeBytes =
        "size_bytes" in row &&
        typeof row.size_bytes === "number" &&
        Number.isFinite(row.size_bytes) &&
        row.size_bytes > 0
          ? Math.round(row.size_bytes)
          : undefined
      const isPublic = "public" in row && typeof row.public === "boolean" ? row.public : undefined
      const userMetadata = "user_metadata" in row ? asRecord(row.user_metadata) : undefined
      out.push({
        id: `${base.id};${path}`,
        path,
        rawName: cleanName(rawId),
        base,
        createdMs: parseTimestamp("time" in row ? row.time : undefined),
        ...(expiresMs ? { expiresMs } : {}),
        kind: permanent ? "permanent" : "ttl",
        ...(sizeBytes !== undefined ? { sizeBytes } : {}),
        ...(isPublic !== undefined ? { isPublic } : {}),
        ...(userMetadata ? { userMetadata } : {}),
      })
    }
    const next = "next_cursor" in data && typeof data.next_cursor === "string" ? data.next_cursor : undefined
    if (next) await page(next, depth + 1)
  }

  await page(undefined, 0)
  return out
}

function disambiguateNames(items: readonly Candidate[]): Map<string, string> {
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
    for (const item of group) {
      const day = shortDate(item.createdMs)
      dayCounts.set(day, (dayCounts.get(day) ?? 0) + 1)
    }
    for (const item of group) {
      const day = shortDate(item.createdMs)
      const time = shortTime(item.createdMs)
      const suffix =
        day && (dayCounts.get(day) ?? 0) > 1 && time
          ? `${day} · ${time}`
          : day || item.path.slice("tinker://".length, "tinker://".length + 8)
      names.set(item.id, `${raw} (${suffix})`)
    }
  }
  return names
}

function checkpointDescription(item: Candidate): string {
  const parts = [item.base.name, item.kind === "permanent" ? "Permanent" : "Expiring", isoDate(item.createdMs)].filter(
    Boolean,
  )
  return parts.join(" · ")
}

function checkpointSubtitle(item: Candidate): string {
  const day = shortDate(item.createdMs)
  return day ? `${item.base.name} · ${day}` : item.base.name
}

function retentionValue(item: Candidate): string {
  const expiry =
    item.kind === "permanent" ? "Permanent" : item.expiresMs ? `Expires ${shortDate(item.expiresMs)}` : "Expiring"
  if (item.isPublic === undefined) return expiry
  return `${expiry} · ${item.isPublic ? "Public" : "Private"}`
}

function checkpointFacts(item: Candidate, run: RunMeta | undefined): ModelFact[] {
  const saved = isoDate(item.createdMs)
  const facts: ModelFact[] = [{ label: "Base model", value: item.base.name }]
  if (run?.loraRank !== undefined) {
    facts.push({ label: "Adapter", value: `LoRA r=${run.loraRank}` })
  }
  if (item.sizeBytes !== undefined) {
    facts.push({ label: "Size", value: formatBytes(item.sizeBytes) })
  }
  facts.push({ label: "Retention", value: retentionValue(item) })
  if (saved) {
    facts.push({ label: "Saved", value: saved })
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

export async function discoverModels(opts: DiscoverOptions): Promise<Record<string, Model>> {
  const fetcher = opts.fetch ?? globalThis.fetch
  const servingUrl = normalizeUrl(opts.servingUrl ?? SERVING_URL)
  const restUrl = normalizeUrl(opts.restUrl ?? REST_URL)
  const serverlessUrl = opts.serverlessUrl ?? SERVERLESS_URL
  const now = opts.now ?? Date.now()
  const key = opts.apiKey?.trim() ?? ""

  const bases = await fetchBases(fetcher, serverlessUrl)
  const byStem = new Map(bases.map((base) => [stem(base.id), base]))

  const [searched, served, runs] = key
    ? await Promise.all([
        fetchSearchCheckpoints(fetcher, restUrl, key, byStem, now),
        fetchServingModels(fetcher, servingUrl, key, byStem),
        fetchTrainingRuns(fetcher, restUrl, key),
      ])
    : [[], [], new Map<string, RunMeta>()]

  // Search carries expires_at (permanent vs TTL); Serving /v1/models adds any eligible entries search missed.
  const merged = new Map<string, Candidate>()
  for (const item of searched) {
    merged.set(item.id, item)
  }
  for (const item of served) {
    if (!merged.has(item.id)) merged.set(item.id, item)
  }

  const ordered = [...merged.values()].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "permanent" ? -1 : 1
    if (a.createdMs !== b.createdMs) return b.createdMs - a.createdMs
    return a.rawName.localeCompare(b.rawName)
  })

  const labels = disambiguateNames(ordered)
  const models: Record<string, Model> = {}

  for (const item of ordered) {
    const runId = runIdFromPath(item.path)
    const run = runId ? runs.get(runId) : undefined
    models[item.id] = buildModel({
      id: item.id,
      name: labels.get(item.id) ?? item.rawName,
      base: item.base,
      url: servingUrl,
      releaseDate: isoDate(item.createdMs),
      description: checkpointDescription(item),
      extra: {
        subtitle: checkpointSubtitle(item),
        facts: checkpointFacts(item, run),
        tinkerKind: item.kind,
        tinkerBaseModel: item.base.name,
        tinkerCheckpoint: item.path,
      },
    })
  }

  for (const base of bases) {
    models[base.id] = buildModel({
      id: base.id,
      name: base.name,
      base,
      url: servingUrl,
      description: "Tinker Serving base model",
      extra: {
        subtitle: "Base serving model",
        facts: baseFacts(base),
        tinkerKind: "base",
        tinkerBaseModel: base.name,
      },
    })
  }

  return models
}
