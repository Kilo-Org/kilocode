import type { Environment } from "@opencode/core/environment/index"
import type { Ripgrep } from "@opencode/core/ripgrep"
import { isSupportedGrammarExtension, loadRequiredLanguageParsers } from "@kilocode/kilo-indexing/tree-sitter"
import { Effect, Schema, Stream } from "effect"
import path from "node:path"
import type { ExternalCaller, IndexedHunkDraft } from "./graph"
import { lineInHunkEditSpans } from "./graph-hunks"
import type { CallerDiscoveryAccess } from "./permissions"
import { readRepoFileText, resolveCanonicalRoot } from "./safe-read"

const MAX_MATCHES_PER_CHUNK = 1_000
const MAX_SCAN_FILES = 10_000
const SYMBOLS_PER_SCAN = 20
const SCAN_CONCURRENCY = 8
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

function symbolPattern(symbols: readonly string[]) {
  return `\\b(${symbols.map(escapeRegex).join("|")})\\b`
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
 * Ripgrep enumerates paths only. Reading and matching the contents of a file must follow its own permission check.
 * Tree-sitter verifies that each match is an identifier and that cross-file matches import the definition.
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
  const access = input.access
  if (!access || input.environment?.local === false) return [] as ExternalCaller[]
  const candidates = [...input.symbols].filter((sym) => sym.length >= 3)
  if (candidates.length === 0) return [] as ExternalCaller[]

  const scan = Effect.gen(function* () {
    const allowedChunks = yield* Effect.filter(chunkArray(candidates, SYMBOLS_PER_SCAN), (symbols) =>
      access.canSearch(symbolPattern(symbols)),
    )
    if (allowedChunks.length === 0) return Stream.empty
    const canonicalRoot = yield* Effect.promise(() => resolveCanonicalRoot(input.directory))
    if (!canonicalRoot) return Stream.empty
    const listed = yield* listCandidatePaths(input)
    const files = [
      ...new Set(
        listed.flatMap((file) => {
          const relative = file.replace(/^\.\//, "")
          return isCandidatePath(relative) ? [relative] : []
        }),
      ),
    ].sort()
    if (files.length === 0) return Stream.empty

    const extraParsers = yield* Effect.promise((signal) =>
      loadCachedLanguageParsers(
        files.filter((file) => !input.parsers?.[extension(file)]),
        signal,
      ),
    )
    const parsers = { ...input.parsers, ...extraParsers }
    const symbols = allowedChunks.flat().sort((a, b) => b.length - a.length || a.localeCompare(b))
    const pattern = new RegExp(symbolPattern(symbols), "g")
    const defFilesBySymbol = definingFiles(input.hunks)
    return Stream.fromIterable(files).pipe(
      Stream.mapEffect(
        (file) =>
          Effect.gen(function* () {
            const entry = parsers[extension(file)]
            if (!entry || !(yield* access.canRead(file, canonicalRoot))) return undefined
            const content = yield* Effect.promise((signal) =>
              readRepoFileText(input.directory, file, { canonicalRoot, signal }),
            )
            if (!content || content.includes("\0")) return undefined
            const matches = collectSymbolMatches(file, content, pattern, input.hunks)
            if (matches.length === 0) return undefined
            return { file, content, matches, entry }
          }),
        { concurrency: SCAN_CONCURRENCY },
      ),
      Stream.filter((candidate) => candidate !== undefined),
      Stream.take(MAX_CANDIDATE_FILES),
      Stream.flatMap((candidate) =>
        Stream.fromIterable(
          verifyCandidateFile({ ...candidate, defFilesBySymbol, collectReferences: input.collectReferences }),
        ),
      ),
      Stream.take(MAX_MATCHES_PER_CHUNK * allowedChunks.length),
    )
  })

  // Stop the scan at the deadline without discarding callers already collected.
  const verified = yield* Stream.unwrap(scan).pipe(
    Stream.interruptWhen(Effect.sleep(EXTERNAL_CALLER_TIMEOUT)),
    Stream.runCollect,
  )
  return verified.map((match, i) => ({ id: `E${i + 1}`, ...match }))
})

function listCandidatePaths(input: {
  readonly ripgrep?: Ripgrep.Interface
  readonly environment?: Environment.Interface
  readonly directory: string
  readonly path: string | undefined
}) {
  if (!input.ripgrep || !input.environment) {
    return Effect.promise((signal) => listPathsWithRg(input.directory, input.path, signal))
  }
  return input.ripgrep
    .find({
      environment: input.environment,
      cwd: input.directory,
      pattern: "*",
      hidden: true,
      limit: MAX_SCAN_FILES,
    })
    .pipe(
      Effect.map((entries) => entries.map((entry) => entry.path)),
      Effect.orElseSucceed(() => []),
    )
}

const extension = (file: string) => path.extname(file).toLowerCase().slice(1)

function isCandidatePath(file: string) {
  return (
    !path.isAbsolute(file) &&
    !path.win32.parse(file).root &&
    !file.includes("\\") &&
    file.split("/").every((part) => part !== "" && part !== "." && part !== "..") &&
    isSupportedGrammarExtension(extension(file))
  )
}

function collectSymbolMatches(file: string, content: string, pattern: RegExp, hunks: readonly IndexedHunkDraft[]) {
  const matches: Omit<ExternalCaller, "id">[] = []
  const lines = content.split("\n")
  for (let i = 0; i < lines.length && matches.length < MAX_MATCHES_PER_CHUNK; i++) {
    const text = lines[i]!
    const symbols = new Set(Array.from(text.matchAll(pattern), (match) => match[1]!))
    if (symbols.size === 0 || isInsideChangedHunk(file, i + 1, hunks)) continue
    const snippet = text.trim().slice(0, MAX_SNIPPET_CHARS)
    for (const symbol of symbols) matches.push({ file, line: i + 1, symbol, snippet })
  }
  return matches.slice(0, MAX_MATCHES_PER_CHUNK)
}

function definingFiles(hunks: readonly IndexedHunkDraft[]) {
  const defFilesBySymbol = new Map<string, Set<string>>()
  for (const hunk of hunks) {
    for (const sym of hunk.exportedSymbols) {
      const files = defFilesBySymbol.get(sym) ?? new Set<string>()
      files.add(hunk.file)
      defFilesBySymbol.set(sym, files)
    }
  }

  return defFilesBySymbol
}

function verifyCandidateFile(input: {
  readonly file: string
  readonly content: string
  readonly matches: readonly Omit<ExternalCaller, "id">[]
  readonly defFilesBySymbol: ReadonlyMap<string, ReadonlySet<string>>
  readonly entry: ParserMap[string]
  readonly collectReferences: (root: SyntaxNode) => readonly { readonly name: string; readonly line: number }[]
}): Omit<ExternalCaller, "id">[] {
  // Skip parsing unrelated files that do not mention the defining module (or the symbol for index barrels).
  const plausible = input.matches.filter((match) => {
    const defFiles = input.defFilesBySymbol.get(match.symbol)
    if (!defFiles || defFiles.has(input.file)) return true
    return textCouldReferenceDefinition(input.content, match.symbol, defFiles)
  })
  if (plausible.length === 0) return []

  const tree = input.entry.parser.parse(input.content)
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

async function listPathsWithRg(directory: string, binPath: string | undefined, signal: AbortSignal) {
  if (signal.aborted) return []
  let proc
  try {
    proc = Bun.spawn(["rg", "--no-config", "--files", "--null", "--path-separator=/", "--glob=!**/.git/**", "."], {
      cwd: directory,
      stdout: "pipe",
      stderr: "ignore",
      env: { ...process.env, PATH: binPath },
    })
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
  signal.addEventListener("abort", onAbort, { once: true })
  const files: string[] = []
  const decoder = new TextDecoder("utf-8", { fatal: true })
  let pending = ""
  try {
    for await (const chunk of proc.stdout) {
      const paths = (pending + decoder.decode(chunk, { stream: true })).split("\0")
      pending = paths.pop()!
      files.push(...paths.slice(0, MAX_SCAN_FILES - files.length))
      if (files.length >= MAX_SCAN_FILES) {
        onAbort()
        break
      }
      if (pending.length > 32_768) return []
    }
    const code = await proc.exited
    return !signal.aborted && (code === 0 || files.length === MAX_SCAN_FILES) ? files : []
  } catch {
    return []
  } finally {
    onAbort()
    signal.removeEventListener("abort", onAbort)
  }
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
