import { createHash } from "node:crypto"
import z from "zod"
import { MANAGED_POLICY_CONTEXT_TOKENS, MANAGED_POLICY_TOKENS } from "./context"
import { buildGaCatalog } from "./ga"
import { GaCatalogSchema } from "./ga/schema"
import type { GaCatalog } from "./ga/types"
import { V1_SOURCE } from "./revision"
import { buildChatScenarios, reload, ZSH_SCENARIO_SELECTORS } from "./scenarios/index"
import { cloudHistoryScenarios } from "./scenarios/history"
import type { ChatScenario, CloudHistoryScenario, UiScenario } from "./scenarios/types"
import { buildUiScenarios } from "./scenarios/ui"
import { selectScenarios } from "./selector"
import {
  V2_TOOL_SUPPORT,
  v2AllCaseSupport,
  v2ToolSupportIssues,
} from "./v2-compat"

export const MANAGED_POLICY_MANIFEST_VERSION = 1

export type Pattern = { source: string; flags: string }

const sha40 = z.string().regex(/^[0-9a-f]{40}$/)
const sha256 = z.string().regex(/^[0-9a-f]{64}$/)

export const PatternSchema = z
  .strictObject({ source: z.string(), flags: z.string() })
  .refine((pattern) => {
    try {
      new RegExp(pattern.source, pattern.flags)
      return true
    } catch {
      return false
    }
  }, "Invalid regular expression pattern")

export const PolicyModeSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("document"),
    layers: z.array(z.record(z.string(), z.unknown())).optional(),
    configuration: z.record(z.string(), z.literal(true)).optional(),
    maxAgeSeconds: z.number().int().positive().optional(),
  }),
  z.strictObject({ kind: z.literal("disabled"), maxAgeSeconds: z.number().int().positive().optional() }),
  z.strictObject({ kind: z.literal("update-required") }),
  z.strictObject({ kind: z.literal("unavailable") }),
])

export const ModelStepSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("tool"),
    tool: z.string().min(1),
    args: z.union([z.literal("auto"), z.record(z.string(), z.unknown())]).optional(),
    callID: z.string().optional(),
  }),
  z.strictObject({
    kind: z.literal("text"),
    text: z.string(),
    usage: z.strictObject({ input: z.number(), output: z.number() }).optional(),
  }),
])

const ProfileOptionsSchema = z.strictObject({
  hasPersonalAccount: z.boolean().optional(),
  locked: z.boolean().optional(),
  accessBlocked: z.boolean().optional(),
})

const FixtureOptionsSchema = z.strictObject({
  byok: z.boolean().optional(),
  multiOrganization: z.boolean().optional(),
  localPermission: z.record(z.string(), z.union([z.string(), z.record(z.string(), z.string())])).optional(),
  customTools: z.boolean().optional(),
  stdioMcp: z.boolean().optional(),
  applyPatch: z.boolean().optional(),
  mcpCodeMode: z.boolean().optional(),
})

const V2ToolSupportSchema = z.strictObject({
  name: z.string(),
  aliases: z.array(z.string().min(1)).optional(),
  required: z.array(z.string().min(1)).optional(),
  argumentAliases: z.record(z.string(), z.string().min(1)).optional(),
  direct: z.boolean(),
  unavailable: z.string().min(1).optional(),
  note: z.string().min(1).optional(),
})

const V2CaseSupportSchema = z.strictObject({
  status: z.enum(["supported", "not_applicable", "requires_fixture_options"]),
  reason: z.string().min(1).optional(),
  fixtureOptions: FixtureOptionsSchema.optional(),
  note: z.string().min(1).optional(),
})

export const V2CompatSchema = z.strictObject({
  toolSupport: z.record(z.string(), V2ToolSupportSchema),
  caseSupport: z.record(z.string(), V2CaseSupportSchema),
})

const ChatExpectSchema = z.strictObject({
  kind: z.enum(["error", "prompt", "success"]),
  match: PatternSchema,
  attribution: z.string(),
  avoid: PatternSchema.optional(),
})

const ChatChecksSchema = z.strictObject({
  mcpCalls: z.number().int().nonnegative().optional(),
  sideEffectAbsent: z.boolean().optional(),
  absent: PatternSchema.optional(),
  present: PatternSchema.optional(),
  toolResultPresent: PatternSchema.optional(),
  fileExists: z.array(z.string().min(1)).optional(),
})

const ChatSessionSchema = z.enum(["default", "apply-patch", "local-permissions", "code-mode", "custom-tools"])
const ChatGroupSchema = z.enum(["BIN", "TOOL", "SHELL", "KEYS", "MCP", "CUSTOM", "CUSTOMER"])

export const ChatCaseSchema = z.strictObject({
  kind: z.literal("chat"),
  id: z.string().min(1),
  title: z.string().min(1),
  group: ChatGroupSchema,
  session: ChatSessionSchema.optional(),
  policy: PolicyModeSchema,
  steps: z.array(ModelStepSchema),
  expect: ChatExpectSchema,
  prompt: z.string().optional(),
  checks: ChatChecksSchema.optional(),
  notApplicableWhenMissing: z.boolean().optional(),
})

const UiExpectSchema = z.strictObject({
  text: PatternSchema.optional(),
  errorCard: PatternSchema.optional(),
  absent: PatternSchema.optional(),
  textAfter: PatternSchema.optional(),
  absentAfter: PatternSchema.optional(),
  tooltip: PatternSchema.optional(),
  cost: z.enum(["visible", "hidden"]).optional(),
  switchState: z.boolean().optional(),
})

export const UiCaseSchema = z.strictObject({
  kind: z.literal("ui"),
  id: z.string().min(1),
  title: z.string().min(1),
  group: z.literal("CFG"),
  action: z.enum(["providers", "autoApproveSettings", "about", "shield", "profile", "turn", "org-switch"]),
  policy: PolicyModeSchema,
  profile: ProfileOptionsSchema.optional(),
  fixture: FixtureOptionsSchema.optional(),
  loginOnly: z.boolean().optional(),
  orgSwitch: z.enum(["approve", "deny", "cancel"]).optional(),
  prompt: z.string().optional(),
  resolvePolicy: PolicyModeSchema.optional(),
  expect: UiExpectSchema,
  attribution: z.string(),
})

export const ReloadCaseSchema = z.strictObject({
  kind: z.literal("reload"),
  id: z.string().min(1),
  title: z.string().min(1),
  group: z.literal("RELOAD"),
})

export const ManagedPolicyCaseSchema = z.discriminatedUnion("kind", [ChatCaseSchema, UiCaseSchema, ReloadCaseSchema])

export const HistoryCaseSchema = z.strictObject({
  id: z.string().min(1),
  title: z.string().min(1),
  group: z.literal("HIST"),
  expected: z.string().min(1),
  attribution: z.string().min(1),
})

export const ManifestSourceSchema = z.strictObject({
  repository: z.literal("Kilo-Org/kilocode"),
  branch: z.literal("main"),
  baselineRevision: sha40,
  recordedRevision: sha40,
  files: z.strictObject({
    scenarios: sha40,
    fixture: sha40,
    report: sha40,
    selector: sha40,
  }),
  laterChanges: z.array(
    z.strictObject({
      revision: sha40,
      summary: z.string().min(1),
      handling: z.string().min(1),
    }),
  ),
})

export const ManifestGroupsSchema = z.strictObject({
  CFG: z.number().int().nonnegative(),
  BIN: z.number().int().nonnegative(),
  TOOL: z.number().int().nonnegative(),
  SHELL: z.number().int().nonnegative(),
  KEYS: z.number().int().nonnegative(),
  MCP: z.number().int().nonnegative(),
  CUSTOM: z.number().int().nonnegative(),
  CUSTOMER: z.number().int().nonnegative(),
  RELOAD: z.number().int().nonnegative(),
})

export const ManifestZshSchema = z.strictObject({
  selectors: z.array(z.string().min(1)),
  ids: z.array(z.string().min(1)),
})

export const ManagedPolicyManifestSchema = z.strictObject({
  schemaVersion: z.literal(MANAGED_POLICY_MANIFEST_VERSION),
  name: z.literal("managed-policy"),
  source: ManifestSourceSchema,
  context: z.strictObject({
    base: z.literal("$BASE"),
    catalogUrl: z.literal("$MCP_CATALOG_URL"),
    otherUrl: z.literal("$MCP_OTHER_URL"),
    workspace: z.literal("$WS"),
    root: z.literal("$ROOT"),
  }),
  groups: ManifestGroupsSchema,
  matrix: z.strictObject({
    bash: z.number().int().nonnegative(),
    zsh: z.number().int().nonnegative(),
  }),
  zsh: ManifestZshSchema,
  cases: z.array(ManagedPolicyCaseSchema),
  history: z.array(HistoryCaseSchema),
  v2: V2CompatSchema,
  ga: GaCatalogSchema.optional(),
  digest: sha256,
})

export type ManagedPolicySource = z.infer<typeof ManifestSourceSchema>
export type ManagedPolicyManifest = z.infer<typeof ManagedPolicyManifestSchema>
export type ManifestCase = z.infer<typeof ManagedPolicyCaseSchema>
export type ManifestChatCase = z.infer<typeof ChatCaseSchema>
export type ManifestUiCase = z.infer<typeof UiCaseSchema>
export type ManifestReloadCase = z.infer<typeof ReloadCaseSchema>
export type ManifestHistoryCase = z.infer<typeof HistoryCaseSchema>
export type ManifestGroups = z.infer<typeof ManifestGroupsSchema>
export type ManifestV2Compat = z.infer<typeof V2CompatSchema>
export type ManifestDiff = { missing: string[]; unexpected: string[]; changed: string[] }

export type ManifestErrorCode = "invalid" | "duplicate" | "missing" | "unexpected" | "changed" | "stale" | "revision"
export type ManifestIssueCode = ManifestErrorCode | "schema"

export class ManifestError extends Error {
  constructor(
    readonly code: ManifestErrorCode,
    message: string,
  ) {
    super(message)
    this.name = "ManifestError"
  }
}

export type ManifestIssue = { code: ManifestIssueCode; message: string }

export function manifestPattern(pattern: RegExp): Pattern {
  return { source: pattern.source, flags: pattern.flags }
}

export function manifestRegExp(pattern: Pattern): RegExp {
  return new RegExp(pattern.source, pattern.flags)
}

function jsonClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value))
}

function serializeChecks(checks: NonNullable<ChatScenario["checks"]>): ManifestChatCase["checks"] {
  const result: NonNullable<ManifestChatCase["checks"]> = {}
  if (checks.mcpCalls !== undefined) result.mcpCalls = checks.mcpCalls
  if (checks.sideEffectAbsent !== undefined) result.sideEffectAbsent = checks.sideEffectAbsent
  if (checks.absent) result.absent = manifestPattern(checks.absent)
  if (checks.present) result.present = manifestPattern(checks.present)
  if (checks.toolResultPresent) result.toolResultPresent = manifestPattern(checks.toolResultPresent)
  if (checks.fileExists) result.fileExists = [...checks.fileExists]
  return result
}

export function serializeChatScenario(scenario: ChatScenario): ManifestChatCase {
  const result: ManifestChatCase = {
    kind: "chat",
    id: scenario.id,
    title: scenario.title,
    group: scenario.group,
    policy: jsonClone(scenario.policy),
    steps: jsonClone(scenario.steps),
    expect: {
      kind: scenario.expect.kind,
      match: manifestPattern(scenario.expect.match),
      attribution: scenario.expect.attribution,
      ...(scenario.expect.avoid ? { avoid: manifestPattern(scenario.expect.avoid) } : {}),
    },
  }
  if (scenario.session) result.session = scenario.session
  if (scenario.prompt !== undefined) result.prompt = scenario.prompt
  if (scenario.checks) result.checks = serializeChecks(scenario.checks)
  if (scenario.notApplicableWhenMissing) result.notApplicableWhenMissing = true
  return result
}

function serializeUiExpect(expect: UiScenario["expect"]): ManifestUiCase["expect"] {
  const result: ManifestUiCase["expect"] = {}
  if (expect.text) result.text = manifestPattern(expect.text)
  if (expect.errorCard) result.errorCard = manifestPattern(expect.errorCard)
  if (expect.absent) result.absent = manifestPattern(expect.absent)
  if (expect.textAfter) result.textAfter = manifestPattern(expect.textAfter)
  if (expect.absentAfter) result.absentAfter = manifestPattern(expect.absentAfter)
  if (expect.tooltip) result.tooltip = manifestPattern(expect.tooltip)
  if (expect.cost) result.cost = expect.cost
  if (expect.switchState !== undefined) result.switchState = expect.switchState
  return result
}

export function serializeUiScenario(scenario: UiScenario): ManifestUiCase {
  const result: ManifestUiCase = {
    kind: "ui",
    id: scenario.id,
    title: scenario.title,
    group: "CFG",
    action: scenario.action,
    policy: jsonClone(scenario.policy),
    expect: serializeUiExpect(scenario.expect),
    attribution: scenario.attribution,
  }
  if (scenario.profile) result.profile = jsonClone(scenario.profile)
  if (scenario.fixture) result.fixture = jsonClone(scenario.fixture)
  if (scenario.loginOnly) result.loginOnly = true
  if (scenario.orgSwitch) result.orgSwitch = scenario.orgSwitch
  if (scenario.prompt !== undefined) result.prompt = scenario.prompt
  if (scenario.resolvePolicy) result.resolvePolicy = jsonClone(scenario.resolvePolicy)
  return result
}

export function serializeReloadScenario(entry: { id: string; title: string }): ManifestReloadCase {
  return { kind: "reload", id: entry.id, title: entry.title, group: "RELOAD" }
}

export function serializeHistoryScenario(entry: CloudHistoryScenario): ManifestHistoryCase {
  return {
    id: entry.id,
    title: entry.title,
    group: entry.group,
    expected: entry.expected,
    attribution: entry.attribution,
  }
}

const groupKeys = ["CFG", "BIN", "TOOL", "SHELL", "KEYS", "MCP", "CUSTOM", "CUSTOMER", "RELOAD"] as const

export function countManifestGroups(cases: readonly { group: string }[]): ManifestGroups {
  const groups: Record<string, number> = Object.fromEntries(groupKeys.map((key) => [key, 0]))
  for (const row of cases) {
    if (!(row.group in groups)) throw new ManifestError("invalid", `Unknown manifest group: ${row.group}`)
    groups[row.group] += 1
  }
  return groups as ManifestGroups
}

function assertUniqueManifestIds(cases: readonly { id: string }[], history: readonly { id: string }[]) {
  const seen = new Set<string>()
  for (const row of [...cases, ...history]) {
    if (seen.has(row.id)) throw new ManifestError("duplicate", `Duplicate managed policy case id: ${row.id}`)
    seen.add(row.id)
  }
}

function assertUniqueGaIds(manifest: Pick<ManagedPolicyManifest, "cases" | "history" | "ga">) {
  const seen = new Set([...manifest.cases, ...manifest.history].map((row) => row.id))
  if (!manifest.ga) return
  for (const row of [...manifest.ga.enrollment, ...manifest.ga.compatibility]) {
    if (seen.has(row.id)) throw new ManifestError("duplicate", `Duplicate managed policy case id: ${row.id}`)
    seen.add(row.id)
  }
}

function assertUniqueGaSections(ga: GaCatalog) {
  const seen = new Set<string>()
  for (const row of [...ga.enrollment, ...ga.compatibility]) {
    if (seen.has(row.id)) throw new ManifestError("duplicate", `Duplicate GA managed policy case id: ${row.id}`)
    seen.add(row.id)
  }
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`
  if (value && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(",")}}`
  }
  return JSON.stringify(value) ?? "null"
}

type ManifestLegacyContent = Pick<ManagedPolicyManifest, "groups" | "matrix" | "zsh" | "cases" | "history" | "v2">
type ManifestContent = ManifestLegacyContent & Pick<ManagedPolicyManifest, "ga">

function legacyManifestContent(manifest: ManifestLegacyContent) {
  return {
    groups: manifest.groups,
    matrix: manifest.matrix,
    zsh: manifest.zsh,
    cases: manifest.cases,
    history: manifest.history,
    v2: manifest.v2,
  }
}

function manifestContent(manifest: ManifestContent) {
  return {
    ...legacyManifestContent(manifest),
    ...(manifest.ga === undefined ? {} : { ga: manifest.ga }),
  }
}

export function manifestContentDigest(content: ManifestContent): string {
  return createHash("sha256").update(canonicalJson(manifestContent(content))).digest("hex")
}

export function manifestLegacyContentDigest(content: ManifestLegacyContent): string {
  return createHash("sha256").update(canonicalJson(legacyManifestContent(content))).digest("hex")
}

export function buildManagedPolicyManifestDocument(input: {
  chat: readonly ChatScenario[]
  ui: readonly UiScenario[]
  reload: readonly { id: string; title: string }[]
  history: readonly CloudHistoryScenario[]
  selectors: readonly string[]
  source?: ManagedPolicySource
  ga?: GaCatalog
}): ManagedPolicyManifest {
  const cases: ManifestCase[] = jsonClone([
    ...input.ui.map(serializeUiScenario),
    ...input.chat.map(serializeChatScenario),
    ...input.reload.map(serializeReloadScenario),
  ])
  const history: ManifestHistoryCase[] = jsonClone(input.history.map(serializeHistoryScenario))
  assertUniqueManifestIds(cases, history)
  const toolIssues = v2ToolSupportIssues(cases)
  if (toolIssues.length) throw new ManifestError("invalid", `v2 tool compatibility issues: ${toolIssues.join("; ")}`)
  const groups = countManifestGroups(cases)
  const zshIds = input.selectors.length ? selectScenarios(cases, [...input.selectors], cases).map((row) => row.id) : []
  const v2: ManifestV2Compat = jsonClone({
    toolSupport: V2_TOOL_SUPPORT,
    caseSupport: v2AllCaseSupport(cases),
  })
  const content: ManifestContent = {
    groups,
    matrix: { bash: cases.length, zsh: zshIds.length },
    zsh: { selectors: [...input.selectors], ids: zshIds },
    cases,
    history,
    v2,
    ...(input.ga ? { ga: jsonClone(input.ga) } : {}),
  }
  if (input.ga) assertUniqueGaSections(input.ga)
  const source = jsonClone((input.source ?? V1_SOURCE) as ManagedPolicySource)

  return jsonClone<ManagedPolicyManifest>({
    schemaVersion: MANAGED_POLICY_MANIFEST_VERSION,
    name: "managed-policy",
    source,
    context: MANAGED_POLICY_TOKENS,
    ...content,
    digest: manifestContentDigest(content),
  })
}

export function buildManagedPolicyManifest(): ManagedPolicyManifest {
  return buildManagedPolicyManifestDocument({
    chat: buildChatScenarios(MANAGED_POLICY_CONTEXT_TOKENS),
    ui: buildUiScenarios(),
    reload,
    history: cloudHistoryScenarios,
    selectors: ZSH_SCENARIO_SELECTORS,
    ga: buildGaCatalog(),
  })
}

function parseErrorMessage(error: z.ZodError): string {
  const issue = error.issues[0]
  if (!issue) return "schema mismatch"
  const path = issue.path.length ? issue.path.join(".") : "$"
  return `${path}: ${issue.message}`
}

export function validateManagedPolicyManifest(input: unknown): ManagedPolicyManifest {
  const parsed = ManagedPolicyManifestSchema.safeParse(input)
  if (!parsed.success) {
    throw new ManifestError("invalid", `Invalid managed policy manifest: ${parseErrorMessage(parsed.error)}`)
  }
  assertUniqueManifestIds(parsed.data.cases, parsed.data.history)
  assertUniqueGaIds(parsed.data)
  if (parsed.data.ga) assertUniqueGaSections(parsed.data.ga)
  const caseIds = parsed.data.cases.map((row) => row.id).sort()
  const supportIds = Object.keys(parsed.data.v2.caseSupport).sort()
  if (
    caseIds.length !== supportIds.length ||
    caseIds.some((id, index) => id !== supportIds[index])
  ) {
    throw new ManifestError("invalid", "v2 case support ids do not match the manifest cases")
  }
  const toolIssues = v2ToolSupportIssues(parsed.data.cases)
  if (toolIssues.length) {
    throw new ManifestError("invalid", `v2 tool compatibility issues: ${toolIssues.join("; ")}`)
  }
  if (manifestContentDigest(parsed.data) !== parsed.data.digest) {
    throw new ManifestError("stale", "Manifest digest does not match its content")
  }
  return parsed.data
}

export function assertManagedPolicySource(
  manifest: ManagedPolicyManifest,
  source: ManagedPolicySource = V1_SOURCE as ManagedPolicySource,
) {
  if (canonicalJson(manifest.source) === canonicalJson(source)) return
  if (
    manifest.source.recordedRevision !== source.recordedRevision ||
    manifest.source.baselineRevision !== source.baselineRevision
  ) {
    throw new ManifestError(
      "revision",
      `Manifest records v1 revision ${manifest.source.recordedRevision} (baseline ${manifest.source.baselineRevision}) but the port records ${source.recordedRevision} (baseline ${source.baselineRevision})`,
    )
  }
  throw new ManifestError("revision", "Manifest source metadata does not match the recorded v1 source")
}

export function diffManagedPolicyManifest(
  manifest: ManagedPolicyManifest,
  expected: ManagedPolicyManifest,
): ManifestDiff {
  const expectedEntries = new Map([...expected.cases, ...expected.history].map((row) => [row.id, canonicalJson(row)]))
  const actualEntries = new Map([...manifest.cases, ...manifest.history].map((row) => [row.id, canonicalJson(row)]))
  const missing = [...expectedEntries.keys()].filter((id) => !actualEntries.has(id))
  const unexpected = [...actualEntries.keys()].filter((id) => !expectedEntries.has(id))
  const changed = [...expectedEntries.keys()].filter((id) => {
    const actual = actualEntries.get(id)
    return actual !== undefined && actual !== expectedEntries.get(id)
  })
  if (canonicalJson(manifest.groups) !== canonicalJson(expected.groups)) changed.push("groups")
  if (canonicalJson(manifest.matrix) !== canonicalJson(expected.matrix)) changed.push("matrix")
  if (canonicalJson(manifest.zsh) !== canonicalJson(expected.zsh)) changed.push("zsh")
  if (canonicalJson(manifest.context) !== canonicalJson(expected.context)) changed.push("context")
  if (canonicalJson(manifest.v2) !== canonicalJson(expected.v2)) changed.push("v2")
  return { missing, unexpected, changed }
}

export function assertManagedPolicyManifestFresh(
  manifest: ManagedPolicyManifest,
  current: ManagedPolicyManifest = buildManagedPolicyManifest(),
  source: ManagedPolicySource = V1_SOURCE as ManagedPolicySource,
) {
  assertManagedPolicySource(manifest, source)
  const diff = diffManagedPolicyManifest(manifest, current)
  if (diff.missing.length) throw new ManifestError("missing", `Manifest is missing cases: ${diff.missing.join(", ")}`)
  if (diff.unexpected.length) {
    throw new ManifestError("unexpected", `Manifest has unknown cases: ${diff.unexpected.join(", ")}`)
  }
  if (diff.changed.length) {
    throw new ManifestError("changed", `Manifest entries differ from the current catalog: ${diff.changed.join(", ")}`)
  }
  if (canonicalJson(manifest.ga) !== canonicalJson(current.ga)) {
    throw new ManifestError("changed", "Manifest GA catalog differs from the current catalog")
  }
  if (manifest.digest !== current.digest) {
    throw new ManifestError("stale", "Manifest digest does not match the current catalog")
  }
}

export function assertManagedPolicyBaseline(
  manifest: ManagedPolicyManifest,
  baseline: ManagedPolicyManifest,
) {
  assertManagedPolicySource(baseline, manifest.source)
  const diff = diffManagedPolicyManifest(manifest, baseline)
  if (diff.missing.length) {
    throw new ManifestError("missing", `v1 baseline cases missing from manifest: ${diff.missing.join(", ")}`)
  }
  if (diff.unexpected.length) {
    throw new ManifestError("unexpected", `Manifest cases missing from v1 baseline: ${diff.unexpected.join(", ")}`)
  }
  if (diff.changed.length) {
    throw new ManifestError("changed", `Manifest entries differ from v1 baseline: ${diff.changed.join(", ")}`)
  }
  if (manifestLegacyContentDigest(manifest) !== baseline.digest) {
    throw new ManifestError("stale", "Manifest legacy v1 digest differs from the v1 baseline snapshot")
  }
}

export function managedPolicyJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(ManagedPolicyManifestSchema, {
    io: "input",
    target: "draft-2020-12",
    unrepresentable: "any",
  }) as Record<string, unknown>
}

export function checkManagedPolicyManifest(input: {
  manifest: unknown
  schema?: unknown
  baseline?: unknown
  current?: ManagedPolicyManifest
  source?: ManagedPolicySource
  expectedSchema?: unknown
}): ManifestIssue[] {
  const issues: ManifestIssue[] = []
  const record = (error: unknown) => {
    if (error instanceof ManifestError) issues.push({ code: error.code, message: error.message })
    else issues.push({ code: "invalid", message: error instanceof Error ? error.message : String(error) })
  }
  let manifest: ManagedPolicyManifest
  try {
    manifest = validateManagedPolicyManifest(input.manifest)
  } catch (error) {
    record(error)
    return issues
  }
  try {
    assertManagedPolicyManifestFresh(manifest, input.current, input.source)
  } catch (error) {
    record(error)
  }
  if (input.baseline !== undefined) {
    try {
      assertManagedPolicyBaseline(manifest, validateManagedPolicyManifest(input.baseline))
    } catch (error) {
      record(error)
    }
  }
  if (input.schema !== undefined) {
    const expected = input.expectedSchema ?? managedPolicyJsonSchema()
    if (canonicalJson(input.schema) !== canonicalJson(expected)) {
      issues.push({ code: "schema", message: "Managed policy manifest JSON Schema is stale" })
    }
  }
  return issues
}
