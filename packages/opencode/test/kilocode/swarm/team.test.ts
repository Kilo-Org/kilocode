import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { sql } from "drizzle-orm"
import { Database } from "@opencode-ai/core/database/database"
import type { BackgroundJob } from "@/background/job"
import type { BoardStore } from "@/kilocode/board/store"
import { SwarmTeam } from "@/kilocode/swarm/team"

const use = <A, E>(effect: Effect.Effect<A, E, Database.Service>) =>
  Effect.runPromise(Effect.provide(Database.layerFromPath(":memory:"))(Effect.scoped(effect)))

const session = (db: Database.Interface["db"], row: {
  id: string
  parent?: string
  directory?: string
  agent?: string
  model?: object
  created: number
}) =>
  db.run(sql`
    INSERT INTO session (id, project_id, parent_id, slug, directory, title, version, agent, model, time_created, time_updated)
    VALUES (${row.id}, 'p', ${row.parent ?? null}, ${row.id}, ${row.directory ?? "/"}, ${`Title ${row.id}`}, 'test',
      ${row.agent ?? null}, ${row.model ? JSON.stringify(row.model) : null}, ${row.created}, ${row.created})
  `)

const assistant = (db: Database.Interface["db"], sessionID: string, at: number, data: object) =>
  db.run(sql`
    INSERT INTO message (id, session_id, time_created, time_updated, data)
    VALUES (${`msg_${sessionID}_${at}`}, ${sessionID}, ${at}, ${at}, ${JSON.stringify({ role: "assistant", ...data })})
  `)

const seed = (db: Database.Interface["db"]) =>
  Effect.gen(function* () {
    yield* db.run(
      sql`INSERT INTO project (id, worktree, time_created, time_updated, sandboxes) VALUES ('p', '/', 1, 1, '[]')`,
    )
    yield* session(db, { id: "ses_root", created: 1 })
    yield* session(db, {
      id: "ses_running",
      parent: "ses_root",
      agent: "explore",
      model: { id: "anthropic/claude-haiku-4.5", providerID: "kilo", variant: "low" },
      created: 2,
    })
    yield* session(db, { id: "ses_done", parent: "ses_root", agent: "general", created: 3 })
    yield* assistant(db, "ses_done", 10, { time: { created: 9, completed: 10 } })
    yield* session(db, { id: "ses_failed", parent: "ses_root", agent: "general", created: 4 })
    yield* assistant(db, "ses_failed", 11, { time: { created: 11 }, error: { name: "APIError", data: { message: "boom" } } })
    yield* session(db, { id: "ses_cut", parent: "ses_root", agent: "general", created: 5 })
    yield* assistant(db, "ses_cut", 12, { time: { created: 12 } })
    yield* session(db, { id: "ses_nested", parent: "ses_running", agent: "explore", created: 6 })
    yield* session(db, { id: "ses_other_repo", parent: "ses_root", directory: "/elsewhere", created: 7 })
  })

const nobody: BoardStore.Snapshot = { observedAt: 0, sessions: new Map() }

const job = (id: string, patch: Partial<BackgroundJob.Info> = {}): BackgroundJob.Info => ({
  id,
  type: "task",
  status: "running",
  started_at: 20,
  metadata: { background: true, parentSessionId: "ses_root", sessionId: id },
  ...patch,
})

const read = (input: Partial<Parameters<typeof SwarmTeam.read>[0]> = {}) =>
  use(
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      yield* seed(db)
      return yield* SwarmTeam.read({
        sessionID: "ses_root",
        enabled: true,
        snapshot: nobody,
        jobs: [],
        attention: new Map(),
        ...input,
      })
    }),
  )

describe("SwarmTeam.read", () => {
  test("lists the root's workers in its directory, running first, with agent and resolved model", async () => {
    const team = await read({
      snapshot: { observedAt: 0, sessions: new Map([["ses_running", { state: "busy" }]]) },
      jobs: [job("ses_running")],
    })

    expect(team.members.map((member) => member.sessionID)).toEqual([
      "ses_running",
      "ses_nested",
      "ses_cut",
      "ses_failed",
      "ses_done",
    ])
    expect(team.members[0]).toMatchObject({
      parentID: "ses_root",
      agent: "explore",
      directory: "/",
      background: true,
      live: true,
      state: "busy",
      model: { providerID: "kilo", modelID: "anthropic/claude-haiku-4.5", variant: "low" },
    })
    expect(team.members.find((member) => member.sessionID === "ses_nested")?.parentID).toBe("ses_running")
    expect(team).toMatchObject({ sessionID: "ses_root", enabled: true, team: false, autonomy: null, truncated: false })
  })

  test("settles stopped workers from their last turn: completed, error, or offline when it never finished", async () => {
    const team = await read()
    const state = Object.fromEntries(team.members.map((member) => [member.sessionID, member]))

    expect(state.ses_done).toMatchObject({ state: "completed", timeCompleted: 10 })
    expect(state.ses_failed).toMatchObject({ state: "error", error: "boom" })
    expect(state.ses_cut?.state).toBe("offline")
    expect(state.ses_running?.state).toBe("unknown")
  })

  test("flags workers waiting for the user", async () => {
    const team = await read({
      attention: new Map([["ses_cut", new Set<SwarmTeam.Attention>(["question", "permission"])]]),
    })

    expect(team.members.find((member) => member.sessionID === "ses_cut")?.attention).toEqual([
      "permission",
      "question",
    ])
  })

  test("is empty while Kilo Swarm is off, and refuses a worker as the team's owner", async () => {
    expect(await read({ enabled: false })).toMatchObject({ enabled: false, members: [] })
    await expect(read({ sessionID: "ses_running" })).rejects.toThrow("Open the team from its owning session.")
  })
})
