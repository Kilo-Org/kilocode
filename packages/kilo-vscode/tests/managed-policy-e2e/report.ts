import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { DockerError } from "@kilocode/kilo-e2e/docker"
import {
  MANAGED_POLICY_EXIT_CODES,
  createManagedPolicyReport,
  managedPolicyExitCode,
  toVscodeResults,
  validateManagedPolicyReport,
  writeManagedPolicyReport,
  type ManagedPolicyCase,
  type ManagedPolicyCleanup,
  type ManagedPolicyReport,
  type VscodeResults,
} from "@kilocode/kilo-e2e/managed-policy/report"
import { RunnerError, SetupError } from "./errors"

export type CaseResult = {
  id: string
  title: string
  group: string
  result: "passed" | "failed" | "blocked" | "not_applicable" | "not_run"
  attribution: string
  expected: string
  screenshots: string[]
  observed?: string
  mcpCalls?: number
  missingTools?: string[]
  toolResults?: string[]
  policyFetches?: number[]
  renderGap?: boolean
  error?: string
}

export type ReportInput = {
  commit: string
  platform: string
  versions: Record<string, string>
  digests: Record<string, string>
  selector: string[]
  results: CaseResult[]
  directory: string
  report: string
  logs?: string[]
  screenshots?: string[]
  vsix: string
  cleanup?: ManagedPolicyCleanup
  session?: string
}

export function toManagedPolicyCase(row: CaseResult): ManagedPolicyCase {
  const { id, result, screenshots, ...rest } = row
  return {
    ...rest,
    id,
    status: result,
    detail: row.error ?? row.observed ?? "",
    screenshots,
  }
}

export function buildReport(input: ReportInput): ManagedPolicyReport {
  const cases = input.results.map(toManagedPolicyCase)
  const screenshots = [...new Set([...(input.screenshots ?? []), ...cases.flatMap((row) => row.screenshots)])]
  const report = createManagedPolicyReport({
    client: "vscode",
    commit: input.commit,
    platform: input.platform,
    versions: input.versions,
    digests: input.digests,
    selector: input.selector,
    cases,
    artifacts: {
      directory: input.directory,
      report: input.report,
      screenshots,
      logs: [...new Set(input.logs ?? [])],
      vsix: input.vsix,
    },
    cleanup: input.cleanup ?? { status: "skipped", detail: "Cleanup outcome unavailable" },
  })
  if (!input.session) return report
  return validateManagedPolicyReport({ ...report, session: input.session })
}

export function legacyResults(report: ManagedPolicyReport): VscodeResults {
  return toVscodeResults(report)
}

export function withCleanup(report: ManagedPolicyReport, cleanup: ManagedPolicyCleanup): ManagedPolicyReport {
  return validateManagedPolicyReport({ ...report, cleanup })
}

export async function writeReports(input: {
  directory: string
  report: ManagedPolicyReport
  legacy?: VscodeResults
}): Promise<{ report: string; results: string }> {
  mkdirSync(input.directory, { recursive: true })
  const reportPath = join(input.directory, "report.json")
  const resultsPath = join(input.directory, "results.json")
  await writeManagedPolicyReport(reportPath, input.report)
  writeFileSync(resultsPath, JSON.stringify(input.legacy ?? legacyResults(input.report), null, 2) + "\n")
  return { report: reportPath, results: resultsPath }
}

export function exitCode(
  report: ManagedPolicyReport,
  options: { allowBlocked?: boolean; interrupted?: boolean; cleanup?: ManagedPolicyCleanup } = {},
): number {
  const effective = options.cleanup ? withCleanup(report, mergeCleanup(report.cleanup, options.cleanup)) : report
  return managedPolicyExitCode(effective, { allowBlocked: options.allowBlocked, interrupted: options.interrupted })
}

export function containerExitCode(input: {
  report?: ManagedPolicyReport
  containerCode: number
  interrupted: boolean
  allowBlocked?: boolean
}): number {
  if (input.interrupted) return MANAGED_POLICY_EXIT_CODES.interrupted
  if (!input.report) {
    return input.containerCode === 0 ? MANAGED_POLICY_EXIT_CODES.failed : normalizeContainerFailure(input.containerCode)
  }
  const reportCode = exitCode(input.report, { allowBlocked: input.allowBlocked })
  if (input.containerCode === 0) return reportCode
  const failure = normalizeContainerFailure(input.containerCode)
  if (failure !== MANAGED_POLICY_EXIT_CODES.failed) return failure
  return reportCode === MANAGED_POLICY_EXIT_CODES.passed ? failure : reportCode
}

function normalizeContainerFailure(code: number): number {
  if (code === MANAGED_POLICY_EXIT_CODES.usage) return code
  if (code === MANAGED_POLICY_EXIT_CODES.consent) return code
  if (code === MANAGED_POLICY_EXIT_CODES.interrupted) return code
  return MANAGED_POLICY_EXIT_CODES.failed
}

export function assertReportMatchesRun(
  report: ManagedPolicyReport,
  expected: {
    commit: string
    selector: string[]
    cliSha: string
    vsixSha: string
    driverSha?: string
    imageSha?: string
    session?: string
  },
): void {
  if (report.client !== "vscode") {
    throw new SetupError(`Container report client ${report.client} does not match vscode`)
  }
  if (report.commit !== expected.commit) {
    throw new SetupError(`Container report commit ${report.commit ?? "(none)"} does not match ${expected.commit}`)
  }
  if (report.provenance.digests.cli !== expected.cliSha) {
    throw new SetupError(
      `Container report CLI digest ${report.provenance.digests.cli} does not match ${expected.cliSha}`,
    )
  }
  if (report.provenance.digests.vsix !== expected.vsixSha) {
    throw new SetupError(
      `Container report VSIX digest ${report.provenance.digests.vsix} does not match ${expected.vsixSha}`,
    )
  }
  if (expected.driverSha && report.provenance.digests.driver !== expected.driverSha) {
    throw new SetupError(
      `Container report driver digest ${report.provenance.digests.driver} does not match ${expected.driverSha}`,
    )
  }
  if (expected.imageSha && report.provenance.digests.image !== expected.imageSha) {
    throw new SetupError(
      `Container report image digest ${report.provenance.digests.image} does not match ${expected.imageSha}`,
    )
  }
  const session = report["session"]
  if ((typeof session === "string" ? session : "") !== (expected.session ?? "")) {
    throw new SetupError(
      `Container report session ${typeof session === "string" ? session : "(none)"} does not match ${expected.session ?? "(none)"}`,
    )
  }
  const selected = report.selector
  if (
    selected.length !== expected.selector.length ||
    selected.some((value, index) => value !== expected.selector[index])
  ) {
    throw new SetupError(
      `Container report selector ${selected.join(", ") || "(all)"} does not match ${expected.selector.join(", ") || "(all)"}`,
    )
  }
}

export function errorExitCode(error: unknown): number {
  if (error instanceof DockerError) {
    return error.code === "unavailable" ? MANAGED_POLICY_EXIT_CODES.failed : MANAGED_POLICY_EXIT_CODES.usage
  }
  if (error instanceof RunnerError) return MANAGED_POLICY_EXIT_CODES.usage
  return MANAGED_POLICY_EXIT_CODES.usage
}

export function mergeCleanup(a: ManagedPolicyCleanup, b: ManagedPolicyCleanup): ManagedPolicyCleanup {
  if (a.status === "failed" || b.status === "failed") {
    const detail = [a.status === "failed" ? a.detail : undefined, b.status === "failed" ? b.detail : undefined]
      .filter(Boolean)
      .join("; ")
    return detail ? { status: "failed", detail } : { status: "failed" }
  }
  if (a.status === "skipped" || b.status === "skipped") {
    const details = [
      ...new Set(
        [a.status === "skipped" ? a.detail : undefined, b.status === "skipped" ? b.detail : undefined].filter(
          (detail): detail is string => Boolean(detail),
        ),
      ),
    ]
    return details.length ? { status: "skipped", detail: details.join("; ") } : { status: "skipped" }
  }
  return { status: "clean" }
}

export function summaryLines(report: ManagedPolicyReport, paths: { report: string; results: string }): string[] {
  const digests = Object.entries(report.provenance.digests)
    .map(([key, value]) => `${key}=${value}`)
    .join(" ")
  const versions = Object.entries(report.provenance.versions)
    .map(([key, value]) => `${key}=${value}`)
    .join(" ")
  return [
    `[policy-e2e] selector: ${report.selector.join(", ") || "(all)"}`,
    `[policy-e2e] artifacts: ${report.artifacts.directory}`,
    `[policy-e2e] report: ${paths.report}`,
    `[policy-e2e] results: ${paths.results}`,
    `[policy-e2e] versions: ${versions}`,
    `[policy-e2e] digests: ${digests}`,
    `[policy-e2e] cleanup: ${report.cleanup.status}`,
  ]
}

export function summaryObject(report: ManagedPolicyReport, paths: { report: string; results: string }) {
  const session = report["session"]
  return {
    client: report.client,
    selector: report.selector,
    artifacts: report.artifacts.directory,
    report: paths.report,
    results: paths.results,
    counts: report.counts,
    cleanup: report.cleanup,
    passed: report.counts.passed,
    failed: report.counts.failed,
    blocked: report.counts.blocked,
    notApplicable: report.counts.not_applicable,
    notRun: report.counts.not_run,
    total: report.counts.total,
    ...(typeof session === "string" ? { session } : {}),
  }
}
