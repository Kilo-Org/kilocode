#!/usr/bin/env bun
import { createHash } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, rmSync, statSync } from "node:fs"
import { release as osRelease } from "node:os"
import { basename, join, resolve } from "node:path"
import { resolveProfile, type ManagedPolicyProfile } from "@kilocode/kilo-e2e/managed-policy/profile"
import {
  createManagedPolicyReport,
  managedPolicyExitCode,
  validateManagedPolicyReport,
  type ManagedPolicyCase,
  type ManagedPolicyReport,
} from "@kilocode/kilo-e2e/managed-policy/report"
import {
  identityProblems,
  parseEvidence,
  parseSidecar,
  type Artifact,
  type Evidence,
  type Sidecar,
} from "./release-identity"
import { digestEntry, extract, inspect } from "./verify-vsix"

type Options = {
  profile: string
  vsix: string
  evidence: string
  sidecar: string
  coreArchive?: string
  version: string
  target: string
  sourceCommit?: string
  channel?: string
  tag?: string
  out: string
  verifyOnly: boolean
}

type Output = { exit: number; stdout: string; stderr: string }

const KNOWN = new Set([
  "profile",
  "vsix",
  "evidence",
  "sidecar",
  "core-archive",
  "version",
  "target",
  "source-commit",
  "channel",
  "tag",
  "out",
  "verify-only",
])

function options(args: string[]): Options {
  const flags = new Map<string, string | true>()
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (!arg?.startsWith("--")) throw new Error(`Unexpected argument: ${arg ?? ""}`)
    const key = arg.slice(2)
    if (!KNOWN.has(key)) throw new Error(`Unknown option --${key}`)
    if (key === "verify-only") {
      flags.set(key, true)
      continue
    }
    const value = args[++i]
    if (value === undefined || value.startsWith("--")) throw new Error(`Missing value for --${key}`)
    if (flags.has(key)) throw new Error(`Duplicate option --${key}`)
    flags.set(key, value)
  }
  const text = (name: string, fallback?: string) => {
    const value = flags.get(name)
    if (typeof value === "string") return value
    if (value === true) throw new Error(`Option --${name} takes a value`)
    if (fallback !== undefined) return fallback
    throw new Error(`Missing required option --${name}`)
  }
  const optional = (name: string) => {
    const value = flags.get(name)
    if (value === undefined) return undefined
    if (value === true) throw new Error(`Option --${name} takes a value`)
    return value
  }
  return {
    profile: text("profile", "customer-pilot"),
    vsix: resolve(text("vsix")),
    evidence: resolve(text("evidence")),
    sidecar: resolve(text("sidecar")),
    coreArchive: optional("core-archive") ? resolve(optional("core-archive")!) : undefined,
    version: text("version"),
    target: text("target", `${process.platform}-${process.arch}`),
    sourceCommit: optional("source-commit"),
    channel: optional("channel"),
    tag: optional("tag"),
    out: resolve(text("out", "out/vscode-pilot")),
    verifyOnly: flags.get("verify-only") === true,
  }
}

const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex")

async function json(file: string, label: string): Promise<unknown> {
  try {
    return JSON.parse(await Bun.file(file).text())
  } catch (err) {
    throw new Error(`${label} ${file}: ${err instanceof Error ? err.message : String(err)}`, { cause: err })
  }
}

async function run(cmd: string[], opts: { cwd?: string; env?: Record<string, string | undefined> } = {}): Promise<Output> {
  const child = Bun.spawn(cmd, {
    cwd: opts.cwd,
    env: opts.env ?? process.env,
    stdout: "pipe",
    stderr: "pipe",
  })
  const [exit, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  return { exit, stdout, stderr }
}

type Identity = {
  ok: boolean
  verifiedAt: string
  release: {
    tag: string | null
    version: string
    channel: string
    buildRun: string
    buildWorkflow: string
  }
  sourceRevision: string
  expectedSourceCommit: string | null
  execution: { platform: string; release: string; target: string; runner: string }
  artifact: {
    file: string
    size: number
    sha256: string
    extensionVersion: string
    embeddedCore: {
      entry: string
      sha256: string
      versionOutput: string | null
      archive: string | null
      archiveSha256: string | null
    }
  }
  sidecar: { file: string; sha256: string }
  evidence: { file: string; version: string }
  profile: { id: string; selectors: string[] }
  problems: string[]
}

function cell(value: string | undefined) {
  return (value ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ").slice(0, 400)
}

function summary(identity: Identity, report?: ManagedPolicyReport, note?: string) {
  const lines: string[] = []
  const result = !identity.ok ? "FAILED" : !report ? "VERIFIED" : managedPolicyExitCode(report) === 0 ? "PASSED" : "FAILED"
  lines.push("# VS Code pilot artifact verification")
  lines.push("")
  lines.push(`Status: ${result}${note ? ` (${note})` : ""}`)
  lines.push("")
  lines.push("## Artifact identity")
  lines.push("")
  lines.push("| Field | Value |")
  lines.push("|---|---|")
  lines.push(`| Release | \`${identity.release.tag ?? identity.release.version}\` (version \`${identity.release.version}\`) |`)
  lines.push(`| Release channel | \`${identity.release.channel}\` |`)
  lines.push(`| Source revision | \`${identity.sourceRevision}\` |`)
  if (identity.expectedSourceCommit) lines.push(`| Expected source commit | \`${identity.expectedSourceCommit}\` |`)
  lines.push(`| Build run | \`${identity.release.buildRun}\` (\`${identity.release.buildWorkflow}\`) |`)
  lines.push(`| Target | \`${identity.execution.target}\` on \`${identity.execution.platform}\` (${identity.execution.runner}) |`)
  lines.push(`| VSIX | \`${identity.artifact.file}\` (${identity.artifact.size} bytes) sha256 \`${identity.artifact.sha256}\` |`)
  lines.push(`| Extension version | \`${identity.artifact.extensionVersion}\` |`)
  lines.push(
    `| Embedded Core | \`${identity.artifact.embeddedCore.entry}\` sha256 \`${identity.artifact.embeddedCore.sha256}\` |`,
  )
  if (identity.artifact.embeddedCore.archive) {
    lines.push(
      `| CLI archive Core | \`${identity.artifact.embeddedCore.archive}\` sha256 \`${identity.artifact.embeddedCore.archiveSha256}\` |`,
    )
  }
  if (identity.artifact.embeddedCore.versionOutput) {
    lines.push(`| Core version output | \`${cell(identity.artifact.embeddedCore.versionOutput)}\` |`)
  }
  lines.push(`| Sidecar | \`${identity.sidecar.file}\` sha256 \`${identity.sidecar.sha256}\` |`)
  lines.push(`| Profile | \`${identity.profile.id}\`: ${identity.profile.selectors.map((item) => `\`${item}\``).join(", ")} |`)
  lines.push("")
  lines.push("## Identity checks")
  lines.push("")
  if (identity.problems.length === 0) lines.push("No identity problems.")
  else for (const problem of identity.problems) lines.push(`- ${cell(problem)}`)
  if (report) {
    lines.push("")
    lines.push("## Scenarios")
    lines.push("")
    lines.push(`Profiles selected ${report.selector.length} scenario(s); counts: ${Object.entries(report.counts).map(([key, value]) => `${key}=${value}`).join(", ")}.`)
    lines.push("")
    lines.push("| Scenario | Result | Detail |")
    lines.push("|---|---|---|")
    for (const row of report.cases) {
      lines.push(`| \`${row.id}\` | ${row.status} | ${cell(row.detail)} |`)
    }
  }
  lines.push("")
  return `${lines.join("\n")}\n`
}

async function write(file: string, value: unknown) {
  await Bun.write(file, `${JSON.stringify(value, null, 2)}\n`)
}

async function main() {
  const opts = options(process.argv.slice(2))
  const profile: ManagedPolicyProfile = resolveProfile(opts.profile)
  if (opts.sourceCommit !== undefined && !/^[0-9a-f]{40}$/.test(opts.sourceCommit)) {
    throw new Error("--source-commit must be a full lowercase 40-hex commit")
  }
  const out = opts.out
  mkdirSync(out, { recursive: true })

  const evidence: Evidence = parseEvidence(await json(opts.evidence, "evidence"))
  const sidecarBytes = await Bun.file(opts.sidecar).bytes()
  const sidecar: Sidecar = parseSidecar(await json(opts.sidecar, "sidecar"))
  const sidecarSha = sha256(sidecarBytes)
  const binary = opts.target.startsWith("win32-") ? "kilo.exe" : "kilo"
  const inspected = await inspect({ file: opts.vsix, entry: `extension/bin/${binary}` })
  const size = statSync(opts.vsix).size
  const archive: Artifact = { ...inspected, size }
  const coreArchive = opts.coreArchive ? await digestEntry({ file: opts.coreArchive, entry: binary }) : undefined
  const name = `kilo-vscode-${opts.target}.vsix`
  const matches = evidence.entries.filter((entry) => entry.artifact === name)
  if (matches.length !== 1) throw new Error(`evidence must list ${name} exactly once; found ${matches.length}`)
  const entry = matches[0]!
  const problems = identityProblems({
    target: opts.target,
    version: opts.version,
    sourceCommit: opts.sourceCommit,
    channel: opts.channel,
    sidecarFile: basename(opts.sidecar),
    archive,
    evidence,
    entry,
    sidecar,
    sidecarSha256: sidecarSha,
    coreArchiveSha256: coreArchive,
  })
  if (evidence.expected !== evidence.entries.length) {
    problems.push(`evidence manifest declares ${evidence.expected} artifacts but lists ${evidence.entries.length}`)
  }

  const e2e = join(out, "e2e")
  let corePath = ""
  let versionOutput: string | null = null
  if (!opts.verifyOnly) {
    rmSync(e2e, { recursive: true, force: true })
    mkdirSync(join(e2e, "core"), { recursive: true })
    corePath = join(e2e, "core", binary)
    await Bun.write(corePath, await extract({ file: opts.vsix, entry: `extension/bin/${binary}` }))
    if (process.platform !== "win32") chmodSync(corePath, 0o755)
    const version = await run([corePath, "--version"], { cwd: e2e })
    versionOutput = version.stdout.trim() || version.stderr.trim()
    if (version.exit !== 0) {
      problems.push(`embedded Core --version exited ${version.exit}: ${cell(versionOutput)}`)
    } else if (!versionOutput.split(/\s+/).includes(opts.version)) {
      problems.push(`embedded Core reports version ${JSON.stringify(versionOutput.split("\n")[0])}, expected ${opts.version}`)
    }
  }

  const execution = {
    platform: `${process.platform}-${process.arch}`,
    release: osRelease(),
    target: opts.target,
    runner: process.env.RUNNER_OS ?? process.platform,
  }
  const identity: Identity = {
    ok: problems.length === 0,
    verifiedAt: new Date().toISOString(),
    release: {
      tag: opts.tag ?? null,
      version: opts.version,
      channel: sidecar.releaseChannel,
      buildRun: sidecar.buildRun,
      buildWorkflow: sidecar.buildWorkflow,
    },
    sourceRevision: sidecar.buildCommit,
    expectedSourceCommit: opts.sourceCommit ?? null,
    execution,
    artifact: {
      file: basename(opts.vsix),
      size,
      sha256: archive.vsixSha256,
      extensionVersion: archive.version,
      embeddedCore: {
        entry: archive.entry,
        sha256: archive.coreSha256,
        versionOutput: versionOutput ? versionOutput.split("\n")[0] ?? versionOutput : null,
        archive: opts.coreArchive ? basename(opts.coreArchive) : null,
        archiveSha256: coreArchive ?? null,
      },
    },
    sidecar: { file: basename(opts.sidecar), sha256: sidecarSha },
    evidence: { file: basename(opts.evidence), version: evidence.version },
    profile: { id: profile.id, selectors: [...profile.selectors] },
    problems,
  }
  await write(join(out, "identity.json"), identity)

  const fail = async () => {
    await Bun.write(join(out, "summary.md"), summary(identity, undefined, "identity failure"))
    console.error(identity.problems.join("\n"))
    console.error(`Identity verification failed: ${join(out, "identity.json")}`)
    if (corePath) rmSync(join(e2e, "core"), { recursive: true, force: true })
    process.exit(1)
  }
  if (identity.problems.length > 0) {
    await fail()
    return
  }
  if (opts.verifyOnly) {
    await Bun.write(join(out, "summary.md"), summary(identity, undefined, "identity verified only"))
    console.log(JSON.stringify({ identity: join(out, "identity.json"), ok: true, verifyOnly: true }))
    return
  }

  const packageRoot = resolve(import.meta.dir, "..")
  const vsixCopy = join(e2e, "kilo-code-managed-policy.vsix")
  await Bun.write(vsixCopy, Bun.file(opts.vsix))
  const binDir = join(packageRoot, "bin")
  const binPath = join(binDir, binary)
  const backup = existsSync(binPath) ? await Bun.file(binPath).arrayBuffer() : undefined
  mkdirSync(binDir, { recursive: true })
  await Bun.write(binPath, Bun.file(corePath))
  if (process.platform !== "win32") chmodSync(binPath, 0o755)

  const env: Record<string, string | undefined> = {
    ...process.env,
    KILO_MANAGED_POLICY_E2E_OUTPUT: e2e,
    KILO_MANAGED_POLICY_E2E_SKIP_BUILD: "1",
    KILO_MANAGED_POLICY_E2E_ONLY: profile.selectors.join(","),
  }
  delete env.KILO_CLIENT
  delete env.KILO_PLATFORM
  delete env.KILO_TEST_CLI_PATH
  delete env.KILO_MANAGED_POLICY_E2E_ALLOW_BLOCKED

  let exit = 1
  try {
    const child = Bun.spawn(["bun", "tests/managed-policy-e2e/run.ts"], {
      cwd: packageRoot,
      env,
      stdout: "inherit",
      stderr: "inherit",
    })
    exit = await child.exited
  } finally {
    if (backup) await Bun.write(binPath, backup)
    else rmSync(binPath, { force: true })
    rmSync(join(e2e, "core"), { recursive: true, force: true })
    rmSync(join(e2e, "extensions"), { recursive: true, force: true })
    rmSync(join(e2e, "install-data"), { recursive: true, force: true })
    rmSync(vsixCopy, { force: true })
  }

  const raw = await Bun.file(join(e2e, "results.json"))
    .json()
    .catch(() => undefined)
  const rows =
    raw && typeof raw === "object" && Array.isArray((raw as { results?: unknown }).results)
      ? ((raw as { results: unknown[] }).results.filter(
          (item) => typeof item === "object" && item != null && typeof (item as { id?: unknown }).id === "string",
        ) as Array<Record<string, unknown>>)
      : []
  const vscode =
    raw && typeof raw === "object" && typeof (raw as { vscode?: unknown }).vscode === "string" && (raw as { vscode: string }).vscode
      ? (raw as { vscode: string }).vscode
      : "unknown"
  const shots: string[] = []
  const cases: ManagedPolicyCase[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    const id = String(row.id)
    if (seen.has(id)) continue
    seen.add(id)
    const result = row.result
    const status =
      result === "passed" || result === "failed" || result === "blocked" || result === "not_applicable"
        ? result
        : "blocked"
    const detail =
      (typeof row.error === "string" && row.error) || (typeof row.observed === "string" && row.observed) || ""
    const screenshots = Array.isArray(row.screenshots)
      ? row.screenshots.filter((item): item is string => typeof item === "string" && item.length > 0)
      : []
    const rest = Object.fromEntries(
      Object.entries(row).filter(([key]) => !["id", "result", "screenshots", "observed", "error"].includes(key)),
    )
    cases.push({ ...rest, id, status, detail, screenshots })
    shots.push(...screenshots)
  }
  for (const selector of profile.selectors) {
    if (seen.has(selector)) continue
    cases.push({ id: selector, status: "blocked", detail: "Selected scenario produced no result", screenshots: [] })
  }

  const base = createManagedPolicyReport({
    client: "vscode",
    commit: sidecar.buildCommit,
    platform: execution.platform,
    versions: { vscode, extension: archive.version },
    digests: { vsix: archive.vsixSha256, cli: archive.coreSha256 },
    selector: [...profile.selectors],
    cases,
    artifacts: {
      directory: e2e,
      report: join(out, "report.json"),
      screenshots: [...new Set(shots)],
      logs: [],
      vsix: opts.vsix,
      identity: join(out, "identity.json"),
      summary: join(out, "summary.md"),
    },
    cleanup: {
      status: "skipped",
      detail: "The packaged VS Code runner owns its temporary instances; no container or VM resources",
    },
  })
  const report = validateManagedPolicyReport({
    ...base,
    release: {
      tag: opts.tag ?? null,
      version: opts.version,
      channel: sidecar.releaseChannel,
      buildRun: sidecar.buildRun,
      buildWorkflow: sidecar.buildWorkflow,
    },
    sourceRevision: sidecar.buildCommit,
    execution,
    runner: { command: "bun tests/managed-policy-e2e/run.ts", exit },
  })
  const results = {
    revision: sidecar.buildCommit,
    platform: execution.platform,
    vscode,
    vsix: opts.vsix,
    vsixSha256: archive.vsixSha256,
    bundledCliSha256: archive.coreSha256,
    release: report.release,
    sourceRevision: sidecar.buildCommit,
    execution,
    results: rows,
  }
  await write(join(out, "results.json"), results)
  await write(join(e2e, "results.json"), results)
  await write(join(out, "report.json"), report)
  await Bun.write(join(out, "summary.md"), summary(identity, report))

  const code = managedPolicyExitCode(report)
  const final = code === 0 && exit !== 0 ? 1 : code
  console.log(JSON.stringify({ identity: join(out, "identity.json"), report: join(out, "report.json"), exit: final }))
  if (final !== 0) process.exit(final)
}

if (import.meta.main) {
  await main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
