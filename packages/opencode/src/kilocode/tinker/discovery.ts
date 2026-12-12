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
const MAX_PAGES = 2

export type CheckpointKind = "permanent" | "ttl"

type Candidate = {
  readonly id: string
  readonly path: string
  readonly rawName: string
  readonly base: BaseSpec
  readonly createdMs: number
  readonly kind: CheckpointKind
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
      if (isExpired("expires_at" in row ? row.expires_at : undefined, now)) continue
      const path = "tinker_path" in row && typeof row.tinker_path === "string" ? row.tinker_path.trim() : ""
      if (!path.startsWith("tinker://")) continue
      const baseRaw = "base_model" in row && typeof row.base_model === "string" ? row.base_model.trim() : ""
      const base = byStem.get(stem(baseRaw))
      if (!base) continue
      const rawId =
        "checkpoint_id" in row && typeof row.checkpoint_id === "string" && row.checkpoint_id.trim()
          ? row.checkpoint_id.trim()
          : path
      const permanent = !("expires_at" in row) || row.expires_at == null
      out.push({
        id: `${base.id};${path}`,
        path,
        rawName: cleanName(rawId),
        base,
        createdMs: parseTimestamp("time" in row ? row.time : undefined),
        kind: permanent ? "permanent" : "ttl",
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

export async function discoverModels(opts: DiscoverOptions): Promise<Record<string, Model>> {
  const fetcher = opts.fetch ?? globalThis.fetch
  const servingUrl = normalizeUrl(opts.servingUrl ?? SERVING_URL)
  const restUrl = normalizeUrl(opts.restUrl ?? REST_URL)
  const serverlessUrl = opts.serverlessUrl ?? SERVERLESS_URL
  const now = opts.now ?? Date.now()
  const key = opts.apiKey?.trim() ?? ""

  const bases = await fetchBases(fetcher, serverlessUrl)
  const byStem = new Map(bases.map((base) => [stem(base.id), base]))

  const checkpoints = key
    ? await Promise.all([
        fetchSearchCheckpoints(fetcher, restUrl, key, byStem, now),
        fetchServingModels(fetcher, servingUrl, key, byStem),
      ])
    : [[], []]

  // Search carries expires_at (permanent vs TTL); Serving /v1/models adds any eligible entries search missed.
  const merged = new Map<string, Candidate>()
  for (const item of checkpoints.at(0) ?? []) {
    merged.set(item.id, item)
  }
  for (const item of checkpoints.at(1) ?? []) {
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
    models[item.id] = buildModel({
      id: item.id,
      name: labels.get(item.id) ?? item.rawName,
      base: item.base,
      url: servingUrl,
      releaseDate: isoDate(item.createdMs),
      description: checkpointDescription(item),
      extra: {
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
        tinkerKind: "base",
        tinkerBaseModel: base.name,
      },
    })
  }

  return models
}
