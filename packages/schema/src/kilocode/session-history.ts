export * as KiloSessionHistoryRpc from "./session-history.js"

import { Schema } from "effect"
import { Rpc } from "../rpc.js"
import { optional } from "../schema.js"
import { Failure } from "./session-sync.js"

const portable = Schema.toStandardSchemaV1
const errors = { failed: portable(Failure) }

export const List = Schema.Struct({
  directory: Schema.String,
  scope: optional(Schema.String),
  cursor: optional(Schema.String),
})
export const Selection = Schema.Struct({ directory: Schema.String, sessionID: Schema.String, scope: Schema.String })
export const Summary = Schema.Struct({ sessionID: Schema.String, title: Schema.String, updatedAt: Schema.Number })
export const Page = Schema.Struct({
  scope: Schema.String,
  sessions: Schema.Array(Summary),
  nextCursor: optional(Schema.String),
})
export const Message = Schema.Struct({ role: Schema.Literals(["user", "assistant"]), text: Schema.String })
export const Preview = Schema.Struct({ messages: Schema.Array(Message) })
export const Definition = Rpc.define({
  id: "kilocode.session-history",
  methods: {
    list: { input: portable(List), output: portable(Page), errors },
    preview: { input: portable(Selection), output: portable(Preview), errors },
    continueLocal: {
      input: portable(Selection),
      output: portable(Schema.Struct({ sessionID: Schema.String })),
      errors,
    },
  },
  events: {},
})
