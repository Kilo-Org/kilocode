export * as KiloReviewRpc from "./review.js"

import { Schema } from "effect"
import { Model } from "../model.js"
import { Rpc } from "../rpc.js"
import { optional } from "../schema.js"
import { SessionID } from "../session-id.js"

const portable = Schema.toStandardSchemaV1

export const BatchStatus = Schema.Literals(["pending", "running", "done", "timeout", "error"]).annotate({
  identifier: "KiloReview.BatchStatus",
})
export type BatchStatus = typeof BatchStatus.Type

export interface HunkSummary extends Schema.Schema.Type<typeof HunkSummary> {}
export const HunkSummary = Schema.Struct({
  id: Schema.String,
  file: Schema.String,
  range: Schema.String,
  symbol: Schema.String.pipe(optional),
  provenance: Schema.String,
  echoCount: Schema.Int.pipe(optional),
}).annotate({ identifier: "KiloReview.HunkSummary" })

export interface EdgeSummary extends Schema.Schema.Type<typeof EdgeSummary> {}
export const EdgeSummary = Schema.Struct({
  from: Schema.String,
  to: Schema.String,
  kind: Schema.String,
  symbol: Schema.String.pipe(optional),
  targetBatch: Schema.String.pipe(optional),
  targetFile: Schema.String.pipe(optional),
}).annotate({ identifier: "KiloReview.EdgeSummary" })

export interface CallerSummary extends Schema.Schema.Type<typeof CallerSummary> {}
export const CallerSummary = Schema.Struct({
  file: Schema.String,
  line: Schema.Int,
  symbol: Schema.String,
}).annotate({ identifier: "KiloReview.CallerSummary" })

export interface BatchSummary extends Schema.Schema.Type<typeof BatchSummary> {}
export const BatchSummary = Schema.Struct({
  id: Schema.String,
  files: Schema.Array(Schema.String),
  isPureEcho: Schema.Boolean,
  status: BatchStatus,
  findingsCount: Schema.Int,
  hunks: Schema.Array(HunkSummary),
  edges: Schema.Array(EdgeSummary),
  callers: Schema.Array(CallerSummary),
  totalCallers: Schema.Int,
}).annotate({ identifier: "KiloReview.BatchSummary" })

export interface GraphStats extends Schema.Schema.Type<typeof GraphStats> {}
export const GraphStats = Schema.Struct({
  files: Schema.Int,
  hunks: Schema.Int,
  batches: Schema.Int,
  externalCallers: Schema.Int,
}).annotate({ identifier: "KiloReview.GraphStats" })

export interface GraphSummary extends Schema.Schema.Type<typeof GraphSummary> {}
export const GraphSummary = Schema.Struct({
  sessionID: SessionID,
  reviewId: Schema.String,
  title: Schema.String,
  markdown: Schema.String,
  mermaid: Schema.String,
  batches: Schema.Array(BatchSummary).pipe(optional),
  stats: GraphStats,
  updatedAt: Schema.Number,
}).annotate({ identifier: "KiloReview.GraphSummary" })

export const NullableGraphSummary = Schema.NullOr(GraphSummary)
export type NullableGraphSummary = typeof NullableGraphSummary.Type

export interface GetGraphInput extends Schema.Schema.Type<typeof GetGraphInput> {}
export const GetGraphInput = Schema.Struct({
  sessionID: SessionID,
}).annotate({ identifier: "KiloReview.GetGraphInput" })

export interface GraphUpdated extends Schema.Schema.Type<typeof GraphUpdated> {}
export const GraphUpdated = Schema.Struct({
  sessionID: SessionID,
  graph: NullableGraphSummary,
}).annotate({ identifier: "KiloReview.GraphUpdated" })

export interface ReviewSettings extends Schema.Schema.Type<typeof ReviewSettings> {}
export const ReviewSettings = Schema.Struct({
  autoReviewEnabled: Schema.Boolean,
  reviewModel: Schema.NullOr(Model.Ref),
  autoReviewModel: Schema.NullOr(Model.Ref),
}).annotate({ identifier: "KiloReview.ReviewSettings" })

export interface GetSettingsInput extends Schema.Schema.Type<typeof GetSettingsInput> {}
export const GetSettingsInput = Schema.Struct({}).annotate({ identifier: "KiloReview.GetSettingsInput" })

export interface SetSettingsInput extends Schema.Schema.Type<typeof SetSettingsInput> {}
export const SetSettingsInput = Schema.Struct({
  autoReviewEnabled: Schema.Boolean.pipe(optional),
  reviewModel: Schema.NullOr(Model.Ref).pipe(optional),
  autoReviewModel: Schema.NullOr(Model.Ref).pipe(optional),
}).annotate({ identifier: "KiloReview.SetSettingsInput" })

export const Definition = Rpc.define({
  id: "kilocode.review",
  methods: {
    getGraph: {
      input: portable(GetGraphInput),
      output: portable(NullableGraphSummary),
      errors: {},
    },
    getSettings: {
      input: portable(GetSettingsInput),
      output: portable(ReviewSettings),
      errors: {},
    },
    setSettings: {
      input: portable(SetSettingsInput),
      output: portable(ReviewSettings),
      errors: {},
    },
  },
  events: {
    graphUpdated: { schema: portable(GraphUpdated) },
    settingsUpdated: { schema: portable(ReviewSettings) },
  },
})
