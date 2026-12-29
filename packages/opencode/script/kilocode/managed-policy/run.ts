#!/usr/bin/env bun
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import {
  dockerTarget,
  DockerError,
  ensureDockerImage,
  requireDocker,
  runContainer,
  type ContainerRunOptions,
  type DockerTarget,
} from "@kilocode/kilo-e2e/docker"
import {
  listManagedPolicyScenarios,
  ZSH_SCENARIO_SELECTORS,
  type ManagedPolicyCatalogEntry,
} from "@kilocode/kilo-e2e/managed-policy/scenarios"
import { parseSelector } from "@kilocode/kilo-e2e/managed-policy/selector"
import {
  MANAGED_POLICY_EXIT_CODES,
  managedPolicyExitCode,
  type ManagedPolicyReport,
} from "@kilocode/kilo-e2e/managed-policy/report"
import { fallbackTuiCases, finalizeTuiReport, scanTuiArtifacts, type ShellMode, type TuiReportInput } from "./report"

const dir = import.meta.dir
const packageRoot = resolve(dir, "../../..")
const repoRoot = resolve(dir, "../../../../..")
const defaultArtifactsRoot = join(packageRoot, ".artifacts")
const imageName = "kilo-tui-policy-lab"

export class UsageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "UsageError"
  }
}

class SetupError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "SetupError"
  }
}

export type Options = {
  help: boolean
  list: boolean
  shell: ShellMode
  noBuild: boolean
  artifacts?: string
  platform?: string
  selectors: string[]
}

export function usage() {
  return [
    "Usage: bun run e2e:cli -- [options] [-- selectors...]",
    "       bun script/kilocode/managed-policy/run.ts [options] [-- selectors...]",
    "",
    "Options:",
    "  --list             List matching scenario IDs and exit (106 Bash cases by default; 11 with a shell option)",
    "  --zsh, --sh, --dash, --ksh  Run the 11-case shell group with that interpreter when no selectors are given",
    "                     (SHELL, BIN-04-, CFG-16-, RL-01-)",
    "  --no-build         Reuse the existing dist/@kilocode/cli-<target>/bin/kilo",
    "  --artifacts <dir>  Store run artifacts under <dir>/policy-<id> (default: packages/opencode/.artifacts)",
    "  --platform <value> Linux target: linux/arm64|linux/amd64 (also linux-arm64|linux-x64, arm64|x64)",
    "  --help, -h         Show this help",
    "",
    "Selectors match exact scenario IDs, group names (CFG, BIN, TOOL, SHELL, KEYS, MCP, CUSTOM, CUSTOMER, RELOAD),",
    "or ID prefixes ending in '-' (for example BIN-04-). With no selectors the full 106-case Bash",
    "matrix runs. Use '--' to separate selectors from options.",
    "",
    "Host: macOS/Linux/WSL2 (native Windows mount paths are rejected by the shared Docker runner).",
    "",
    "Exit codes: 0 passed/not-applicable, 1 failed/unavailable/blocked, 2 setup/usage, 130 interrupted.",
  ].join("\n")
}

export function parseArgs(argv: string[]): Options {
  const options: Options = { help: false, list: false, shell: "bash", noBuild: false, selectors: [] }
  let passthrough = false
  for (let index = 0; index < argv.length; index++) {
    const arg = argv.at(index)
    if (arg === undefined) continue
    if (passthrough) {
      options.selectors.push(arg)
      continue
    }
    if (arg === "--") {
      passthrough = true
      continue
    }
    if (arg === "--help" || arg === "-h") {
      options.help = true
      continue
    }
    if (arg === "--list") {
      options.list = true
      continue
    }
    if (arg === "--zsh" || arg === "--sh" || arg === "--dash" || arg === "--ksh") {
      options.shell = arg.slice(2) as ShellMode
      continue
    }
    if (arg === "--no-build") {
      options.noBuild = true
      continue
    }
    if (arg === "--artifacts" || arg.startsWith("--artifacts=")) {
      const value = arg === "--artifacts" ? argv[++index] : arg.slice("--artifacts=".length)
      if (!value || (arg === "--artifacts" && value.startsWith("--"))) {
        throw new UsageError(`Missing value for --artifacts\n\n${usage()}`)
      }
      options.artifacts = value
      continue
    }
    if (arg === "--platform" || arg.startsWith("--platform=")) {
      const value = arg === "--platform" ? argv[++index] : arg.slice("--platform=".length)
      if (!value || (arg === "--platform" && value.startsWith("--"))) {
        throw new UsageError(`Missing value for --platform\n\n${usage()}`)
      }
      options.platform = value
      continue
    }
    if (arg.startsWith("--")) throw new UsageError(`Unknown option: ${arg}\n\n${usage()}`)
    options.selectors.push(arg)
  }
  return options
}

export function platformTarget(value: string | undefined): DockerTarget {
  if (!value) return dockerTarget()
  const key = value.trim().toLowerCase()
  if (key === "linux/arm64" || key === "linux-arm64" || key === "arm64") {
    return { arch: "arm64", target: "linux-arm64", platform: "linux/arm64" }
  }
  if (key === "linux/amd64" || key === "linux-x64" || key === "amd64" || key === "x64") {
    return { arch: "x64", target: "linux-x64", platform: "linux/amd64" }
  }
  throw new UsageError(`Unsupported --platform value "${value}". Use linux/arm64 or linux/amd64.`)
}

export function chosenSelectors(options: Pick<Options, "selectors" | "shell">): string[] {
  if (options.selectors.some((selector) => !selector.trim())) {
    throw new UsageError("Scenario selector contains an empty token")
  }
  let tokens: string[]
  try {
    tokens = parseSelector(options.selectors.join(","))
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error))
  }
  if (tokens.length) return tokens
  return options.shell === "bash" ? [] : [...ZSH_SCENARIO_SELECTORS]
}

export function resolveSelection(options: Pick<Options, "selectors" | "shell">): ManagedPolicyCatalogEntry[] {
  const tokens = chosenSelectors(options)
  try {
    return listManagedPolicyScenarios(tokens)
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error))
  }
}

export type ContainerOptionsInput = {
  artifactDir: string
  targetDir: string
  target: DockerTarget
  image: string
  name: string
  shell: ShellMode
  selectors: readonly string[]
  binarySha: string
  commit?: string | null
  securityOptions: string[]
  uid?: number
  gid?: number
}

export function containerOptions(input: ContainerOptionsInput): ContainerRunOptions {
  return {
    image: input.image,
    name: input.name,
    platform: input.target.platform,
    securityOptions: input.securityOptions,
    uid: input.uid,
    gid: input.gid,
    mounts: [
      { source: input.targetDir, target: "/opt/kilo/bin", readOnly: true },
      { source: input.artifactDir, target: "/artifacts" },
    ],
    env: {
      HOME: "/tmp/kilo-home",
      KILO_BIN: "/opt/kilo/bin/kilo",
      KILO_SEED: "/artifacts/driver/seed.js",
      KILO_ARTIFACTS: "/artifacts",
      KILO_HOST_ARTIFACTS: input.artifactDir,
      KILO_MODE: input.shell,
      KILO_SELECTORS: input.selectors.join(","),
      KILO_STDIO_MCP_FIXTURE: "/artifacts/driver/mcp-lifecycle-stdio.js",
      KILO_BINARY_SHA: input.binarySha,
      KILO_TARGET: input.target.target,
      KILO_IMAGE: input.image,
      ...(input.commit ? { KILO_COMMIT: input.commit } : {}),
    },
    command: ["bun", "/artifacts/driver/container.js"],
  }
}

export function finalExitCode(report: ManagedPolicyReport, result: { code: number; interrupted: boolean }): number {
  if (result.interrupted) return MANAGED_POLICY_EXIT_CODES.interrupted
  const code = managedPolicyExitCode(report)
  if (code !== MANAGED_POLICY_EXIT_CODES.passed) return code
  return result.code === 0 ? code : MANAGED_POLICY_EXIT_CODES.failed
}

function contextFiles(root: string, base = root): string[] {
  const entries = readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
  return entries.flatMap((entry) => {
    const path = join(root, entry.name)
    if (entry.isDirectory()) return contextFiles(path, base)
    if (!entry.isFile()) return []
    return [relative(base, path).replaceAll("\\", "/")]
  })
}

export function labImage(context: string) {
  const hash = new Bun.CryptoHasher("sha256")
  for (const file of contextFiles(context)) {
    hash.update(file)
    hash.update("\0")
    hash.update(readFileSync(join(context, file)))
    hash.update("\0")
  }
  return `${imageName}:${hash.digest("hex").slice(0, 12)}`
}

function slug() {
  return Math.random().toString(36).slice(2, 8)
}

async function sha256(path: string) {
  const hash = new Bun.CryptoHasher("sha256")
  for await (const chunk of Bun.file(path).stream()) hash.update(chunk)
  return hash.digest("hex")
}

function currentCommit(): string | null {
  const proc = Bun.spawnSync(["git", "rev-parse", "HEAD"], {
    cwd: repoRoot,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  })
  if (proc.exitCode !== 0) return null
  const value = new TextDecoder().decode(proc.stdout).trim()
  return /^[0-9a-f]{40}$/.test(value) ? value : null
}

function selectorLabel(chosen: readonly string[], count: number) {
  const cases = `${count} case${count === 1 ? "" : "s"}`
  return chosen.length ? `${chosen.join(",")} (${cases})` : `all (${cases})`
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  const options = parseArgs(argv)
  if (options.help) {
    console.log(usage())
    return MANAGED_POLICY_EXIT_CODES.passed
  }
  const chosen = chosenSelectors(options)
  const selection = resolveSelection(options)
  if (options.list) {
    for (const entry of selection) console.log(entry.id)
    return MANAGED_POLICY_EXIT_CODES.passed
  }
  const target = platformTarget(options.platform)
  const shell = options.shell
  const artifactsRoot = options.artifacts ? resolve(process.cwd(), options.artifacts) : defaultArtifactsRoot
  const dockerContext = join(dir, "docker")
  const image = labImage(dockerContext)
  const targetDir = join(packageRoot, "dist", "@kilocode", `cli-${target.target}`, "bin")
  const binary = join(targetDir, "kilo")
  const id = slug()
  const artifactDir = join(artifactsRoot, `policy-${id}`)
  const driverDir = join(artifactDir, "driver")
  const reportFile = join(artifactDir, "report.json")
  const containerName = `kilo-tui-policy-${id}`
  const uid = typeof process.getuid === "function" ? process.getuid() : undefined
  const gid = typeof process.getgid === "function" ? process.getgid() : undefined

  let ran = false
  try {
    const docker = await requireDocker()
    if (!options.noBuild) {
      console.log(`[policy-tui] building ${target.target} CLI for the terminal lab`)
      const proc = Bun.spawn(["bun", "run", "script/build.ts", `--target=${target.target}`], {
        cwd: packageRoot,
        env: { ...process.env, KILO_SKIP_BUNDLED_BWRAP: "1" },
        stdout: "inherit",
        stderr: "inherit",
      })
      const code = await proc.exited
      if (code !== 0) throw new SetupError(`CLI build failed with exit code ${code}`)
    } else if (!existsSync(binary)) {
      throw new SetupError(`Missing CLI binary for --no-build: ${binary}`)
    }
    if (!existsSync(binary)) throw new SetupError(`CLI binary not found after build: ${binary}`)

    mkdirSync(driverDir, { recursive: true })
    console.log(`[policy-tui] bundling container driver into ${driverDir}`)
    const bundle = await Bun.build({
      entrypoints: [join(dir, "container.ts"), join(dir, "seed.ts")],
      outdir: driverDir,
      target: "bun",
      format: "esm",
      sourcemap: "none",
    })
    if (!bundle.success) {
      throw new SetupError(`Failed to bundle TUI lab driver:\n${bundle.logs.map(String).join("\n")}`)
    }
    const mcp = await Bun.build({
      entrypoints: [join(repoRoot, "packages/opencode/test/fixture/mcp-lifecycle-stdio.ts")],
      outdir: driverDir,
      naming: "mcp-lifecycle-stdio.js",
      target: "bun",
      format: "esm",
      sourcemap: "none",
    })
    if (!mcp.success) {
      throw new SetupError(`Failed to bundle stdio MCP fixture:\n${mcp.logs.map(String).join("\n")}`)
    }

    const sha = await sha256(binary)
    const commit = currentCommit()
    const prepared = await ensureDockerImage({
      image,
      context: dockerContext,
      platform: target.platform,
      dockerfile: join(dockerContext, "Dockerfile"),
    })
    console.log(
      prepared.built
        ? `[policy-tui] built Docker lab image ${image}`
        : `[policy-tui] using cached Docker lab image ${image}`,
    )
    console.log(`[policy-tui] selector: ${selectorLabel(chosen, selection.length)}`)
    const runOptions = containerOptions({
      artifactDir,
      targetDir,
      target,
      image,
      name: containerName,
      shell,
      selectors: chosen,
      binarySha: sha,
      commit,
      securityOptions: docker.securityOptions,
      uid,
      gid,
    })
    console.log(
      `[policy-tui] running ${shell} matrix in container ${containerName} (${chosen.length ? chosen.join(",") : "all cases"})`,
    )
    const startedAt = new Date().toISOString()
    const result = await runContainer(runOptions)
    ran = true
    if (result.code !== 0 && !result.interrupted)
      console.error(`[policy-tui] container exited with code ${result.code}`)
    const detail = result.interrupted
      ? "Run interrupted before this scenario completed"
      : `Container exited with code ${result.code} before writing report.json`
    const artifacts = scanTuiArtifacts(artifactDir)
    const fallback: TuiReportInput = {
      run: {
        mode: shell,
        selectors: chosen,
        startedAt,
        finishedAt: new Date().toISOString(),
        binaryVersion: "unknown",
        binarySha256: sha,
        target: target.target,
        platform: target.platform,
        bun: Bun.version,
        image,
        display: "1440x900",
        terminal: "xterm DejaVu Sans Mono 11 fullscreen",
        tmux: "159x46 default",
        seedScript: "/artifacts/driver/seed.js",
      },
      cases: fallbackTuiCases(selection, detail, artifacts.screenshots),
      selector: chosen,
      commit,
      platform: target.target,
      artifactsDir: artifactDir,
      logs: artifacts.logs,
      screenshots: artifacts.screenshots,
    }
    const finalized = await finalizeTuiReport(reportFile, fallback, result.cleanup)
    if (finalized.source === "fallback") console.error(`[policy-tui] ${detail}`)
    console.log(`[policy-tui] artifacts: ${artifactDir}`)
    console.log(`[policy-tui] report: ${reportFile}`)
    console.log(`[policy-tui] results: ${JSON.stringify(finalized.report.counts)}`)
    return finalExitCode(finalized.report, result)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`[policy-tui] ${message}`)
    if (error instanceof DockerError || error instanceof SetupError || !ran) return MANAGED_POLICY_EXIT_CODES.usage
    return MANAGED_POLICY_EXIT_CODES.failed
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await main()
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(error.message)
      process.exitCode = MANAGED_POLICY_EXIT_CODES.usage
    } else {
      throw error
    }
  }
}
