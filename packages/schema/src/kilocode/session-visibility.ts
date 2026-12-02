import { Schema } from "effect"
import { NonNegativeInt, optional } from "../schema"

export const SessionVisibility = Schema.Union([
  Schema.Struct({ status: Schema.Literal("visible"), expiresAt: optional(NonNegativeInt) }),
  Schema.Struct({ status: Schema.Literal("restricted") }),
  Schema.Struct({ status: Schema.Literal("unavailable") }),
]).annotate({ identifier: "SessionDollarVisibility" })

export type SessionVisibility = typeof SessionVisibility.Type
