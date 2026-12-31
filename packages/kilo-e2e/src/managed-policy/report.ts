import { randomUUID } from "node:crypto"
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import z from "zod"

export const MANAGED_POLICY_REPORT_VERSION = 1

export const MANAGED_POLICY_EXIT_CODES = {
  passed: 0,
  failed: 1,
  usage: 2,
  consent: 3,
  interrupted: 130,
} as const

export type ManagedPolicyExitCode = (typeof MANAGED_POLICY_EXIT_CODES)[keyof typeof MANAGED_POLICY_EXIT_CODES]

export const ManagedPolicyClient = z.enum(["cli", "vscode", "jetbrains"])
export type ManagedPolicyClient = z.infer<typeof ManagedPolicyClient>

export const ManagedPolicyCaseStatus = z.enum([
  "passed",
  "failed",
  "blocked",
  "unavailable",
  "not_applicable",
  "not_run",
])
export type ManagedPolicyCaseStatus = z.infer<typeof ManagedPolicyCaseStatus>

export const ManagedPolicyCase = z.looseObject({
  id: z.string().min(1),
  status: ManagedPolicyCaseStatus,
  detail: z.string(),
  screenshots: z.array(z.string().min(1)),
})
export type ManagedPolicyCase = z.infer<typeof ManagedPolicyCase>

export const ManagedPolicyCounts = z.object({
  total: z.number().int().nonnegative(),
  passed: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  blocked: z.number().int().nonnegative(),
  unavailable: z.number().int().nonnegative(),
  not_applicable: z.number().int().nonnegative(),
  not_run: z.number().int().nonnegative(),
})
export type ManagedPolicyCounts = z.infer<typeof ManagedPolicyCounts>

export const ManagedPolicyProvenance = z.object({
  versions: z.record(z.string().min(1), z.string().min(1)),
  digests: z.record(z.string().min(1), z.string().regex(/^[0-9a-f]{64}$/)),
})
export type ManagedPolicyProvenance = z.infer<typeof ManagedPolicyProvenance>

export const ManagedPolicyArtifacts = z.looseObject({
  directory: z.string().min(1),
  report: z.string().min(1),
  screenshots: z.array(z.string().min(1)),
  logs: z.array(z.string().min(1)),
  vsix: z.string().min(1).optional(),
})
export type ManagedPolicyArtifacts = z.infer<typeof ManagedPolicyArtifacts>

export const ManagedPolicyCleanup = z.object({
  status: z.enum(["clean", "failed", "skipped"]),
  detail: z.string().optional(),
})
export type ManagedPolicyCleanup = z.infer<typeof ManagedPolicyCleanup>

export const ManagedPolicyReport = z.looseObject({
  schemaVersion: z.literal(MANAGED_POLICY_REPORT_VERSION),
  client: ManagedPolicyClient,
  commit: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .nullable(),
  platform: z.string().min(1).optional(),
  provenance: ManagedPolicyProvenance,
  selector: z.array(z.string().min(1)),
  counts: ManagedPolicyCounts,
  cases: z.array(ManagedPolicyCase),
  artifacts: ManagedPolicyArtifacts,
  cleanup: ManagedPolicyCleanup,
})
export type ManagedPolicyReport = z.infer<typeof ManagedPolicyReport>

export const VscodeCaseResult = z.looseObject({
  id: z.string().min(1),
  title: z.string().optional(),
  group: z.string().optional(),
  result: z.enum(["passed", "failed", "blocked", "not_applicable"]),
  attribution: z.string().optional(),
  expected: z.string().optional(),
  screenshots: z.array(z.string().min(1)),
  observed: z.string().optional(),
  error: z.string().optional(),
})
export type VscodeCaseResult = z.infer<typeof VscodeCaseResult>

export const VscodeResults = z.looseObject({
  revision: z.string().min(1),
  platform: z.string().min(1),
  vscode: z.string().min(1),
  vsix: z.string().min(1),
  vsixSha256: z.string().regex(/^[0-9a-f]{64}$/),
  bundledCliSha256: z.string().regex(/^[0-9a-f]{64}$/),
  results: z.array(VscodeCaseResult),
})
export type VscodeResults = z.infer<typeof VscodeResults>

export type ReportErrorCode = "invalid" | "counts" | "duplicate" | "secret"

export class ReportError extends Error {
  constructor(
    readonly code: ReportErrorCode,
    message: string,
  ) {
    super(message)
    this.name = "ReportError"
  }
}

export class SecretFieldError extends Error {
  constructor(readonly path: string) {
    super(`secret material is not allowed in evidence (${path})`)
    this.name = "SecretFieldError"
  }
}

const secretKeys = new Set([
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "sessiontoken",
  "authtoken",
  "bearertoken",
  "cleanuptoken",
  "apikey",
  "accesskey",
  "secretkey",
  "authorization",
  "cookie",
  "cookies",
  "setcookie",
  "password",
  "passwd",
  "secret",
  "clientsecret",
  "credential",
  "credentials",
  "privatekey",
  "devvars",
  "descriptor",
  "fixturedescriptor",
  "privatedescriptor",
])

const secretValues = [
  /\bbearer\s+[a-z0-9._~+/-]{16,}/i,
  /\b[Bb][Aa][Ss][Ii][Cc]\s+(?=[A-Za-z0-9+/=]{8,}\b)(?=[A-Za-z0-9+/=]*(?:[0-9+/=]|[A-Za-z0-9+/=][A-Z]))[A-Za-z0-9+/=]{8,}/,
  /gh[pousr]_[A-Za-z0-9]{8,}/,
  /(?:^|[^A-Za-z0-9])sk-[A-Za-z0-9_-]{8,}/,
  /AKIA[0-9A-Z]{16}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /(?:^|[^A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\./,
  /["']?[a-z0-9_-]*(?:token|api[_-]?key|secret|password|passwd|credential)[a-z0-9_-]*["']?\s*[=:]\s*["']?[^\s"',;}{]{8,}/i,
]

function normalizedKey(key: string) {
  return key.toLowerCase().replaceAll(/[^a-z0-9]/g, "")
}

function isSecretKey(key: string) {
  const normalized = normalizedKey(key)
  if (secretKeys.has(normalized)) return true
  return /(?:token|apikey|accesskey|secretkey|secret|passw(?:or)?d|credential|credentials|authorization|cookies?|privatekey|devvars|descriptor)$/.test(
    normalized,
  )
}

export function assertNoSecrets(value: unknown, path = "$"): void {
  if (typeof value === "string") {
    if (secretValues.some((pattern) => pattern.test(value))) throw new SecretFieldError(path)
    return
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoSecrets(item, `${path}[${index}]`))
    return
  }
  if (!value || typeof value !== "object") return
  for (const [key, child] of Object.entries(value)) {
    const childPath = `${path}.${key}`
    if (isSecretKey(key)) throw new SecretFieldError(childPath)
    assertNoSecrets(child, childPath)
  }
}

export async function writeJson(file: string, value: unknown, mode = 0o600) {
  await mkdir(dirname(file), { recursive: true })
  const data = `${JSON.stringify(value, null, 2)}\n`
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`
  await writeFile(tmp, data, { mode })
  if (process.platform !== "win32") await chmod(tmp, mode)
  await rename(tmp, file)
}

export async function readJson(file: string): Promise<unknown> {
  return JSON.parse(await readFile(file, "utf8"))
}

function errorMessage(error: z.ZodError) {
  const issue = error.issues[0]
  if (!issue) return "schema mismatch"
  const path = issue.path.length ? issue.path.join(".") : "$"
  return `${path}: ${issue.message}`
}

export function countManagedPolicyCases(cases: readonly Pick<ManagedPolicyCase, "status">[]): ManagedPolicyCounts {
  const counts: ManagedPolicyCounts = {
    total: cases.length,
    passed: 0,
    failed: 0,
    blocked: 0,
    unavailable: 0,
    not_applicable: 0,
    not_run: 0,
  }
  for (const row of cases) counts[row.status] += 1
  return counts
}

const countKeys = ["total", "passed", "failed", "blocked", "unavailable", "not_applicable", "not_run"] as const

function assertCounts(report: ManagedPolicyReport) {
  const expected = countManagedPolicyCases(report.cases)
  for (const key of countKeys) {
    if (report.counts[key] !== expected[key]) {
      throw new ReportError("counts", `Report counts.${key} is ${report.counts[key]} but cases contain ${expected[key]}`)
    }
  }
}

function assertUniqueCases(cases: readonly ManagedPolicyCase[]) {
  const seen = new Set<string>()
  for (const row of cases) {
    if (seen.has(row.id)) throw new ReportError("duplicate", `Duplicate managed policy case id: ${row.id}`)
    seen.add(row.id)
  }
}

export function validateManagedPolicyReport(input: unknown): ManagedPolicyReport {
  try {
    assertNoSecrets(input)
  } catch (error) {
    if (error instanceof SecretFieldError)
      throw new ReportError("secret", `Report contains secret material at ${error.path}`)
    throw error
  }
  const parsed = ManagedPolicyReport.safeParse(input)
  if (!parsed.success) throw new ReportError("invalid", `Invalid managed policy report: ${errorMessage(parsed.error)}`)
  assertUniqueCases(parsed.data.cases)
  assertCounts(parsed.data)
  return parsed.data
}

export type ManagedPolicyReportInput = {
  client: ManagedPolicyClient
  commit?: string | null
  platform?: string
  versions: Record<string, string>
  digests: Record<string, string>
  selector?: string[]
  cases: ManagedPolicyCase[]
  artifacts: {
    directory: string
    report?: string
    screenshots?: string[]
    logs?: string[]
  } & Record<string, unknown>
  cleanup?: ManagedPolicyCleanup
}

export function createManagedPolicyReport(input: ManagedPolicyReportInput): ManagedPolicyReport {
  const screenshots = input.artifacts.screenshots ?? [...new Set(input.cases.flatMap((row) => row.screenshots))]
  const report = {
    schemaVersion: MANAGED_POLICY_REPORT_VERSION,
    client: input.client,
    commit: input.commit ?? null,
    ...(input.platform ? { platform: input.platform } : {}),
    provenance: { versions: input.versions, digests: input.digests },
    selector: input.selector ?? [],
    counts: countManagedPolicyCases(input.cases),
    cases: input.cases,
    artifacts: {
      ...input.artifacts,
      logs: input.artifacts.logs ?? [],
      report: input.artifacts.report ?? join(input.artifacts.directory, "report.json"),
      screenshots,
    },
    cleanup: input.cleanup ?? { status: "skipped" },
  }
  return validateManagedPolicyReport(report)
}

export async function writeManagedPolicyReport(file: string, report: ManagedPolicyReport): Promise<void> {
  await writeJson(file, validateManagedPolicyReport(report))
}

export async function readManagedPolicyReport(file: string): Promise<ManagedPolicyReport> {
  return validateManagedPolicyReport(await readJson(file))
}

export type ManagedPolicyExitInput =
  | ManagedPolicyReport
  | { report: ManagedPolicyReport }
  | { cases: readonly Pick<ManagedPolicyCase, "status">[] }
  | { counts: ManagedPolicyCounts }

function isBareReport(input: ManagedPolicyExitInput): input is ManagedPolicyReport {
  return "schemaVersion" in input && "client" in input && "cleanup" in input
}

function reportInput(input: ManagedPolicyExitInput): ManagedPolicyReport | undefined {
  if (isBareReport(input)) return input
  if ("report" in input) return input.report
  return undefined
}

function exitCounts(input: ManagedPolicyExitInput): ManagedPolicyCounts {
  if (isBareReport(input)) return input.counts
  if ("report" in input) return input.report.counts
  if ("counts" in input) return input.counts
  return countManagedPolicyCases(input.cases)
}

export function managedPolicyExitCode(
  input: ManagedPolicyExitInput,
  options: {
    usage?: boolean
    interrupted?: boolean
    consentRequired?: boolean
    allowBlocked?: boolean
    cleanup?: ManagedPolicyCleanup
  } = {},
): ManagedPolicyExitCode {
  if (options.usage) return MANAGED_POLICY_EXIT_CODES.usage
  if (options.interrupted) return MANAGED_POLICY_EXIT_CODES.interrupted
  if (options.consentRequired) return MANAGED_POLICY_EXIT_CODES.consent
  const cleanup = reportInput(input)?.cleanup ?? options.cleanup
  if (cleanup?.status === "failed") return MANAGED_POLICY_EXIT_CODES.failed
  const counts = exitCounts(input)
  const blocked = options.allowBlocked ? 0 : counts.blocked
  if (counts.total === 0 || counts.failed + counts.unavailable + blocked + counts.not_run > 0) {
    return MANAGED_POLICY_EXIT_CODES.failed
  }
  return MANAGED_POLICY_EXIT_CODES.passed
}

export type NormalizeVscodeOptions = {
  selector?: string[]
  artifactsDir?: string
  reportPath?: string
  cleanup?: ManagedPolicyCleanup
}

export function normalizeVscodeResults(input: unknown, options: NormalizeVscodeOptions = {}): ManagedPolicyReport {
  const parsed = VscodeResults.safeParse(input)
  if (!parsed.success) throw new ReportError("invalid", `Invalid VS Code results.json: ${errorMessage(parsed.error)}`)
  const legacy = parsed.data
  const screenshots = [...new Set(legacy.results.flatMap((row) => row.screenshots))]
  const dir = options.artifactsDir ?? dirname(legacy.vsix)
  const cases: ManagedPolicyCase[] = legacy.results.map((row) => {
    const { id, result, screenshots: shots, ...rest } = row
    return {
      ...rest,
      id,
      status: result,
      detail: row.error ?? row.observed ?? "",
      screenshots: shots,
    }
  })
  return createManagedPolicyReport({
    client: "vscode",
    commit: legacy.revision,
    platform: legacy.platform,
    versions: { vscode: legacy.vscode },
    digests: { vsix: legacy.vsixSha256, cli: legacy.bundledCliSha256 },
    selector: options.selector ?? [],
    cases,
    artifacts: {
      directory: dir,
      report: options.reportPath ?? join(dir, "report.json"),
      screenshots,
      logs: [],
      vsix: legacy.vsix,
    },
    cleanup: options.cleanup ?? { status: "skipped", detail: "Legacy results.json has no cleanup record" },
  })
}

export function toVscodeResults(
  report: ManagedPolicyReport,
  options: { platform?: string; vsix?: string } = {},
): VscodeResults {
  const valid = validateManagedPolicyReport(report)
  if (valid.client !== "vscode") {
    throw new ReportError("invalid", `VS Code results compatibility requires client vscode, got ${valid.client}`)
  }
  if (!valid.commit) throw new ReportError("invalid", "VS Code results compatibility requires a commit")
  const vscode = valid.provenance.versions.vscode
  if (!vscode) throw new ReportError("invalid", "VS Code results compatibility requires provenance.versions.vscode")
  const vsixSha256 = valid.provenance.digests.vsix
  const bundledCliSha256 = valid.provenance.digests.cli
  if (!vsixSha256 || !bundledCliSha256) {
    throw new ReportError(
      "invalid",
      "VS Code results compatibility requires provenance digests vsix and cli",
    )
  }
  const platform = options.platform ?? valid.platform
  if (!platform) throw new ReportError("invalid", "VS Code results compatibility requires a platform")
  const vsix = options.vsix ?? valid.artifacts.vsix
  if (!vsix) throw new ReportError("invalid", "VS Code results compatibility requires the vsix path")
  const results: VscodeCaseResult[] = valid.cases.map((row) => {
    const { id, status, detail, screenshots, ...rest } = row
    const mapped = status === "unavailable" || status === "not_run" ? "blocked" : status
    const hasError = "error" in rest && typeof rest.error === "string"
    const needsError = (mapped === "failed" || mapped === "blocked") && detail.length > 0
    return {
      ...rest,
      id,
      result: mapped,
      screenshots,
      ...(hasError || !needsError ? {} : { error: detail }),
    }
  })
  const parsed = VscodeResults.safeParse({
    revision: valid.commit,
    platform,
    vscode,
    vsix,
    vsixSha256,
    bundledCliSha256,
    results,
  })
  if (!parsed.success) throw new ReportError("invalid", `Invalid VS Code results.json: ${errorMessage(parsed.error)}`)
  return parsed.data
}
