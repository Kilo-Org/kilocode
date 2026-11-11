import { sql } from "drizzle-orm"
import { Effect, Schema } from "effect"
import { Database } from "@opencode-ai/core/database/database"
import type { BackgroundJob } from "@/background/job"
import type { SessionStatus } from "@/session/status"
import type { BoardStore } from "@/kilocode/board/store"

/**
 * Kilo Swarm's team roster (docs/swarm-teams.md, K2): every worker below a
 * root session, with what it is doing, why it needs the user, and the model
 * it runs on. Derived on read from the session tree, the process's job
 * registry and statuses, pending prompts, and each worker's last assistant
 * turn, so it needs no table yet: a worker whose last turn never finished and
 * that nothing runs any more is reported `offline` (cut off by a restart).
 * The persisted `kilo_team_member` rows of the contract replace the
 * derivation when autonomy, grants and checkpoints arrive.
 */
export namespace SwarmTeam {
  const MAX_MEMBERS = 200
  const MAX_ERROR = 500

  export const State = Schema.Literals([
    "running",
    "busy",
    "retry",
    "offline",
    "completed",
    "error",
    "cancelled",
    "unknown",
  ])
  export type State = typeof State.Type

  export const Attention = Schema.Literals(["question", "permission"])
  export type Attention = typeof Attention.Type

  export const WorkerModel = Schema.Struct({
    providerID: Schema.String,
    modelID: Schema.String,
    variant: Schema.optional(Schema.String),
  }).annotate({ identifier: "WorkerModel" })
  export type WorkerModel = typeof WorkerModel.Type

  export const Member = Schema.Struct({
    sessionID: Schema.String,
    parentID: Schema.String,
    agent: Schema.String,
    title: Schema.String,
    directory: Schema.String,
    projectID: Schema.String,
    background: Schema.Boolean,
    state: State,
    live: Schema.Boolean,
    attention: Schema.Array(Attention),
    model: Schema.optional(WorkerModel),
    timeStarted: Schema.Number,
    timeCompleted: Schema.optional(Schema.Number),
    error: Schema.optional(Schema.String),
  }).annotate({ identifier: "TeamMember" })
  export type Member = typeof Member.Type

  export const Team = Schema.Struct({
    sessionID: Schema.String,
    enabled: Schema.Boolean,
    team: Schema.Boolean,
    revision: Schema.Number,
    autonomy: Schema.NullOr(Schema.Literals(["autonomous", "checkpoints", "step"])),
    directories: Schema.Array(Schema.Struct({ path: Schema.String, label: Schema.optional(Schema.String) })),
    members: Schema.Array(Member),
    truncated: Schema.Boolean,
  }).annotate({ identifier: "Team" })
  export type Team = typeof Team.Type

  export class Error extends Schema.TaggedErrorClass<Error>()("SwarmTeam.Error", {
    message: Schema.String,
  }) {}

  /** What runs in this process now: background task jobs and non-idle session statuses. */
  export const executions = Effect.fn("SwarmTeam.executions")(function* (
    jobs: BackgroundJob.Interface,
    status: SessionStatus.Interface,
  ) {
    const sessions = new Map<string, BoardStore.Execution>()
    for (const job of yield* jobs.list()) {
      if (job.type !== "task") continue
      sessions.set(job.id, { state: job.status, updated: job.started_at })
    }
    for (const [id, value] of yield* status.list()) {
      // `scheduled` is derived at the status endpoint, never stored, but it
      // describes a session doing nothing now like `idle`.
      if (value.type === "idle" || value.type === "scheduled") continue
      sessions.set(id, { state: value.type, updated: sessions.get(id)?.updated })
    }
    return { observedAt: Date.now(), sessions } satisfies BoardStore.Snapshot
  })

  type Row = {
    id: string
    parent_id: string
    agent: string | null
    title: string
    directory: string
    project_id: string
    model: string | null
    time_created: number
    time_updated: number
    last: string | null
  }

  type Last = { completed?: number | null; error?: string | null; errorName?: string | null } | null

  const ACTIVE: ReadonlySet<State> = new Set(["running", "busy", "retry"])

  function parse<T>(text: string | null): T | null {
    if (!text) return null
    try {
      return JSON.parse(text) as T
    } catch {
      return null
    }
  }

  function modelOf(text: string | null): WorkerModel | undefined {
    const stored = parse<{ id?: string; providerID?: string; variant?: string }>(text)
    if (!stored?.id || !stored.providerID) return undefined
    return { providerID: stored.providerID, modelID: stored.id, ...(stored.variant ? { variant: stored.variant } : {}) }
  }

  function settled(last: Last): { state: State; error?: string; completed?: number } {
    if (!last) return { state: "unknown" }
    if (last.errorName === "MessageAbortedError") return { state: "cancelled" }
    if (last.error || last.errorName) return { state: "error", error: (last.error ?? last.errorName ?? "").slice(0, MAX_ERROR) }
    if (typeof last.completed === "number") return { state: "completed", completed: last.completed }
    return { state: "offline" }
  }

  export const read = Effect.fn("SwarmTeam.read")(function* (input: {
    sessionID: string
    enabled: boolean
    snapshot: BoardStore.Snapshot
    jobs: ReadonlyArray<BackgroundJob.Info>
    /** Pending question and permission requests, by the session that asked. */
    attention: ReadonlyMap<string, ReadonlySet<Attention>>
  }) {
    const { db } = yield* Database.Service
    const fail = (message: string) => new Error({ message })
    const root = yield* db
      .get<{ id: string; parent_id: string | null; time_updated: number }>(
        sql`SELECT id, parent_id, time_updated FROM session WHERE id = ${input.sessionID}`,
      )
      .pipe(Effect.mapError(() => fail("Could not read the team.")))
    if (!root) return yield* fail("Session not found.")
    if (root.parent_id) return yield* fail("Open the team from its owning session.")

    const empty: Team = {
      sessionID: input.sessionID,
      enabled: input.enabled,
      team: false,
      revision: root.time_updated,
      autonomy: null,
      directories: [],
      members: [],
      truncated: false,
    }
    if (!input.enabled) return empty

    // The board's lineage: descendants in the root's own project and directory.
    const rows = yield* db
      .all<Row>(
        sql`
      WITH RECURSIVE members(id, project_id, directory) AS (
        SELECT id, project_id, directory FROM session WHERE id = ${input.sessionID}
        UNION
        SELECT child.id, child.project_id, child.directory
        FROM session child JOIN members parent ON child.parent_id = parent.id
        WHERE child.project_id = parent.project_id AND child.directory = parent.directory
      )
      SELECT s.id, s.parent_id, s.agent, s.title, s.directory, s.project_id, s.model,
        s.time_created, s.time_updated,
        (
          SELECT json_object(
            'completed', json_extract(m.data, '$.time.completed'),
            'error', json_extract(m.data, '$.error.data.message'),
            'errorName', json_extract(m.data, '$.error.name')
          )
          FROM message m
          WHERE m.session_id = s.id AND json_extract(m.data, '$.role') = 'assistant'
          ORDER BY m.time_created DESC, m.id DESC
          LIMIT 1
        ) AS last
      FROM session s JOIN members ON members.id = s.id
      WHERE s.id <> ${input.sessionID}
      ORDER BY s.time_created DESC, s.id DESC
      LIMIT ${MAX_MEMBERS * 2}
    `,
      )
      .pipe(Effect.mapError(() => fail("Could not read the team.")))

    const jobs = new Map(input.jobs.filter((job) => job.type === "task").map((job) => [job.id, job]))
    const members = rows.map((row): Member => {
      const job = jobs.get(row.id)
      const running = input.snapshot.sessions.get(row.id)?.state
      const last = settled(parse<NonNullable<Last>>(row.last))
      const state: State = running && running !== "unknown" ? running : last.state
      const model = modelOf(row.model)
      const completed = job?.completed_at ?? last.completed
      const error = job?.error ?? last.error
      return {
        sessionID: row.id,
        parentID: row.parent_id,
        agent: row.agent ?? "",
        title: row.title,
        directory: row.directory,
        projectID: row.project_id,
        background: job?.metadata?.background === true,
        state,
        live: job?.status === "running",
        attention: [...(input.attention.get(row.id) ?? [])].toSorted(),
        ...(model ? { model } : {}),
        timeStarted: row.time_created,
        ...(typeof completed === "number" && !ACTIVE.has(state) ? { timeCompleted: completed } : {}),
        ...(error && !ACTIVE.has(state) ? { error: error.slice(0, MAX_ERROR) } : {}),
      }
    })
    const ordered = members.toSorted(
      (a, b) => Number(ACTIVE.has(b.state)) - Number(ACTIVE.has(a.state)) || b.timeStarted - a.timeStarted,
    )
    const revision = Math.max(
      root.time_updated,
      ...rows.map((row) => row.time_updated),
      ...[...jobs.values()].flatMap((job) => [job.started_at, job.completed_at ?? 0]),
    )
    return {
      ...empty,
      revision,
      members: ordered.slice(0, MAX_MEMBERS),
      truncated: ordered.length > MAX_MEMBERS,
    } satisfies Team
  })
}
