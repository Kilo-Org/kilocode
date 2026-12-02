import { isSupportedGrammarExtension, loadRequiredLanguageParsers } from "@kilocode/kilo-indexing/tree-sitter"
import { Option, Schema } from "effect"
import path from "node:path"
import type { ExternalCaller, IndexedHunk } from "./graph"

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

const RgMatchEvent = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.Literal("match"),
    data: Schema.Struct({
      path: Schema.Struct({ text: Schema.String }),
      line_number: Schema.Int,
      lines: Schema.Struct({ text: Schema.String }),
    }),
  }),
)

const decodeRgMatch = Schema.decodeUnknownOption(RgMatchEvent)

type ParserMap = Awaited<ReturnType<typeof loadRequiredLanguageParsers>>
type SyntaxNode = NonNullable<ReturnType<ParserMap[string]["parser"]["parse"]>>["rootNode"]

/**
 * Finds unchanged external callers of modified/deleted exported symbols:
 * 1. Fast `rg --fixed-strings --word-regexp` pre-filter across code files.
 * 2. Tree-sitter AST verification: match line must be an actual identifier node (drops comments & strings)
 *    and cross-file matches must have an AST import node linking to the symbol or defining module stem.
 */
export async function findExternalCallers(input: {
  readonly symbols: ReadonlySet<string>
  readonly hunks: readonly Omit<IndexedHunk, "shapeClassId">[]
  readonly directory: string
  readonly path: string | undefined
  readonly parsers?: ParserMap
  readonly collectReferences: (root: SyntaxNode) => readonly { readonly name: string; readonly line: number }[]
}): Promise<ExternalCaller[]> {
  const candidates = [...input.symbols].filter((sym) => sym.length >= 3)
  if (candidates.length === 0) return []

  const perSymbol = await Promise.all(
    candidates.map((symbol) =>
      searchSymbolWithRg({ symbol, directory: input.directory, path: input.path, hunks: input.hunks }),
    ),
  )

  const rawMatches = perSymbol.flat()
  if (rawMatches.length === 0) return []

  const verified = await verifyCallersWithTreeSitter({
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
}

async function verifyCallersWithTreeSitter(input: {
  readonly matches: readonly Omit<ExternalCaller, "id">[]
  readonly hunks: readonly Omit<IndexedHunk, "shapeClassId">[]
  readonly directory: string
  readonly existingParsers?: ParserMap
  readonly collectReferences: (root: SyntaxNode) => readonly { readonly name: string; readonly line: number }[]
}): Promise<Omit<ExternalCaller, "id">[]> {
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

  const candidateFiles = [...byFile.keys()]
  const missingExtFiles = candidateFiles.filter((file) => {
    const ext = path.extname(file).toLowerCase().slice(1)
    return isSupportedGrammarExtension(ext) && !input.existingParsers?.[ext]
  })
  const extraParsers =
    missingExtFiles.length > 0 ? await loadRequiredLanguageParsers(missingExtFiles).catch(() => undefined) : undefined
  const parsers: ParserMap = { ...input.existingParsers, ...extraParsers }

  const verifiedGroups = await Promise.all(
    candidateFiles.map(async (file) => {
      const fileMatches = byFile.get(file)!
      const ext = path.extname(file).toLowerCase().slice(1)
      const entry = parsers[ext]
      if (!entry) return []
      const content = await Bun.file(path.join(input.directory, file))
        .text()
        .catch(() => undefined)
      if (!content) return []
      const tree = entry.parser.parse(content)
      if (!tree) return []
      const refs = new Set(input.collectReferences(tree.rootNode).map((ref) => `${ref.line}:${ref.name}`))
      const importTexts = collectImportTexts(tree.rootNode)
      tree.delete()

      return fileMatches.filter((match) => {
        if (!refs.has(`${match.line}:${match.symbol}`)) return false
        const defFiles = defFilesBySymbol.get(match.symbol)
        if (!defFiles || defFiles.has(file)) return true
        return importsLinkToDefinition(importTexts, match.symbol, defFiles)
      })
    }),
  )

  return verifiedGroups.flat()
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

function importsLinkToDefinition(importTexts: readonly string[], symbol: string, defFiles: ReadonlySet<string>) {
  if (importTexts.length === 0) return false
  const stems = [...defFiles]
    .map((file) => path.basename(file, path.extname(file)))
    .filter((stem) => stem.length >= 3 && stem !== "index")
  return importTexts.some((text) => text.includes(symbol) || stems.some((stem) => text.includes(stem)))
}

async function searchSymbolWithRg(input: {
  readonly symbol: string
  readonly directory: string
  readonly path: string | undefined
  readonly hunks: readonly Omit<IndexedHunk, "shapeClassId">[]
}) {
  const proc = Bun.spawn(
    [
      "rg",
      "--json",
      "--no-heading",
      "--color=never",
      "--fixed-strings",
      "--word-regexp",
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
      input.symbol,
      ".",
    ],
    {
      cwd: input.directory,
      stdout: "pipe",
      stderr: "ignore",
      env: { ...process.env, PATH: input.path },
    },
  )
  const stdout = await new Response(proc.stdout).text().catch(() => "")
  await proc.exited.catch(() => undefined)
  if (!stdout) return []

  const matches: Omit<ExternalCaller, "id">[] = []
  for (const rawLine of stdout.split("\n")) {
    if (!rawLine.trim()) continue
    const decoded = decodeRgMatch(rawLine)
    if (Option.isNone(decoded)) continue
    const file = decoded.value.data.path.text.replace(/^\.\//, "")
    const ext = path.extname(file).toLowerCase().slice(1)
    if (!isSupportedGrammarExtension(ext)) continue
    const line = decoded.value.data.line_number
    if (isInsideChangedHunk(file, line, input.hunks)) continue
    matches.push({ file, line, symbol: input.symbol, snippet: decoded.value.data.lines.text.trim() })
  }
  return matches
}

function isInsideChangedHunk(file: string, line: number, hunks: readonly Omit<IndexedHunk, "shapeClassId">[]) {
  return hunks.some(
    (hunk) => hunk.file === file && hunk.newLines > 0 && line >= hunk.newStart && line <= hunk.newStart + hunk.newLines - 1,
  )
}
