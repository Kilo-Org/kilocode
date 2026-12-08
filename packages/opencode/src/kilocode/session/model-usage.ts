import { NonNegativeInt } from "@opencode-ai/core/schema"
import { Effect, Schema } from "effect"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProjectV2 } from "@opencode-ai/core/project"
import { Database } from "@opencode-ai/core/database/database"
import { SessionID } from "@/session/schema"
import { sql } from "drizzle-orm"

export namespace ModelUsage {
  const Tokens = Schema.Struct({
    input: NonNegativeInt,
    output: NonNegativeInt,
    reasoning: NonNegativeInt,
    cache: Schema.Struct({
      read: NonNegativeInt,
      write: NonNegativeInt,
    }),
  })

  const Usage = Schema.Struct({
    steps: NonNegativeInt,
    cost: Schema.Finite,
    tokens: Tokens,
  })

  const Model = Schema.Struct({
    providerID: ProviderV2.ID,
    modelID: ModelV2.ID,
    ...Usage.fields,
  })

  type Model = typeof Model.Type

  export const Info = Schema.Struct({
    sessionIDs: Schema.Array(SessionID),
    sessionCost: Schema.optional(Schema.Finite),
    totals: Usage,
    models: Schema.Array(Model),
  })

  type Info = typeof Info.Type

  type Anchor = {
    projectID: ProjectV2.ID
  }

  type Ancestor = {
    id: SessionID
    parentID: SessionID | null
  }

  type Row = {
    providerID: ProviderV2.ID
    modelID: ModelV2.ID
    steps: number
    cost: number
    scoped: number
    input: number
    output: number
    reasoning: number
    read: number
    write: number
  }

  // Scope aggregation to the already-resolved family session IDs via an IN list.
  // Re-deriving the family with an inline recursive CTE prevents SQLite from
  // using part_session_idx and forces a full scan of the entire part table
  // (seconds on large histories), which blocks the single-threaded server on
  // every session open. A concrete IN list lets the planner seek the index.
  const usageSql = (sessionIDs: SessionID[], subtree: SessionID[]) => sql`
    WITH step AS (
      SELECT
        part.session_id AS sessionID,
        coalesce(json_extract(part.data, '$.model.providerID'), json_extract(message.data, '$.providerID')) AS providerID,
        coalesce(json_extract(part.data, '$.model.modelID'), json_extract(message.data, '$.modelID')) AS modelID,
        max(0.0, cast(coalesce(json_extract(part.data, '$.cost'), 0) AS REAL)) AS cost,
        max(0, cast(coalesce(json_extract(part.data, '$.tokens.input'), 0) AS INTEGER)) AS input,
        max(0, cast(coalesce(json_extract(part.data, '$.tokens.output'), 0) AS INTEGER)) AS output,
        max(0, cast(coalesce(json_extract(part.data, '$.tokens.reasoning'), 0) AS INTEGER)) AS reasoning,
        max(0, cast(coalesce(json_extract(part.data, '$.tokens.cache.read'), 0) AS INTEGER)) AS cache_read,
        max(0, cast(coalesce(json_extract(part.data, '$.tokens.cache.write'), 0) AS INTEGER)) AS cache_write
      FROM part
      JOIN message ON message.id = part.message_id AND message.session_id = part.session_id
      WHERE part.session_id IN (${sql.join(
        sessionIDs.map((id) => sql`${id}`),
        sql`,`,
      )})
        AND json_valid(part.data)
        AND json_extract(part.data, '$.type') = 'step-finish'
        AND json_extract(message.data, '$.role') = 'assistant'
    )
    SELECT
      providerID,
      modelID,
      count(*) AS steps,
      coalesce(sum(cost), 0) AS cost,
      coalesce(sum(CASE WHEN sessionID IN (${sql.join(
        subtree.map((id) => sql`${id}`),
        sql`,`,
      )}) THEN cost ELSE 0 END), 0) AS scoped,
      coalesce(sum(input), 0) AS input,
      coalesce(sum(output), 0) AS output,
      coalesce(sum(reasoning), 0) AS reasoning,
      coalesce(sum(cache_read), 0) AS read,
      coalesce(sum(cache_write), 0) AS write
    FROM step
    WHERE providerID IS NOT NULL AND modelID IS NOT NULL
    GROUP BY providerID, modelID
    ORDER BY cost DESC, providerID, modelID`

  const empty = () => ({
    steps: 0,
    cost: 0,
    tokens: {
      input: 0,
      output: 0,
      reasoning: 0,
      cache: { read: 0, write: 0 },
    },
  })

  export const family = Effect.fn("ModelUsage.family")(function* (sessionID: SessionID, db: Database.Interface["db"]) {
    const anchor = yield* db
      .get<Anchor>(sql`SELECT project_id AS projectID FROM session WHERE id = ${sessionID}`)
      .pipe(Effect.orDie)
    if (!anchor) return undefined

    const ancestors = yield* db
      .all<Ancestor>(
        sql`
        WITH RECURSIVE ancestor(id, parent_id) AS (
          SELECT id, parent_id
          FROM session
          WHERE id = ${sessionID} AND project_id = ${anchor.projectID}

          UNION

          SELECT parent.id, parent.parent_id
          FROM session AS parent
          JOIN ancestor AS child ON child.parent_id = parent.id
          WHERE parent.project_id = ${anchor.projectID}
        )
        SELECT id, parent_id AS parentID
        FROM ancestor`,
      )
      .pipe(Effect.orDie)
    const ids = new Set(ancestors.map((item) => item.id))
    const rootID = ancestors.find((item) => !item.parentID || !ids.has(item.parentID))?.id ?? sessionID
    return yield* db
      .all<{ id: SessionID; scoped: number }>(
        sql`
          WITH RECURSIVE family(id, scoped) AS (
            SELECT id, id = ${sessionID}
            FROM session
            WHERE id = ${rootID} AND project_id = ${anchor.projectID}

            UNION

            SELECT child.id, parent.scoped OR child.id = ${sessionID}
            FROM session AS child
            JOIN family AS parent ON child.parent_id = parent.id
            WHERE child.project_id = ${anchor.projectID}
          )
          SELECT id, scoped
          FROM family
          ORDER BY id`,
      )
      .pipe(Effect.orDie)
  })

  export const get = Effect.fn("ModelUsage.get")(function* (sessionID: SessionID) {
    const { db } = yield* Database.Service
    const members = yield* family(sessionID, db)
    if (!members) return undefined
    const sessionIDs = members.map((item) => item.id)
    const subtree = members.filter((item) => item.scoped).map((item) => item.id)
    const rows = sessionIDs.length === 0 ? [] : yield* db.all<Row>(usageSql(sessionIDs, subtree)).pipe(Effect.orDie)
    const totals = empty()
    const models = rows.map((row): Model => {
      totals.steps += row.steps
      totals.cost += row.cost
      totals.tokens.input += row.input
      totals.tokens.output += row.output
      totals.tokens.reasoning += row.reasoning
      totals.tokens.cache.read += row.read
      totals.tokens.cache.write += row.write
      return {
        providerID: row.providerID,
        modelID: row.modelID,
        steps: row.steps,
        cost: row.cost,
        tokens: {
          input: row.input,
          output: row.output,
          reasoning: row.reasoning,
          cache: { read: row.read, write: row.write },
        },
      }
    })

    // The existing totals cover the top-level tree; the header needs only the
    // requested session and its descendants, without parents or siblings.
    const sessionCost = rows.reduce((sum, row) => sum + row.scoped, 0)
    return { sessionIDs, sessionCost, totals, models } satisfies Info
  })
}
