export * as Integration from "./integration.js"

import { Schema } from "effect"
import { optional } from "./schema.js"
import { ephemeral, inventory } from "./event.js"
import { Connection } from "./connection.js"
import { ascending } from "./identifier.js"
import { statics } from "./schema.js"
import { IntegrationID, IntegrationMethodID } from "./integration-id.js"
import { Form } from "./form.js"

export const ID = IntegrationID
export type ID = typeof ID.Type

export const MethodID = IntegrationMethodID
export type MethodID = typeof MethodID.Type

export interface OAuthMethod extends Schema.Schema.Type<typeof OAuthMethod> {}
export const OAuthMethod = Schema.Struct({
  id: MethodID,
  type: Schema.Literal("oauth"),
  label: Schema.String,
  form: optional(Form.Fields),
}).annotate({ identifier: "Integration.OAuthMethod" })

export interface CommandMethod extends Schema.Schema.Type<typeof CommandMethod> {}
export const CommandMethod = Schema.Struct({
  id: MethodID,
  type: Schema.Literal("command"),
  label: Schema.String,
  command: Schema.Array(Schema.String),
}).annotate({ identifier: "Integration.CommandMethod" })

export interface KeyMethod extends Schema.Schema.Type<typeof KeyMethod> {}
export const KeyMethod = Schema.Struct({
  type: Schema.Literal("key"),
  label: optional(Schema.String),
  form: optional(Form.Fields),
}).annotate({ identifier: "Integration.KeyMethod" })

/** Saves a reference to credentials managed outside opencode, configured by the form answers. */
export interface ExternalMethod extends Schema.Schema.Type<typeof ExternalMethod> {}
export const ExternalMethod = Schema.Struct({
  id: MethodID,
  type: Schema.Literal("external"),
  label: Schema.String,
  form: optional(Form.Fields),
}).annotate({ identifier: "Integration.ExternalMethod" })

export interface EnvMethod extends Schema.Schema.Type<typeof EnvMethod> {}
export const EnvMethod = Schema.Struct({
  type: Schema.Literal("env"),
  names: Schema.Array(Schema.String),
}).annotate({ identifier: "Integration.EnvMethod" })

export const Method = Schema.Union([OAuthMethod, CommandMethod, KeyMethod, ExternalMethod, EnvMethod])
  .pipe(Schema.toTaggedUnion("type"))
  .annotate({ identifier: "Integration.Method" })
export type Method = typeof Method.Type

const Updated = ephemeral({
  type: "integration.updated",
  schema: {},
})
export const Event = { Updated, Definitions: inventory(Updated) }

export interface Ref extends Schema.Schema.Type<typeof Ref> {}
export const Ref = Schema.Struct({
  id: ID,
  name: Schema.String,
  metadata: optional(Schema.Record(Schema.String, Schema.Any)),
}).annotate({ identifier: "Integration.Ref" })

export const Info = Schema.Struct({
  id: ID,
  name: Schema.String,
  metadata: optional(Schema.Record(Schema.String, Schema.Any)),
  methods: Schema.Array(Method),
  connections: Schema.Array(Connection.Info),
}).annotate({ identifier: "Integration.Info" })
export interface Info extends Schema.Schema.Type<typeof Info> {}

export const AttemptID = Schema.String.pipe(
  Schema.brand("Integration.AttemptID"),
  Schema.annotate({ identifier: "Integration.AttemptID" }),
  statics((schema) => ({ create: () => schema.make("con_" + ascending()) })),
)
export type AttemptID = typeof AttemptID.Type

const AttemptTime = Schema.Struct({
  created: Schema.Number,
  expires: Schema.Number,
})

export class Attempt extends Schema.Class<Attempt>("Integration.Attempt")({
  attemptID: AttemptID,
  url: Schema.String,
  instructions: Schema.String,
  mode: Schema.Literals(["auto", "code"]),
  /** An `auto` attempt also accepts the redirect URL pasted from the browser as its `code`. */
  paste: Schema.optionalKey(Schema.Literal(true)),
  time: AttemptTime,
}) {}

// kilocode_change start - managed-account: a held managed attempt awaiting the user's confirmation
/** The issuer-verified account a held managed reconnect would attach; recognition fields only. */
export const ManagedConfirmation = Schema.Struct({
  displayName: Schema.String,
  email: Schema.String,
  name: Schema.optionalKey(Schema.String),
}).annotate({ identifier: "Integration.ManagedConfirmation" })
export type ManagedConfirmation = typeof ManagedConfirmation.Type

/** The confirmed hold; never carries a subject or grant material. */
export const Confirmation = Schema.Struct({
  displayName: Schema.String,
  confirmationRequired: Schema.Literal(false),
}).annotate({ identifier: "Integration.Confirmation" })
export type Confirmation = typeof Confirmation.Type
// kilocode_change end

// kilocode_change start - both runtime OpenAPI profiles derive from the same status schemas
const pendingAttempt = Schema.Struct({ status: Schema.Literal("pending"), time: AttemptTime })
const terminalAttempts = [
  Schema.Struct({ status: Schema.Literal("complete"), time: AttemptTime }),
  Schema.Struct({ status: Schema.Literal("failed"), message: Schema.String, time: AttemptTime }),
  Schema.Struct({ status: Schema.Literal("expired"), time: AttemptTime }),
] as const
export const LegacyAttemptStatus = Schema.Union([pendingAttempt, ...terminalAttempts])
  .pipe(Schema.toTaggedUnion("status"))
export const AttemptStatus = Schema.Union([
  pendingAttempt,
  Schema.Struct({ status: Schema.Literal("confirm"), confirmation: ManagedConfirmation, time: AttemptTime }),
  ...terminalAttempts,
])
  .pipe(Schema.toTaggedUnion("status"))
  .annotate({ identifier: "Integration.AttemptStatus" })
// kilocode_change end
export type AttemptStatus = typeof AttemptStatus.Type

export interface CommandAttempt extends Schema.Schema.Type<typeof CommandAttempt> {}
export const CommandAttempt = Schema.Struct({
  attemptID: AttemptID,
  time: AttemptTime,
}).annotate({ identifier: "Integration.CommandAttempt" })

export const CommandAttemptStatus = Schema.Union([
  Schema.Struct({ status: Schema.Literal("pending"), message: optional(Schema.String), time: AttemptTime }),
  Schema.Struct({ status: Schema.Literal("complete"), time: AttemptTime }),
  Schema.Struct({ status: Schema.Literal("failed"), message: Schema.String, time: AttemptTime }),
  Schema.Struct({ status: Schema.Literal("expired"), time: AttemptTime }),
])
  .pipe(Schema.toTaggedUnion("status"))
  .annotate({ identifier: "Integration.CommandAttemptStatus" })
export type CommandAttemptStatus = typeof CommandAttemptStatus.Type

// kilocode_change start - managed-account: closed, structurally safe managed authorization failure
export const ManagedFailureReason = Schema.Literals([
  "already_signed_in",
  "account_busy",
  "account_mismatch",
  "sign_in_in_progress",
  "cancelled",
  "cleanup_pending",
  "rate_limited",
  "denied",
  "expired",
  "inactive",
  "invalid_request",
  "revocation_pending",
  "reauthorize_required",
  "store_unavailable",
  "not_available_in_this_mode",
  "unavailable",
])
export type ManagedFailureReason = typeof ManagedFailureReason.Type

/** The one fixed user-facing message per closed reason; the wire and the logs never carry provider text. */
export const ManagedFailureMessage: Record<ManagedFailureReason, string> = {
  already_signed_in: "A Kilo personal account is already signed in.",
  account_busy: "Another Kilo account operation is in progress.",
  account_mismatch: "That Kilo account is not the account this profile expects.",
  sign_in_in_progress: "A Kilo sign-in is already in progress.",
  cancelled: "The Kilo account operation was cancelled.",
  cleanup_pending: "Kilo is signed in, but the old Kilo token could not be removed; retry to finish.",
  rate_limited: "Kilo rate limited this account request; retry later.",
  denied: "The Kilo sign-in was denied.",
  expired: "The Kilo sign-in expired.",
  inactive: "Not signed in to the Kilo personal account.",
  invalid_request: "The Kilo account request was rejected.",
  revocation_pending: "Kilo sign-out is pending; retry the sign-out.",
  reauthorize_required: "Kilo Gateway authorization expired; sign out of Kilo and sign in again.",
  store_unavailable: "The Kilo account store is unavailable.",
  not_available_in_this_mode: "Not available in the managed account mode.",
  unavailable: "The Kilo account operation failed.",
}

/** Allowlisted, actionable detail a managed failure can carry; its fixed copy replaces the reason's. */
export const ManagedFailureDetail = Schema.Literals(["grant_limit"])
export type ManagedFailureDetail = typeof ManagedFailureDetail.Type

export const ManagedFailureDetailMessage: Record<ManagedFailureDetail, string> = {
  grant_limit:
    "Too many active Kilo sign-ins for this app. Disconnect an existing sign-in from your Kilo profile and retry.",
}

/**
 * A managed integration's typed authorization failure. The reason, detail and retry hint are closed and bounded, and
 * the raw cause stays in-process: `message` never echoes provider text.
 */
export class ManagedFailure extends Schema.TaggedError<ManagedFailure>()("Integration.ManagedFailure", {
  cause: Schema.Defect(),
  reason: Schema.optionalKey(ManagedFailureReason),
  detail: Schema.optionalKey(ManagedFailureDetail),
  retryAfterSeconds: Schema.optionalKey(Schema.Int),
}) {
  override get message() {
    if (this.detail !== undefined) return ManagedFailureDetailMessage[this.detail]
    return this.reason === undefined ? "Managed integration authorization failed" : ManagedFailureMessage[this.reason]
  }
}
// kilocode_change end
