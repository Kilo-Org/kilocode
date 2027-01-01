export * as KiloOrganizationPolicyRpc from "./organization-policy.js"

import { Schema } from "effect"
import { Rpc } from "../rpc.js"
import { optional } from "../schema.js"

// The `kilocode.organization-policy` RPC contract: the settled managed-organization policy state for a location,
// the scoped dollar-visibility decision for a session, and the optional-telemetry gate decision. The organization
// policy plugin in packages/kilo-plugin registers the handlers; clients import this contract from
// `@opencode/schema/kilocode/organization-policy` instead of reimplementing member-scope decisions.
const portable = Schema.toStandardSchemaV1

/** Resolved Client Configuration restrictions of an active managed policy. Neutral false keys are omitted. */
export const Flags = Schema.Struct({
  disableAutoApprove: optional(Schema.Literal(true)),
  disableTelemetry: optional(Schema.Literal(true)),
  hideSessionDollarValues: optional(Schema.Literal(true)),
  disableClientByok: optional(Schema.Literal(true)),
}).annotate({ identifier: "KiloOrganizationPolicy.Flags" })
export type Flags = typeof Flags.Type

export const UnavailableReasons = ["unavailable", "unauthorized", "invalid", "update-required"] as const
export const UnavailableReason = Schema.Literals(UnavailableReasons).annotate({
  identifier: "KiloOrganizationPolicy.UnavailableReason",
})
export type UnavailableReason = typeof UnavailableReason.Type

export const State = Schema.Union([
  Schema.Struct({ status: Schema.Literal("personal") }),
  Schema.Struct({
    status: Schema.Literal("disabled"),
    organizationID: Schema.String,
    revision: Schema.Int,
    unrestricted: Schema.Literal(true),
  }),
  Schema.Struct({
    status: Schema.Literal("active"),
    organizationID: Schema.String,
    revision: Schema.Int,
    unrestricted: Schema.Boolean,
    flags: Flags,
  }),
  Schema.Struct({
    status: Schema.Literal("unavailable"),
    organizationID: Schema.NullOr(Schema.String),
    reason: UnavailableReason,
  }),
]).annotate({ identifier: "KiloOrganizationPolicy.State" })
export type State = typeof State.Type

export const Visibility = Schema.Union([
  Schema.Struct({ status: Schema.Literal("visible"), expiresAt: optional(Schema.Number) }),
  Schema.Struct({ status: Schema.Literal("restricted") }),
  Schema.Struct({ status: Schema.Literal("unavailable") }),
]).annotate({ identifier: "KiloOrganizationPolicy.Visibility" })
export type Visibility = typeof Visibility.Type

export const Telemetry = Schema.Struct({ allowed: Schema.Boolean }).annotate({
  identifier: "KiloOrganizationPolicy.Telemetry",
})
export type Telemetry = typeof Telemetry.Type

const Changed = Schema.Struct({ state: State })

/** Whether dollar amounts may be presented for a scoped visibility decision at `now`. */
export function showsDollars(value: Visibility, now = Date.now()) {
  return value.status === "visible" && (value.expiresAt === undefined || now < value.expiresAt)
}

export const Definition = Rpc.define({
  id: "kilocode.organization-policy",
  methods: {
    /** The settled managed-organization policy state of the location. */
    state: {
      input: portable(Schema.Struct({})),
      output: portable(State),
    },
    /** The dollar-visibility decision for a session's actual organization. */
    visibility: {
      input: portable(Schema.Struct({ sessionID: Schema.String })),
      output: portable(Visibility),
    },
    /** Whether optional telemetry may be captured or exported for the location or a session's scope. */
    telemetry: {
      input: portable(Schema.Struct({ sessionID: optional(Schema.String) })),
      output: portable(Telemetry),
    },
  },
  events: {
    /** The settled policy state changed (including the first publication). */
    changed: { schema: portable(Changed) },
  },
})
