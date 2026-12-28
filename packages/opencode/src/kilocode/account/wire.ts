import { Schema } from "effect"

export const AccountFailureReason = Schema.Literals([
  "already_signed_in",
  "account_busy",
  "account_mismatch",
  "browser_unavailable",
  "cancelled",
  "denied",
  "expired",
  "inactive",
  "invalid_request",
  "revocation_pending",
  "store_inconsistent",
  "store_prerequisite_absent",
  "store_unavailable",
  "unavailable",
  "sign_in_in_progress",
  "not_available_in_this_mode",
  "organization_access_blocked",
  "rate_limited",
  "reconnect_required",
])
export type AccountFailureReason = typeof AccountFailureReason.Type

export const MAX_RETRY_AFTER_SECONDS = 600
export const RetryAfterSeconds = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_RETRY_AFTER_SECONDS }))

export const AccountState = Schema.Union([
  Schema.Struct({ state: Schema.Literal("pending") }),
  Schema.Struct({
    state: Schema.Literal("signed_in"),
    displayName: Schema.String,
    version: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({ state: Schema.Literal("signed_out"), version: Schema.optionalKey(Schema.Null) }),
  Schema.Struct({
    state: Schema.Literal("failed"),
    reason: AccountFailureReason,
    retryAfterSeconds: Schema.optional(RetryAfterSeconds),
    version: Schema.optionalKey(Schema.Null),
  }),
])
export type AccountState = typeof AccountState.Type

export class AccountUnavailable extends Schema.ErrorClass<AccountUnavailable>("KiloAccountUnavailable")(
  { error: Schema.Literal("not_available_in_this_mode") },
  { httpApiStatus: 403 },
) {}

export class ManagedAccountApiError extends Schema.ErrorClass<ManagedAccountApiError>("KiloManagedAccountError")(
  {
    error: Schema.Union([AccountFailureReason, Schema.Literal("pending")]),
    retryAfterSeconds: Schema.optional(RetryAfterSeconds),
    message: Schema.optional(Schema.String),
  },
  { httpApiStatus: 409 },
) {}

/**
 * The host-facing reconnect projection. It carries only what the user recognizes (email and display name); the
 * issuer subject stays private to the managed account store.
 */
export const ReconnectCompletion = Schema.Struct({
  displayName: Schema.String,
  account: Schema.Struct({ email: Schema.String, name: Schema.NullOr(Schema.String) }),
  confirmationRequired: Schema.Boolean,
})
export type ReconnectCompletion = typeof ReconnectCompletion.Type
