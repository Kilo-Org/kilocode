export * as KiloRetentionRpc from "./retention.js"

import { Schema } from "effect"
import { Rpc } from "../rpc.js"
import { optional } from "../schema.js"

const counts = { deleted: Schema.Int, skippedActive: Schema.Int, failed: Schema.Int }
export const Result = Schema.Struct({
  ...counts,
  at: Schema.Number,
  scanned: Schema.Int,
  durationMs: Schema.Number,
  cancelled: optional(Schema.Boolean),
  reclaimedBytes: optional(Schema.Number),
})
export type Result = typeof Result.Type

const Progress = Schema.Struct({
  ...counts,
  phase: Schema.Literals(["scanning", "deleting", "cancelling"]),
  total: Schema.Int,
  processed: Schema.Int,
})
export type Progress = typeof Progress.Type

export const Status = Schema.Struct({
  policy: Schema.Struct({ enabled: Schema.Boolean, maxAgeDays: Schema.Int }),
  last: optional(Result),
  progress: optional(Progress),
})
export type Status = typeof Status.Type

const portable = Schema.toStandardSchemaV1
const empty = portable(Schema.Struct({}))
export const Definition = Rpc.define({
  id: "kilocode.retention",
  events: {},
  methods: {
    status: { input: empty, output: portable(Status) },
    run: { input: portable(Schema.Struct({ force: optional(Schema.Boolean) })), output: portable(Status) },
    cancel: { input: empty, output: portable(Schema.Struct({ requested: Schema.Boolean })) },
  },
})
