import type { Database } from "@opencode/core/database/database"
import { KiloFlowRpc } from "@opencode/schema/kilocode/flow"
import type { Session } from "@opencode/schema/session"
import { Effect } from "effect"

type Row = {
  flowID: KiloFlowRpc.ID
  sessionID: Session.ID
  title: string | null
  created: number
  cost: number
  total: number
  count: number
  active: number
}

export const flowCosts = Effect.fn("KiloFlow.costs")(function* (
  db: Database.Interface["db"],
  projectID: Session.Info["projectID"],
  records: readonly KiloFlowRpc.Record[],
  sourceSessionID?: Session.ID,
) {
  const definitions = records.filter((record) => record.context.projectID === projectID)
  if (!definitions.length && !sourceSessionID) return { flows: [] }
  const owners = definitions.map((record) => ({ id: record.id, source: record.execution.sourceSessionID }))

  // Children and forks inherit metadata. Only the fresh root owns a run; walk parent_id from there exactly once.
  // Aggregate before limiting links: retention prunes run records independently of the sessions themselves.
  const rows = yield* db.$client<Row>`
    WITH RECURSIVE family(id) AS (
      SELECT ${sourceSessionID ?? null}
      UNION
      SELECT s.id FROM family f JOIN session_v2 s INDEXED BY session_v2_parent_idx ON s.parent_id = f.id
      WHERE s.project_id = ${projectID} AND s.fork_session_id IS NULL
    ), roots AS MATERIALIZED (
      SELECT id, cost, time_created, time_suspended, json_extract(metadata, '$."kilocode.flow".flowID') AS flowID,
        json_extract(metadata, '$."kilocode.flow".sourceSessionID') AS source
      FROM session_v2
      WHERE project_id = ${projectID} AND parent_id IS NULL AND fork_session_id IS NULL
        AND id GLOB 'ses_flow_*' AND json_valid(metadata)
        AND id = 'ses_flow_' || substr(json_extract(metadata, '$."kilocode.flow".runID'), 5)
    ), eligible AS (
      SELECT json_extract(value, '$.id') FROM json_each(${JSON.stringify(owners)})
      WHERE ${sourceSessionID ?? null} IS NULL OR json_extract(value, '$.source') IN family
      UNION
      -- A kept run still identifies its source after deletion of the definition. Older siblings share its Flow ID.
      SELECT flowID FROM roots WHERE source IN family AND flowID GLOB 'flw_*'
    ), tree(flowID, root, created, id, cost, busy) AS (
      SELECT flowID, id, time_created, id, cost,
        time_suspended IS NOT NULL OR EXISTS (SELECT 1 FROM session_inbox WHERE session_id = roots.id)
      FROM roots WHERE flowID IN eligible
      UNION ALL
      SELECT t.flowID, t.root, t.created, s.id, s.cost,
        s.time_suspended IS NOT NULL OR EXISTS (SELECT 1 FROM session_inbox WHERE session_id = s.id)
      FROM tree t JOIN session_v2 s INDEXED BY session_v2_parent_idx ON s.parent_id = t.id
      WHERE s.project_id = ${projectID} AND s.fork_session_id IS NULL
    ), runs AS (
      SELECT flowID, root AS sessionID, created, sum(cost) AS cost, max(busy) AS busy
      FROM tree GROUP BY flowID, root, created
    ), ranked AS (
      SELECT *, sum(cost) OVER byFlow AS total, count(*) OVER byFlow AS count, max(busy) OVER byFlow AS active,
        row_number() OVER (PARTITION BY flowID ORDER BY created DESC, sessionID DESC) AS position
      FROM runs WINDOW byFlow AS (PARTITION BY flowID)
    )
    SELECT ranked.*, s.title FROM ranked JOIN session_v2 s ON s.id = ranked.sessionID
    WHERE position <= ${KiloFlowRpc.retainedRuns} ORDER BY flowID, position
  `
  const grouped = Map.groupBy(rows, (row) => row.flowID)
  const names = new Map(definitions.map((record) => [record.id, record.name]))
  const ids = sourceSessionID ? grouped.keys() : names.keys()
  const flows = Array.from(ids, (flowID): KiloFlowRpc.Cost => {
    const runs = grouped.get(flowID) ?? []
    const summary = runs[0]
    return {
      flowID,
      name: names.get(flowID) ?? summary?.title?.replace(/^Flow: /, "") ?? flowID,
      cost: summary?.total ?? 0,
      count: summary?.count ?? 0,
      active: summary?.active === 1,
      runs: runs.map((row) => ({ sessionID: row.sessionID, cost: row.cost, created: row.created })),
    }
  })
  return { flows }
})
