import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs"
import { isAbsolute, join, relative, resolve, sep } from "node:path"
import {
  createManagedPolicyReport,
  readManagedPolicyReport,
  validateManagedPolicyReport,
  writeManagedPolicyReport,
  type ManagedPolicyCase,
  type ManagedPolicyCleanup,
  type ManagedPolicyReport,
} from "@kilocode/kilo-e2e/managed-policy/report"

export type TuiResultStatus = "passed" | "failed" | "blocked" | "not_applicable" | "unavailable" | "not_run"

export type ShellMode = "bash" | "dash" | "ksh" | "sh" | "zsh"

export type TuiCaseResult = {
  id: string
  title: string
  group: string
  result: TuiResultStatus
  attribution: string
  expected?: string
  screenshots: string[]
  observed?: string
  error?: string
  missingTools?: string[]
  mcpCalls?: number
  toolResults?: string[]
  policyFetches?: number[]
}

export type TuiRun = {
  mode: ShellMode
  selectors: string[]
  startedAt: string
  finishedAt: string
  binaryVersion: string
  binarySha256: string
  target: string
  platform: string
  bun: string
  image: string
  display: string
  terminal: string
  tmux: string
  driverScript: string
}

export type TuiReportInput = {
  run: TuiRun
  cases: TuiCaseResult[]
  selector?: string[]
  commit?: string | null
  platform?: string
  versions?: Record<string, string>
  digests?: Record<string, string>
  artifactsDir: string
  logs?: string[]
  screenshots?: string[]
  cleanup?: ManagedPolicyCleanup
}

export type TuiCatalogEntry = { id: string; title: string; group: string }

export class TuiEvidenceError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "TuiEvidenceError"
  }
}

const REQUIRED_RUN_FIELDS = [
  "binaryVersion",
  "binarySha256",
  "target",
  "platform",
  "bun",
  "image",
  "display",
  "terminal",
  "tmux",
  "driverScript",
  "startedAt",
  "finishedAt",
] as const

const SHELL_MODES = new Set(["bash", "dash", "ksh", "sh", "zsh"])
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/

function isIsoTimestamp(value: unknown): value is string {
  return typeof value === "string" && ISO_TIMESTAMP.test(value) && !Number.isNaN(Date.parse(value))
}

function isDigest(value: string) {
  return /^[0-9a-f]{64}$/.test(value)
}

export function validateTuiEvidence(report: ManagedPolicyReport, artifactsDir: string): void {
  const run = (report as ManagedPolicyReport & { run?: Partial<TuiRun> }).run
  if (!run) throw new TuiEvidenceError("Report is missing required run metadata")
  for (const field of REQUIRED_RUN_FIELDS) {
    const value = run[field]
    if (typeof value !== "string" || !value.trim() || value.trim() === "unknown") {
      throw new TuiEvidenceError(`Report is missing required run metadata: ${field}`)
    }
  }
  if (!run.binarySha256 || !isDigest(run.binarySha256)) {
    throw new TuiEvidenceError("Report binary SHA-256 is not a hex digest")
  }
  if (typeof run.mode !== "string" || !SHELL_MODES.has(run.mode)) {
    throw new TuiEvidenceError("Report run mode is missing or invalid")
  }
  if (!isIsoTimestamp(run.startedAt)) throw new TuiEvidenceError("Report startedAt is not an ISO timestamp")
  if (!isIsoTimestamp(run.finishedAt)) throw new TuiEvidenceError("Report finishedAt is not an ISO timestamp")
  if (Date.parse(run.finishedAt) < Date.parse(run.startedAt)) {
    throw new TuiEvidenceError("Report finishedAt is earlier than startedAt")
  }
  if (!Array.isArray(run.selectors) || run.selectors.some((value) => typeof value !== "string" || !value.trim())) {
    throw new TuiEvidenceError("Report selectors are missing or invalid")
  }
  let root: string
  try {
    root = realpathSync(artifactsDir)
  } catch {
    throw new TuiEvidenceError(`Missing artifacts directory: ${artifactsDir}`)
  }
  const referenced = [...new Set([...report.artifacts.screenshots, ...report.artifacts.logs])]
  for (const path of referenced) {
    if (!path || isAbsolute(path)) throw new TuiEvidenceError(`Invalid artifact path: ${path}`)
    const candidate = resolve(root, path)
    const within = relative(root, candidate)
    if (within === "" || within === ".." || within.startsWith(`..${sep}`) || isAbsolute(within)) {
      throw new TuiEvidenceError(`Artifact path escapes the artifacts directory: ${path}`)
    }
    let real: string
    try {
      real = realpathSync(candidate)
    } catch {
      throw new TuiEvidenceError(`Missing artifact referenced by report: ${path}`)
    }
    const realWithin = relative(root, real)
    if (realWithin === "" || realWithin === ".." || realWithin.startsWith(`..${sep}`) || isAbsolute(realWithin)) {
      throw new TuiEvidenceError(`Artifact resolves outside the artifacts directory: ${path}`)
    }
    const entry = lstatSync(candidate)
    if (entry.isSymbolicLink() || !entry.isFile()) {
      throw new TuiEvidenceError(`Artifact is not a regular file: ${path}`)
    }
    if (entry.size === 0) throw new TuiEvidenceError(`Empty artifact referenced by report: ${path}`)
  }
  for (const entry of report.cases) {
    if (entry.status !== "passed") continue
    if (!entry.screenshots?.length) throw new TuiEvidenceError(`Passed case ${entry.id} has no native screenshot`)
    if (!entry.detail?.trim() || entry.detail.trim() === "unknown") {
      throw new TuiEvidenceError(`Passed case ${entry.id} has no observed evidence`)
    }
    for (const path of entry.screenshots) {
      if (!referenced.includes(path)) {
        throw new TuiEvidenceError(`Passed case ${entry.id} references an unrecorded screenshot: ${path}`)
      }
    }
  }
}

export function tuiCases(cases: readonly TuiCaseResult[]): ManagedPolicyCase[] {
  return cases.map((row) => ({
    ...row,
    id: row.id,
    status: row.result,
    detail: row.error ?? row.observed ?? "",
    screenshots: row.screenshots,
  }))
}

export function createTuiReport(input: TuiReportInput): ManagedPolicyReport {
  const report = createManagedPolicyReport({
    client: "cli",
    commit: input.commit ?? null,
    platform: input.platform ?? input.run.target,
    versions: input.versions ?? {
      cli: input.run.binaryVersion || "unknown",
      bun: input.run.bun || "unknown",
    },
    digests: input.digests ?? { cli: input.run.binarySha256 },
    selector: input.selector ?? input.run.selectors,
    cases: tuiCases(input.cases),
    artifacts: {
      directory: input.artifactsDir,
      report: join(input.artifactsDir, "report.json"),
      screenshots: [...new Set([...(input.screenshots ?? []), ...input.cases.flatMap((row) => row.screenshots)])],
      logs: input.logs ?? [],
    },
    cleanup: input.cleanup ?? { status: "skipped", detail: "Container cleanup is recorded by the host runner" },
  })
  return validateManagedPolicyReport({ ...report, run: input.run })
}

function listArtifacts(dir: string, sub: string): string[] {
  const root = join(dir, sub)
  if (!existsSync(root)) return []
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort()
    .map((name) => `${sub}/${name}`)
}

export function scanTuiArtifacts(dir: string): { logs: string[]; screenshots: string[] } {
  return { logs: listArtifacts(dir, "logs"), screenshots: listArtifacts(dir, "screenshots") }
}

function caseScreenshots(id: string, screenshots: readonly string[]): string[] {
  return screenshots.filter((path) => {
    const name = path.split("/").at(-1) ?? path
    return name === id || name.startsWith(`${id}-`) || name.startsWith(`${id}.`)
  })
}

export function fallbackTuiCases(
  entries: readonly TuiCatalogEntry[],
  detail: string,
  screenshots: readonly string[] = [],
): TuiCaseResult[] {
  return entries.map((entry) => ({
    id: entry.id,
    title: entry.title,
    group: entry.group,
    result: "not_run",
    attribution: "n/a — run did not complete",
    screenshots: caseScreenshots(entry.id, screenshots),
    observed: detail,
  }))
}

function sameValues(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function validateExistingReport(existing: ManagedPolicyReport, input: TuiReportInput): void {
  validateTuiEvidence(existing, input.artifactsDir)
  const actual = existing.cases.map((entry) => entry.id)
  const expected = input.cases.map((entry) => entry.id)
  if (new Set(actual).size !== actual.length) throw new TuiEvidenceError("Report contains duplicate case IDs")
  if (!sameValues([...actual].sort(), [...expected].sort())) {
    throw new TuiEvidenceError("Report cases do not match the selected cases")
  }
  const run = (existing as ManagedPolicyReport & { run?: Partial<TuiRun> }).run
  if (!run) throw new TuiEvidenceError("Report is missing required run metadata")
  if (run.binarySha256 !== input.run.binarySha256) throw new TuiEvidenceError("Report binary SHA-256 differs from host")
  if (run.mode !== input.run.mode) throw new TuiEvidenceError("Report shell mode differs from host")
  if (run.target !== input.run.target) throw new TuiEvidenceError("Report target differs from host")
  if (run.platform !== input.run.platform) throw new TuiEvidenceError("Report platform differs from host")
  if (run.image !== input.run.image) throw new TuiEvidenceError("Report image differs from host")
  if (!sameValues(run.selectors ?? [], input.run.selectors)) {
    throw new TuiEvidenceError("Report selectors differ from host")
  }
  if (!sameValues(existing.selector, input.selector ?? input.run.selectors)) {
    throw new TuiEvidenceError("Report selector differs from host")
  }
}

async function existingTuiReport(file: string, input: TuiReportInput): Promise<ManagedPolicyReport | undefined> {
  try {
    const existing = await readManagedPolicyReport(file)
    validateExistingReport(existing, input)
    return existing
  } catch {
    return undefined
  }
}

export async function finalizeTuiReport(
  file: string,
  input: TuiReportInput,
  cleanup: ManagedPolicyCleanup,
): Promise<{ report: ManagedPolicyReport; source: "container" | "fallback" }> {
  const existing = await existingTuiReport(file, input)
  if (existing) {
    const digests = input.digests
      ? { ...existing.provenance.digests, ...input.digests }
      : existing.provenance.digests
    const report = validateManagedPolicyReport({
      ...existing,
      artifacts: {
        ...existing.artifacts,
        directory: input.artifactsDir,
        report: join(input.artifactsDir, "report.json"),
      },
      provenance: {
        ...existing.provenance,
        digests,
      },
      cleanup,
    })
    await writeManagedPolicyReport(file, report)
    return { report, source: "container" }
  }
  const report = createTuiReport({ ...input, cleanup })
  await writeManagedPolicyReport(file, report)
  return { report, source: "fallback" }
}
