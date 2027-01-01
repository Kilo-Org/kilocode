import z from "zod"

const executionMode = z.enum(["fixture", "cloud-api"])
const orgKey = z.enum(["primary", "second"])
const wireResponseId = z.enum([
  "pre-fix-unassigned-managed-empty",
  "neutral-unassigned-v1",
  "managed-v2-read-deny",
  "managed-v2-shell-ask",
  "managed-v2-shell-deny",
  "managed-v1",
  "future-version",
  "future-layer",
  "mixed-layer-version",
  "invalid-envelope",
  "wrong-organization",
  "missing-attachment",
])
const responseFault = z.enum([
  "missing-attachment",
  "malformed-attachment",
  "incompatible-attachment",
  "future-version",
  "future-layer",
  "mixed-layer-version",
  "managed-v1",
  "invalid-envelope",
  "wrong-organization",
])
const policyKind = z.enum(["agent_permissions", "client_configuration"])
const link = z.enum(["unlinked", "default", "member-group", "unrelated-group"])

const namedPolicy = z.strictObject({
  id: z.string().min(1),
  kind: policyKind,
  document: z.record(z.string(), z.unknown()),
  linked: link,
  restrictToOrganization: z.boolean().optional(),
})

const cloudState = z.strictObject({
  organization: orgKey,
  plan: z.enum(["enterprise", "team"]),
  gate: z.enum(["enabled", "disabled"]),
  policies: z.array(namedPolicy),
  memberGroups: z.array(z.literal("member")),
  outage: z.boolean().optional(),
  revision: z.number().int().nonnegative(),
  maxAgeSeconds: z.number().int().positive().optional(),
  fault: responseFault.optional(),
  wireResponse: wireResponseId.optional(),
})

const mutation = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("select-sso"), organization: orgKey, plan: z.enum(["enterprise", "team"]) }),
  z.strictObject({
    op: z.literal("draft"),
    id: z.string().min(1),
    kind: policyKind,
    document: z.record(z.string(), z.unknown()),
    restrictToOrganization: z.boolean().optional(),
  }),
  z.strictObject({
    op: z.literal("attach"),
    id: z.string().min(1),
    target: z.enum(["default", "member-group", "unrelated-group"]),
  }),
  z.strictObject({ op: z.literal("detach"), id: z.string().min(1) }),
  z.strictObject({ op: z.literal("join-group"), group: z.literal("member") }),
  z.strictObject({ op: z.literal("leave-group"), group: z.literal("member") }),
  z.strictObject({ op: z.literal("set-plan"), plan: z.enum(["enterprise", "team"]) }),
  z.strictObject({ op: z.literal("set-outage"), outage: z.boolean() }),
  z.strictObject({ op: z.literal("set-fault"), fault: responseFault.optional() }),
  z.strictObject({ op: z.literal("select-organization"), organization: orgKey }),
  z.strictObject({ op: z.literal("bump-revision") }),
])

const enrollmentProfile = z.strictObject({
  status: z.enum(["available", "locked_elsewhere"]),
  organizations: z.array(z.strictObject({ id: orgKey, managed: z.boolean() })),
  lockedOrganizationId: orgKey.nullable(),
})

const enrollmentPolicy = z.strictObject({
  status: z.union([z.literal(200), z.literal(500), z.literal(503)]),
  schemaVersion: z.union([z.literal(1), z.literal(2)]).optional(),
  managed: z.boolean().optional(),
  empty: z.boolean().optional(),
  revalidate: z.enum(["304", "200"]).optional(),
  errorCode: z.string().optional(),
})

const enrollmentClient = z.discriminatedUnion("outcome", [
  z.strictObject({ outcome: z.literal("neutral") }),
  z.strictObject({ outcome: z.literal("managed"), empty: z.boolean() }),
  z.strictObject({ outcome: z.literal("unavailable"), reason: z.literal("policy") }),
  z.strictObject({ outcome: z.literal("fail-closed"), reason: z.literal("locked_elsewhere") }),
])

const enrollmentStep = z.strictObject({
  id: z.string().min(1),
  title: z.string().min(1),
  mutation: mutation.optional(),
  tokenOrganization: orgKey.optional(),
  expect: z.strictObject({
    profile: enrollmentProfile,
    policy: enrollmentPolicy,
    client: enrollmentClient,
  }),
})

const enrollmentCase = z.strictObject({
  id: z.string().min(1),
  title: z.string().min(1),
  group: z.literal("GA"),
  category: z.enum([
    "sso-selection",
    "unlinked-drafts",
    "default-targeting",
    "group-targeting",
    "first-attach",
    "last-removal",
    "lock-only",
    "empty-assignment",
    "non-enterprise-control",
    "stale-context",
  ]),
  executionModes: z.array(executionMode),
  fixture: z.strictObject({ multiOrganization: z.boolean().optional() }).optional(),
  initial: cloudState,
  steps: z.array(enrollmentStep),
})

const compatExpectation = z.strictObject({
  outcome: z.enum(["neutral", "managed", "update-required", "unavailable"]),
  empty: z.boolean().optional(),
  reason: z.string().optional(),
  message: z.string().optional(),
  decision: z
    .strictObject({
      tool: z.string().min(1),
      effect: z.enum(["allow", "ask", "deny"]),
    })
    .optional(),
})

const compatCache = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("none") }),
  z.strictObject({
    kind: z.literal("seeded"),
    response: wireResponseId,
    ageSeconds: z.number().nonnegative(),
    expired: z.boolean().optional(),
  }),
])

const controls = z.strictObject({
  "v1-7.9.0": compatExpectation.optional(),
  "v2-prefix": compatExpectation.optional(),
})

const compatStep = z.strictObject({
  id: z.string().min(1),
  title: z.string().min(1),
  response: z.union([wireResponseId, z.literal("outage")]),
  cache: compatCache.optional(),
  refresh: z.boolean().optional(),
  expect: z.strictObject({
    current: compatExpectation,
    controls: controls.optional(),
  }),
})

const compatibilityCase = z.strictObject({
  id: z.string().min(1),
  title: z.string().min(1),
  group: z.literal("COMPAT"),
  category: z.enum([
    "old-client-refusal",
    "neutral-access",
    "strict-managed-failure",
    "outage-recovery",
    "mid-approval-edit",
    "future-version",
    "upgrade-without-cache-deletion",
    "prefix-v2-control",
  ]),
  executionModes: z.array(executionMode),
  steps: z.array(compatStep),
})

const executionModeDescriptor = z.strictObject({
  id: executionMode,
  description: z.string().min(1),
  authenticated: z.boolean(),
  transitions: z.boolean(),
  env: z.array(z.string().min(1)),
})

export const GaCatalogSchema = z.strictObject({
  enrollment: z.array(enrollmentCase),
  compatibility: z.array(compatibilityCase),
  executionModes: z.array(executionModeDescriptor),
})
