import { Schema } from "effect"

export const AccountFailureReason = Schema.Literals([
  "already_signed_in",
  "account_busy",
  "cancelled",
  "denied",
  "expired",
  "inactive",
  "invalid_request",
  "revocation_pending",
  "store_unavailable",
  "unavailable",
  "sign_in_in_progress",
  "not_available_in_this_mode",
])
export type AccountFailureReason = typeof AccountFailureReason.Type

export const AccountState = Schema.Union([
  Schema.Struct({ state: Schema.Literal("pending") }),
  Schema.Struct({ state: Schema.Literal("signed_in"), displayName: Schema.String }),
  Schema.Struct({ state: Schema.Literal("signed_out") }),
  Schema.Struct({ state: Schema.Literal("failed"), reason: AccountFailureReason }),
])
export type AccountState = typeof AccountState.Type

export class AccountUnavailable extends Schema.ErrorClass<AccountUnavailable>("KiloAccountUnavailable")(
  { error: Schema.Literal("not_available_in_this_mode") },
  { httpApiStatus: 403 },
) {}

export class ManagedAccountApiError extends Schema.ErrorClass<ManagedAccountApiError>("KiloManagedAccountError")(
  { error: Schema.Union([AccountFailureReason, Schema.Literal("pending")]) },
  { httpApiStatus: 409 },
) {}
