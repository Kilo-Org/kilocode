#!/usr/bin/env bun

/**
 * Host-side orchestrator for the in-container hosted-environment dialog UI E2E.
 *
 * Builds the pinned JetBrains plugin, installs it into the shared kilo-policy-lab
 * Docker state volume (compiling the modified HeadfulLab.kt test plugin), starts a
 * detached lab container, and runs e2e-hosted-environment-child.ts inside the
 * container. The child drives the real headful IntelliJ IDE, captures full-display
 * screenshots, and writes result evidence into the mounted /output directory.
 *
 * No production endpoints or credentials are used.
 */

import { existsSync, readdirSync, statSync } from "node:fs"
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"

const root = resolve(import.meta.dir, "..")
const worktree = resolve(root, "..", "..")
const image = process.env.KILO_LAB_IMAGE ?? "kilo-policy-lab:local"
const volume = process.env.KILO_LAB_STATE_VOLUME ?? "kilo-policy-lab-state"
const platform = process.env.KILO_LAB_PLATFORM ?? "linux/arm64"
const TERM_GRACE = 10_000
const BUILD_TIMEOUT_MS = Number(process.env.KILO_E2E_BUILD_TIMEOUT_MS) > 0 ? Number(process.env.KILO_E2E_BUILD_TIMEOUT_MS) : 10 * 60_000
const UI_TIMEOUT_MS = Number(process.env.KILO_E2E_UI_TIMEOUT_MS) > 0 ? Number(process.env.KILO_E2E_UI_TIMEOUT_MS) : 10 * 60_000

function children(pid: number): number[] {
  const result = Bun.spawnSync(["pgrep", "-P", String(pid)], { stdout: "pipe", stderr: "ignore" })
  if (result.exitCode !== 0) return []
  return new TextDecoder()
    .decode(result.stdout)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map(Number)
    .filter((value) => Number.isFinite(value) && value > 0)
}

function processTree(pid: number): number[] {
  return [pid, ...children(pid).flatMap(processTree)]
}

function signalTree(tree: number[], signal: "SIGTERM" | "SIGKILL") {
  for (const pid of [...tree].reverse()) {
    try {
      process.kill(pid, signal)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ESRCH") {
        console.warn(`[hosted-env-ui] could not signal ${pid} with ${signal}: ${err}`)
      }
    }
  }
}

function killTree(pid: number, signal: "SIGTERM" | "SIGKILL" = "SIGTERM") {
  const tree = processTree(pid)
  signalTree(tree, signal)
  return tree
}

function command(args: string[], opts: { cwd?: string; env?: Record<string, string>; timeout?: number } = {}) {
  const proc = Bun.spawnSync(args, {
    cwd: opts.cwd ?? worktree,
    env: opts.env ?? (process.env as Record<string, string>),
    stdout: "pipe",
    stderr: "pipe",
    timeout: opts.timeout ?? 120_000,
  })
  return { code: proc.exitCode, out: proc.stdout.toString().trim(), err: proc.stderr.toString().trim() }
}

function must(args: string[], opts: { cwd?: string; env?: Record<string, string>; timeout?: number } = {}) {
  const result = command(args, opts)
  if (result.code !== 0) throw new Error(`${args.join(" ")} failed (${result.code}): ${result.err || result.out}`)
  return result.out
}

async function runStreaming(label: string, args: string[], cwd: string, timeoutMs: number, env?: Record<string, string>) {
  console.log(`[hosted-env-ui] ${label}: ${args.join(" ")}`)
  const child = Bun.spawn(args, { cwd, env, stdout: "inherit", stderr: "inherit" })
  let finished = false
  let timedOut = false
  let interrupted: "SIGINT" | "SIGTERM" | undefined
  let tree: number[] = []
  let force: ReturnType<typeof setTimeout> | undefined
  const terminate = () => {
    if (!tree.length) tree = processTree(child.pid)
    signalTree(tree, "SIGTERM")
    force ??= setTimeout(() => signalTree(tree, "SIGKILL"), TERM_GRACE)
  }
  const timer = setTimeout(() => {
    if (finished) return
    timedOut = true
    console.error(`[hosted-env-ui] ${label} exceeded ${timeoutMs}ms; terminating child tree`)
    terminate()
  }, timeoutMs)
  const onSignal = (signal: "SIGINT" | "SIGTERM") => {
    if (interrupted) return
    interrupted = signal
    console.error(`[hosted-env-ui] ${label} interrupted by ${signal}; terminating child tree`)
    terminate()
  }
  process.on("SIGINT", onSignal)
  process.on("SIGTERM", onSignal)
  try {
    const code = await child.exited
    finished = true
    if (interrupted) return interrupted === "SIGINT" ? 130 : 143
    return timedOut ? 124 : code
  } finally {
    clearTimeout(timer)
    if (force) clearTimeout(force)
    process.off("SIGINT", onSignal)
    process.off("SIGTERM", onSignal)
  }
}

function latestPluginZip() {
  const dir = join(root, "build", "distributions")
  if (!existsSync(dir)) return undefined
  return readdirSync(dir)
    .filter((name) => /^kilo\.jetbrains-.*\.zip$/.test(name))
    .map((name) => join(dir, name))
    .sort((left, right) => statSync(right).mtimeMs - statSync(left).mtimeMs)[0]
}

const runId = `jetbrains-hosted-env-ui-${Date.now()}`
const runDir = join(root, "build", "e2e", "hosted-environment-ui", runId)
const outputDir = join(runDir, "container-output")
let container = ""

async function main() {
  if (command(["docker", "image", "inspect", image]).code !== 0) {
    throw new Error(`Docker image ${image} is missing; build it with bun script/managed-policy/docker/run.ts build`)
  }
  if (command(["docker", "volume", "inspect", volume]).code !== 0) {
    throw new Error(`Docker volume ${volume} is missing; initialize the managed-policy lab state first`)
  }
  await mkdir(outputDir, { recursive: true })
  await chmod(outputDir, 0o777)

  const build = await runStreaming("build plugin", ["./gradlew", "buildPlugin", "-Pkilo.cli.pinned=true", "--console=plain"], root, BUILD_TIMEOUT_MS)
  if (build !== 0) throw new Error(`buildPlugin failed with exit ${build}`)
  const zip = latestPluginZip()
  if (!zip) throw new Error("buildPlugin did not produce a plugin ZIP")

  const headful = join(root, "script", "managed-policy", "docker", "HeadfulLab.kt")
  const install = await runStreaming(
    "install in-container lab",
    [
      "docker",
      "run",
      "--rm",
      "--init",
      "--platform",
      platform,
      "-v",
      `${volume}:/state`,
      "-v",
      `${zip}:/input/kilo.zip:ro`,
      "-v",
      `${headful}:/lab/HeadfulLab.kt:ro`,
      image,
      "install",
      "--kilo-zip",
      "/input/kilo.zip",
    ],
    worktree,
    BUILD_TIMEOUT_MS,
  )
  if (install !== 0) throw new Error(`in-container lab install failed with exit ${install}`)

  container = `kilo-hosted-env-ui-${process.pid}-${Date.now()}`
  must([
    "docker",
    "run",
    "-d",
    "--init",
    "--name",
    container,
    "--platform",
    platform,
    "-v",
    `${volume}:/state`,
    "-v",
    `${worktree}:/work:ro`,
    "-v",
    `${outputDir}:/output`,
    "--entrypoint",
    "/bin/sh",
    image,
    "-c",
    "sleep infinity",
  ])
  console.log(`[hosted-env-ui] container=${container} output=${outputDir}`)

  const childCode = await runStreaming(
    "hosted environment dialog UI (in container)",
    [
      "docker",
      "exec",
      "-e",
      "KILO_E2E_OUTPUT=/output",
      "-e",
      `KILO_E2E_RUN_ID=${runId}`,
      container,
      "/usr/local/bin/bun",
      "/work/packages/kilo-jetbrains/script/e2e-hosted-environment-child.ts",
    ],
    worktree,
    UI_TIMEOUT_MS,
  )

  const resultPath = join(outputDir, "child-result.json")
  const child = existsSync(resultPath) ? JSON.parse(await readFile(resultPath, "utf8")) : null
  const report = {
    schemaVersion: 1,
    runId,
    scenario: "hosted.environment",
    platform: `${process.platform}-${process.arch}`,
    execution: "kilo-policy-lab Docker in-container headful IDE",
    container,
    image,
    pluginZip: zip,
    revision: command(["git", "rev-parse", "HEAD"], { cwd: worktree }).out,
    childExitCode: childCode,
    result: child,
    passed: Boolean(child?.passed) && childCode === 0,
    report: join(runDir, "e2e-report.json"),
  }
  await writeFile(join(runDir, "e2e-report.json"), JSON.stringify(report, null, 2))
  console.log(`[hosted-env-ui] passed=${report.passed}`)
  console.log(`[hosted-env-ui] report=${join(runDir, "e2e-report.json")}`)
  if (child?.screenshots) {
    console.log(`[hosted-env-ui] repositoriesScreenshot=${child.screenshots.repositories}`)
    console.log(`[hosted-env-ui] selectedScreenshot=${child.screenshots.selected}`)
  }
  if (!report.passed) {
    throw new Error(`hosted environment dialog UI E2E failed (child exit ${childCode}, failed=${(child?.failed ?? child?.error ?? "unknown")})`)
  }
}

let exitCode = 1
try {
  await main()
  exitCode = 0
} catch (err) {
  console.error(`[hosted-env-ui] ERROR: ${err instanceof Error ? err.message : String(err)}`)
  exitCode = 1
} finally {
  if (container) {
    const cleanup = command(["docker", "rm", "-f", container], { timeout: 60_000 })
    if (cleanup.code !== 0) console.warn(`[hosted-env-ui] container cleanup failed: ${cleanup.err || cleanup.out}`)
  }
}
process.exit(exitCode)
