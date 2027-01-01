export * as Permission from "./permission.js"

import { Schema } from "effect"
import { optional } from "./schema.js"
import { ephemeral, inventory } from "./event.js"
import { ascending } from "./identifier.js"
import { SessionID } from "./session-id.js"
import { statics } from "./schema.js"

export const ID = Schema.String.check(Schema.isStartingWith("per")).pipe(
  Schema.brand("Permission.ID"),
  Schema.annotate({ identifier: "Permission.ID" }),
  statics((schema) => ({ create: (id?: string) => schema.make(id ?? "per_" + ascending()) })),
)
export type ID = typeof ID.Type

export const Source = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("tool"),
    messageID: Schema.String,
    id: Schema.String,
  }),
]).annotate({ identifier: "Permission.Source" })
export type Source = typeof Source.Type

// kilocode_change start - coarse approval provenance, capabilities, and refusal reasons for managed policy
export const ApprovalCause = Schema.Literals(["organization-policy", "organization-manual", "local"]).annotate({
  identifier: "Permission.ApprovalCause",
})
export type ApprovalCause = typeof ApprovalCause.Type

export const ApprovalCapabilities = Schema.Struct({
  /** The approval must be answered by a person through an interactive reply. */
  human: Schema.Boolean,
  /** A one-time approval is available. */
  once: Schema.Boolean,
  /** A persistent "always" approval is available. */
  always: Schema.Boolean,
  /** The approval carries a managed revision and is revalidated before execution. */
  revalidate: Schema.Boolean,
}).annotate({ identifier: "Permission.ApprovalCapabilities" })
export interface ApprovalCapabilities extends Schema.Schema.Type<typeof ApprovalCapabilities> {}

export const Approval = Schema.Struct({
  cause: ApprovalCause,
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).pipe(optional),
  capabilities: ApprovalCapabilities,
}).annotate({ identifier: "Permission.Approval" })
export interface Approval extends Schema.Schema.Type<typeof Approval> {}

export const RefusalReason = Schema.Literals([
  "organization-policy",
  "organization-unavailable",
  "policy-changed",
  "interactive-required",
  "approval-required",
  "one-time-only",
]).annotate({ identifier: "Permission.RefusalReason" })
export type RefusalReason = typeof RefusalReason.Type
// kilocode_change end

const RequestFields = {
  sessionID: SessionID,
  action: Schema.String,
  resources: Schema.Array(Schema.String),
  save: Schema.Array(Schema.String).pipe(optional),
  metadata: Schema.Record(Schema.String, Schema.Unknown).pipe(optional),
  source: Source.pipe(optional),
  message: Schema.String.pipe(optional),
}

export const Request = Schema.Struct({
  id: ID,
  ...RequestFields,
  approval: Approval.pipe(optional), // kilocode_change - server-assigned, never ask input
}).annotate({ identifier: "Permission.Request" })
export interface Request extends Schema.Schema.Type<typeof Request> {}

export const Reply = Schema.Literals(["once", "always", "reject"]).annotate({ identifier: "Permission.Reply" })
export type Reply = typeof Reply.Type

const Asked = ephemeral({ type: "permission.asked", schema: Request.fields })
const Replied = ephemeral({
  type: "permission.replied",
  schema: {
    sessionID: SessionID,
    requestID: ID,
    reply: Reply,
  },
})
export const Event = { Asked, Replied, Definitions: inventory(Asked, Replied) }

export const Effect = Schema.Literals(["allow", "deny", "ask"]).annotate({ identifier: "Permission.Effect" })
export type Effect = typeof Effect.Type

export interface Rule extends Schema.Schema.Type<typeof Rule> {}
export const Rule = Schema.Struct({
  action: Schema.String,
  resource: Schema.String,
  effect: Effect,
}).annotate({ identifier: "Permission.Rule" })

export const Ruleset = Schema.Array(Rule).annotate({ identifier: "Permission.Ruleset" })
export type Ruleset = typeof Ruleset.Type
