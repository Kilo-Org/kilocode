import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { projectId, storageRoot, tokenize } from "./paths.ts"

const EXTS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".go",
  ".rs",
  ".java",
  ".kt",
  ".kts",
  ".c",
  ".cc",
  ".cpp",
  ".h",
  ".hpp",
  ".cs",
  ".rb",
  ".php",
  ".swift",
  ".scala",
  ".dart",
  ".lua",
  ".zig",
  ".sh",
  ".sql",
  ".graphql",
  ".proto",
  ".yaml",
  ".yml",
  ".toml",
  ".md",
  ".mdx",
])

const IGNORED = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  ".next",
  ".turbo",
  "target",
  "vendor",
  "coverage",
  "__pycache__",
  ".venv",
  ".worktrees",
  ".kilo-dev",
])

const MAX_BYTES = 512 * 1024
const MAX_FILES = 5000
const CHUNK_TARGET = 1400
const CHUNK_MIN = 220

const BOUNDARY =
  /^(?:export\s+|async\s+|pub\s+|public\s+|private\s+|protected\s+)*(?:function|class|interface|type|enum|namespace|const\s+\w+\s*=\s*(?:async\s*)?\(|def|func|struct|impl|trait|mod|#+\s)\b/

const SYMBOL =
  /(?:function|class|interface|type|enum|namespace|def|func|struct|trait|impl)\s+([A-Za-z_][A-Za-z0-9_]*)|(?:export\s+)?(?:const|let|var)\s+([A-Za-z_][A-Za-z0-9_]*)\s*=/g

export interface CodeChunk {
  relpath: string
  start: number
  end: number
  symbols: string[]
  code: string
  pathTokens: string[]
  symbolTokens: string[]
  bodyTokens: string[]
}

interface CachedFile {
  mtime: number
  size: number
  chunks: CodeChunk[]
}

interface IndexCache {
  version: 1
  files: Record<string, CachedFile>
}

export interface SearchStats {
  workspace: string
  cacheDir: string
  files: number
  chunks: number
  updated: number
  embeddingsAvailable: boolean
}

export function chunkSource(relpath: string, content: string): CodeChunk[] {
  const lines = content.split(/\r?\n/)
  const pathTokens = tokenize(relpath)
  const out: CodeChunk[] = []
  let start = 1
  let buf: string[] = []
  let chars = 0

  const flush = (end: number) => {
    const code = buf.join("\n").trimEnd()
    if (code.trim()) {
      const symbols = extractSymbols(code)
      out.push({
        relpath,
        start,
        end,
        symbols,
        code,
        pathTokens,
        symbolTokens: tokenize(symbols.join(" ")),
        bodyTokens: tokenize(code),
      })
    }
    buf = []
    chars = 0
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines.at(i) ?? ""
    if (shouldSplit(line, chars) && buf.length > 0) {
      flush(i)
      start = i + 1
    }
    buf.push(line)
    chars += line.length + 1
  }
  if (buf.length > 0) flush(lines.length)
  return out
}

function shouldSplit(line: string, chars: number): boolean {
  const trimmed = line.trimStart()
  if (chars >= CHUNK_MIN && BOUNDARY.test(trimmed)) return true
  if (chars + line.length <= CHUNK_TARGET) return false
  return trimmed === "" || trimmed === "}" || chars >= CHUNK_TARGET * 1.3
}

function extractSymbols(code: string): string[] {
  const set = new Set<string>()
  for (const m of code.matchAll(SYMBOL)) {
    const name = m.at(1) ?? m.at(2)
    if (name && name.length >= 2) set.add(name)
  }
  return [...set]
}

function normalizeScope(sub?: string): string {
  if (!sub) return ""
  const clean = sub
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\/+/, "")
    .replace(/^\/+|\/+$/g, "")
  if (!clean || clean === "." || clean.startsWith("..")) return ""
  return clean
}

function discoverFiles(root: string, scope: string): string[] {
  const args = ["ls-files", "-z", "--cached", "--others", "--exclude-standard", ...(scope ? ["--", scope] : [])]
  const git = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024, timeout: 5000 })
  if (git.status === 0 && git.stdout) {
    return git.stdout
      .split("\0")
      .filter((rel) => rel && EXTS.has(path.extname(rel).toLowerCase()) && !hasIgnoredSegment(rel))
      .slice(0, MAX_FILES)
  }
  return walkFiles(root, scope ? path.join(root, scope) : root)
}

function hasIgnoredSegment(rel: string): boolean {
  return rel.split("/").some((part) => IGNORED.has(part))
}

function walkFiles(root: string, startDir: string): string[] {
  const found: string[] = []
  const visit = (dir: string) => {
    if (found.length >= MAX_FILES) return
    const items = readDirSafe(dir)
    for (const item of items) {
      if (found.length >= MAX_FILES || IGNORED.has(item.name)) continue
      const full = path.join(dir, item.name)
      if (item.isDirectory()) visit(full)
      if (item.isFile() && EXTS.has(path.extname(item.name).toLowerCase())) {
        found.push(path.relative(root, full).split(path.sep).join("/"))
      }
    }
  }
  if (fs.statSync(startDir, { throwIfNoEntry: false })?.isDirectory()) visit(startDir)
  return found
}

function readDirSafe(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
}

function loadIndexCache(cacheFile: string): IndexCache {
  if (!fs.existsSync(cacheFile)) return { version: 1, files: {} }
  try {
    const parsed = JSON.parse(fs.readFileSync(cacheFile, "utf8")) as IndexCache
    return parsed && typeof parsed.files === "object" ? parsed : { version: 1, files: {} }
  } catch {
    return { version: 1, files: {} }
  }
}

export function syncCodebaseIndex(
  root: string,
  scope: string,
  env: Record<string, string | undefined>,
): { chunks: CodeChunk[]; stats: SearchStats } {
  const cacheDir = path.join(storageRoot(env, root), "index", projectId(root))
  fs.mkdirSync(cacheDir, { recursive: true })
  const cacheFile = path.join(cacheDir, "chunks.json")
  const cache = loadIndexCache(cacheFile)
  const rels = discoverFiles(root, scope)
  let updated = 0

  for (const rel of rels) {
    const entry = refreshFileEntry(root, rel, cache.files[rel])
    if (!entry) continue
    if (entry.refreshed) updated++
    cache.files[rel] = entry.cached
  }

  if (updated > 0) {
    fs.writeFileSync(cacheFile, JSON.stringify(cache), "utf8")
  }

  const active = rels.flatMap((rel) => cache.files[rel]?.chunks ?? [])
  const totalFiles = Object.keys(cache.files).length
  const totalChunks = Object.values(cache.files).reduce((sum, f) => sum + f.chunks.length, 0)

  return {
    chunks: active,
    stats: {
      workspace: root,
      cacheDir,
      files: totalFiles,
      chunks: totalChunks,
      updated,
      embeddingsAvailable: Boolean(env.GEMINI_API_KEY || env.GOOGLE_API_KEY || env.OPENAI_API_KEY),
    },
  }
}

function refreshFileEntry(
  root: string,
  rel: string,
  prev?: CachedFile,
): { cached: CachedFile; refreshed: boolean } | undefined {
  const full = path.join(root, rel)
  const info = fs.statSync(full, { throwIfNoEntry: false })
  if (!info?.isFile() || info.size === 0 || info.size > MAX_BYTES) return undefined
  const mtime = Math.trunc(info.mtimeMs)
  if (prev && prev.mtime === mtime && prev.size === info.size) {
    return { cached: prev, refreshed: false }
  }
  const buf = readBufferSafe(full)
  if (!buf || buf.subarray(0, 4096).includes(0)) return undefined
  return {
    cached: { mtime, size: info.size, chunks: chunkSource(rel, buf.toString("utf8")) },
    refreshed: true,
  }
}

function readBufferSafe(full: string): Buffer | undefined {
  try {
    return fs.readFileSync(full)
  } catch {
    return undefined
  }
}

function scoreChunks(chunks: CodeChunk[], terms: string[]): Array<{ chunk: CodeChunk; score: number; mode: string }> {
  if (chunks.length === 0 || terms.length === 0) return []
  const df = new Map<string, number>()
  for (const term of terms) df.set(term, 0)

  const prepared = chunks.map((chunk) => {
    const pathSet = new Set(chunk.pathTokens)
    const symSet = new Set(chunk.symbolTokens)
    const bodyCounts = new Map<string, number>()
    for (const tok of chunk.bodyTokens) bodyCounts.set(tok, (bodyCounts.get(tok) ?? 0) + 1)
    for (const term of terms) {
      if (pathSet.has(term) || symSet.has(term) || bodyCounts.has(term)) {
        df.set(term, (df.get(term) ?? 0) + 1)
      }
    }
    return { chunk, pathSet, symSet, bodyCounts, len: Math.max(chunk.bodyTokens.length, 1) }
  })

  const avgLen = prepared.reduce((sum, p) => sum + p.len, 0) / prepared.length
  const total = prepared.length

  return prepared
    .map((item) => {
      let score = 0
      for (const term of terms) {
        const hits =
          (item.pathSet.has(term) ? 3 : 0) + (item.symSet.has(term) ? 5 : 0) + (item.bodyCounts.get(term) ?? 0)
        if (hits === 0) continue
        const docFreq = df.get(term) ?? 0
        const idf = Math.log(1 + (total - docFreq + 0.5) / (docFreq + 0.5))
        const norm = (hits * 2.2) / (hits + 1.2 * (0.25 + 0.75 * (item.len / avgLen)))
        score += idf * norm
      }
      return { chunk: item.chunk, score, mode: "bm25-ast" }
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
}

export interface SearchCodeInput {
  query?: string
  workspace?: string
  path?: string
  limit?: number
  rerank?: boolean
}

export async function searchCodebase(
  input: SearchCodeInput,
  env: Record<string, string | undefined>,
): Promise<string> {
  const query = String(input.query ?? "").trim()
  if (!query) throw new Error("query is required")

  const root = path.resolve(input.workspace && input.workspace.trim() ? input.workspace.trim() : process.cwd())
  if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`Workspace directory not found: ${root}`)
  }

  const scope = normalizeScope(input.path)
  const limit = Math.min(Math.max(Number(input.limit) || 8, 1), 25)
  const terms = tokenize(query)
  if (terms.length === 0) return `Query "${query}" produced no searchable tokens.`

  const synced = syncCodebaseIndex(root, scope, env)
  const ranked = scoreChunks(synced.chunks, terms).slice(0, Math.max(limit * 3, 18))
  if (ranked.length === 0) {
    return `No matching code chunks found for "${query}" in ${scope ? `${root}/${scope}` : root} (${synced.stats.files} files indexed).`
  }

  const finalHits = input.rerank ? await maybeRerank(query, ranked, env) : ranked
  const top = finalHits.slice(0, limit)
  const mode = top.at(0)?.mode ?? "bm25-ast"
  const target = scope ? `${root}/${scope}` : root

  return [
    `Found ${top.length} result(s) for "${query}" in ${target} [${mode}, ${synced.stats.files} files indexed]:`,
    "",
    ...top.flatMap((entry, idx) => {
      const syms = entry.chunk.symbols.length ? ` [symbols: ${entry.chunk.symbols.join(" ")}]` : ""
      return [
        `${idx + 1}. ${entry.chunk.relpath}:${entry.chunk.start}-${entry.chunk.end} (score ${entry.score.toFixed(3)})${syms}`,
        "```",
        entry.chunk.code,
        "```",
        "",
      ]
    }),
  ]
    .join("\n")
    .trimEnd()
}

async function maybeRerank(
  query: string,
  candidates: Array<{ chunk: CodeChunk; score: number; mode: string }>,
  env: Record<string, string | undefined>,
): Promise<Array<{ chunk: CodeChunk; score: number; mode: string }>> {
  try {
    const vectors = await fetchEmbeddings(
      [query, ...candidates.map((c) => `${c.chunk.relpath}\n${c.chunk.code}`)],
      env,
    )
    const qvec = vectors?.at(0)
    if (!vectors || !qvec) return candidates
    const maxBm25 = Math.max(...candidates.map((c) => c.score), 1)
    return candidates
      .map((item, idx) => {
        const sim = cosine(qvec, vectors.at(idx + 1))
        return {
          chunk: item.chunk,
          score: sim * 0.7 + (item.score / maxBm25) * 0.3,
          mode: "hybrid-vector+bm25",
        }
      })
      .sort((a, b) => b.score - a.score)
  } catch {
    return candidates
  }
}

async function fetchEmbeddings(
  texts: string[],
  env: Record<string, string | undefined>,
): Promise<number[][] | undefined> {
  const gemini = env.GEMINI_API_KEY || env.GOOGLE_API_KEY
  if (gemini) return fetchGeminiEmbeddings(texts, gemini)
  if (env.OPENAI_API_KEY) return fetchOpenAiEmbeddings(texts, env.OPENAI_API_KEY, env.OPENAI_BASE_URL)
  return undefined
}

async function fetchGeminiEmbeddings(texts: string[], key: string): Promise<number[][] | undefined> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/text-embedding-004:batchEmbedContents?key=${encodeURIComponent(key)}`
  const requests = texts.map((text) => ({
    model: "models/text-embedding-004",
    content: { parts: [{ text: text.slice(0, 6000) }] },
  }))
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ requests }),
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) return undefined
  const data = (await res.json()) as { embeddings?: Array<{ values: number[] }> }
  return data.embeddings?.map((item) => item.values)
}

async function fetchOpenAiEmbeddings(texts: string[], key: string, baseUrl?: string): Promise<number[][] | undefined> {
  const base = (baseUrl || "https://api.openai.com/v1").replace(/\/+$/, "")
  const res = await fetch(`${base}/embeddings`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model: "text-embedding-3-small", input: texts.map((t) => t.slice(0, 6000)) }),
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) return undefined
  const data = (await res.json()) as { data?: Array<{ embedding: number[] }> }
  return data.data?.map((item) => item.embedding)
}

function cosine(a?: number[], b?: number[]): number {
  if (!a || !b || a.length !== b.length) return 0
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    const va = a.at(i) ?? 0
    const vb = b.at(i) ?? 0
    dot += va * vb
    na += va * va
    nb += vb * vb
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb)
  return denom > 0 ? dot / denom : 0
}

export function renderIndexStatus(workspace: string | undefined, env: Record<string, string | undefined>): SearchStats {
  const root = path.resolve(workspace && workspace.trim() ? workspace.trim() : process.cwd())
  return syncCodebaseIndex(root, "", env).stats
}
