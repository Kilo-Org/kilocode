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
export const ManagedFailureReason = Schema.Literals(["rate_limited"])
export type ManagedFailureReason = typeof ManagedFailureReason.Type

/**
 * A managed integration's typed authorization failure. The reason and retry hint are closed and bounded, and the
 * raw cause stays in-process: `message` never echoes provider text.
 */
export class ManagedFailure extends Schema.TaggedError<ManagedFailure>()("Integration.ManagedFailure", {
  cause: Schema.Defect(),
  reason: Schema.optionalKey(ManagedFailureReason),
  retryAfterSeconds: Schema.optionalKey(Schema.Int),
}) {
  override get message() {
    return this.reason === "rate_limited"
      ? "Kilo rate limited this account request; retry later."
      : "Managed integration authorization failed"
  }
}
// kilocode_change end
