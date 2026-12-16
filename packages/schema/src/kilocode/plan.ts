export * as KiloPlanRpc from "./plan.js"

import { Schema } from "effect"
import { Rpc } from "../rpc.js"
import { SessionID } from "../session-id.js"

/** The viewer can verify one shared plan, without granting access to the owner's checkout. */
export const Definition = Rpc.define({
  id: "kilocode.plan",
  methods: {
    shared: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ sessionID: SessionID })),
      output: Schema.toStandardSchemaV1(Schema.NullOr(Schema.Struct({ owner: SessionID, path: Schema.String }))),
    },
  },
  events: {},
})
