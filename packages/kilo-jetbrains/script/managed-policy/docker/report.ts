import { join } from "node:path"
import {
  createManagedPolicyReport,
  validateManagedPolicyReport,
  type ManagedPolicyCase,
  type ManagedPolicyCleanup,
  type ManagedPolicyReport,
} from "../../../../kilo-e2e/src/managed-policy/report"

export type MatrixStatus = "PASS" | "FAIL" | "UNAVAILABLE" | "NOT_APPLICABLE" | "NOT_RUN" | "BLOCKED"

export type MatrixCaseInput = {
  id: string
  title?: string
  status: MatrixStatus
  detail: string
  shots?: string[]
  [key: string]: unknown
}

export type MatrixReportInput = {
  evidence: Record<string, unknown>
  shell: string
  selector: readonly string[]
  cases: readonly MatrixCaseInput[]
  artifacts: {
    directory: string
    screenshots?: readonly string[]
    logs?: readonly string[]
  }
  commit?: string | null
  cleanup?: ManagedPolicyCleanup
}

const statuses: Record<MatrixStatus, ManagedPolicyCase["status"]> = {
  PASS: "passed",
  FAIL: "failed",
  UNAVAILABLE: "unavailable",
  NOT_APPLICABLE: "not_applicable",
  NOT_RUN: "not_run",
  BLOCKED: "blocked",
}

export function matrixStatus(status: MatrixStatus): ManagedPolicyCase["status"] {
  return statuses[status]
}

function text(evidence: Record<string, unknown>, key: string) {
  const value = evidence[key]
  if (typeof value !== "string" || !value.trim()) throw new Error(`Lab evidence is missing ${key}`)
  return value.trim()
}

function digest(evidence: Record<string, unknown>, key: string) {
  const value = text(evidence, key).toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(value)) throw new Error(`Lab evidence has invalid ${key} sha256`)
  return value
}

export function matrixProvenance(evidence: Record<string, unknown>) {
  return {
    versions: {
      idea: text(evidence, "ideaVersion"),
      ideaBuild: text(evidence, "ideaBuild"),
      plugin: text(evidence, "pluginVersion"),
      cli: text(evidence, "cliVersion"),
      core: text(evidence, "coreVersion"),
      steroid: text(evidence, "steroidVersion"),
      kernel: text(evidence, "kernel"),
      arch: text(evidence, "arch"),
    },
    digests: {
      idea: digest(evidence, "ideaSha"),
      pluginZip: digest(evidence, "pluginZipSha"),
      coreArchive: digest(evidence, "coreArchiveSha"),
      coreBinary: digest(evidence, "coreBinarySha"),
    },
  }
}

export function matrixCommit(value: string | null | undefined): string | null {
  if (value == null || value === "") return null
  const commit = value.trim().toLowerCase()
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("KILO_LAB_COMMIT must be a 40-character git commit SHA")
  return commit
}

function statusCounts(cases: readonly MatrixCaseInput[]) {
  const counts: Record<string, number> = {}
  for (const row of cases) counts[row.status] = (counts[row.status] ?? 0) + 1
  return counts
}

export function buildMatrixReport(input: MatrixReportInput): ManagedPolicyReport {
  const directory = input.artifacts.directory
  const cases = input.cases.map((row) => {
    const { shots = [], status, detail, ...rest } = row
    return {
      ...rest,
      id: row.id,
      status: matrixStatus(status),
      detail: detail ?? "",
      shots,
      screenshots: shots.map((name: string) => join(directory, "img", `${name}.png`)),
    }
  })
  const screenshots = [...new Set([...cases.flatMap((row) => row.screenshots), ...(input.artifacts.screenshots ?? [])])]
  const evidence = input.evidence
  const provenance = matrixProvenance(evidence)
  const legacy = {
    mode: "packaged-headful-docker",
    ...evidence,
    ide: `${provenance.versions.idea} (${provenance.versions.ideaBuild})`,
    shell: input.shell,
    legacyCounts: statusCounts(input.cases),
  }
  const report = createManagedPolicyReport({
    client: "jetbrains",
    commit: matrixCommit(input.commit),
    platform: typeof evidence.platform === "string" && evidence.platform ? evidence.platform : undefined,
    versions: provenance.versions,
    digests: provenance.digests,
    selector: [...input.selector],
    cases,
    artifacts: {
      directory,
      report: join(directory, "report.json"),
      screenshots,
      logs: [...(input.artifacts.logs ?? [])],
    },
    cleanup: input.cleanup ?? { status: "skipped" },
  })
  return validateManagedPolicyReport({ ...legacy, ...report })
}
