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

/** Account-context denial reasons, reduced to the telemetry allowlist without the denial message. */
export function accountContextFailureReason(reason: string): string {
  if (reason === "locked_organization_access_blocked") return "organization_access_blocked"
  if (reason === "credential_rejected" || reason === "policy_unauthorized") return "unauthorized"
  if (reason === "context_unavailable" || reason === "policy_unavailable" || reason === "execution_unavailable")
    return "unavailable"
  return reason
}
