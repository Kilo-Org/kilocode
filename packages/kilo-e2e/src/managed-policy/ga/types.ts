export type GaExecutionMode = "fixture" | "cloud-api"

export type GaOrgKey = "primary" | "second"
export type GaPlan = "enterprise" | "team"
export type GaGate = "enabled" | "disabled"
export type GaPolicyKind = "agent_permissions" | "client_configuration"
export type GaLink = "unlinked" | "default" | "member-group" | "unrelated-group"

export const GA_UPDATE_REQUIRED_MESSAGE = "Update Kilo to use this organization's permission policy."
export const GA_UNAVAILABLE_MESSAGE = "Your organization's policy could not be verified, so this action is blocked."
export const GA_OLD_CLIENT_VERSION = "v1-7.9.0"
export const GA_PREFIX_V2_CONTROL = "v2-prefix"

export type GaControlId = "v1-7.9.0" | "v2-prefix"

export type GaResponseFault =
  | "missing-attachment"
  | "malformed-attachment"
  | "incompatible-attachment"
  | "future-version"
  | "future-layer"
  | "mixed-layer-version"
  | "managed-v1"
  | "invalid-envelope"
  | "wrong-organization"

export type GaWireResponseId =
  | "pre-fix-unassigned-managed-empty"
  | "neutral-unassigned-v1"
  | "managed-v2-read-deny"
  | "managed-v2-shell-ask"
  | "managed-v2-shell-deny"
  | "managed-v1"
  | "future-version"
  | "future-layer"
  | "mixed-layer-version"
  | "invalid-envelope"
  | "wrong-organization"
  | "missing-attachment"

export type GaNamedPolicyState = {
  id: string
  kind: GaPolicyKind
  document: Record<string, unknown>
  linked: GaLink
  restrictToOrganization?: boolean
}

export type GaCloudState = {
  organization: GaOrgKey
  plan: GaPlan
  gate: GaGate
  policies: GaNamedPolicyState[]
  memberGroups: "member"[]
  outage?: boolean
  revision: number
  maxAgeSeconds?: number
  fault?: GaResponseFault
  wireResponse?: GaWireResponseId
}

export type GaMutation =
  | { op: "select-sso"; organization: GaOrgKey; plan: GaPlan }
  | {
      op: "draft"
      id: string
      kind: GaPolicyKind
      document: Record<string, unknown>
      restrictToOrganization?: boolean
    }
  | { op: "attach"; id: string; target: "default" | "member-group" | "unrelated-group" }
  | { op: "detach"; id: string }
  | { op: "join-group"; group: "member" }
  | { op: "leave-group"; group: "member" }
  | { op: "set-plan"; plan: GaPlan }
  | { op: "set-outage"; outage: boolean }
  | { op: "set-fault"; fault?: GaResponseFault }
  | { op: "select-organization"; organization: GaOrgKey }
  | { op: "bump-revision" }

export type GaEnrollmentCategory =
  | "sso-selection"
  | "unlinked-drafts"
  | "default-targeting"
  | "group-targeting"
  | "first-attach"
  | "last-removal"
  | "lock-only"
  | "empty-assignment"
  | "non-enterprise-control"
  | "stale-context"

export type GaProfileObservation = {
  status: "available" | "locked_elsewhere"
  organizations: Array<{ id: GaOrgKey; managed: boolean }>
  lockedOrganizationId: GaOrgKey | null
}

export type GaPolicyObservation = {
  status: 200 | 500 | 503
  schemaVersion?: 1 | 2
  managed?: boolean
  empty?: boolean
  revalidate?: "304" | "200"
  errorCode?: string
}

export type GaEnrollmentClientObservation =
  | { outcome: "neutral" }
  | { outcome: "managed"; empty: boolean }
  | { outcome: "unavailable"; reason: "policy" }
  | { outcome: "fail-closed"; reason: "locked_elsewhere" }

export type GaEnrollmentStep = {
  id: string
  title: string
  mutation?: GaMutation
  tokenOrganization?: GaOrgKey
  expect: {
    profile: GaProfileObservation
    policy: GaPolicyObservation
    client: GaEnrollmentClientObservation
  }
}

export type GaEnrollmentCase = {
  id: string
  title: string
  group: "GA"
  category: GaEnrollmentCategory
  executionModes: GaExecutionMode[]
  fixture?: { multiOrganization?: boolean }
  initial: GaCloudState
  steps: GaEnrollmentStep[]
}

export type GaCompatibilityCategory =
  | "old-client-refusal"
  | "neutral-access"
  | "strict-managed-failure"
  | "outage-recovery"
  | "mid-approval-edit"
  | "future-version"
  | "upgrade-without-cache-deletion"
  | "prefix-v2-control"

export type GaCompatOutcomeKind = "neutral" | "managed" | "update-required" | "unavailable"

export type GaCompatExpectation = {
  outcome: GaCompatOutcomeKind
  empty?: boolean
  reason?: string
  message?: string
  decision?: { tool: string; effect: "allow" | "ask" | "deny" }
}

export type GaCompatCache =
  | { kind: "none" }
  | { kind: "seeded"; response: GaWireResponseId; ageSeconds: number; expired?: boolean }

export type GaCompatStep = {
  id: string
  title: string
  response: GaWireResponseId | "outage"
  cache?: GaCompatCache
  refresh?: boolean
  expect: {
    current: GaCompatExpectation
    controls?: Partial<Record<GaControlId, GaCompatExpectation>>
  }
}

export type GaCompatibilityCase = {
  id: string
  title: string
  group: "COMPAT"
  category: GaCompatibilityCategory
  executionModes: GaExecutionMode[]
  steps: GaCompatStep[]
}

export type GaExecutionModeDescriptor = {
  id: GaExecutionMode
  description: string
  authenticated: boolean
  transitions: boolean
  env: string[]
}

export type GaCatalog = {
  enrollment: GaEnrollmentCase[]
  compatibility: GaCompatibilityCase[]
  executionModes: GaExecutionModeDescriptor[]
}
