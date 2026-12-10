export * as KiloReviewRpc from "./review.js"

import { Schema } from "effect"
import { Model } from "../model.js"
import { Rpc } from "../rpc.js"
import { optional } from "../schema.js"
import { SessionID } from "../session-id.js"

const portable = Schema.toStandardSchemaV1

export const BatchStatus = Schema.Literals(["pending", "running", "done", "timeout", "error", "cancelled"]).annotate({
  identifier: "KiloReview.BatchStatus",
})
export type BatchStatus = typeof BatchStatus.Type

export const MIN_PARALLELISM = 1
export const MAX_PARALLELISM = 64
export const DEFAULT_PARALLELISM = 16

export const Parallelism = Schema.Int.check(
  Schema.isBetween({ minimum: MIN_PARALLELISM, maximum: MAX_PARALLELISM }),
).annotate({
  identifier: "KiloReview.Parallelism",
  description: `Maximum number of review sub-agents to run in parallel (${MIN_PARALLELISM}-${MAX_PARALLELISM}, default: ${DEFAULT_PARALLELISM})`,
})
export type Parallelism = typeof Parallelism.Type

export interface Config extends Schema.Schema.Type<typeof Config> {}
export const Config = Schema.Struct({
  parallelism: Parallelism.pipe(optional).annotate({
    description: `Maximum number of review sub-agents to run in parallel (${MIN_PARALLELISM}-${MAX_PARALLELISM}, default: ${DEFAULT_PARALLELISM})`,
  }),
}).annotate({ identifier: "KiloReview.Config" })

export interface HunkSummary extends Schema.Schema.Type<typeof HunkSummary> {}
export const HunkSummary = Schema.Struct({
  id: Schema.String,
  file: Schema.String,
  range: Schema.String,
  symbol: Schema.String.pipe(optional),
  provenance: Schema.String,
  echoCount: Schema.Int.pipe(optional),
}).annotate({ identifier: "KiloReview.HunkSummary" })

export const SummaryEdgeKind = Schema.Literals(["def-use", "same-function", "rename"]).annotate({
  identifier: "KiloReview.SummaryEdgeKind",
})
export type SummaryEdgeKind = typeof SummaryEdgeKind.Type
export const isSummaryEdgeKind = Schema.is(SummaryEdgeKind)

export interface EdgeSummary extends Schema.Schema.Type<typeof EdgeSummary> {}
export const EdgeSummary = Schema.Struct({
  from: Schema.String,
  to: Schema.String,
  kind: SummaryEdgeKind,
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
  reviewParallelism: Schema.NullOr(Parallelism),
}).annotate({ identifier: "KiloReview.ReviewSettings" })

export interface GetSettingsInput extends Schema.Schema.Type<typeof GetSettingsInput> {}
export const GetSettingsInput = Schema.Struct({}).annotate({ identifier: "KiloReview.GetSettingsInput" })

export interface SetSettingsInput extends Schema.Schema.Type<typeof SetSettingsInput> {}
export const SetSettingsInput = Schema.Struct({
  autoReviewEnabled: Schema.Boolean.pipe(optional),
  reviewModel: Schema.NullOr(Model.Ref).pipe(optional),
  autoReviewModel: Schema.NullOr(Model.Ref).pipe(optional),
  reviewParallelism: Schema.NullOr(Parallelism).pipe(optional),
}).annotate({ identifier: "KiloReview.SetSettingsInput" })

export const ReviewKind = Schema.Literals(["manual", "autoreview"]).annotate({
  identifier: "KiloReview.ReviewKind",
})
export type ReviewKind = typeof ReviewKind.Type

export const ReviewPhase = Schema.Literals(["preparing", "running"]).annotate({
  identifier: "KiloReview.ReviewPhase",
})
export type ReviewPhase = typeof ReviewPhase.Type

export interface ReviewStatus extends Schema.Schema.Type<typeof ReviewStatus> {}
export const ReviewStatus = Schema.Struct({
  active: Schema.Boolean,
  kind: Schema.NullOr(ReviewKind),
  phase: Schema.NullOr(ReviewPhase),
  reviewId: Schema.NullOr(Schema.String),
  completedBatches: Schema.Int,
  totalBatches: Schema.Int,
}).annotate({ identifier: "KiloReview.ReviewStatus" })

export interface GetStatusInput extends Schema.Schema.Type<typeof GetStatusInput> {}
export const GetStatusInput = Schema.Struct({
  sessionID: SessionID,
}).annotate({ identifier: "KiloReview.GetStatusInput" })

export interface CancelInput extends Schema.Schema.Type<typeof CancelInput> {}
export const CancelInput = Schema.Struct({
  sessionID: SessionID,
}).annotate({ identifier: "KiloReview.CancelInput" })

export interface CancelOutput extends Schema.Schema.Type<typeof CancelOutput> {}
export const CancelOutput = Schema.Struct({
  cancelled: Schema.Boolean,
}).annotate({ identifier: "KiloReview.CancelOutput" })

export interface StatusUpdated extends Schema.Schema.Type<typeof StatusUpdated> {}
export const StatusUpdated = Schema.Struct({
  sessionID: SessionID,
  status: ReviewStatus,
}).annotate({ identifier: "KiloReview.StatusUpdated" })

export interface BatchUpdated extends Schema.Schema.Type<typeof BatchUpdated> {}
export const BatchUpdated = Schema.Struct({
  sessionID: SessionID,
  reviewId: Schema.String,
  batchId: Schema.String,
  status: BatchStatus,
  findingsCount: Schema.Int,
  updatedAt: Schema.Int,
}).annotate({ identifier: "KiloReview.BatchUpdated" })

export interface GraphCancelled extends Schema.Schema.Type<typeof GraphCancelled> {}
export const GraphCancelled = Schema.Struct({
  sessionID: SessionID,
  reviewId: Schema.String,
  updatedAt: Schema.Int,
}).annotate({ identifier: "KiloReview.GraphCancelled" })

export function formatModelRef(
  ref: { readonly providerID: string; readonly id: string; readonly variant?: string } | null | undefined,
  fallbackLabel = "default",
) {
  if (!ref) return fallbackLabel
  return ref.variant && ref.variant !== "default"
    ? `${ref.providerID}/${ref.id}#${ref.variant}`
    : `${ref.providerID}/${ref.id}`
}

export const Definition = Rpc.define({
  id: "kilocode.review",
  methods: {
    getGraph: {
      input: portable(GetGraphInput),
      output: portable(NullableGraphSummary),
      errors: {},
    },
    getStatus: {
      input: portable(GetStatusInput),
      output: portable(ReviewStatus),
      errors: {},
    },
    cancel: {
      input: portable(CancelInput),
      output: portable(CancelOutput),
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
    batchUpdated: { schema: portable(BatchUpdated) },
    graphCancelled: { schema: portable(GraphCancelled) },
    statusUpdated: { schema: portable(StatusUpdated) },
    settingsUpdated: { schema: portable(ReviewSettings) },
  },
})
