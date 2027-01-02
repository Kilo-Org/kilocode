import z from "zod"
import { assertNoSecrets, SecretFieldError } from "../redact"

export const LIFECYCLE_EVIDENCE_VERSION = 1

export const FidelityClassification = z.enum(["production-equivalent", "boundary-fixture"])
export type FidelityClassification = z.infer<typeof FidelityClassification>

const DIGEST = /^[0-9a-f]{64}$/
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"])

export class LifecycleContractError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "LifecycleContractError"
  }
}

function loopback(value: string, label: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new LifecycleContractError(`Connection origin ${label} must be a valid http loopback origin`)
  }
  if (url.protocol !== "http:" || !LOOPBACK.has(url.hostname) || url.username || url.password) {
    throw new LifecycleContractError(`Connection origin ${label} must be an http loopback origin`)
  }
  if (url.pathname !== "/" || url.search || url.hash) {
    throw new LifecycleContractError(`Connection origin ${label} must not include a path, query, or fragment`)
  }
  return url.origin
}

function isLoopbackOrigin(value: string): boolean {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  return (
    url.protocol === "http:" &&
    LOOPBACK.has(url.hostname) &&
    !url.username &&
    !url.password &&
    url.pathname === "/" &&
    !url.search &&
    !url.hash
  )
}

export const REQUIRED_CONNECTION_ORIGINS = ["web", "aiGateway", "uts", "eventService", "sessionIngest"] as const

export const ConnectionInput = z
  .object({
    version: z.literal(1),
    instanceId: z.string().min(1).max(128),
    origins: z.record(z.string().min(1), z.string().min(1)),
    deviations: z.array(z.string().min(1)).min(1),
  })
  .passthrough()

export type ConnectionInput = z.infer<typeof ConnectionInput>

export type IsolatedConnection = {
  version: 1
  instanceId: string
  origins: Record<string, string>
  deviations: string[]
}

export function parseConnection(input: unknown): IsolatedConnection {
  const parsed = ConnectionInput.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const path = issue?.path.length ? issue.path.join(".") : "$"
    throw new LifecycleContractError(`Invalid isolated connection: ${path}: ${issue?.message ?? "schema mismatch"}`)
  }
  const origins: Record<string, string> = {}
  for (const [name, value] of Object.entries(parsed.data.origins)) {
    origins[name] = loopback(value, name)
  }
  for (const name of REQUIRED_CONNECTION_ORIGINS) {
    if (origins[name] == null) {
      throw new LifecycleContractError(`Isolated connection is missing required origin: ${name}`)
    }
  }
  return {
    version: 1,
    instanceId: parsed.data.instanceId,
    origins,
    deviations: [...parsed.data.deviations],
  }
}

export const PROHIBITED_ENV_KEYS = [
  "KILO_NO_DAEMON",
  "KILO_TEST_HOME",
  "KILO_E2E_LLM_URL",
  "KILO_AUTH_CONTENT",
  "KILO_CONFIG_CONTENT",
  "KILO_DISABLE_MODELS_FETCH",
  "KILO_TEST_DAEMON_STATE_DIR",
  "KILO_TEST_DAEMON_LOG_DIR",
  "KILO_TEST_DAEMON_EPHEMERAL_PORT",
  "KILO_TEST_MANAGED_CONFIG_DIR",
] as const

function prohibitedKey(key: string): boolean {
  const upper = key.toUpperCase()
  if ((PROHIBITED_ENV_KEYS as readonly string[]).includes(upper)) return true
  return upper.startsWith("KILO_TEST_") || upper.startsWith("KILO_FAKE_") || upper.startsWith("KILO_E2E_")
}

export function findProhibitedEnv(input: Record<string, string | undefined> | undefined): string[] {
  if (input == null) return []
  return Object.keys(input)
    .filter((key) => input[key] != null && input[key] !== "")
    .filter(prohibitedKey)
    .sort()
}

export function assertNoProhibitedEnv(input: Record<string, string | undefined> | undefined): void {
  const found = findProhibitedEnv(input)
  if (found.length > 0) {
    throw new LifecycleContractError(`Test-only or fixture environment is not allowed: ${found.join(", ")}`)
  }
}

export function developmentEndpoints(connection: IsolatedConnection): Record<string, string> {
  const origins = connection.origins
  return {
    KILO_CLI_UTS_ENVIRONMENT: "development",
    KILO_CLI_UTS_DEV_ISSUER: origins.uts,
    KILO_CLI_UTS_DEV_PROFILE: `${origins.web}/api/profile`,
    KILO_CLI_UTS_DEV_GATEWAY: `${origins.aiGateway}/api/v1`,
    KILO_API_URL: origins.web,
    KILO_EVENT_SERVICE_URL: origins.eventService,
    KILO_SESSION_INGEST_URL: origins.sessionIngest,
  }
}

export function declaredDeviations(connection: IsolatedConnection): { id: string; justification: string }[] {
  const rows: { id: string; justification: string }[] = [
    {
      id: "loopback-development-endpoints",
      justification:
        "The isolated environment exposes loopback HTTP endpoints through the documented development client overrides.",
    },
    {
      id: "deterministic-local-gateway-model",
      justification:
        "The deterministic model is served behind the normal gateway catalog through the isolated environment descriptor.",
    },
    {
      id: "local-mail-sink-email-code",
      justification:
        "The local UTS delivers sign-in mail to the isolated environment boundary mail sink; the operator command supplies the code while the product device flow and token exchange remain real.",
    },
    {
      id: "autoupdate-disabled",
      justification:
        "Automatic updates stay disabled so the validated distribution binary remains immutable during evidence capture.",
    },
    {
      id: "telemetry-disabled",
      justification:
        "The isolated environment has no telemetry receiver; telemetry is disabled for deterministic evidence.",
    },
  ]
  for (const deviation of connection.deviations) {
    rows.push({
      id: `isolated:${deviation}`,
      justification: "Declared by the isolated environment connection document.",
    })
  }
  return rows
}

export const REQUIRED_MARKS = [
  "daemon-attached",
  "signed-in",
  "onboarded",
  "model-configured",
  "turn-completed",
  "resized",
  "cancelled",
] as const

export function allowedDeviation(id: string): boolean {
  return (
    id === "loopback-development-endpoints" ||
    id === "deterministic-local-gateway-model" ||
    id === "local-mail-sink-email-code" ||
    id === "autoupdate-disabled" ||
    id === "telemetry-disabled" ||
    id.startsWith("isolated:")
  )
}

export const Deviation = z
  .object({ id: z.string().min(1).max(120), justification: z.string().min(8).max(600) })
  .strict()
export type Deviation = z.infer<typeof Deviation>

export const LifecycleEvidence = z
  .object({
    version: z.literal(LIFECYCLE_EVIDENCE_VERSION),
    flow: z.literal("tui.lifecycle"),
    fidelity: FidelityClassification,
    recordedAt: z.string().datetime(),
    target: z.string().min(1),
    artifact: z
      .object({
        distribution: z.boolean(),
        sha256Before: z.string().regex(DIGEST),
        sha256After: z.string().regex(DIGEST),
        unchanged: z.boolean(),
      })
      .strict(),
    connection: z
      .object({
        instanceId: z.string().min(1),
        originNames: z.array(z.string().min(1)),
        fixtureEnvAbsent: z.boolean(),
      })
      .strict(),
    environment: z
      .object({
        keys: z.array(z.string().min(1)),
        fixtureKeysPresent: z.array(z.string().min(1)),
      })
      .strict(),
    daemon: z
      .object({
        started: z.boolean(),
        reused: z.boolean(),
        healthy: z.boolean(),
        url: z.string().min(1),
        pid: z.number().int().nonnegative(),
        sessionsBefore: z.number().int().nonnegative(),
        sessionsAfter: z.number().int().nonnegative(),
        attached: z.boolean(),
        stopped: z.boolean(),
        runningAfterStop: z.boolean(),
        detail: z.string().max(400).optional(),
      })
      .strict(),
    auth: z
      .object({
        flow: z.literal("local-uts-device"),
        issuer: z.string().min(1),
        email: z.string().min(1),
        completed: z.boolean(),
        emailCodeSource: z.literal("command"),
      })
      .strict(),
    terminal: z
      .object({
        cols: z.number().int().positive(),
        rows: z.number().int().positive(),
        frames: z.number().int().nonnegative(),
        resizeEvents: z.number().int().nonnegative(),
        marks: z.array(z.string().min(1)),
        finalDigest: z.string().regex(DIGEST),
        replayable: z.boolean(),
        cancellation: z.string().min(1).max(200),
      })
      .strict(),
    deviations: z.array(Deviation),
    recording: z
      .object({
        events: z.number().int().positive(),
        digest: z.string().regex(DIGEST),
        file: z.string().min(1).optional(),
      })
      .strict(),
  })
  .strict()
export type LifecycleEvidence = z.infer<typeof LifecycleEvidence>

export function assertNoEvidenceSecrets(input: unknown): void {
  try {
    assertNoSecrets(input)
  } catch (error) {
    if (error instanceof SecretFieldError) {
      throw new LifecycleContractError(`Evidence contains secret material at ${error.path}`)
    }
    throw error
  }
}

export function classifyEvidence(input: unknown): LifecycleEvidence {
  const parsed = LifecycleEvidence.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const path = issue?.path.length ? issue.path.join(".") : "$"
    throw new LifecycleContractError(`Invalid lifecycle evidence: ${path}: ${issue?.message ?? "schema mismatch"}`)
  }
  const evidence = parsed.data
  assertNoEvidenceSecrets(evidence)
  const seen = new Set<string>()
  for (const row of evidence.deviations) {
    if (seen.has(row.id)) throw new LifecycleContractError(`Duplicate declared deviation: ${row.id}`)
    seen.add(row.id)
    if (!allowedDeviation(row.id)) throw new LifecycleContractError(`Undeclared deviation is not allowed: ${row.id}`)
  }
  if (evidence.fidelity === "production-equivalent") {
    assertProductionEquivalent(evidence)
  }
  return evidence
}

export function assertProductionEquivalent(input: LifecycleEvidence): void {
  const problems: string[] = []
  if (!input.artifact.distribution) problems.push("artifact was not validated as a complete distribution")
  if (!input.artifact.unchanged) problems.push("artifact digest changed during the run")
  if (input.artifact.sha256Before !== input.artifact.sha256After) problems.push("before/after artifact digests differ")
  for (const name of REQUIRED_CONNECTION_ORIGINS) {
    if (!input.connection.originNames.includes(name)) problems.push(`connection is missing required origin: ${name}`)
  }
  if (!input.connection.fixtureEnvAbsent) problems.push("fixture environment was present")
  if (!isLoopbackOrigin(input.daemon.url)) problems.push("daemon URL is not a loopback http origin")
  if (!isLoopbackOrigin(input.auth.issuer)) problems.push("auth issuer is not a loopback http origin")
  if (input.environment.fixtureKeysPresent.length > 0) problems.push("prohibited environment keys were present")
  if (input.environment.keys.some((key) => prohibitedKey(key))) {
    problems.push("prohibited environment key recorded")
  }
  if (!input.daemon.started || input.daemon.reused) problems.push("daemon was not freshly started")
  if (!input.daemon.healthy) problems.push("daemon was not healthy")
  if (!input.daemon.attached || input.daemon.sessionsAfter <= input.daemon.sessionsBefore) {
    problems.push("daemon did not own a TUI session")
  }
  if (!input.daemon.stopped || input.daemon.runningAfterStop) problems.push("daemon was not stopped cleanly")
  if (!input.auth.completed) problems.push("local UTS sign-in did not complete")
  for (const mark of REQUIRED_MARKS) {
    if (!input.terminal.marks.includes(mark)) problems.push(`missing lifecycle mark: ${mark}`)
  }
  if (input.terminal.resizeEvents < 1) problems.push("no resize was recorded")
  if (!input.terminal.replayable) problems.push("recording is not replayable")
  for (const row of input.deviations) {
    if (!allowedDeviation(row.id)) problems.push(`undeclared deviation: ${row.id}`)
  }
  if (problems.length > 0) {
    throw new LifecycleContractError(`Lifecycle is not production-equivalent: ${problems.join("; ")}`)
  }
}
