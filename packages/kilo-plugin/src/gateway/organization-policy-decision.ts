import { KiloPermissionPolicy } from "@kilocode/gateway-core"
import { KiloOrganizationPolicyRpc } from "@opencode/schema/kilocode/organization-policy"
import type { ManagedOrganizations } from "./managed"

export interface OrganizationPolicyFlags {
  readonly disableAutoApprove: boolean
  readonly disableTelemetry: boolean
  readonly hideSessionDollarValues: boolean
  readonly disableClientByok: boolean
}

/**
 * What one Location knows about its organization policy. `personal` imposes nothing and is only ever a verified
 * personal account (or an explicit sign-out). `unavailable` means policy could not be verified for the current
 * signed-in state: work under it fails closed, exactly as on v1. Its organization/version are `null` while the
 * blocking organization is not known yet (for example a locked account before its context loads).
 */
export type OrganizationPolicySnapshot =
  | { readonly state: "personal" }
  | {
      readonly state: "unavailable"
      readonly organizationID: string | null
      readonly accountVersion: string | null
      /** Closed public reason for the failure; absent on legacy/unsettled snapshots and read as `unavailable`. */
      readonly reason?: KiloOrganizationPolicyRpc.UnavailableReason
    }
  | {
      readonly state: "active"
      readonly organizationID: string
      readonly accountVersion: string
      readonly policy: KiloPermissionPolicy.MemberPolicy
      readonly flags: OrganizationPolicyFlags
      /** Whether unattended/auto-approve style work stays allowed (`unrestricted_mode` and `disable_auto_approve`). */
      readonly unrestricted: boolean
      /** When the cloud last validated this policy document. */
      readonly validatedAt?: number
      /** `min(token expiry, validatedAt + max_age_seconds, issuer context expiry)`: at or after it it does not authorize. */
      readonly expiresAt?: number
    }
  | {
      readonly state: "disabled"
      readonly organizationID: string
      readonly accountVersion: string
      /** Absent when an explicitly unenrolled member scope skips policy retrieval. */
      readonly policy?: KiloPermissionPolicy.MemberPolicy
      readonly flags: OrganizationPolicyFlags
      readonly unrestricted: boolean
      readonly validatedAt?: number
      readonly expiresAt?: number
    }

export function flagsOf(policy: KiloPermissionPolicy.MemberPolicy): OrganizationPolicyFlags {
  const config = policy.managed ? policy.policy.client_configuration : undefined
  return {
    disableAutoApprove: config?.disable_auto_approve === true,
    disableTelemetry: config?.disable_telemetry === true,
    hideSessionDollarValues: config?.hide_session_dollar_values === true,
    disableClientByok: config?.disable_client_byok === true,
  }
}

export const neutralFlags = (): OrganizationPolicyFlags => ({
  disableAutoApprove: false,
  disableTelemetry: false,
  hideSessionDollarValues: false,
  disableClientByok: false,
})

/** Whether optional telemetry may be captured or exported for the resolved scope at `now`. */
export function telemetryAllowed(
  snapshot: OrganizationPolicySnapshot,
  now = Date.now(),
  organization?: string | null,
): boolean {
  if (organization === null) return true
  if (organization === undefined) {
    if (snapshot.state === "personal") return true
    if (snapshot.state === "unavailable") return false
    if (snapshot.expiresAt !== undefined && now >= snapshot.expiresAt) return false
    if (snapshot.state === "disabled") return true
    return !snapshot.flags.disableTelemetry
  }
  if (snapshot.state === "personal" || snapshot.state === "unavailable") return false
  if (snapshot.organizationID.toLowerCase() !== organization.toLowerCase()) return false
  if (snapshot.expiresAt !== undefined && now >= snapshot.expiresAt) return false
  if (snapshot.state === "disabled") return true
  return !snapshot.flags.disableTelemetry
}

/** The scoped dollar-visibility decision for a session's actual verified organization at `now`. */
export function visibilityFor(
  snapshot: OrganizationPolicySnapshot,
  organization: string | null | undefined,
  now = Date.now(),
): KiloOrganizationPolicyRpc.Visibility {
  if (organization === null) return { status: "visible" }
  if (organization === undefined) return { status: "unavailable" }
  if (snapshot.state === "personal" || snapshot.state === "unavailable") return { status: "unavailable" }
  if (snapshot.expiresAt !== undefined && now >= snapshot.expiresAt) return { status: "unavailable" }
  if (snapshot.organizationID.toLowerCase() !== organization.toLowerCase()) return { status: "unavailable" }
  if (snapshot.state === "active" && snapshot.flags.hideSessionDollarValues) return { status: "restricted" }
  return snapshot.expiresAt === undefined
    ? { status: "visible" }
    : { status: "visible", expiresAt: snapshot.expiresAt }
}

/** The public policy-state surface of one snapshot; an expired snapshot never authorizes. */
export function publicPolicyState(
  snapshot: OrganizationPolicySnapshot,
  now = Date.now(),
): KiloOrganizationPolicyRpc.State {
  if (snapshot.state === "personal") return { status: "personal" }
  if (snapshot.state === "unavailable")
    return { status: "unavailable", organizationID: snapshot.organizationID, reason: snapshot.reason ?? "unavailable" }
  if (snapshot.expiresAt !== undefined && now >= snapshot.expiresAt)
    return { status: "unavailable", organizationID: snapshot.organizationID, reason: "unavailable" }
  if (snapshot.state === "disabled")
    return { status: "disabled", organizationID: snapshot.organizationID, revision: 0, unrestricted: true }
  const flags: KiloOrganizationPolicyRpc.Flags = {
    ...(snapshot.flags.disableAutoApprove ? { disableAutoApprove: true as const } : {}),
    ...(snapshot.flags.disableTelemetry ? { disableTelemetry: true as const } : {}),
    ...(snapshot.flags.hideSessionDollarValues ? { hideSessionDollarValues: true as const } : {}),
    ...(snapshot.flags.disableClientByok ? { disableClientByok: true as const } : {}),
  }
  return {
    status: "active",
    organizationID: snapshot.organizationID,
    revision: snapshot.policy.revision,
    unrestricted: snapshot.unrestricted,
    flags,
  }
}

export type OrganizationPolicyMemberSnapshot =
  | { readonly ok: true; readonly enrolled: boolean; readonly expiresAt?: number }
  | {
      readonly ok: false
      readonly reason: KiloOrganizationPolicyRpc.UnavailableReason
      readonly detail: string
      readonly organizationID: string | null
    }

export function failureReason(reason: string): KiloOrganizationPolicyRpc.UnavailableReason {
  if (reason === "policy_unsupported-version") return "update-required"
  if (reason === "policy_authorization" || reason === "credential_rejected") return "unauthorized"
  if (
    reason === "policy_invalid-response" ||
    reason === "policy_not_managed" ||
    reason === "context_conflict" ||
    reason === "organization_selected" ||
    reason === "account_version_mismatch"
  )
    return "invalid"
  return "unavailable"
}

/** Maps a failed issuer client context to its closed public reason, or `undefined` when it is available. */
export function contextFailureReason(
  orgs: ManagedOrganizations,
): KiloOrganizationPolicyRpc.UnavailableReason | undefined {
  const status = orgs.context?.state.status
  if (status === "unavailable" && orgs.context?.state.reason === "credential_rejected") return "unauthorized"
  if (status === "conflict" || orgs.contextStatus === "conflict") return "invalid"
  if (status !== undefined && status !== "available") return "unavailable"
  if (orgs.contextStatus === "credential_rejected") return "unauthorized"
  if (orgs.contextStatus !== undefined && orgs.contextStatus !== "available") return "unavailable"
  if (orgs.context?.expiresAt !== undefined && Date.now() >= orgs.context.expiresAt) return "unavailable"
  return undefined
}

function memberFailure(
  reason: KiloOrganizationPolicyRpc.UnavailableReason,
  detail: string,
  organizationID: string | null = null,
): OrganizationPolicyMemberSnapshot {
  return { ok: false, reason, detail, organizationID }
}

function unavailableStatusReason(status: string, reason: string | undefined) {
  if (status === "unavailable" && reason === "credential_rejected") return "unauthorized" as const
  if (status === "conflict") return "invalid" as const
  return "unavailable" as const
}

function verifyMemberContext(
  context: NonNullable<ManagedOrganizations["context"]>,
  org: string,
  organizationID: string,
  now: number,
): OrganizationPolicyMemberSnapshot | undefined {
  const state = context.state
  if (state.status !== "available")
    return memberFailure(unavailableStatusReason(state.status, state.reason), `context_${state.status}`, organizationID)
  if (context.expiresAt !== undefined && now >= context.expiresAt)
    return memberFailure("unavailable", "context_expired", organizationID)
  const locked = state.lockedOrganizationId ?? null
  if (locked !== null && state.lockedOrganization?.status === "access_blocked")
    return memberFailure("unavailable", "locked_organization_access_blocked", locked)
  if (locked !== null && locked.toLowerCase() !== org)
    return memberFailure("unavailable", "organization_locked", locked)
  if (
    locked === null &&
    context.profile?.organizations !== undefined &&
    !context.profile.organizations.some((item) => item.id.toLowerCase() === org)
  )
    return memberFailure("unavailable", "organization_unknown", organizationID)
  return undefined
}

function verifyLegacyMemberContext(
  orgs: ManagedOrganizations,
  org: string,
  organizationID: string,
): OrganizationPolicyMemberSnapshot | undefined {
  if (orgs.contextStatus === "credential_rejected") return memberFailure("unauthorized", "credential_rejected", organizationID)
  if (orgs.contextStatus === "conflict") return memberFailure("invalid", "context_conflict", organizationID)
  if (orgs.contextStatus !== undefined && orgs.contextStatus !== "available")
    return memberFailure("unavailable", `context_${orgs.contextStatus}`, organizationID)
  if (orgs.lockedOrganization?.status === "access_blocked")
    return memberFailure("unavailable", "locked_organization_access_blocked", orgs.lockedOrganizationId)
  if (orgs.lockedOrganizationId !== null && orgs.lockedOrganizationId.toLowerCase() !== org)
    return memberFailure("unavailable", "organization_locked", orgs.lockedOrganizationId)
  return undefined
}

/**
 * Verifies that one selected organization is eligible in the same issuer member snapshot: available and
 * unexpired context, no blocking lock conflict, membership (unless the issuer locks the account to this
 * organization) and a matching account generation and selection.
 */
export function verifyOrganizationMember(
  orgs: ManagedOrganizations,
  organizationID: string,
  accountVersion: string,
  now = Date.now(),
): OrganizationPolicyMemberSnapshot {
  const org = organizationID.toLowerCase()
  if (orgs.accountVersion !== accountVersion) return memberFailure("unavailable", "account_version_mismatch")
  if (orgs.selectedOrganizationId === null || orgs.selectedOrganizationId.toLowerCase() !== org) {
    const blocked = orgs.selectedOrganizationId === null ? organizationID : orgs.selectedOrganizationId
    return memberFailure("unavailable", "organization_selected", blocked)
  }
  const contextFailure = orgs.context
    ? verifyMemberContext(orgs.context, org, organizationID, now)
    : verifyLegacyMemberContext(orgs, org, organizationID)
  if (contextFailure) return contextFailure
  const enrollment = orgs.organizations.find((item) => item.id.toLowerCase() === org)
  if (!enrollment) return memberFailure("unavailable", "organization_unknown", organizationID)
  return { ok: true, enrolled: enrollment.managed === true, expiresAt: orgs.context?.expiresAt }
}
