// kilocode_change - new file
// Managed-wire failure recognition for the Kilo provider dialog.
//
// The managed authorize reply marks every failure with a typed `data.reason`; the legacy wire
// never sets one. That marker identifies a managed response even when the client was not started
// with the old opt-in (an attached TUI talking to a managed server).
import type { AccountFailureReason } from "@/kilocode/account/wire"

// `satisfies` ties this map to the canonical wire union: a reason added or removed there fails
// typecheck here instead of silently falling back to the legacy path.
const MANAGED_FAILURE_REASONS = {
  already_signed_in: true,
  account_busy: true,
  account_mismatch: true,
  browser_unavailable: true,
  cancelled: true,
  denied: true,
  expired: true,
  inactive: true,
  invalid_request: true,
  reconnect_required: true,
  organization_access_blocked: true,
  revocation_pending: true,
  store_inconsistent: true,
  store_prerequisite_absent: true,
  store_unavailable: true,
  unavailable: true,
  sign_in_in_progress: true,
  not_available_in_this_mode: true,
  rate_limited: true,
} satisfies Record<AccountFailureReason, true>

function failureReason(error: unknown): unknown {
  if (typeof error !== "object" || error === null || !("data" in error)) return undefined
  const { data } = error
  if (typeof data !== "object" || data === null || !("reason" in data)) return undefined
  return data.reason
}

function isAccountFailureReason(value: unknown): value is AccountFailureReason {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(MANAGED_FAILURE_REASONS, value)
}

export function isManagedKiloFailure(error: unknown): boolean {
  return isAccountFailureReason(failureReason(error))
}

/**
 * The managed server refuses enrollment from a peer it cannot cancel or confirm for (a remote or
 * port-forwarded attach). The host must run `kilo account login` instead.
 */
export function isNotAvailableInThisMode(error: unknown): boolean {
  return failureReason(error) === "not_available_in_this_mode"
}

/**
 * The managed Kilo wire refuses an authorize request while another attempt owns the sign-in with
 * `sign_in_in_progress`. That refusal belongs to the new attempt, so the caller keeps the running
 * attempt's dialog instead of clearing the stack. The legacy wire never answers this way.
 */
export function isSignInInProgress(error: unknown): boolean {
  return failureReason(error) === "sign_in_in_progress"
}

/**
 * Guidance for an authorize refusal because Kilo Gateway already holds a sign-in, instead of the raw wire error.
 * Undefined for any other failure.
 */
export function alreadySignedInMessage(error: unknown): string | undefined {
  if (failureReason(error) !== "already_signed_in") return undefined
  return "Kilo Gateway is already signed in. Use /teams to switch organizations or /profile to manage your account."
}
