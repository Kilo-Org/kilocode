import type { PermissionManagedState, PermissionRequest, PermissionRequestApproval } from "@kilocode/sdk/v2"
import { errorMessage } from "../util/error"

export const oneTimeApproval = "Your organization requires a one-time approval for this action."
export const manualOnlyApproval =
  "Your organization has disabled automatic approval, so this action needs your approval."
export const byokRestricted =
  "Your organization restricts local inference credentials. Your saved credentials are unchanged."
export const byokUnavailable = "Local provider access needs a verified account and permission policy."
export const manualApprovals = "Your organization requires manual approvals."
export const autoApproveManaged = `${manualApprovals} Your saved setting is unchanged.`
export const autoApproveUnavailable = "Auto-approve is unavailable until the permission policy can be verified."
export const unrestrictedBlocked = "Your organization does not allow unrestricted mode."
export const profileOrganization = "Organization policy"
export const profilePersonalDisabled = "Personal access is disabled."
export const selectOrganization = "Select an organization"
export const orgSwitchChallenge = "Complete the organization change in your browser."
export const orgSwitchDenied = "The organization policy change was not approved in your browser."
export const policyUpdateRequired = "Update Kilo to use this organization's permission policy."

export type PolicyRefusal = {
  reason: string
  stateReason: "update-required" | "unavailable" | "unauthorized" | "invalid"
  message: string
}

const stateReasons = {
  policy_update_required: "update-required",
  policy_unavailable: "unavailable",
  policy_unauthorized: "unauthorized",
  policy_invalid: "invalid",
} as const

const fallbackMessages = {
  policy_update_required: policyUpdateRequired,
  policy_unavailable: "Kilo could not verify your organization's permission policy. Try again later.",
  policy_unauthorized: "Your account is not authorized to read this organization's permission policy.",
  policy_invalid: "The organization permission policy response could not be validated.",
} as const

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function payload(error: unknown): Record<string, unknown> | undefined {
  if (!record(error)) return undefined
  const cause = record(error.cause) ? error.cause : undefined
  const body = cause && record(cause.body) ? cause.body : undefined
  if (body && record(body.data)) return body.data
  if (body) return body
  if (record(error.data)) return error.data
  return error
}

export function policyRefusal(error: unknown): PolicyRefusal | undefined {
  const data = payload(error)
  const reason = data && typeof data.reason === "string" ? data.reason : undefined
  if (!reason || !Object.hasOwn(stateReasons, reason)) return undefined
  const message = data && typeof data.message === "string" && data.message.length ? data.message : undefined
  return {
    reason,
    stateReason: stateReasons[reason as keyof typeof stateReasons],
    message: message ?? fallbackMessages[reason as keyof typeof fallbackMessages] ?? errorMessage(error),
  }
}

export function policyRefusalActive(error: PolicyRefusal, state: PermissionManagedState | undefined) {
  if (!state) return true
  if (state.status !== "unavailable") return false
  return state.reason === error.stateReason
}

export function policyUnavailableMessage(state: PermissionManagedState | undefined) {
  if (state?.status !== "unavailable") return autoApproveUnavailable
  if (state.reason === "update-required") return policyUpdateRequired
  return autoApproveUnavailable
}

export function savedAutoApproveMessage(state: PermissionManagedState | undefined) {
  if (!state || state.status === "unavailable") return policyUnavailableMessage(state)
  if (state.status === "active" && state.client_configuration?.disable_auto_approve) return autoApproveManaged
  if (state.status === "active" && !state.unrestricted) return `${unrestrictedBlocked} Your saved setting is unchanged.`
  return undefined
}

export function localAutoApproveBlock(state: PermissionManagedState | undefined) {
  if (!state || state.status === "unavailable") return policyUnavailableMessage(state)
  if (state.status === "active" && state.client_configuration?.disable_auto_approve) return manualApprovals
  return undefined
}

export function localAutoApproveWarning(state: PermissionManagedState | undefined) {
  if (state?.status !== "active") return undefined
  if (state.client_configuration?.disable_auto_approve) return undefined
  if (state.unrestricted) return undefined
  return unrestrictedBlocked
}

export type ByokState = "allowed" | "restricted" | "unavailable"

export function byok(state: PermissionManagedState | undefined): ByokState {
  if (state?.status === "active" && state.client_configuration?.disable_client_byok) return "restricted"
  if (!state || state.status === "unavailable") return "unavailable"
  return "allowed"
}

export function byokMessage(state: PermissionManagedState | undefined) {
  const value = byok(state)
  if (value === "restricted") return byokRestricted
  if (value === "unavailable") return byokUnavailable
  return undefined
}

export function providerAllowed(
  providerID: string,
  state: PermissionManagedState | undefined,
  consoleManaged: readonly string[],
) {
  if (byok(state) !== "restricted") return true
  return providerID === "kilo" || consoleManaged.includes(providerID)
}

export function policyStatusText(state: PermissionManagedState | undefined) {
  if (!state) return "unavailable"
  return state.status
}

export function organizationError(error: string | undefined) {
  return Boolean(error && /organization/i.test(error))
}

type ApprovalRequest = Pick<PermissionRequest, "approval" | "managed">
type HumanRequest = ApprovalRequest & { metadata?: PermissionRequest["metadata"] }

const localApproval: PermissionRequestApproval = {
  provenance: "local",
  capabilities: { always: true, automatic: true },
}

export function permissionApproval(request: ApprovalRequest): PermissionRequestApproval {
  if (request.approval) return request.approval
  if (request.managed) {
    return {
      provenance: "organization_policy",
      capabilities: { always: false, automatic: false },
      revalidation: { revision: request.managed.revision },
    }
  }
  return localApproval
}

export function approvalNotice(request: ApprovalRequest) {
  const value = permissionApproval(request)
  if (value.provenance === "organization_manual") return manualOnlyApproval
  if (value.provenance === "organization_policy") return oneTimeApproval
  return undefined
}

export function requiresHuman(request: HumanRequest) {
  if (!permissionApproval(request).capabilities.automatic) return true
  return request.metadata?.["skillShell"] === true || request.metadata?.["sandboxEscalation"] === true
}

export function canPromptProviderConnect(state: PermissionManagedState | undefined) {
  return state !== undefined && state.status !== "unavailable"
}
