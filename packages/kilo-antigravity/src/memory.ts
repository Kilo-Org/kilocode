import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { canonicalRoot, projectId, storageRoot, tokenize } from "./paths.ts"

export type MemoryCategory = "project" | "environment" | "corrections" | "constraints" | "digest"

export interface MemoryRecord {
  key: string
  category: MemoryCategory
  text: string
  tokens: string[]
  session?: string
  updatedAt: number
}

interface MemoryStore {
  version: 1
  root: string
  records: MemoryRecord[]
}

const CATEGORIES = new Set<MemoryCategory>(["project", "environment", "corrections", "constraints", "digest"])

const SECRETS = [
  /sk-[A-Za-z0-9_-]{20,}/g,
  /gh[pousr]_[A-Za-z0-9_]{20,}/g,
  /AIza[0-9A-Za-z_-]{30,}/g,
  /xox[baprs]-[A-Za-z0-9-]{20,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /["']?[\w.-]*(?<![a-z0-9])(?:password|passphrase|api[_ -]?key|secret|token|credential|authorization|auth|private[_ -]?key|access[_ -]?key)s?(?![a-z0-9])[\w.-]*["']?\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|(?=[^\s,}\r\n]{6})[^\s,}\r\n]*[^A-Za-z\s,}\r\n][^\s,}\r\n]*|[A-Za-z]{16,}[^\s,}\r\n]*)/gi,
  /["']?[\w.-]*(?<![a-z0-9])(?:password|passphrase|api[_ -]?key|secret|token|credential|private[_ -]?key|access[_ -]?key)s?(?![a-z0-9])[\w.-]*["']?\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,}\r\n]+)/gi,
]

const URI_CANDIDATE = /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi

export function redactSecrets(input: string): string {
  const scrubbedUri = input.replace(URI_CANDIDATE, (raw) => {
    const info = extractUserinfo(raw)
    return info ? raw.replace(`${info}@`, "[redacted]@") : raw
  })
  return SECRETS.reduce((acc, pattern) => acc.replace(pattern, "[redacted]"), scrubbedUri)
}

function extractUserinfo(raw: string): string | undefined {
  const sep = raw.indexOf("//")
  if (sep < 0) return undefined
  const authority = raw.slice(sep + 2).split(/[/?#]/).at(0) ?? ""
  const at = authority.lastIndexOf("@")
  if (at < 1) return undefined
  const info = authority.slice(0, at)
  return info === "git" ? undefined : info
}

function deriveKey(text: string): string {
  const normalized = text
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .split("_")
    .filter(Boolean)
    .slice(0, 6)
    .join("_")
  if (normalized.length >= 2) return normalized.slice(0, 64)
  return `mem_${crypto.createHash("sha1").update(text).digest("hex").slice(0, 10)}`
}

function storeDir(env: Record<string, string | undefined>, workspace?: string): { root: string; dir: string; file: string } {
  const root = canonicalRoot(workspace)
  const dir = path.join(storageRoot(env, root), "memory", projectId(root))
  fs.mkdirSync(dir, { recursive: true })
  return { root, dir, file: path.join(dir, "store.json") }
}

function loadStore(env: Record<string, string | undefined>, workspace?: string): {
  root: string
  dir: string
  file: string
  store: MemoryStore
} {
  const loc = storeDir(env, workspace)
  if (!fs.existsSync(loc.file)) {
    return { ...loc, store: { version: 1, root: loc.root, records: [] } }
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(loc.file, "utf8")) as MemoryStore
    const records = Array.isArray(parsed.records) ? parsed.records : []
    return { ...loc, store: { version: 1, root: loc.root, records } }
  } catch {
    return { ...loc, store: { version: 1, root: loc.root, records: [] } }
  }
}

function persistStore(loc: { root: string; dir: string; file: string }, records: MemoryRecord[]): void {
  const payload: MemoryStore = { version: 1, root: loc.root, records }
  fs.writeFileSync(loc.file, JSON.stringify(payload, null, 2) + "\n", "utf8")
  const lines = [
    `# Project Memory (${path.basename(loc.root)})`,
    `Canonical Root: ${loc.root}`,
    "",
    ...records.map((rec) => {
      const date = new Date(rec.updatedAt).toISOString().slice(0, 10)
      const sess = rec.session ? ` [session=${rec.session}]` : ""
      return `- **[${rec.category}]** \`${rec.key}\`${sess} (${date}): ${rec.text}`
    }),
  ]
  fs.writeFileSync(path.join(loc.dir, "INDEX.md"), lines.join("\n") + "\n", "utf8")
}

export interface SaveMemoryInput {
  action?: string
  workspace?: string
  category?: string
  key?: string
  text?: string
  query?: string
  sessionID?: string
}

export function saveMemory(input: SaveMemoryInput, env: Record<string, string | undefined>): string {
  const action = input.action
  if (action !== "remember" && action !== "correct" && action !== "forget" && action !== "skip") {
    throw new Error("action must be one of: remember, correct, forget, skip")
  }
  if (action === "skip") return "Skipped saving memory (outside project-memory scope)."

  const loaded = loadStore(env, input.workspace)
  if (action === "forget") return forgetRecord(loaded, input)

  const raw = String(input.text ?? "").trim()
  if (!raw) throw new Error("text is required for remember/correct")

  const cleaned = redactSecrets(raw)
  const fallback: MemoryCategory = action === "correct" ? "corrections" : "project"
  const category = isCategory(input.category) ? input.category : fallback
  const key = input.key ? deriveKey(input.key) : deriveKey(cleaned)
  const record: MemoryRecord = {
    key,
    category,
    text: cleaned,
    tokens: tokenize(`${key} ${category} ${cleaned}`),
    session: input.sessionID?.trim() || undefined,
    updatedAt: Date.now(),
  }

  const next = [record, ...loaded.store.records.filter((item) => item.key !== key)]
  persistStore(loaded, next)
  return `Saved [${category}] memory "${key}" for ${path.basename(loaded.root)}:\n${cleaned}`
}

function isCategory(val?: string): val is MemoryCategory {
  return typeof val === "string" && CATEGORIES.has(val as MemoryCategory)
}

function forgetRecord(
  loaded: { root: string; dir: string; file: string; store: MemoryStore },
  input: SaveMemoryInput,
): string {
  const needle = String(input.query ?? input.key ?? "").trim().toLowerCase()
  if (!needle) throw new Error("query or key is required for forget")

  const exact = loaded.store.records.filter((rec) => rec.key.toLowerCase() === needle)
  const removed =
    exact.length > 0
      ? exact
      : loaded.store.records.filter(
          (rec) => rec.key.toLowerCase().includes(needle) || rec.text.toLowerCase().includes(needle),
        )

  if (removed.length === 0) return `No matching memory found for "${needle}".`
  const dropKeys = new Set(removed.map((rec) => rec.key))
  persistStore(
    loaded,
    loaded.store.records.filter((rec) => !dropKeys.has(rec.key)),
  )
  return `Removed ${removed.length} memory entry(s): ${[...dropKeys].join(", ")}`
}

export interface RecallMemoryInput {
  mode?: string
  query?: string
  workspace?: string
  sessionID?: string
  limit?: number
}

export function listMemories(env: Record<string, string | undefined>, workspace?: string, limit = 12): MemoryRecord[] {
  const loaded = loadStore(env, workspace)
  return loaded.store.records.slice(0, limit)
}

export function recallMemory(input: RecallMemoryInput, env: Record<string, string | undefined>): string {
  const mode = input.mode ?? "search"
  if (mode !== "search" && mode !== "typed" && mode !== "digest" && mode !== "catalog") {
    throw new Error("mode must be one of: search, typed, digest, catalog")
  }
  const limit = Math.min(Math.max(Number(input.limit) || 8, 1), 25)
  const query = String(input.query ?? "").trim()
  const loaded = loadStore(env, input.workspace)

  if (mode === "catalog") {
    const q = query.toLowerCase()
    const hits = q
      ? loaded.store.records.filter((r) => r.key.toLowerCase().includes(q) || r.text.toLowerCase().includes(q))
      : loaded.store.records
    return formatMemories(loaded.root, mode, hits.slice(0, limit), query)
  }

  if (mode === "digest" && !query) {
    const digests = loaded.store.records.filter(
      (r) => r.category === "digest" && (!input.sessionID || r.session === input.sessionID),
    )
    return formatMemories(loaded.root, mode, digests.slice(0, limit))
  }

  if (!query) throw new Error(`query is required when mode="${mode}"`)
  const terms = tokenize(query)
  const scoped = filterByMode(loaded.store.records, mode)
  const scored = scoped
    .map((rec) => ({ rec, score: scoreRecord(rec, terms) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || b.rec.updatedAt - a.rec.updatedAt)
    .slice(0, limit)
    .map((entry) => entry.rec)

  return formatMemories(loaded.root, mode, scored, query)
}

function filterByMode(records: MemoryRecord[], mode: string): MemoryRecord[] {
  if (mode === "typed") return records.filter((r) => r.category !== "digest")
  if (mode === "digest") return records.filter((r) => r.category === "digest")
  return records
}

function scoreRecord(rec: MemoryRecord, terms: string[]): number {
  const set = new Set(rec.tokens)
  return terms.reduce((sum, term) => sum + (set.has(term) ? 1 : 0), 0)
}

function formatMemories(root: string, mode: string, hits: MemoryRecord[], query?: string): string {
  if (hits.length === 0) {
    const suffix = query ? ` matching "${query}"` : ""
    return `No project memories found (${mode})${suffix} for ${root}. Try mode="catalog" to list stored keys.`
  }
  return [
    `Project memory (${mode}) for ${root} — ${hits.length} entry(s):`,
    "",
    ...hits.map((rec) => {
      const date = new Date(rec.updatedAt).toISOString().slice(0, 10)
      const sess = rec.session ? ` session=${rec.session}` : ""
      return `- [${rec.category}] ${rec.key}${sess} (${date}) :: ${rec.text}`
    }),
  ].join("\n")
}
