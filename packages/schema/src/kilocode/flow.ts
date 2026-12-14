export * as KiloFlowRpc from "./flow.js"

import { Schema } from "effect"
import { Agent } from "../agent.js"
import { ascending } from "../identifier.js"
import { Model } from "../model.js"
import { Permission } from "../permission.js"
import { Project } from "../project.js"
import { Rpc } from "../rpc.js"
import { AbsolutePath, NonNegativeInt, optional, PositiveInt, statics } from "../schema.js"
import { SessionID } from "../session-id.js"

const portable = Schema.toStandardSchemaV1

/** Session metadata key the flow plugin sets on every run Session. */
export const sessionMetadata = "kilocode.flow"

/** How many run records the flow plugin keeps for each of its two kinds, real runs and skipped placeholders. */
export const retainedRuns = 20

export const ID = Schema.String.check(Schema.isStartingWith("flw_")).pipe(
  Schema.brand("KiloFlow.ID"),
  Schema.annotate({ identifier: "KiloFlow.ID" }),
  statics((schema) => ({ create: () => schema.make(`flw_${ascending()}`) })),
)
export type ID = typeof ID.Type

export const RunID = Schema.String.check(Schema.isStartingWith("flr_")).pipe(
  Schema.brand("KiloFlow.RunID"),
  Schema.annotate({ identifier: "KiloFlow.RunID" }),
  statics((schema) => ({ create: () => schema.make(`flr_${ascending()}`) })),
)
export type RunID = typeof RunID.Type

export const Authority = Schema.Struct({ type: Schema.tag("local") }).annotate({ identifier: "KiloFlow.Authority" })
export type Authority = typeof Authority.Type

// kilocode_change start - flows seam: the schedule vocabulary Kilo keeps on the Flow wire
// Backing rows now live in automation, so an id is any string. The trigger, condition and limit shapes stay stable for
// stored Flow records and clients.
export const ScheduleID = Schema.String
export type ScheduleID = typeof ScheduleID.Type

const zone = { tz: Schema.String.pipe(optional) }

export const When = Schema.Union([
  Schema.Struct({ type: Schema.tag("in"), in: Schema.String, ...zone }),
  Schema.Struct({ type: Schema.tag("at"), at: Schema.String, ...zone }),
  Schema.Struct({ type: Schema.tag("every"), every: Schema.String, ...zone }),
  Schema.Struct({ type: Schema.tag("cron"), cron: Schema.String, ...zone }),
]).pipe(Schema.toTaggedUnion("type"), Schema.annotate({ identifier: "KiloFlow.When" }))
export type When = typeof When.Type

/** Declares a variant field absent, so `{ in, every }` fails instead of silently dropping one. */
const absent = Schema.optionalKey(Schema.Never)

/** The `when` callers write: exactly one of `in`, `at`, `every` or `cron`, with an optional `tz`. */
export const WhenInput = Schema.Union([
  Schema.Struct({ in: Schema.String, at: absent, every: absent, cron: absent, ...zone }),
  Schema.Struct({ at: Schema.String, in: absent, every: absent, cron: absent, ...zone }),
  Schema.Struct({ every: Schema.String, in: absent, at: absent, cron: absent, ...zone }),
  Schema.Struct({ cron: Schema.String, in: absent, at: absent, every: absent, ...zone }),
]).annotate({ identifier: "KiloFlow.WhenInput" })
export type WhenInput = typeof WhenInput.Type

/** Stops a repeating Flow at whichever limit comes first. */
export const Ends = Schema.Struct({
  after: Schema.String.pipe(optional),
  at: Schema.String.pipe(optional),
  times: PositiveInt.pipe(optional),
}).annotate({ identifier: "KiloFlow.Ends" })
export type Ends = typeof Ends.Type

export const CheckMode = Schema.Literals(["if", "until"]).annotate({ identifier: "KiloFlow.CheckMode" })
export type CheckMode = typeof CheckMode.Type

export const ShellCondition = Schema.Struct({
  type: Schema.tag("shell"),
  run: Schema.String,
  is: Schema.String.pipe(optional),
  matches: Schema.String.pipe(optional),
  changes: Schema.Boolean.pipe(optional),
}).annotate({ identifier: "KiloFlow.Condition.Shell" })

export const CodeCondition = Schema.Struct({ type: Schema.tag("code"), code: Schema.String }).annotate({
  identifier: "KiloFlow.Condition.Code",
})

export const Condition = Schema.Union([ShellCondition, CodeCondition]).pipe(
  Schema.toTaggedUnion("type"),
  Schema.annotate({ identifier: "KiloFlow.Condition" }),
)
export type Condition = typeof Condition.Type

export const ScheduleOutcome = Schema.Literals([
  "fired",
  "late",
  "checked",
  "expired",
  "skipped",
  "disabled",
  "failed",
]).annotate({ identifier: "KiloFlow.NativeOutcome" })
// kilocode_change end

export const TimeTrigger = Schema.Struct({
  type: Schema.tag("time"),
  when: When,
  timezone: Schema.String,
}).annotate({ identifier: "KiloFlow.Trigger.Time" })

export const PollTrigger = Schema.Struct({
  type: Schema.tag("poll"),
  when: When,
  timezone: Schema.String,
  mode: CheckMode,
  condition: Condition,
}).annotate({ identifier: "KiloFlow.Trigger.Poll" })

export const Trigger = Schema.Union([TimeTrigger, PollTrigger]).pipe(
  Schema.toTaggedUnion("type"),
  Schema.annotate({ identifier: "KiloFlow.Trigger" }),
)
export type Trigger = typeof Trigger.Type

export const SessionExecution = Schema.Struct({
  type: Schema.tag("local"),
  mode: Schema.tag("session-reuse"),
  sessionID: SessionID.pipe(optional),
}).annotate({ identifier: "KiloFlow.Execution.SessionReuse" })

export const FreshExecution = Schema.Struct({
  type: Schema.tag("local"),
  mode: Schema.tag("fresh"),
  sourceSessionID: SessionID,
  templateSessionID: SessionID.pipe(optional),
  worktree: Schema.Literals(["reuse", "new"]),
}).annotate({ identifier: "KiloFlow.Execution.Fresh" })

export const Execution = Schema.Union([SessionExecution, FreshExecution]).pipe(
  Schema.toTaggedUnion("mode"),
  Schema.annotate({ identifier: "KiloFlow.Execution" }),
)
export type Execution = typeof Execution.Type

export const Context = Schema.Struct({
  directory: AbsolutePath.pipe(optional),
  projectID: Project.ID.pipe(optional),
  sessionID: SessionID.pipe(optional),
  model: Model.Ref.pipe(optional),
  agent: Agent.ID.pipe(optional),
}).annotate({ identifier: "KiloFlow.Context" })
export type Context = typeof Context.Type

export const PermissionGrant = Schema.Struct({
  action: Permission.Rule.fields.action,
  resource: Permission.Rule.fields.resource,
}).annotate({ identifier: "KiloFlow.PermissionGrant" })
export type PermissionGrant = typeof PermissionGrant.Type

const CreatePermissionGrant = Schema.Struct({
  action: Permission.Rule.fields.action.annotate({
    description:
      "Concrete permission capability. Common actions include shell, edit, read, glob, grep, webfetch, websearch, external_directory, and an exposed MCP tool name.",
  }),
  resource: Permission.Rule.fields.resource.annotate({
    description:
      "Wildcard pattern in the action's resource domain. shell matches parsed command text such as `taskctl *`, never a filesystem directory. File actions use paths or search patterns. webfetch uses URLs, websearch uses query text, external_directory uses a bounded absolute directory wildcard such as `/home/user/*`, and MCP tool actions currently use `*`.",
  }),
})

export const ManagedReference = Schema.Struct({
  type: Schema.tag("managed"),
  flowID: ID,
  scheduleID: ScheduleID.pipe(optional),
}).annotate({ identifier: "KiloFlow.Reference.Managed" })

export const NativeScheduleReference = Schema.Struct({
  type: Schema.tag("native-schedule"),
  scheduleID: ScheduleID,
  /** `hook` rows belong to another schedule owner, such as an agent's wakeup or cron task; they are read-only here. */
  action: Schema.Literals(["prompt", "hook", "code", "shell"]).pipe(optional),
}).annotate({ identifier: "KiloFlow.Reference.NativeSchedule" })

export const Reference = Schema.Union([ManagedReference, NativeScheduleReference]).pipe(
  Schema.toTaggedUnion("type"),
  Schema.annotate({ identifier: "KiloFlow.Reference" }),
)
export type Reference = typeof Reference.Type

export const HealthReason = Schema.Literals(["directory-missing"]).annotate({
  identifier: "KiloFlow.HealthReason",
})
export type HealthReason = typeof HealthReason.Type

export const Health = Schema.Union([
  Schema.Struct({ status: Schema.tag("healthy") }),
  Schema.Struct({ status: Schema.tag("error"), message: Schema.String, reason: HealthReason.pipe(optional) }),
]).pipe(Schema.toTaggedUnion("status"), Schema.annotate({ identifier: "KiloFlow.Health" }))
export type Health = typeof Health.Type

export const Status = Schema.Literals(["active", "paused", "completed", "error"]).annotate({
  identifier: "KiloFlow.Status",
})
export type Status = typeof Status.Type

export const RunStatus = Schema.Literals([
  "starting",
  "running",
  "succeeded",
  "failed",
  "interrupted",
  "skipped",
]).annotate({ identifier: "KiloFlow.RunStatus" })
export type RunStatus = typeof RunStatus.Type

export const ScheduledOccurrence = Schema.Struct({
  scheduleID: ScheduleID,
  dueAt: Schema.Finite,
}).annotate({ identifier: "KiloFlow.ScheduledOccurrence" })
export type ScheduledOccurrence = typeof ScheduledOccurrence.Type

/** Durable execution record stored under `flow-run:v1:<flowID>:<runID>`. */
export const Run = Schema.Struct({
  version: Schema.Literal(1),
  id: RunID,
  flowID: ID,
  status: RunStatus,
  worktree: Schema.Literals(["reuse", "new"]),
  sessionID: SessionID.pipe(optional),
  directory: AbsolutePath.pipe(optional),
  /** Root of the worktree created for this run, recorded before its Session exists so cleanup can find it. */
  worktreeDirectory: AbsolutePath.pipe(optional),
  scheduled: ScheduledOccurrence.pipe(optional),
  error: Schema.String.pipe(optional),
  time: Schema.Struct({
    created: Schema.Finite,
    updated: Schema.Finite,
    started: Schema.Finite.pipe(optional),
    completed: Schema.Finite.pipe(optional),
  }),
}).annotate({ identifier: "KiloFlow.Run.V1" })
export type Run = typeof Run.Type

/** Outcome of a managed Flow run, the only outcome a managed Flow reports once it has run. */
export const RunOutcome = Schema.Literals(["succeeded", "failed", "interrupted", "skipped"]).annotate({
  identifier: "KiloFlow.RunOutcome",
})
export type RunOutcome = typeof RunOutcome.Type

/**
 * A run outcome for a managed Flow that has run. A native schedule, or a managed Flow before its first run, reports
 * its backing schedule's outcome instead.
 */
export const Outcome = Schema.Union([RunOutcome, ScheduleOutcome]).annotate({
  identifier: "KiloFlow.Outcome",
  description:
    "Managed Flows report a run outcome (succeeded, failed, interrupted, skipped) once they have run. Native schedules, and managed Flows before their first run, report the backing schedule's outcome.",
})
export type Outcome = typeof Outcome.Type

export const Info = Schema.Struct({
  reference: Reference,
  name: Schema.String,
  authority: Authority,
  trigger: Trigger,
  execution: Execution,
  context: Context,
  prompt: Schema.String,
  permissions: Schema.Array(PermissionGrant).pipe(optional),
  ends: Ends.pipe(optional),
  endsAt: Schema.Finite.pipe(optional),
  remainingRuns: Schema.Finite.pipe(optional),
  status: Status,
  nextRunAt: Schema.Finite.pipe(optional),
  lastRunAt: Schema.Finite.pipe(optional),
  lastOutcome: Outcome.pipe(optional),
  latestRun: Run.pipe(optional),
  health: Health,
  time: Schema.Struct({ created: Schema.Finite, updated: Schema.Finite }),
}).annotate({ identifier: "KiloFlow.Info" })
export type Info = typeof Info.Type

/** Durable Kilo-owned definition stored under `flow:v1:<flowID>`. */
export const Record = Schema.Struct({
  version: Schema.Literal(1),
  id: ID,
  name: Schema.String,
  authority: Authority,
  trigger: Trigger,
  execution: FreshExecution,
  context: Context,
  prompt: Schema.String,
  permissions: Schema.Array(PermissionGrant).pipe(optional),
  ends: Ends.pipe(optional),
  scheduleID: ScheduleID.pipe(optional),
  time: Schema.Struct({ created: Schema.Finite, updated: Schema.Finite }),
}).annotate({ identifier: "KiloFlow.Record.V1" })
export type Record = typeof Record.Type

const permissionsDescription =
  "Additional unattended permission patterns beyond the repository-local read, glob, and grep baseline added to every new Flow. Identify each action and its narrowest stable resource. Shell resources match parsed command text, such as `taskctl *`; filesystem paths never belong in shell resources. File actions use paths or search patterns, webfetch uses URL patterns, websearch uses query patterns, and MCP tools currently require resource `*`. Paths outside the Flow directory also need external_directory with a bounded directory wildcard such as `/home/user/*`, separately from any command permission; an exact directory path does not cover its contents. The user reviews the exact baseline plus additional patterns before creation, and the executor receives the available tools and same allowlist as constraints. Use an empty array when the baseline is sufficient."

const endsDescription =
  'Stops a repeating Flow at the first limit reached: { times: 3 }, { after: "30 days" }, or { at: "2026-12-31T18:00" }.'

const CreateFields = {
  name: Schema.String.check(Schema.isMinLength(1)).annotate({ description: "Short name shown in Flow inventories." }),
  when: WhenInput.annotate({ description: "Time trigger for the Flow." }),
  ends: Ends.pipe(optional).annotate({ description: endsDescription }),
  prompt: Schema.String.check(Schema.isMinLength(1)).annotate({
    description: "Prompt each fresh local Session will run.",
  }),
  worktree: Schema.Literals(["reuse", "new"]).annotate({
    description: "Reuse the source directory or create a new worktree for each run.",
  }),
  permissions: Schema.Array(CreatePermissionGrant).annotate({ description: permissionsDescription }),
  model: Model.Ref.pipe(optional).annotate({ description: "Model override. Defaults to the source Session model." }),
  agent: Agent.ID.pipe(optional).annotate({ description: "Agent override. Defaults to the source Session agent." }),
  requestID: Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/u))
    .pipe(optional)
    .annotate({
      description:
        "Opaque client idempotency key of 32 lowercase hex characters. A create retried with the same key and settings returns the Flow the first request created instead of creating a duplicate; the same key with different settings fails with `exists`. A new create uses a new key.",
    }),
}

const UpdateFields = {
  flowID: ID,
  name: CreateFields.name.pipe(optional),
  when: WhenInput.pipe(optional).annotate({ description: "New time trigger. Omit to keep the current one." }),
  ends: Schema.NullOr(Ends)
    .pipe(optional)
    .annotate({ description: `${endsDescription} null removes the limit; omit to keep the current one.` }),
  prompt: CreateFields.prompt.pipe(optional),
  worktree: CreateFields.worktree.pipe(optional),
  permissions: Schema.Array(CreatePermissionGrant)
    .pipe(optional)
    .annotate({
      description: `${permissionsDescription} Replaces the current additional patterns and asks the user to approve them again; omit to keep them.`,
    }),
  model: Model.Ref.pipe(optional).annotate({ description: "New model. Omit to keep the current one." }),
  agent: Agent.ID.pipe(optional).annotate({ description: "New agent. Omit to keep the current one." }),
}

/** The fields exposed by the agent tool, which supplies its own Session ID. */
export const CreateRequest = Schema.Struct(CreateFields).annotate({ identifier: "KiloFlow.CreateRequest" })
export type CreateRequest = typeof CreateRequest.Type

export const CreateInput = Schema.Struct({
  sourceSessionID: SessionID,
  ...CreateFields,
}).annotate({ identifier: "KiloFlow.CreateInput" })
export type CreateInput = typeof CreateInput.Type

export const RunInput = Schema.Struct({ flowID: ID }).annotate({ identifier: "KiloFlow.RunInput" })
export type RunInput = typeof RunInput.Type

export const ControlInput = Schema.Struct({ flowID: ID }).annotate({ identifier: "KiloFlow.ControlInput" })
export type ControlInput = typeof ControlInput.Type

/** The fields exposed by the agent tool, which asks for approval in its own Session. */
export const UpdateRequest = Schema.Struct(UpdateFields).annotate({ identifier: "KiloFlow.UpdateRequest" })
export type UpdateRequest = typeof UpdateRequest.Type

export const UpdateInput = Schema.Struct({
  ...UpdateFields,
  sessionID: SessionID.pipe(optional).annotate({
    description: "Session that receives a permission approval request. Defaults to the Flow's source Session.",
  }),
}).annotate({ identifier: "KiloFlow.UpdateInput" })
export type UpdateInput = typeof UpdateInput.Type

export const RemoveInput = Schema.Struct({
  flowID: ID,
  deleteWorktrees: Schema.Boolean.pipe(optional).annotate({
    description: "Also delete the worktrees created by the Flow's retained runs. A worktree with changes is kept.",
  }),
  deleteSessions: Schema.Boolean.pipe(optional).annotate({
    description:
      "Also delete the Flow's run Sessions, including runs whose records retention already pruned. The source Session is never deleted.",
  }),
}).annotate({ identifier: "KiloFlow.RemoveInput" })
export type RemoveInput = typeof RemoveInput.Type

export const RemoveOutput = Schema.Struct({
  removedWorktrees: Schema.Array(AbsolutePath).pipe(optional),
  keptWorktrees: Schema.Array(AbsolutePath).pipe(optional),
  removedSessions: Schema.Array(SessionID).pipe(optional),
  /** Run Sessions that could not be deleted; the Flow itself is still removed. */
  keptSessions: Schema.Array(SessionID).pipe(optional),
}).annotate({ identifier: "KiloFlow.RemoveOutput" })
export type RemoveOutput = typeof RemoveOutput.Type

export const Warning = Schema.Struct({
  source: Schema.Literals(["managed", "managed-run", "native-schedule"]),
  reference: Schema.String.pipe(optional),
  message: Schema.String,
}).annotate({ identifier: "KiloFlow.Warning" })
export type Warning = typeof Warning.Type

export const ListOutput = Schema.Struct({
  flows: Schema.Array(Info),
  warnings: Schema.Array(Warning),
  observedAt: Schema.Finite,
}).annotate({ identifier: "KiloFlow.ListOutput" })
export type ListOutput = typeof ListOutput.Type

export const RunsOutput = Schema.Struct({
  runs: Schema.Array(Run),
  warnings: Schema.Array(Warning),
}).annotate({ identifier: "KiloFlow.RunsOutput" })
export type RunsOutput = typeof RunsOutput.Type

/** USD across available execution trees, including those older than the retained run log. */
export const Cost = Schema.Struct({
  flowID: ID,
  name: Schema.String,
  cost: Schema.Finite,
  count: NonNegativeInt,
  active: Schema.Boolean,
  /** Newest available execution sessions, capped at retainedRuns. */
  runs: Schema.Array(Schema.Struct({ sessionID: SessionID, cost: Schema.Finite, created: Schema.Finite })),
}).annotate({ identifier: "KiloFlow.Cost" })
export interface Cost extends Schema.Schema.Type<typeof Cost> {}

/** Published on every change to a managed Flow or one of its runs, so clients refresh instead of polling. */
export const Changed = Schema.Struct({
  projectID: Project.ID,
  flowID: ID.pipe(optional),
  kind: Schema.Literals(["created", "updated", "removed", "run"]),
}).annotate({ identifier: "KiloFlow.Changed" })
export type Changed = typeof Changed.Type

export const Definition = Rpc.define({
  id: "kilocode.flow",
  methods: {
    costs: {
      input: portable(Schema.Struct({ sourceSessionID: SessionID.pipe(optional) })),
      output: portable(Schema.Struct({ flows: Schema.Array(Cost) })),
      errors: { failed: portable(Schema.Undefined) },
      description:
        "Experimental: may change without compatibility guarantees. Summarizes managed Flow costs in this project, optionally for one source session and its subagents.",
    },
    list: {
      input: portable(Schema.Struct({})),
      output: portable(ListOutput),
      errors: { failed: portable(Schema.Undefined) },
      description:
        "Experimental: may change without compatibility guarantees. Lists local Flow definitions and schedules.",
    },
    create: {
      input: portable(CreateInput),
      output: portable(Info),
      // `exists`: the request id already created a Flow with different settings; data names that Flow.
      errors: { failed: portable(Schema.Undefined), exists: portable(Schema.Struct({ flowID: ID })) },
      description:
        "Experimental: may change without compatibility guarantees. Creates a local managed Flow definition.",
    },
    run: {
      input: portable(RunInput),
      output: portable(Run),
      errors: { failed: portable(Schema.Undefined) },
      description:
        "Experimental: may change without compatibility guarantees. Starts one fresh local execution of a managed Flow.",
    },
    pause: {
      input: portable(ControlInput),
      output: portable(Info),
      errors: { failed: portable(Schema.Undefined) },
      description:
        "Experimental: may change without compatibility guarantees. Pauses future scheduled executions of a managed Flow.",
    },
    resume: {
      input: portable(ControlInput),
      output: portable(Info),
      errors: { failed: portable(Schema.Undefined) },
      description:
        "Experimental: may change without compatibility guarantees. Resumes future scheduled executions of a managed Flow.",
    },
    update: {
      input: portable(UpdateInput),
      output: portable(Info),
      errors: { failed: portable(Schema.Undefined) },
      description:
        "Experimental: may change without compatibility guarantees. Changes a managed Flow; new permissions are approved again.",
    },
    runs: {
      input: portable(ControlInput),
      output: portable(RunsOutput),
      errors: { failed: portable(Schema.Undefined) },
      description:
        "Experimental: may change without compatibility guarantees. Lists the retained runs of a managed Flow, newest first.",
    },
    remove: {
      input: portable(RemoveInput),
      output: portable(RemoveOutput),
      errors: { failed: portable(Schema.Undefined) },
      description:
        "Experimental: may change without compatibility guarantees. Stops and removes a managed Flow and its retained run records.",
    },
  },
  events: {
    changed: { schema: portable(Changed) },
  },
})
