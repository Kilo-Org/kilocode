import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseSelector } from "@kilocode/kilo-e2e/managed-policy/selector"
import { UsageError } from "./errors"
import { listSessionInteractions, resolveSessionInteraction } from "./session"

export type Options = {
  help: boolean
  list: boolean
  selectors: string[]
  noBuild: boolean
  artifacts?: string
  platform?: string
  native: boolean
  allowBlocked: boolean
  packageDir?: string
  executeDir?: string
  session?: string
}

type Env = Record<string, string | undefined>

function tokens(raw: string, label: string): string[] {
  try {
    const parsed = parseSelector(raw)
    if (!parsed.length) throw new UsageError(`${label} requires at least one selector`)
    return parsed
  } catch (error) {
    if (error instanceof UsageError) throw error
    throw new UsageError(error instanceof Error ? error.message : String(error))
  }
}

export function parseArgs(argv: readonly string[], env: Env = process.env): Options {
  const flags: string[] = []
  const cliSelectors: string[] = []
  const options: Options = {
    help: false,
    list: false,
    selectors: [],
    noBuild: env.KILO_MANAGED_POLICY_E2E_SKIP_BUILD === "1",
    native: false,
    allowBlocked: env.KILO_MANAGED_POLICY_E2E_ALLOW_BLOCKED === "1",
  }
  const output = env.KILO_MANAGED_POLICY_E2E_OUTPUT?.trim()
  if (output) options.artifacts = output

  const readValue = (index: number, inline: string | undefined, flag: string): [string, number] => {
    if (inline !== undefined) {
      if (!inline) throw new UsageError(`${flag} requires a value`)
      return [inline, index]
    }
    const next = argv[index + 1]
    if (next === undefined || next.startsWith("-")) throw new UsageError(`${flag} requires a value`)
    return [next, index + 1]
  }

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? ""
    if (arg === "--") {
      for (const rest of argv.slice(index + 1)) cliSelectors.push(...tokens(rest, "Scenario selector"))
      break
    }
    if (arg === "-h" || arg === "--help") {
      options.help = true
      continue
    }
    if (arg === "--list") {
      options.list = true
      continue
    }
    if (arg === "--no-build") {
      options.noBuild = true
      continue
    }
    if (arg === "--native") {
      options.native = true
      continue
    }
    if (arg === "--only" || arg.startsWith("--only=")) {
      const inline = arg.startsWith("--only=") ? arg.slice("--only=".length) : undefined
      const [value, consumed] = readValue(index, inline, "--only")
      index = consumed
      cliSelectors.push(...tokens(value, "--only"))
      continue
    }
    if (arg === "--artifacts" || arg.startsWith("--artifacts=")) {
      const inline = arg.startsWith("--artifacts=") ? arg.slice("--artifacts=".length) : undefined
      const [value, consumed] = readValue(index, inline, "--artifacts")
      index = consumed
      options.artifacts = value
      continue
    }
    if (arg === "--platform" || arg.startsWith("--platform=")) {
      const inline = arg.startsWith("--platform=") ? arg.slice("--platform=".length) : undefined
      const [value, consumed] = readValue(index, inline, "--platform")
      index = consumed
      options.platform = value
      continue
    }
    if (arg === "--package" || arg.startsWith("--package=")) {
      const inline = arg.startsWith("--package=") ? arg.slice("--package=".length) : undefined
      const [value, consumed] = readValue(index, inline, "--package")
      index = consumed
      options.packageDir = value
      continue
    }
    if (arg === "--execute" || arg.startsWith("--execute=")) {
      const inline = arg.startsWith("--execute=") ? arg.slice("--execute=".length) : undefined
      const [value, consumed] = readValue(index, inline, "--execute")
      index = consumed
      options.executeDir = value
      continue
    }
    if (arg === "--session" || arg.startsWith("--session=")) {
      const inline = arg.startsWith("--session=") ? arg.slice("--session=".length) : undefined
      const [value, consumed] = readValue(index, inline, "--session")
      index = consumed
      options.session = value
      continue
    }
    if (arg.startsWith("-")) {
      flags.push(arg)
      continue
    }
    cliSelectors.push(...tokens(arg, "Scenario selector"))
  }

  if (flags.length) throw new UsageError(`Unknown option: ${flags.join(", ")}`)
  if (cliSelectors.length) {
    options.selectors = [...new Set(cliSelectors)]
  } else if (env.KILO_MANAGED_POLICY_E2E_ONLY?.trim()) {
    options.selectors = tokens(env.KILO_MANAGED_POLICY_E2E_ONLY, "KILO_MANAGED_POLICY_E2E_ONLY")
  }
  if (options.packageDir !== undefined && options.executeDir !== undefined) {
    throw new UsageError("--package and --execute cannot be combined")
  }
  if (options.packageDir !== undefined) {
    if (options.list) throw new UsageError("--package cannot be combined with --list")
    if (options.native) throw new UsageError("--package cannot be combined with --native")
    if (options.session !== undefined) throw new UsageError("--package cannot be combined with --session")
    if (options.noBuild)
      throw new UsageError("--package always builds fresh inputs and cannot be combined with --no-build")
    if (options.selectors.length) throw new UsageError("--package does not accept scenario selectors")
  }
  if (options.executeDir !== undefined) {
    if (options.list) throw new UsageError("--execute cannot be combined with --list")
    if (options.native) throw new UsageError("--execute cannot be combined with --native")
  }
  if (options.session !== undefined) {
    if (options.list) throw new UsageError("--session cannot be combined with --list")
    if (options.native) throw new UsageError("--session requires the Docker runner")
    if (options.selectors.length) throw new UsageError("--session cannot be combined with scenario selectors")
    options.session = resolveSessionInteraction(options.session.trim()).id
  }
  return options
}

export function artifactsRoot(options: Options, temp = tmpdir()): string {
  return resolve(options.artifacts ?? join(temp, "kilo-managed-policy-e2e"))
}

export function helpText(): string {
  const sessions = listSessionInteractions()
    .map((session) => session.id)
    .join(", ")
  return `Usage: bun run e2e:vscode [options] [selectors...]

Run the VS Code managed-policy E2E matrix headlessly in Docker/Xvfb.
Selectors are exact scenario IDs, groups, or ID prefixes ending in "-".

Options:
  --list               Print matching catalog entries (id, group, title) and exit
  --only <selectors>   Comma-separated scenario selectors (may be repeated)
  --no-build           Reuse existing Linux CLI and VSIX build outputs; fail if missing
  --artifacts <dir>    Artifact and report directory
  --platform <target>  Container/build platform: linux/arm64 or linux/amd64
  --package <dir>      Build and write sealed verified inputs and manifest without running
  --execute <dir>      Run only from a sealed packaged inputs directory; no build or bundle
  --session <id>       Run a registered session interaction instead of catalog selectors
                       (registered: ${sessions})
  --native             Use the legacy native host runner instead of Docker
  -h, --help           Show this help

Environment:
  KILO_MANAGED_POLICY_E2E_ONLY              Selector alias when none are passed
  KILO_MANAGED_POLICY_E2E_OUTPUT            Artifact directory alias
  KILO_MANAGED_POLICY_E2E_SKIP_BUILD=1      Same as --no-build
  KILO_MANAGED_POLICY_E2E_ALLOW_BLOCKED=1   Treat blocked cases as passing

Exit codes: 0 passed, 1 failed/unavailable/blocked, 2 usage or setup error, 130 interrupted.`
}
