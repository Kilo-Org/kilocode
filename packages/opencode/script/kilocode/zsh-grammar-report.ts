#!/usr/bin/env bun
import { Effect } from "effect"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { Language, Parser } from "web-tree-sitter"
import { classifyShell } from "../../src/tool/shell"
import { lazy } from "../../src/util/lazy"

export type GrammarStatus = "ok" | "error"
export type Finding = "unsupported" | "misclassified"
export type CorpusCase = {
  id: string
  category: string
  command: string
  syntax: "valid" | "invalid"
  findings?: Finding[]
  note?: string
  upstream?: string
  expect: {
    grammar: GrammarStatus
    commands: string[]
    uncertain: boolean
    paths?: string[]
  }
}
export type Corpus = {
  version: number
  description: string
  grammar: string
  cases: CorpusCase[]
}
export type Observed = {
  grammar: GrammarStatus
  commands: string[]
  uncertain: boolean
  paths: string[]
  errors: string[]
}
export type Versions = { zsh: string; webTreeSitter: string }

const root = join(import.meta.dir, "../..")
export const corpusFile = join(root, "test/kilocode/permission/zsh-grammar-corpus.json")
export const reportFile = join(root, "test/kilocode/permission/zsh-grammar-report.md")
export const packageFile = join(root, "package.json")

const resolveWasm = (asset: string) => {
  if (asset.startsWith("file://")) return fileURLToPath(asset)
  if (asset.startsWith("/") || /^[a-z]:/i.test(asset)) return asset
  return fileURLToPath(new URL(asset, import.meta.url))
}

const zsh = lazy(async () => {
  const { default: treeWasm } = await import("web-tree-sitter/tree-sitter.wasm" as string, {
    with: { type: "wasm" },
  })
  const treePath = resolveWasm(treeWasm)
  await Parser.init({
    locateFile() {
      return treePath
    },
  })
  const { default: grammarWasm } = await import("tree-sitter-zsh/tree-sitter-zsh.wasm" as string, {
    with: { type: "wasm" },
  })
  const parser = new Parser()
  parser.setLanguage(await Language.load(resolveWasm(grammarWasm)))
  return parser
})

export async function loadCorpus() {
  return JSON.parse(await Bun.file(corpusFile).text()) as Corpus
}

export async function loadVersions(): Promise<Versions> {
  const pkg = JSON.parse(await Bun.file(packageFile).text()) as { dependencies?: Record<string, string> }
  return {
    zsh: pkg.dependencies?.["tree-sitter-zsh"] ?? "unknown",
    webTreeSitter: pkg.dependencies?.["web-tree-sitter"] ?? "unknown",
  }
}

export async function observe(command: string): Promise<Observed> {
  const parser = await zsh()
  const tree = parser.parse(command)
  if (!tree) throw new Error("Failed to parse zsh command")
  const root = tree.rootNode
  const errors = root
    .descendantsOfType("ERROR")
    .map((node) => node?.text)
    .filter((text): text is string => Boolean(text))
  const grammar: GrammarStatus = root.hasError ? "error" : "ok"
  tree.delete()
  const result = await Effect.runPromise(classifyShell(command, "zsh"))
  const shell = result.managedShell
  if (shell.kind !== "zsh") throw new Error(`Unexpected shell kind ${shell.kind}`)
  return {
    grammar,
    commands: [...shell.commands],
    uncertain: shell.uncertain,
    paths: [...result.paths],
    errors,
  }
}

export async function observeCorpus(corpus: Corpus) {
  const out: Observed[] = []
  for (const item of corpus.cases) out.push(await observe(item.command))
  return out
}

function text(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}

function cell(value: string) {
  return text(value).replaceAll("|", "&#124;").replaceAll("\n", "&#10;").replaceAll("\r", "")
}

function code(value: string) {
  return `<code>${cell(value)}</code>`
}

function json(value: unknown) {
  return code(JSON.stringify(value))
}

function link(value: string | undefined) {
  return value ? value : "not recorded"
}

function plural(count: number, one: string, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`
}

export function renderReport(corpus: Corpus, obs: Observed[], versions: Versions) {
  const rows = corpus.cases.map((item, index) => ({ item, observed: obs[index] }))
  const groups = new Map<
    string,
    {
      cases: number
      ok: number
      error: number
      clean: number
      uncertain: number
      unsupported: number
      misclassified: number
    }
  >()
  for (const row of rows) {
    const item = row.item
    const observed = row.observed
    if (!observed) throw new Error(`Missing observation for ${item.id}`)
    const group = groups.get(item.category) ?? {
      cases: 0,
      ok: 0,
      error: 0,
      clean: 0,
      uncertain: 0,
      unsupported: 0,
      misclassified: 0,
    }
    group.cases++
    if (observed.grammar === "ok") group.ok++
    else group.error++
    if (observed.uncertain) group.uncertain++
    else group.clean++
    if (item.findings?.includes("unsupported")) group.unsupported++
    if (item.findings?.includes("misclassified")) group.misclassified++
    groups.set(item.category, group)
  }

  const totals = { cases: rows.length, ok: 0, error: 0, clean: 0, uncertain: 0, unsupported: 0, misclassified: 0 }
  for (const group of groups.values()) {
    totals.ok += group.ok
    totals.error += group.error
    totals.clean += group.clean
    totals.uncertain += group.uncertain
    totals.unsupported += group.unsupported
    totals.misclassified += group.misclassified
  }
  const syntaxErrors = rows.filter((row) => row.observed.grammar === "error")
  const validSyntaxErrors = syntaxErrors.filter((row) => row.item.syntax === "valid")
  const invalidSyntaxErrors = syntaxErrors.filter((row) => row.item.syntax === "invalid")
  const unsupported = rows.filter((row) => row.item.findings?.includes("unsupported"))
  const misclassified = rows.filter((row) => row.item.findings?.includes("misclassified"))
  const uncertainMisclassified = misclassified.filter((row) => row.observed.uncertain)
  const cleanMisclassified = misclassified.filter((row) => !row.observed.uncertain)
  const lines: string[] = []

  lines.push("# zsh grammar command corpus report")
  lines.push("")
  lines.push(
    `Generated from ${code("packages/opencode/test/kilocode/permission/zsh-grammar-corpus.json")}: ${plural(corpus.cases.length, "synthetic command")} with no user data.`,
  )
  lines.push("")
  lines.push(`- Grammar: ${code(`tree-sitter-zsh@${versions.zsh}`)}`)
  lines.push(`- WASM runtime: ${code(`web-tree-sitter@${versions.webTreeSitter}`)}`)
  lines.push(`- Verify report and corpus: ${code("bun test test/kilocode/permission/zsh-grammar-corpus.test.ts")}`)
  lines.push(`- Regenerate: ${code("bun script/kilocode/zsh-grammar-report.ts --write")}`)
  lines.push("")
  lines.push("## Summary")
  lines.push("")
  lines.push(
    `- Cases: ${totals.cases} (valid syntax: ${corpus.cases.filter((item) => item.syntax === "valid").length}; invalid input: ${corpus.cases.filter((item) => item.syntax === "invalid").length})`,
  )
  lines.push(
    `- Grammar parse errors: ${totals.error} (valid syntax: ${validSyntaxErrors.length}; invalid input: ${invalidSyntaxErrors.length})`,
  )
  lines.push(`- Classifier clean: ${totals.clean}; uncertain: ${totals.uncertain}`)
  lines.push(`- Recorded findings: ${totals.unsupported} unsupported; ${totals.misclassified} misclassified`)
  lines.push("")
  lines.push("### Categories")
  lines.push("")
  lines.push("| Category | Cases | Grammar ok | Grammar errors | Clean | Uncertain | Unsupported | Misclassified |")
  lines.push("|---|---|---|---|---|---|---|---|")
  for (const [name, group] of groups) {
    lines.push(
      `| ${name} | ${group.cases} | ${group.ok} | ${group.error} | ${group.clean} | ${group.uncertain} | ${group.unsupported} | ${group.misclassified} |`,
    )
  }
  lines.push("")
  lines.push("## Unsupported valid syntax")
  lines.push("")
  lines.push(
    "Valid zsh syntax rejected by the pinned grammar. Every case is classified `uncertain`, so the Core policy decision fails closed instead of granting access.",
  )
  lines.push("")
  lines.push("| ID | Category | Command | Grammar errors | Classifier result | Upstream | Note |")
  lines.push("|---|---|---|---|---|---|---|")
  for (const row of unsupported) {
    const errorText = row.observed.errors.length ? row.observed.errors.join("; ") : "missing node"
    const result = `${json(row.observed.commands)} uncertain=${row.observed.uncertain}`
    lines.push(
      `| ${row.item.id} | ${row.item.category} | ${code(row.item.command)} | ${code(errorText)} | ${result} | ${link(row.item.upstream)} | ${cell(row.item.note ?? "")} |`,
    )
  }
  lines.push("")
  lines.push("## Misclassified syntax")
  lines.push("")
  lines.push(
    "Grammar AST or command decomposition differs from zsh semantics. Decomposition findings fail closed with `uncertain: true`; the `a | b | c && d` AST grouping finding is policy-safe because the classifier still reports all four commands cleanly.",
  )
  lines.push("")
  lines.push("| ID | Category | Command | Grammar | Classifier result | Upstream | Note |")
  lines.push("|---|---|---|---|---|---|---|")
  for (const row of misclassified) {
    const result = `${json(row.observed.commands)} uncertain=${row.observed.uncertain}`
    lines.push(
      `| ${row.item.id} | ${row.item.category} | ${code(row.item.command)} | ${row.observed.grammar} | ${result} | ${link(row.item.upstream)} | ${cell(row.item.note ?? "")} |`,
    )
  }
  lines.push("")
  lines.push("## Conservative uncertainty")
  lines.push("")
  lines.push(
    `The classifier reports ${totals.clean} clean and ${totals.uncertain} uncertain cases. Besides grammar errors, ordinary commands are marked uncertain by design when they contain quoted arguments with spaces, expansions or globs, substitutions, precommands, redirects or heredocs, dynamic builtins, nested interpreters, multiple commands combined with a location change, or grammar recovery nodes. These cases are fail-closed and their expected commands, uncertainty and static paths are pinned in the corpus. Syntax labels are reviewed against zsh during qualification; the repeatable test depends only on the pinned grammar and Core classifier, not a host zsh binary.`,
  )
  lines.push("")
  lines.push("## Upstream decision")
  lines.push("")
  lines.push(`Decision: **stay upstream** on the pinned \`tree-sitter-zsh@${versions.zsh}\`; do not maintain a fork.`)
  lines.push("")
  lines.push(
    `- At qualification time \`${versions.zsh}\` was the latest published release and the upstream repository was active.`,
  )
  lines.push(
    "- Upstream [issue #47](https://github.com/georgeharker/tree-sitter-zsh/issues/47) and open [PR #48](https://github.com/georgeharker/tree-sitter-zsh/pull/48) cover native constructs and malformed-pipeline recovery, including anonymous invocation arguments, multiple pending heredocs, empty substitution patterns, brace-delimited executable qualifiers and pipeline/list grouping.",
  )
  lines.push(
    "- Remaining findings not explicitly covered by PR #48: colon-delimited executable qualifiers ([issue #42](https://github.com/georgeharker/tree-sitter-zsh/issues/42)), the short-form `for` loop and the simple-body function definition.",
  )
  lines.push(
    `- The Core classifier stays fail-closed on every parse error: all ${validSyntaxErrors.length} valid-syntax parse errors and all ${invalidSyntaxErrors.length} invalid-input parse errors are uncertain. Of ${misclassified.length} misclassified cases, ${uncertainMisclassified.length} are uncertain and ${cleanMisclassified.length} clean policy-safe AST-shape ${cleanMisclassified.length === 1 ? "case still reports" : "cases still report"} every command. A fork would add a maintained WASM binary and grammar security review for syntax the policy already rejects conservatively.`,
  )
  lines.push(
    `- Review trigger: when a release newer than \`${versions.zsh}\` is available, update the pin, run the corpus test, refresh this report and revisit the fork decision, especially for PR #48 and issue #42.`,
  )
  lines.push("")
  lines.push("## Case results")
  lines.push("")
  lines.push("| ID | Category | Syntax | Grammar | Classifier | Commands | Paths | Findings |")
  lines.push("|---|---|---|---|---|---|---|---|")
  for (const row of rows) {
    const item = row.item
    const observed = row.observed
    lines.push(
      `| ${item.id} | ${item.category} | ${item.syntax} | ${observed.grammar} | ${observed.uncertain ? "uncertain" : "clean"} | ${json(observed.commands)} | ${observed.paths.length ? json(observed.paths) : "none"} | ${item.findings?.join(", ") ?? "none"} |`,
    )
  }
  lines.push("")
  return lines.join("\n")
}

if (import.meta.main) {
  const flags = process.argv.slice(2)
  const known = new Set(["--write", "--check"])
  const unknown = flags.find((flag) => !known.has(flag))
  if (unknown) {
    console.error(`Unknown option ${unknown}`)
    console.error("Usage: bun script/kilocode/zsh-grammar-report.ts [--write|--check]")
    process.exit(2)
  }
  if (flags.includes("--write") && flags.includes("--check")) {
    console.error("Use --write or --check, not both")
    process.exit(2)
  }
  const corpus = await loadCorpus()
  const versions = await loadVersions()
  const report = renderReport(corpus, await observeCorpus(corpus), versions)
  if (flags.includes("--write")) {
    await Bun.write(reportFile, report)
    console.log(`Wrote ${reportFile} (${corpus.cases.length} cases)`)
  } else if (flags.includes("--check")) {
    const current = await Bun.file(reportFile).text()
    if (current !== report) {
      console.error(`Report is stale: ${reportFile}`)
      console.error("Run: bun script/kilocode/zsh-grammar-report.ts --write")
      process.exit(1)
    }
    console.log(`Report is current (${corpus.cases.length} cases)`)
  } else {
    process.stdout.write(report)
  }
}
