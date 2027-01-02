import type {
  GaCloudState,
  GaMutation,
  GaNamedPolicyState,
  GaOrgKey,
  GaResponseFault,
  GaWireResponseId,
} from "../ga/types"
import { wireResponse } from "../ga/wire"
import type { FixtureState } from "./state"
import { organizationID, secondOrganizationID } from "./workspace"

const CONFIGURATION_KEYS = [
  "disable_auto_approve",
  "disable_telemetry",
  "hide_session_dollar_values",
  "disable_client_byok",
] as const

const FAULT_RESPONSES: Record<GaResponseFault, GaWireResponseId> = {
  "missing-attachment": "missing-attachment",
  "malformed-attachment": "missing-attachment",
  "incompatible-attachment": "missing-attachment",
  "future-version": "future-version",
  "future-layer": "future-layer",
  "mixed-layer-version": "mixed-layer-version",
  "managed-v1": "managed-v1",
  "invalid-envelope": "invalid-envelope",
  "wrong-organization": "wrong-organization",
}

export type GaPolicyEndpointResult =
  | { status: 200; document: Record<string, unknown>; etag: string; maxAge: number }
  | { status: 500 | 503; error: string }

export function gaOrganizationId(key: GaOrgKey) {
  return key === "primary" ? organizationID : secondOrganizationID
}

export function gaStateOrganizationId(state: GaCloudState) {
  return gaOrganizationId(state.organization)
}

export function gaApplicablePolicies(state: GaCloudState, organization: string): GaNamedPolicyState[] {
  if (gaStateOrganizationId(state).toLowerCase() !== organization.toLowerCase()) return []
  if (state.plan !== "enterprise" || state.gate !== "enabled") return []
  return state.policies
    .filter((policy) => policy.linked === "default" || (policy.linked === "member-group" && state.memberGroups.includes("member")))
    .sort((left, right) => left.id.localeCompare(right.id))
}

export function gaOrganizationManaged(state: GaCloudState, organization: string) {
  return gaApplicablePolicies(state, organization).length > 0
}

export function gaOrganizationLocked(state: GaCloudState, organization: string) {
  return gaApplicablePolicies(state, organization).some(
    (policy) => policy.kind === "client_configuration" && policy.restrictToOrganization === true,
  )
}

export function gaAccountLockedOrganization(state: GaCloudState) {
  const organization = gaStateOrganizationId(state).toLowerCase()
  return gaOrganizationLocked(state, organization) ? organization : null
}

function clientConfiguration(policy: GaNamedPolicyState) {
  const result: Record<string, true> = {}
  for (const key of CONFIGURATION_KEYS) {
    if (policy.document[key] === true) result[key] = true
  }
  return result
}

function layersFor(policy: GaNamedPolicyState, executionOs: string | undefined) {
  const { by_os: byOs, ...generic } = policy.document
  const layers: Record<string, unknown>[] = [{ schema_version: 2, ...generic }]
  const specific =
    executionOs && executionOs !== "other" && typeof byOs === "object" && byOs !== null
      ? (byOs as Record<string, unknown>)[executionOs]
      : undefined
  if (typeof specific === "object" && specific !== null) {
    layers.push({ schema_version: 2, ...(specific as Record<string, unknown>) })
  }
  return layers
}

function composePolicy(policies: readonly GaNamedPolicyState[], executionOs: string | undefined) {
  const configuration: Record<string, true> = {}
  const layers: Record<string, unknown>[] = []
  for (const policy of policies) {
    if (policy.kind === "client_configuration") {
      Object.assign(configuration, clientConfiguration(policy))
      continue
    }
    layers.push(...layersFor(policy, executionOs))
  }
  return {
    ...(layers.length ? { agent_permissions: { layers } } : {}),
    ...(Object.keys(configuration).length ? { client_configuration: configuration } : {}),
  }
}

function neutralResponse(organization: string, revision: number, maxAge: number): GaPolicyEndpointResult {
  return {
    status: 200,
    document: {
      schema_version: 1,
      organization_id: organization,
      managed: false,
      policy: {},
      revision,
      max_age_seconds: maxAge,
    },
    etag: `"rev-${organization}-${revision}"`,
    maxAge,
  }
}

function wireResult(id: GaWireResponseId): GaPolicyEndpointResult {
  const wire = wireResponse(id)
  if (wire.status !== 200) {
    return { status: wire.status === 503 ? 503 : 500, error: String(wire.body?.error ?? "fixture_error") }
  }
  const body = wire.body ?? {}
  return {
    status: 200,
    document: body,
    etag: wire.etag ?? `"wire-${id}"`,
    maxAge: typeof body.max_age_seconds === "number" ? body.max_age_seconds : 300,
  }
}

export function gaPolicyEndpoint(
  state: FixtureState,
  organization: string,
  executionOs?: string,
): GaPolicyEndpointResult | undefined {
  const ga = state.ga
  if (!ga) return undefined
  if (ga.outage) return { status: 503, error: "fixture_unavailable" } satisfies GaPolicyEndpointResult
  if (ga.wireResponse) return wireResult(ga.wireResponse)
  if (ga.fault) return wireResult(FAULT_RESPONSES[ga.fault])
  const maxAge = ga.maxAgeSeconds ?? 300
  const org = organization.toLowerCase()
  if (gaStateOrganizationId(ga) !== org) return neutralResponse(org, 0, maxAge)
  const applicable = gaApplicablePolicies(ga, org)
  if (!applicable.length) return neutralResponse(org, ga.revision, maxAge)
  return {
    status: 200,
    document: {
      schema_version: 2,
      organization_id: org,
      managed: true,
      policy: composePolicy(applicable, executionOs),
      revision: ga.revision,
      max_age_seconds: maxAge,
    },
    etag: `"rev-${org}-${ga.revision}"`,
    maxAge,
  }
}

export function gaProfileContext(
  state: GaCloudState,
  input: { organizations: Array<{ id: string; name: string }>; selected?: string; accessBlocked?: boolean },
) {
  const selected = input.selected?.toLowerCase()
  const lockedOrganizationId = gaAccountLockedOrganization(state)
  const entries = input.organizations.map((item) => ({
    id: item.id,
    managed: gaOrganizationManaged(state, item.id.toLowerCase()),
  }))
  const organizations = selected ? entries.filter((item) => item.id.toLowerCase() === selected) : entries
  const lockedEntry = lockedOrganizationId
    ? input.organizations.find((item) => item.id.toLowerCase() === lockedOrganizationId)
    : undefined
  return {
    status: lockedOrganizationId && selected && selected !== lockedOrganizationId ? "locked_elsewhere" : "available",
    organizations,
    lockedOrganizationId,
    ...(lockedEntry
      ? {
          lockedOrganization: {
            name: lockedEntry.name,
            status: input.accessBlocked ? "access_blocked" : "available",
          },
        }
      : {}),
  }
}

function nextGaState(state: GaCloudState, mutation: GaMutation): GaCloudState {
  const next = structuredClone(state)
  switch (mutation.op) {
    case "select-sso": {
      next.organization = mutation.organization
      next.plan = mutation.plan
      next.policies = []
      next.memberGroups = []
      next.fault = undefined
      next.wireResponse = undefined
      next.outage = false
      return next
    }
    case "draft": {
      next.policies = [
        ...next.policies.filter((policy) => policy.id !== mutation.id),
        {
          id: mutation.id,
          kind: mutation.kind,
          document: structuredClone(mutation.document),
          linked: "unlinked",
          ...(mutation.restrictToOrganization !== undefined
            ? { restrictToOrganization: mutation.restrictToOrganization }
            : {}),
        },
      ]
      return next
    }
    case "attach": {
      next.policies = next.policies.map((policy) =>
        policy.id === mutation.id ? { ...policy, linked: mutation.target } : policy,
      )
      return next
    }
    case "detach": {
      next.policies = next.policies.map((policy) =>
        policy.id === mutation.id ? { ...policy, linked: "unlinked" } : policy,
      )
      return next
    }
    case "join-group": {
      if (!next.memberGroups.includes(mutation.group)) next.memberGroups.push(mutation.group)
      return next
    }
    case "leave-group": {
      next.memberGroups = next.memberGroups.filter((group) => group !== mutation.group)
      return next
    }
    case "set-plan": {
      next.plan = mutation.plan
      return next
    }
    case "set-outage": {
      next.outage = mutation.outage
      return next
    }
    case "set-fault": {
      next.fault = mutation.fault
      return next
    }
    case "select-organization": {
      next.organization = mutation.organization
      return next
    }
    case "bump-revision":
      return next
  }
}

export function applyGaMutationToState(state: GaCloudState, mutation: GaMutation): GaCloudState {
  return { ...nextGaState(state, mutation), revision: state.revision + 1 }
}

export function defaultGaState(): GaCloudState {
  return {
    organization: "primary",
    plan: "enterprise",
    gate: "enabled",
    policies: [],
    memberGroups: [],
    revision: 1,
  }
}
