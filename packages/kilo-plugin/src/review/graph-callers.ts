import type { Environment } from "@opencode/core/environment/index"
import type { Ripgrep } from "@opencode/core/ripgrep"
import { isSupportedGrammarExtension, loadRequiredLanguageParsers } from "@kilocode/kilo-indexing/tree-sitter"
import { Effect, Option, Schema } from "effect"
import path from "node:path"
import type { ExternalCaller, IndexedHunkDraft } from "./graph"
import { lineInHunkEditSpans } from "./graph-hunks"
import type { CallerDiscoveryAccess } from "./permissions"
import { readRepoFileText, resolveCanonicalRoot } from "./safe-read"

const MAX_MATCHES_PER_CHUNK = 1_000
const SYMBOLS_PER_SCAN = 20
const SCAN_CONCURRENCY = 4
const VERIFY_CONCURRENCY = 8
export const MAX_CANDIDATE_FILES = 200
const EXTERNAL_CALLER_TIMEOUT = "5 seconds"

const isImportNodeType = Schema.is(
  Schema.Literals([
    "import_statement",
    "import_declaration",
    "import_from_statement",
    "use_declaration",
    "using_directive",
    "preproc_include",
  ]),
)

const MAX_SNIPPET_CHARS = 2_000

// rg reports non-UTF-8 lines as base64 `bytes` instead of `text`.
const RgData = Schema.Union([Schema.Struct({ text: Schema.String }), Schema.Struct({ bytes: Schema.String })])

const RgMatchEvent = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.Literal("match"),
    data: Schema.Struct({
      path: RgData,
      line_number: Schema.Int,
      lines: RgData,
    }),
  }),
)

const decodeRgMatch = Schema.decodeUnknownOption(RgMatchEvent)

const rgText = (data: typeof RgData.Type) =>
  "text" in data ? data.text : Buffer.from(data.bytes, "base64").toString("utf8")

type SymbolRegex = { readonly symbols: readonly string[]; readonly re: RegExp }

/**
 * The one row-classification rule shared by the service and fallback rg scans. One alternation regex with a capture
 * group identifies every matched symbol in a single pass instead of compiling and running one regex per symbol.
 */
function collectSymbolMatches(input: {
  readonly file: string
  readonly line: number
  readonly text: string
  readonly hunks: readonly IndexedHunkDraft[]
  readonly symbolRegexes: readonly SymbolRegex[]
}): Omit<ExternalCaller, "id">[] {
  if (!isSupportedGrammarExtension(path.extname(input.file).toLowerCase().slice(1))) return []
  if (isInsideChangedHunk(input.file, input.line, input.hunks)) return []
  const snippet = input.text.trim().slice(0, MAX_SNIPPET_CHARS)
  return input.symbolRegexes.flatMap(({ symbols, re }) => {
    const names = [...input.text.matchAll(re)].map((match) => match[1]!).filter((name) => symbols.includes(name))
    return [...new Set(names)].map((symbol) => ({ file: input.file, line: input.line, symbol, snippet }))
  })
}

function symbolRegexes(symbols: readonly string[]): SymbolRegex[] {
  const sorted = [...symbols].sort((a, b) => b.length - a.length || a.localeCompare(b))
  return [{ symbols: sorted, re: new RegExp(`\\b(${sorted.map(escapeRegex).join("|")})\\b`, "g") }]
}

export type ParserMap = Awaited<ReturnType<typeof loadRequiredLanguageParsers>>
export type SyntaxNode = NonNullable<ReturnType<ParserMap[string]["parser"]["parse"]>>["rootNode"]

const cachedParsers: ParserMap = {}
let pendingParserLoad: Promise<void> = Promise.resolve()

/**
 * Loads and caches Tree-sitter WASM `Parser`/`Query` handles per file extension across review runs so repeated
 * `/review` and `/autoreview` invocations reuse compiled grammars instead of leaking WASM allocations.
 */
export async function loadCachedLanguageParsers(
  files: readonly string[],
  signal?: AbortSignal,
): Promise<ParserMap | undefined> {
  if (signal?.aborted) return undefined
  const exts = [
    ...new Set(files.map((file) => path.extname(file).toLowerCase().slice(1)).filter(isSupportedGrammarExtension)),
  ]
  if (exts.length === 0) return {}
  const missing = exts.filter((ext) => !cachedParsers[ext])
  if (missing.length > 0) {
    // Chain off a resolved predecessor so one failed or interrupted load cannot poison later reviews.
    const load = pendingParserLoad.then(async () => {
      for (const ext of missing) {
        if (cachedParsers[ext]) continue
        const loaded = await loadRequiredLanguageParsers([`file.${ext}`]).catch(() => undefined)
        if (loaded?.[ext]) cachedParsers[ext] = loaded[ext]
      }
    })
    pendingParserLoad = load.catch(() => undefined)
    await load
  }
  if (signal?.aborted) return undefined
  const result: ParserMap = {}
  for (const ext of exts) {
    const entry = cachedParsers[ext]
    if (entry) result[ext] = entry
  }
  return result
}

/**
 * Finds unchanged external callers of modified/deleted exported symbols:
 * 1. Pre-filters via `@opencode/core`'s managed `Ripgrep.Service` (auto-provisions ripgrep if missing from PATH),
 *    falling back to `rg` on PATH only when invoked outside the plugin runtime.
 * 2. Tree-sitter AST verification: match line must be an actual identifier node (drops comments & strings)
 *    and cross-file matches must have an AST import node linking to the symbol or defining module stem.
 */
export const findExternalCallers = Effect.fn("KiloReview.findExternalCallers")(function* (input: {
  readonly symbols: ReadonlySet<string>
  readonly hunks: readonly IndexedHunkDraft[]
  readonly directory: string
  readonly path: string | undefined
  readonly ripgrep?: Ripgrep.Interface
  readonly environment?: Environment.Interface
  readonly access?: CallerDiscoveryAccess
  readonly parsers?: ParserMap
  readonly collectReferences: (root: SyntaxNode) => readonly { readonly name: string; readonly line: number }[]
}) {
  const candidates = [...input.symbols].filter((sym) => sym.length >= 3)
  if (candidates.length === 0) return [] as ExternalCaller[]

  const chunks = chunkArray(candidates, SYMBOLS_PER_SCAN)
  const scan = Effect.gen(function* () {
    const perChunk = yield* Effect.forEach(
      chunks,
      (symbols) => {
        const pattern = `\\b(${symbols.map(escapeRegex).join("|")})\\b`
        if (input.access && !input.access.canSearch(pattern)) return Effect.succeed([] as Omit<ExternalCaller, "id">[])
        return input.ripgrep && input.environment
          ? searchChunkWithService({
              ripgrep: input.ripgrep,
              environment: input.environment,
              symbols,
              pattern,
              directory: input.directory,
              hunks: input.hunks,
              access: input.access,
            })
          : Effect.promise((signal) =>
              searchChunkWithRg({
                symbols,
                pattern,
                directory: input.directory,
                path: input.path,
                hunks: input.hunks,
                access: input.access,
                signal,
              }),
            )
      },
      { concurrency: SCAN_CONCURRENCY },
    )

    const rawMatches = perChunk.flat().filter((match) => !input.access || input.access.canRead(match.file))
    if (rawMatches.length === 0) return [] as ExternalCaller[]

    const verified = yield* verifyCallersWithTreeSitter({
      matches: rawMatches,
      hunks: input.hunks,
      directory: input.directory,
      existingParsers: input.parsers,
      collectReferences: input.collectReferences,
    })

    const callers: ExternalCaller[] = []
    const seen = new Set<string>()
    let seq = 0
    for (const match of verified) {
      const key = `${match.file}:${match.line}:${match.symbol}`
      if (seen.has(key)) continue
      seen.add(key)
      seq += 1
      callers.push({ id: `E${seq}`, ...match })
    }
    return callers
  })

  const bounded = yield* scan.pipe(Effect.timeoutOption(EXTERNAL_CALLER_TIMEOUT))
  return Option.getOrElse(bounded, () => [] as ExternalCaller[])
})

function searchChunkWithService(input: {
  readonly ripgrep: Ripgrep.Interface
  readonly environment: Environment.Interface
  readonly symbols: readonly string[]
  readonly pattern: string
  readonly directory: string
  readonly hunks: readonly IndexedHunkDraft[]
  readonly access?: CallerDiscoveryAccess
}) {
  const regexes = symbolRegexes(input.symbols)
  return input.ripgrep
    .grep({
      environment: input.environment,
      cwd: input.directory,
      pattern: input.pattern,
      caseSensitive: true,
      limit: MAX_MATCHES_PER_CHUNK,
    })
    .pipe(
      Effect.map((rows) => {
        const matches: Omit<ExternalCaller, "id">[] = []
        for (const row of rows) {
          const file = row.entry.path.replace(/^\.\//, "")
          if (input.access && !input.access.canRead(file)) continue
          matches.push(
            ...collectSymbolMatches({
              file,
              line: row.line,
              text: row.text,
              hunks: input.hunks,
              symbolRegexes: regexes,
            }),
          )
        }
        return matches
      }),
      Effect.orElseSucceed(() => [] as Omit<ExternalCaller, "id">[]),
    )
}

const verifyCallersWithTreeSitter = Effect.fn("KiloReview.verifyCallersWithTreeSitter")(function* (input: {
  readonly matches: readonly Omit<ExternalCaller, "id">[]
  readonly hunks: readonly IndexedHunkDraft[]
  readonly directory: string
  readonly existingParsers?: ParserMap
  readonly collectReferences: (root: SyntaxNode) => readonly { readonly name: string; readonly line: number }[]
}) {
  const defFilesBySymbol = new Map<string, Set<string>>()
  for (const hunk of input.hunks) {
    for (const sym of hunk.exportedSymbols) {
      const files = defFilesBySymbol.get(sym) ?? new Set<string>()
      files.add(hunk.file)
      defFilesBySymbol.set(sym, files)
    }
  }

  const byFile = new Map<string, Omit<ExternalCaller, "id">[]>()
  for (const match of input.matches) {
    const list = byFile.get(match.file) ?? []
    list.push(match)
    byFile.set(match.file, list)
  }

  const candidateFiles = [...byFile.keys()].sort().slice(0, MAX_CANDIDATE_FILES)
  const missingExtFiles = candidateFiles.filter((file) => {
    const ext = path.extname(file).toLowerCase().slice(1)
    return isSupportedGrammarExtension(ext) && !input.existingParsers?.[ext]
  })
  const extraParsers =
    missingExtFiles.length > 0
      ? yield* Effect.promise((signal) => loadCachedLanguageParsers(missingExtFiles, signal))
      : undefined
  const parsers: ParserMap = { ...input.existingParsers, ...extraParsers }

  const canonicalRoot = yield* Effect.promise(() => resolveCanonicalRoot(input.directory))
  const verifiedGroups = yield* Effect.forEach(
    candidateFiles,
    (file) =>
      Effect.promise((signal) =>
        verifyCandidateFile({
          file,
          fileMatches: byFile.get(file)!,
          defFilesBySymbol,
          directory: input.directory,
          canonicalRoot,
          parsers,
          collectReferences: input.collectReferences,
          signal,
        }),
      ),
    { concurrency: VERIFY_CONCURRENCY },
  )

  return verifiedGroups.flat()
})

async function verifyCandidateFile(input: {
  readonly file: string
  readonly fileMatches: readonly Omit<ExternalCaller, "id">[]
  readonly defFilesBySymbol: ReadonlyMap<string, ReadonlySet<string>>
  readonly directory: string
  readonly canonicalRoot?: string
  readonly parsers: ParserMap
  readonly collectReferences: (root: SyntaxNode) => readonly { readonly name: string; readonly line: number }[]
  readonly signal: AbortSignal
}): Promise<Omit<ExternalCaller, "id">[]> {
  if (input.signal.aborted) return []
  const ext = path.extname(input.file).toLowerCase().slice(1)
  const entry = input.parsers[ext]
  if (!entry) return []
  const content = await readRepoFileText(input.directory, input.file, {
    canonicalRoot: input.canonicalRoot,
    signal: input.signal,
  })
  if (!content || input.signal.aborted) return []

  // Cheap pre-parse filter: skip Tree-sitter parsing entirely for unrelated files that don't even mention
  // a defining module's stem (or symbol for `index.*` barrels). Cuts 1,500+ unnecessary WASM parses to ~15.
  const plausible = input.fileMatches.filter((match) => {
    const defFiles = input.defFilesBySymbol.get(match.symbol)
    if (!defFiles || defFiles.has(input.file)) return true
    return textCouldReferenceDefinition(content, match.symbol, defFiles)
  })
  if (plausible.length === 0 || input.signal.aborted) return []

  const tree = entry.parser.parse(content)
  if (!tree) return []
  const refs = new Set(input.collectReferences(tree.rootNode).map((ref) => `${ref.line}:${ref.name}`))
  const importTexts = collectImportTexts(tree.rootNode)
  tree.delete()

  return plausible.filter((match) => {
    if (!refs.has(`${match.line}:${match.symbol}`)) return false
    const defFiles = input.defFilesBySymbol.get(match.symbol)
    if (!defFiles || defFiles.has(input.file)) return true
    return importsLinkToDefinition(importTexts, match.symbol, defFiles)
  })
}

function collectImportTexts(root: SyntaxNode): string[] {
  const texts: string[] = []
  const stack = [root]
  while (stack.length > 0) {
    const node = stack.pop()!
    if (isImportNodeType(node.type)) {
      texts.push(node.text)
      continue
    }
    for (let i = node.childCount - 1; i >= 0; i--) {
      const child = node.child(i)
      if (child) stack.push(child)
    }
  }
  return texts
}

function definitionStems(defFiles: ReadonlySet<string>) {
  const stems: string[] = []
  let hasIndexBarrel = false
  for (const file of defFiles) {
    const stem = path.basename(file, path.extname(file))
    if (stem === "index") {
      hasIndexBarrel = true
      continue
    }
    if (stem.length >= 3) stems.push(stem)
  }
  return { stems, hasIndexBarrel }
}

function textCouldReferenceDefinition(content: string, symbol: string, defFiles: ReadonlySet<string>) {
  const { stems, hasIndexBarrel } = definitionStems(defFiles)
  if (stems.some((stem) => content.includes(stem))) return true
  if (hasIndexBarrel || stems.length === 0) return content.includes(symbol)
  return false
}

function importsLinkToDefinition(importTexts: readonly string[], symbol: string, defFiles: ReadonlySet<string>) {
  if (importTexts.length === 0) return false
  const { stems, hasIndexBarrel } = definitionStems(defFiles)
  if (stems.some((stem) => importTexts.some((text) => text.includes(stem)))) return true
  if (hasIndexBarrel || stems.length === 0) return importTexts.some((text) => text.includes(symbol))
  return false
}

async function searchChunkWithRg(input: {
  readonly symbols: readonly string[]
  readonly pattern: string
  readonly directory: string
  readonly path: string | undefined
  readonly hunks: readonly IndexedHunkDraft[]
  readonly access?: CallerDiscoveryAccess
  readonly signal?: AbortSignal
}) {
  if (input.signal?.aborted) return []
  const pattern = input.pattern
  const regexes = symbolRegexes(input.symbols)
  let proc: ReturnType<typeof Bun.spawn>
  try {
    proc = Bun.spawn(
      [
        "rg",
        "--json",
        "--no-heading",
        "--color=never",
        "--glob",
        "!*.md",
        "--glob",
        "!*.txt",
        "--glob",
        "!*.json",
        "--glob",
        "!*.yaml",
        "--glob",
        "!*.yml",
        "--glob",
        "!*.lock",
        pattern,
        ".",
      ],
      {
        cwd: input.directory,
        stdout: "pipe",
        stderr: "ignore",
        env: { ...process.env, PATH: input.path },
      },
    )
  } catch {
    return []
  }
  const onAbort = () => {
    try {
      proc.kill()
    } catch {
      // Process may have already exited.
    }
  }
  input.signal?.addEventListener("abort", onAbort, { once: true })
  const matches: Omit<ExternalCaller, "id">[] = []
  if (proc.stdout && typeof proc.stdout !== "number") {
    const reader = proc.stdout.getReader()
    const decoder = new TextDecoder()
    let pending = ""
    const collect = (rawLine: string) => {
      if (!rawLine.trim()) return
      const decoded = decodeRgMatch(rawLine)
      if (Option.isNone(decoded)) return
      const file = rgText(decoded.value.data.path).replace(/^\.\//, "")
      if (input.access && !input.access.canRead(file)) return
      matches.push(
        ...collectSymbolMatches({
          file,
          line: decoded.value.data.line_number,
          text: rgText(decoded.value.data.lines),
          hunks: input.hunks,
          symbolRegexes: regexes,
        }),
      )
    }
    try {
      // Stream instead of buffering the whole rg output: a broad symbol over a large tree can exceed memory before
      // the per-chunk cap is applied.
      while (matches.length < MAX_MATCHES_PER_CHUNK) {
        const { done, value } = await reader.read()
        if (done) break
        pending += decoder.decode(value, { stream: true })
        let newline = pending.indexOf("\n")
        while (newline !== -1 && matches.length < MAX_MATCHES_PER_CHUNK) {
          collect(pending.slice(0, newline))
          pending = pending.slice(newline + 1)
          newline = pending.indexOf("\n")
        }
      }
      pending += decoder.decode()
      collect(pending)
      if (matches.length >= MAX_MATCHES_PER_CHUNK) {
        await reader.cancel().catch(() => undefined)
        onAbort()
      }
    } catch {
      // The process was killed or the pipe closed mid-read (timeout/abort); keep the matches decoded so far.
    } finally {
      reader.releaseLock()
    }
  }
  await proc.exited.catch(() => undefined)
  input.signal?.removeEventListener("abort", onAbort)
  if (input.signal?.aborted) return []
  return matches
}

function chunkArray<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size))
  return chunks
}

function isInsideChangedHunk(file: string, line: number, hunks: readonly IndexedHunkDraft[]) {
  return hunks.some((hunk) => hunk.file === file && hunk.newLines > 0 && lineInHunkEditSpans(hunk, line))
}

function escapeRegex(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}
