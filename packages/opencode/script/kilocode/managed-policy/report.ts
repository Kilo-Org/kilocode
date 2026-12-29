import { existsSync, readdirSync } from "node:fs"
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
  seedScript: string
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

async function existingTuiReport(file: string): Promise<ManagedPolicyReport | undefined> {
  try {
    return await readManagedPolicyReport(file)
  } catch {
    return undefined
  }
}

export async function finalizeTuiReport(
  file: string,
  input: TuiReportInput,
  cleanup: ManagedPolicyCleanup,
): Promise<{ report: ManagedPolicyReport; source: "container" | "fallback" }> {
  const existing = await existingTuiReport(file)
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
