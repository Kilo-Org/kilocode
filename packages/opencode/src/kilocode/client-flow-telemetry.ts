// kilocode_change - new file
import { Telemetry, clientSurfaceFromEnv, sanitizeClientFailureReason, type ClientFlow } from "@kilocode/kilo-telemetry"

/**
 * Fire-and-forget client flow failure telemetry. Bounded fields only: the
 * reason is reduced to the kilo-telemetry allowlist before it leaves this
 * process, and the shared consent gate drops the event when telemetry is off.
 * `Telemetry.trackClientFailure` never throws, so callers stay unblocked.
 */
export function trackClientFlowFailure(flow: ClientFlow, reason: string, httpStatus?: number): void {
  Telemetry.trackClientFailure({
    surface: clientSurfaceFromEnv(),
    flow,
    reason: sanitizeClientFailureReason(reason),
    ...(httpStatus === undefined ? {} : { http_status: httpStatus }),
  })
}

/** The managed wire's `pending` marker means a sign-in owns the account, not a settled failure. */
export function failureReasonForError(error: string): string {
  return error === "pending" ? "sign_in_in_progress" : error
}

/**
 * Why a managed catalog read cannot run. A `pending` account is mid-sign-in and a
 * versionless `signed_in` state is a broken local store; neither is a signed-out user.
 */
export function catalogFailureReason(state: { state: string; reason?: string }): string {
  if (state.state === "failed") return state.reason ?? "unknown"
  if (state.state === "pending") return "sign_in_in_progress"
  if (state.state === "signed_in") return "store_inconsistent"
  return "signed_out"
}

const accountContextReasons: Record<string, string> = {
  // Mirrors `blockedContextReasons` in account/serve.ts: the account context exists but work is blocked.
  organization_access_blocked: "organization_access_blocked",
  organization_locked: "organization_access_blocked",
  locked_organization_access_blocked: "organization_access_blocked",
  personal_account_disabled: "organization_access_blocked",
  lock_conflict: "organization_access_blocked",
  locked_elsewhere: "organization_access_blocked",
  credential_rejected: "unauthorized",
  policy_unauthorized: "unauthorized",
  context_unavailable: "unavailable",
  policy_unavailable: "unavailable",
  execution_unavailable: "unavailable",
  credential_scope_mismatch: "account_mismatch",
  session_scope_changed: "account_mismatch",
  session_scope_unknown: "account_mismatch",
  context_changed: "account_mismatch",
  organization_unknown: "account_mismatch",
  context_invalid: "invalid_response",
  policy_invalid: "invalid_response",
  policy_update_required: "invalid_response",
}

/** Account-context denial reasons, reduced to the telemetry allowlist without the denial message. */
export function accountContextFailureReason(reason: string): string {
  return accountContextReasons[reason] ?? reason
}
