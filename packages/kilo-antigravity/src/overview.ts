import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

const IGNORED = new Set([
  ".git",
  "node_modules",
  "__pycache__",
  ".venv",
  "dist",
  "build",
  ".next",
  "target",
  "vendor",
  ".turbo",
  ".worktrees",
  ".kilo-dev",
])

const LIMIT = 200

const DEPS = [
  "package.json",
  "package-lock.json",
  "bun.lock",
  "bun.lockb",
  "pnpm-lock.yaml",
  "yarn.lock",
  "requirements.txt",
  "pyproject.toml",
  "go.mod",
  "Cargo.toml",
  "Gemfile",
  "build.gradle",
  "build.gradle.kts",
  "pom.xml",
  "composer.json",
]

const ENTRIES = [
  "index.ts",
  "index.tsx",
  "index.js",
  "main.ts",
  "main.js",
  "src/index.ts",
  "src/index.tsx",
  "src/index.js",
  "src/main.ts",
  "main.py",
  "app.py",
  "main.go",
  "src/main.rs",
  "src/lib.rs",
]

export interface OverviewSummary {
  root: string
  branch?: string
  head?: string
  manager?: string
  ecosystems: string[]
  dependencies: string[]
  entrypoints: string[]
  structure: string[]
  truncated: boolean
}

export function inspectRepo(input: { path?: string; depth?: number }): OverviewSummary {
  const root = path.resolve(input.path && input.path.trim() ? input.path.trim() : process.cwd())
  const info = fs.statSync(root, { throwIfNoEntry: false })
  if (!info) throw new Error(`Directory not found: ${root}`)
  if (!info.isDirectory()) throw new Error(`Path is not a directory: ${root}`)

  const depth = clampDepth(input.depth)
  const top = new Set(fs.readdirSync(root))
  const pkg = readPackageJson(root, top)
  const built = walkStructure(root, depth)

  return {
    root,
    branch: gitRef(root, ["rev-parse", "--abbrev-ref", "HEAD"]),
    head: gitRef(root, ["rev-parse", "--short", "HEAD"]),
    manager: detectManager(top),
    ecosystems: detectEcosystems(top),
    dependencies: DEPS.filter((file) => top.has(file)),
    entrypoints: [...packageEntrypoints(pkg), ...discoveredEntries(root)],
    structure: built.lines,
    truncated: built.truncated,
  }
}

export function renderOverview(input: { path?: string; depth?: number }): string {
  const data = inspectRepo(input)
  return [
    `Path: ${data.root}`,
    ...(data.branch ? [`Branch: ${data.branch}`] : []),
    ...(data.head ? [`HEAD: ${data.head}`] : []),
    ...(data.ecosystems.length ? [`Ecosystems: ${data.ecosystems.join(", ")}`] : []),
    ...(data.manager ? [`Package manager: ${data.manager}`] : []),
    ...(data.dependencies.length ? [`Dependency files: ${data.dependencies.join(", ")}`] : []),
    ...(data.entrypoints.length ? ["Likely entrypoints:", ...data.entrypoints.map((e) => `- ${e}`)] : []),
    "Structure:",
    ...data.structure,
    ...(data.truncated ? [`(Structure truncated at ${LIMIT} entries)`] : []),
  ].join("\n")
}

function clampDepth(depth?: number): number {
  if (typeof depth === "number" && Number.isInteger(depth) && depth >= 1 && depth <= 6) return depth
  return 3
}

function detectManager(files: Set<string>): string | undefined {
  if (files.has("bun.lock") || files.has("bun.lockb")) return "bun"
  if (files.has("pnpm-lock.yaml")) return "pnpm"
  if (files.has("yarn.lock")) return "yarn"
  if (files.has("package-lock.json")) return "npm"
  return undefined
}

function detectEcosystems(files: Set<string>): string[] {
  return [
    ...(files.has("package.json") ? ["Node.js/TypeScript"] : []),
    ...(files.has("pyproject.toml") || files.has("requirements.txt") ? ["Python"] : []),
    ...(files.has("go.mod") ? ["Go"] : []),
    ...(files.has("Cargo.toml") ? ["Rust"] : []),
    ...(files.has("Gemfile") ? ["Ruby"] : []),
    ...(files.has("build.gradle") || files.has("build.gradle.kts") || files.has("pom.xml") ? ["Java/Kotlin"] : []),
    ...(files.has("composer.json") ? ["PHP"] : []),
  ]
}

function gitRef(root: string, args: string[]): string | undefined {
  const res = spawnSync("git", args, { cwd: root, encoding: "utf8", timeout: 3000 })
  if (res.status !== 0) return undefined
  const text = res.stdout.trim()
  return text || undefined
}

function readPackageJson(root: string, top: Set<string>): Record<string, unknown> {
  if (!top.has("package.json")) return {}
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"))
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function packageEntrypoints(pkg: Record<string, unknown>): string[] {
  const scalar = (["main", "module", "types", "bin"] as const).flatMap((field) =>
    typeof pkg[field] === "string" ? [`${field}: ${String(pkg[field])}`] : [],
  )
  const bins = recordKeys(pkg.bin).map((key) => `bin: ${key}`)
  const exportsList = recordKeys(pkg.exports)
    .slice(0, 8)
    .map((key) => `exports: ${key}`)
  const ws = pkg.workspaces ? ["monorepo: workspaces"] : []
  return [...scalar, ...bins, ...exportsList, ...ws]
}

function recordKeys(val: unknown): string[] {
  if (!val || typeof val !== "object" || Array.isArray(val)) return []
  return Object.keys(val)
}

function discoveredEntries(root: string): string[] {
  return ENTRIES.filter((rel) => fs.statSync(path.join(root, rel), { throwIfNoEntry: false })?.isFile()).map(
    (rel) => `file: ${rel}`,
  )
}

function walkStructure(root: string, maxDepth: number): { lines: string[]; truncated: boolean } {
  const lines: string[] = []
  let truncated = false

  const visit = (dir: string, level: number) => {
    if (level >= maxDepth || lines.length >= LIMIT) {
      truncated = truncated || lines.length >= LIMIT
      return
    }
    const items = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => !IGNORED.has(entry.name))
      .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))

    for (const entry of items) {
      if (lines.length >= LIMIT) {
        truncated = true
        return
      }
      const isDir = entry.isDirectory()
      lines.push(`${"  ".repeat(level)}${entry.name}${isDir ? "/" : ""}`)
      if (isDir) visit(path.join(dir, entry.name), level + 1)
    }
  }

  visit(root, 0)
  return { lines, truncated }
}
