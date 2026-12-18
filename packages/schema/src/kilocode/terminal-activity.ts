export * as KiloTerminalActivityRpc from "./terminal-activity.js"

import { Schema } from "effect"
import { Rpc } from "../rpc.js"

export const State = Schema.Literals(["idle", "busy", "waiting", "retry", "error", "done"])
export type State = typeof State.Type

export const Definition = Rpc.define({
  id: "kilocode.terminal-activity",
  methods: {
    // Returns non-idle activity only for PTYs owned by the request Location.
    snapshot: {
      input: Schema.toStandardSchemaV1(
        Schema.Struct({ ids: Schema.Array(Schema.String).check(Schema.isMaxLength(100)) }),
      ),
      output: Schema.toStandardSchemaV1(Schema.Record(Schema.String, State)),
    },
  },
  events: {},
})
