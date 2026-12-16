import { SessionID } from "@opencode/schema/session-id"
import { Schema } from "effect"
import { record } from "./review-comments"

const message = Schema.Struct({
  from: SessionID,
  to: SessionID,
  fromLabel: Schema.optional(Schema.String),
  toLabel: Schema.optional(Schema.String),
  body: Schema.String.check(Schema.isPattern(/\S/)),
  event: Schema.Boolean,
  independent: Schema.optional(Schema.Boolean),
})
export type EpicMessage = typeof message.Type
const isBatch = Schema.is(Schema.NonEmptyArray(message))

/** Only replace a prompt when the entire batch can be displayed. */
export function epicMessages(metadata: unknown, description?: string) {
  const data = record(metadata)
  const rows = data?.source === "agent-manager" && description
    ? [{ from: data.sourceSessionID, to: data.targetSessionID, body: description, event: false, independent: true }]
    : data?.["kilo.epicMessages"]
  return rows && isBatch(rows) ? rows : undefined
}
