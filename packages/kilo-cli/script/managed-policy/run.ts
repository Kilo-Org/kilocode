#!/usr/bin/env bun
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs"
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
import {
  dockerBinaryTarget,
  normalizeDigest,
  PrebuiltError,
  sha256,
  validateDistribution,
  validateHelpers,
  type HelperDigests,
} from "./prebuilt"

const dir = import.meta.dir
const packageRoot = resolve(dir, "../..")
const repoRoot = resolve(packageRoot, "../..")
const defaultArtifactsRoot = join(repoRoot, "artifacts")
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
  drill: boolean
  shell: ShellMode
  noBuild: boolean
  artifacts?: string
  platform?: string
  prebuilt?: string
  expectedSha256?: string
  helpers?: string
  selectors: string[]
}

export const DRILL_ENTRIES: ManagedPolicyCatalogEntry[] = [
  { id: "DRILL-ALLOW", title: "Policy allow permits a read", group: "DRL" },
  { id: "DRILL-DENY", title: "Policy deny blocks a read", group: "DRL" },
  { id: "DRILL-MANUAL-ASK", title: "Policy ask raises the manual prompt", group: "DRL" },
  { id: "DRILL-RELOAD", title: "Headless reload switches live policy", group: "DRL" },
  { id: "DRILL-FAILING-ASSERTION", title: "Deliberately failing assertion is rejected", group: "DRL" },
]

export function usage() {
  return [
    "Usage: bun run e2e:cli -- [options] [-- selectors...]",
    "       bun script/managed-policy/run.ts [options] [-- selectors...]",
    "",
    "Options:",
    "  --list             List matching scenario IDs and exit (106 Bash cases by default; 11 with a shell option)",
    "  --drill            Run the harness qualification controls (allow, deny, manual ask, reload, deliberate failure)",
    "  --zsh, --sh, --dash, --ksh  Run the 11-case shell group with that interpreter when no selectors are given",
    "                     (SHELL, BIN-04-, CFG-16-, RL-01-)",
    "  --no-build         Reuse the existing dist/cli-<target>/bin/kilo2",
    "  --prebuilt <dir>   Reuse a staged CLI bin directory; verify complete distribution and target",
    "  --expected-sha256 <hex>  Require the CLI binary SHA-256 to match (with --no-build or --prebuilt)",
    "  --helpers <dir>    Reuse pre-staged helper inputs (container.js, mcp-lifecycle-stdio.js)",
    "  --artifacts <dir>  Store run artifacts under <dir>/policy-<id> (default: <repo>/artifacts)",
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
  const options: Options = { help: false, list: false, drill: false, shell: "bash", noBuild: false, selectors: [] }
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
    if (arg === "--drill") {
      options.drill = true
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
    if (arg === "--prebuilt" || arg.startsWith("--prebuilt=")) {
      const value = arg === "--prebuilt" ? argv[++index] : arg.slice("--prebuilt=".length)
      if (!value || (arg === "--prebuilt" && value.startsWith("--"))) {
        throw new UsageError(`Missing value for --prebuilt\n\n${usage()}`)
      }
      options.prebuilt = value
      continue
    }
    if (arg === "--expected-sha256" || arg.startsWith("--expected-sha256=")) {
      const value = arg === "--expected-sha256" ? argv[++index] : arg.slice("--expected-sha256=".length)
      if (!value || (arg === "--expected-sha256" && value.startsWith("--"))) {
        throw new UsageError(`Missing value for --expected-sha256\n\n${usage()}`)
      }
      const digest = normalizeDigest(value)
      if (!digest) throw new UsageError(`Invalid --expected-sha256 value: expected 64 lowercase hex characters`)
      options.expectedSha256 = digest
      continue
    }
    if (arg === "--helpers" || arg.startsWith("--helpers=")) {
      const value = arg === "--helpers" ? argv[++index] : arg.slice("--helpers=".length)
      if (!value || (arg === "--helpers" && value.startsWith("--"))) {
        throw new UsageError(`Missing value for --helpers\n\n${usage()}`)
      }
      options.helpers = value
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
  if (options.prebuilt && options.noBuild) {
    throw new UsageError(`Use either --prebuilt or --no-build, not both\n\n${usage()}`)
  }
  if (options.drill && options.selectors.length) {
    throw new UsageError(`--drill runs its fixed qualification cases and cannot take selectors\n\n${usage()}`)
  }
  if (options.drill && options.shell !== "bash") {
    throw new UsageError(`--drill uses the bash lane only\n\n${usage()}`)
  }
  if (options.expectedSha256 && !options.noBuild && !options.prebuilt) {
    throw new UsageError(`--expected-sha256 requires --no-build or --prebuilt\n\n${usage()}`)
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
  helperDir: string
  target: DockerTarget
  image: string
  name: string
  shell: ShellMode
  drill: boolean
  selectors: readonly string[]
  binarySha: string
  helperDigests?: HelperDigests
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
      { source: input.helperDir, target: "/artifacts/driver", readOnly: true },
    ],
    env: {
      HOME: "/tmp/kilo-home",
      USERPROFILE: "/tmp/kilo-home",
      XDG_CONFIG_HOME: "/tmp/kilo-home/.config",
      XDG_DATA_HOME: "/tmp/kilo-home/.local/share",
      XDG_STATE_HOME: "/tmp/kilo-home/.local/state",
      XDG_CACHE_HOME: "/tmp/kilo-home/.cache",
      KILO_BIN: "/opt/kilo/bin/kilo2",
      KILO_DRILL: input.drill ? "1" : "0",
      KILO_ARTIFACTS: "/artifacts",
      KILO_HOST_ARTIFACTS: input.artifactDir,
      KILO_MODE: input.shell,
      KILO_SELECTORS: input.drill ? "" : input.selectors.join(","),
      KILO_STDIO_MCP_FIXTURE: "/artifacts/driver/mcp-lifecycle-stdio.js",
      KILO_BINARY_SHA: input.binarySha,
      ...(input.helperDigests
        ? {
            KILO_DRIVER_SHA: input.helperDigests.container,
            KILO_MCP_SHA: input.helperDigests.mcp,
          }
        : {}),
      KILO_TARGET: input.target.target,
      KILO_PLATFORM: input.target.platform,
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

async function stageHelpers(helperDir: string): Promise<HelperDigests> {
  mkdirSync(helperDir, { recursive: true })
  console.log(`[policy-tui] bundling container driver into ${helperDir}`)
  const bundle = await Bun.build({
    entrypoints: [join(dir, "container.ts")],
    outdir: helperDir,
    naming: "container.js",
    target: "bun",
    format: "esm",
    sourcemap: "none",
  })
  if (!bundle.success) {
    throw new SetupError(`Failed to bundle TUI lab driver:\n${bundle.logs.map(String).join("\n")}`)
  }
  const mcp = await Bun.build({
    entrypoints: [join(repoRoot, "packages/kilo-e2e/src/managed-policy/fixture/mcp-lifecycle-stdio.ts")],
    outdir: helperDir,
    naming: "mcp-lifecycle-stdio.js",
    target: "bun",
    format: "esm",
    sourcemap: "none",
  })
  if (!mcp.success) {
    throw new SetupError(`Failed to bundle stdio MCP fixture:\n${mcp.logs.map(String).join("\n")}`)
  }
  return (await validateHelpers({ dir: helperDir })).digests
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  const options = parseArgs(argv)
  if (options.help) {
    console.log(usage())
    return MANAGED_POLICY_EXIT_CODES.passed
  }
  const chosen = options.drill ? ["drill"] : chosenSelectors(options)
  const selection = options.drill ? DRILL_ENTRIES : resolveSelection(options)
  if (options.list) {
    for (const entry of selection) console.log(entry.id)
    return MANAGED_POLICY_EXIT_CODES.passed
  }
  const target = platformTarget(options.platform)
  const shell = options.shell
  const artifactsRoot = options.artifacts ? resolve(process.cwd(), options.artifacts) : defaultArtifactsRoot
  const dockerContext = join(dir, "docker")
  const image = labImage(dockerContext)
  const targetDir = options.prebuilt
    ? resolve(process.cwd(), options.prebuilt)
    : join(packageRoot, "dist", `cli-${target.target}`, "bin")
  const binary = join(targetDir, "kilo2")
  const id = slug()
  const artifactDir = join(artifactsRoot, `policy-${id}`)
  const helperDir = options.helpers ? resolve(process.cwd(), options.helpers) : join(artifactsRoot, `.helpers-${id}`)
  const reportFile = join(artifactDir, "report.json")
  const containerName = `kilo-tui-policy-${id}`
  const uid = typeof process.getuid === "function" ? process.getuid() : undefined
  const gid = typeof process.getgid === "function" ? process.getgid() : undefined

  let ran = false
  try {
    const strict = options.prebuilt != null || options.expectedSha256 != null
    const validated = strict
      ? await validateDistribution({
          dir: targetDir,
          target: dockerBinaryTarget(target),
          expectedSha256: options.expectedSha256,
        })
      : undefined
    const preparedHelpers = options.helpers ? await validateHelpers({ dir: helperDir }) : undefined
    if (!strict && options.noBuild && !existsSync(binary)) {
      throw new SetupError(`Missing CLI binary for --no-build: ${binary}`)
    }
    const docker = await requireDocker()
    if (!options.noBuild && options.prebuilt == null) {
      console.log(`[policy-tui] staging cross-target build dependencies for ${target.target}`)
      const cliPackage = JSON.parse(readFileSync(join(repoRoot, "packages/cli/package.json"), "utf8")) as {
        dependencies: Record<string, string>
      }
      const indexingPackage = JSON.parse(
        readFileSync(join(repoRoot, "packages/kilo-indexing/package.json"), "utf8"),
      ) as { dependencies: Record<string, string> }
      const installUi = Bun.spawn(
        [
          "bun",
          "install",
          "--no-save",
          "--os=*",
          "--cpu=*",
          "--libc=*",
          `@opentui/core@${cliPackage.dependencies["@opentui/core"]}`,
          `@opencode/pty@${cliPackage.dependencies["@opencode/pty"]}`,
        ],
        { cwd: packageRoot, stdout: "inherit", stderr: "inherit" },
      )
      if ((await installUi.exited) !== 0) throw new SetupError("Failed to stage cross-target @opentui/core and @opencode/pty")
      const installWatcher = Bun.spawn(
        [
          "bun",
          "install",
          "--no-save",
          "--os=*",
          "--cpu=*",
          "--libc=*",
          `@parcel/watcher@${indexingPackage.dependencies["@parcel/watcher"]}`,
        ],
        { cwd: join(repoRoot, "packages/kilo-indexing"), stdout: "inherit", stderr: "inherit" },
      )
      if ((await installWatcher.exited) !== 0) throw new SetupError("Failed to stage cross-target @parcel/watcher")
      console.log(`[policy-tui] building ${target.target} CLI for the terminal lab`)
      const proc = Bun.spawn(
        ["bun", "run", "script/build.ts", `--target=opencode-${target.target}`, "--skip-install"],
        {
          cwd: packageRoot,
          env: { ...process.env, KILO_SKIP_BUNDLED_BWRAP: "1" },
          stdout: "inherit",
          stderr: "inherit",
        },
      )
      const code = await proc.exited
      if (code !== 0) throw new SetupError(`CLI build failed with exit code ${code}`)
    }
    if (!existsSync(binary)) throw new SetupError(`CLI binary not found after build: ${binary}`)
    const sha = validated?.sha256 ?? (await sha256(binary))
    const commit = currentCommit()
    const helperDigests = preparedHelpers ? preparedHelpers.digests : await stageHelpers(helperDir)
    if (preparedHelpers) console.log(`[policy-tui] using prepared helper inputs from ${helperDir}`)
    mkdirSync(artifactDir, { recursive: true })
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
      helperDir,
      target,
      image,
      name: containerName,
      shell,
      drill: options.drill,
      selectors: options.drill ? [] : chosen,
      binarySha: sha,
      helperDigests,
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
        driverScript: "/artifacts/driver/container.js",
      },
      cases: fallbackTuiCases(selection, detail, artifacts.screenshots),
      selector: chosen,
      commit,
      platform: target.target,
      digests: {
        cli: sha,
        driver: helperDigests.container,
        mcpFixture: helperDigests.mcp,
      },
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
    if (error instanceof DockerError || error instanceof SetupError || error instanceof PrebuiltError || !ran) {
      return MANAGED_POLICY_EXIT_CODES.usage
    }
    return MANAGED_POLICY_EXIT_CODES.failed
  } finally {
    if (!options.helpers) rmSync(helperDir, { recursive: true, force: true })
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
