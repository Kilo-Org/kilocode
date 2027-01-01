import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { setTimeout as sleep } from "node:timers/promises"
import { basename, join } from "node:path"
import {
  v2CaseSupport,
  validateManagedPolicyManifest,
  type ManifestChatCase,
  type ManifestReloadCase,
  type ManifestUiCase,
} from "@kilocode/kilo-e2e/managed-policy"
import { runChatScenarios } from "./chat"
import { SetupError } from "./errors"
import { enforceCaseEvidence, sha256File, validateScreenshots } from "./evidence"
import { runHistoryScenarios } from "./history"
import { notRun, setActiveSignal, type Runtime } from "./helpers"
import { runReloadScenarios } from "./reload"
import { buildReport, exitCode, summaryLines, writeReports, type CaseResult } from "./report"
import { runUiScenarios } from "./ui"
import { resolveSelection } from "./selection"
import { probeVscode, shellProbe, cliVersion, installVsix, installedExtension, verifyBundledRuntime } from "./vscode"

type Env = Record<string, string | undefined>

function requireEnv(env: Env, name: string): string {
  const value = env[name]?.trim()
  if (!value) throw new SetupError(`Missing required environment variable ${name}`)
  return value
}

function readArchiveSha(expected: string): string {
  const path = "/opt/vscode/archive.sha256"
  if (!existsSync(path)) return expected
  const actual = readFileSync(path, "utf8").trim()
  if (actual !== expected) {
    throw new SetupError(`VS Code archive digest ${actual} does not match expected ${expected}`)
  }
  return actual
}

async function probeEnvironment(env: Env) {
  const expectedVersion = requireEnv(env, "KILO_E2E_EXPECTED_VSCODE_VERSION")
  const expectedCommit = requireEnv(env, "KILO_E2E_EXPECTED_VSCODE_COMMIT")
  const expectedSha = requireEnv(env, "KILO_E2E_EXPECTED_VSCODE_SHA")
  const vscode = await probeVscode("/opt/vscode/bin/code")
  if (vscode.version !== expectedVersion) {
    throw new SetupError(`VS Code version ${vscode.version} does not match expected ${expectedVersion}`)
  }
  if (vscode.commit !== expectedCommit) {
    throw new SetupError(`VS Code commit ${vscode.commit} does not match expected ${expectedCommit}`)
  }
  const shell = await shellProbe()
  return {
    vscode,
    shell,
    archiveSha: readArchiveSha(expectedSha),
  }
}

async function setupExtension(env: Env, artifactsDir: string) {
  const vsix = requireEnv(env, "KILO_E2E_VSIX")
  if (!existsSync(vsix)) throw new SetupError(`VSIX artifact is missing: ${vsix}`)
  const expectedVsixSha = requireEnv(env, "KILO_E2E_EXPECTED_VSIX_SHA")
  const expectedCliSha = requireEnv(env, "KILO_E2E_EXPECTED_CLI_SHA")
  const actualVsixSha = sha256File(vsix)
  if (actualVsixSha !== expectedVsixSha) {
    throw new SetupError(`VSIX digest ${actualVsixSha} does not match expected ${expectedVsixSha}`)
  }
  const extensions = mkdtempSync(join(tmpdir(), "kilo-e2e-extensions-"))
  const userData = mkdtempSync(join(tmpdir(), "kilo-e2e-install-"))
  await installVsix({ cli: "/opt/vscode/bin/code", vsix, extensions, userData })
  const extensionDir = installedExtension(extensions)
  const runtime = await verifyBundledRuntime({
    vsix,
    vsixSha: expectedVsixSha,
    cliSha: expectedCliSha,
    extensionDir,
  })
  return { vsix, vsixSha: actualVsixSha, cliSha: runtime.digest, binary: runtime.binary, extensions }
}

async function readManifest(env: Env) {
  const driverDir = requireEnv(env, "KILO_E2E_DRIVER_DIR")
  const path = join(driverDir, "managed-policy.v1.json")
  if (!existsSync(path)) throw new SetupError(`Manifest artifact is missing: ${path}`)
  const raw = await Bun.file(path).json()
  return validateManagedPolicyManifest(raw)
}

function selectorsFromEnv(env: Env): string[] {
  const raw = env.KILO_E2E_SELECTORS?.trim()
  if (!raw) return []
  return raw
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean)
}

function notApplicableResult(id: string, title: string, group: string, reason: string | undefined): CaseResult {
  return {
    id,
    title,
    group,
    result: "not_applicable",
    attribution: "n/a (not applicable in v2)",
    expected: "",
    screenshots: [],
    observed: reason ?? "Not applicable to v2",
  }
}

async function startDisplay(): Promise<Bun.Subprocess> {
  const display = process.env.DISPLAY || ":99"
  const match = /^:(\d+)$/.exec(display)
  if (!match) throw new SetupError(`Unsupported DISPLAY value: ${display}`)
  const number = match[1]!
  const socket = `/tmp/.X11-unix/X${number}`
  const existing = existsSync(socket)
  const xvfb = Bun.spawn(["Xvfb", display, "-screen", "0", "1600x1000x24", "-nolisten", "tcp"], {
    stdout: "ignore",
    stderr: "ignore",
  })
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    if (existsSync(socket)) return xvfb
    await sleep(100)
  }
  try {
    xvfb.kill("SIGKILL")
  } catch {
    void 0
  }
  throw new SetupError(
    existing
      ? `Xvfb display ${display} socket existed but Xvfb did not stay ready`
      : `Xvfb did not create ${socket} for DISPLAY=${display}`,
  )
}

async function main(env: Env = process.env): Promise<number> {
  const artifactsDir = requireEnv(env, "KILO_E2E_ARTIFACTS")
  const hostArtifacts = env.KILO_E2E_HOST_ARTIFACTS?.trim() || artifactsDir
  const commit = requireEnv(env, "KILO_E2E_COMMIT")
  const allowBlocked = env.KILO_E2E_ALLOW_BLOCKED === "1"
  mkdirSync(artifactsDir, { recursive: true })

  const controller = new AbortController()
  setActiveSignal(controller.signal)
  const onSignal = () => controller.abort()
  process.on("SIGINT", onSignal)
  process.on("SIGTERM", onSignal)

  const manifest = await readManifest(env)
  const selection = resolveSelection(manifest, selectorsFromEnv(env))
  console.log(`[policy-e2e] ${selection.rows.length} selected scenario(s)`)

  const display = await startDisplay()
  try {
    return await runSelected(env, artifactsDir, hostArtifacts, commit, allowBlocked, manifest, selection, controller.signal)
  } finally {
    try {
      display.kill("SIGTERM")
    } catch {
      void 0
    }
  }
}

async function runSelected(
  env: Env,
  artifactsDir: string,
  hostArtifacts: string,
  commit: string,
  allowBlocked: boolean,
  manifest: ReturnType<typeof validateManagedPolicyManifest>,
  selection: ReturnType<typeof resolveSelection>,
  signal: AbortSignal,
): Promise<number> {
  const environment = await probeEnvironment(env)
  const extension = await setupExtension(env, artifactsDir)
  const cli = await cliVersion(extension.binary)
  const versions: Record<string, string> = {
    vscode: environment.vscode.version,
    vscodeCommit: environment.vscode.commit,
    vscodeArch: environment.vscode.arch,
    cli,
    bun: Bun.version,
    platform: env.KILO_E2E_PLATFORM || `${process.platform}/${process.arch}`,
    shell: environment.shell.shell,
    bash: environment.shell.bash,
  }
  const digests: Record<string, string> = {
    vsix: extension.vsixSha,
    cli: extension.cliSha,
    vscodeArchive: environment.archiveSha,
  }
  console.log(`[policy-e2e] versions: ${JSON.stringify(versions)}`)
  console.log(`[policy-e2e] digests: ${JSON.stringify(digests)}`)

  const runtime: Runtime = {
    artifactDir: artifactsDir,
    reportDir: ".",
    executable: "/opt/vscode/code",
    cli: extension.binary,
    extensions: extension.extensions,
    headless: true,
    signal,
    logs: [],
    screenshots: [],
    cleanupFailures: [],
    results: [],
  }

  const collected: CaseResult[] = []
  const notApplicable = selection.cases
    .filter((entry) => v2CaseSupport(entry.id).status === "not_applicable")
    .map((entry) => notApplicableResult(entry.id, entry.title, entry.group, v2CaseSupport(entry.id).reason))
  collected.push(...notApplicable)
  const applicable = selection.cases.filter((entry) => v2CaseSupport(entry.id).status !== "not_applicable")
  const uiCases = applicable.filter((entry): entry is ManifestUiCase => entry.kind === "ui")
  const chatCases = applicable.filter((entry): entry is ManifestChatCase => entry.kind === "chat")
  const reloadCases = applicable.filter((entry): entry is ManifestReloadCase => entry.kind === "reload")

  collected.push(...(await runUiScenarios(uiCases, runtime)))
  collected.push(...(await runChatScenarios(chatCases, runtime)))
  collected.push(...(await runReloadScenarios(reloadCases, runtime)))
  collected.push(...(await runHistoryScenarios(selection.history, runtime)))

  const byId = new Map(collected.map((row) => [row.id, row]))
  const ordered = selection.rows.map((row) => {
    const result = byId.get(row.id)
    if (!result) return notRun(row.id, row.title, row.group, "setup")
    return result
  })
  const enforced = enforceCaseEvidence(ordered, artifactsDir)
  const cleanupFailures = runtime.cleanupFailures ?? []
  const cleanup = cleanupFailures.length
    ? { status: "failed" as const, detail: cleanupFailures.join("; ") }
    : { status: "clean" as const }
  const report = buildReport({
    commit,
    platform: env.KILO_E2E_PLATFORM ?? "linux/unknown",
    versions,
    digests,
    selector: selection.tokens,
    results: enforced,
    directory: hostArtifacts,
    report: "report.json",
    logs: runtime.logs,
    screenshots: runtime.screenshots,
    vsix: basename(extension.vsix),
    cleanup,
  })
  validateScreenshots(report, artifactsDir)
  const paths = await writeReports({ directory: artifactsDir, report })
  for (const line of summaryLines(report, paths)) console.log(line)
  try {
    rmSync(extension.extensions, { recursive: true, force: true })
  } catch {
    void 0
  }
  return exitCode(report, { allowBlocked })
}

if (import.meta.main) {
  main()
    .then((code) => {
      process.exit(code)
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? (error.stack ?? error.message) : String(error))
      process.exit(2)
    })
}
