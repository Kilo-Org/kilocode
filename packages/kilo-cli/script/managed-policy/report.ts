import { existsSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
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
] as const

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
  const referenced = [...new Set([...report.artifacts.screenshots, ...report.artifacts.logs])]
  for (const path of referenced) {
    let size = 0
    try {
      size = statSync(join(artifactsDir, path)).size
    } catch {
      throw new TuiEvidenceError(`Missing artifact referenced by report: ${path}`)
    }
    if (size === 0) throw new TuiEvidenceError(`Empty artifact referenced by report: ${path}`)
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

async function existingTuiReport(file: string, artifactsDir: string): Promise<ManagedPolicyReport | undefined> {
  try {
    const existing = await readManagedPolicyReport(file)
    validateTuiEvidence(existing, artifactsDir)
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
  const existing = await existingTuiReport(file, input.artifactsDir)
  if (existing) {
    const digests = input.digests
      ? { ...existing.provenance.digests, ...input.digests }
      : existing.provenance.digests
    const report = validateManagedPolicyReport({
      ...existing,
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
