import { Schema } from "effect"

const UnavailableReason = Schema.Literals(["context_unavailable", "context_invalid", "credential_rejected"])

export const AccountReason = Schema.Union([
  UnavailableReason,
  Schema.Literals([
    "locked_elsewhere",
    "lock_conflict",
    "organization_locked",
    "locked_organization_access_blocked",
    "personal_account_disabled",
    "organization_unknown",
    "organization_access_blocked",
    "credential_scope_mismatch",
    "context_changed",
    "policy_unavailable",
    "policy_unauthorized",
    "policy_invalid",
    "policy_update_required",
    "session_scope_changed",
    "session_scope_unknown",
    "execution_unavailable",
  ]),
]).annotate({ identifier: "KiloAccountReason" })
export type AccountReason = typeof AccountReason.Type

const Organizations = {
  organizations: Schema.Array(Schema.Struct({ id: Schema.String, managed: Schema.Boolean })),
  hasPersonalAccount: Schema.Boolean,
}

export const ClientContext = Schema.Union([
  Schema.Struct({ status: Schema.Literal("available"), ...Organizations, lockedOrganizationId: Schema.Null }),
  Schema.Struct({
    status: Schema.Literal("available"),
    ...Organizations,
    lockedOrganizationId: Schema.String,
    lockedOrganization: Schema.Struct({
      name: Schema.String,
      status: Schema.Literals(["available", "access_blocked"]),
    }),
  }),
  Schema.Struct({
    status: Schema.Literal("locked_elsewhere"),
    reason: Schema.Literal("locked_elsewhere"),
    message: Schema.String,
  }),
  Schema.Struct({
    status: Schema.Literal("conflict"),
    reason: Schema.Literal("lock_conflict"),
    message: Schema.String,
    organizations: Schema.optional(Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String }))),
  }),
  Schema.Struct({
    status: Schema.Literal("unavailable"),
    reason: UnavailableReason,
    message: Schema.String,
  }),
]).annotate({ identifier: "KiloClientContext" })

const Fields = {
  reason: AccountReason,
  message: Schema.String,
  context: Schema.optional(ClientContext),
}

export const WorkDenied = Schema.Struct(Fields).annotate({ identifier: "KiloWorkDenied" })
export type WorkDenied = typeof WorkDenied.Type

export class AccountContextError extends Schema.ErrorClass<AccountContextError>("KiloAccountContextError")(Fields, {
  httpApiStatus: 409,
}) {}

export class PromptAccountContextError extends Schema.TaggedErrorClass<PromptAccountContextError>()(
  "KiloPromptAccountContextError",
  Fields,
  { httpApiStatus: 409 },
) {}
