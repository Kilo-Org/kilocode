// The Agent Manager across the move (Decision, 2026-12-14): after it, a worktree shows only the sessions the user chose
// to move, the report names the worktrees whose sessions weren't moved, and the backup keeps the project's Agent
// Manager file as v1 left it. VS Code's own Agent Manager state code reads the shared file after the move, against a
// real server on the converted store.
import { Database as SQLite } from "bun:sqlite"
import { afterEach, expect, test } from "bun:test"
import type { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { createHash } from "node:crypto"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { WorktreeStateManager } from "../../kilo-vscode/src/agent-manager/WorktreeStateManager"
import { pruneSubagents } from "../../kilo-vscode/src/agent-manager/prune-subagents"
import { Migration } from "../src/migration"
import { serveStdio } from "./lib/serve"
import { cleanup, closeAll, day, now, v1Profile } from "./lib/v1-machine"

afterEach(cleanup)

const sha = async (file: string) =>
  createHash("sha256")
    .update(await readFile(file))
    .digest("hex")

const since = new Date(now - 14 * day).toISOString()

/**
 * A v1 machine whose project has three Agent Manager worktrees: `feature-a` with a session inside the last 2 weeks,
 * `feature-b` with one outside them, and `feature-c` with one inside them and one inside them that fails every try, so
 * the move skips it. The store gets that extra session, a copy of `ses_unrelated` used today.
 */
async function threeWorktrees() {
  const profile = await v1Profile()
  const db = profile.db
  db.run(
    `INSERT INTO session (id, project_id, workspace_id, parent_id, slug, directory, path, title, version, agent, model, time_created, time_updated)
     SELECT 'ses_extra', project_id, workspace_id, parent_id, 'ses_extra', directory, path, 'Title ses_extra', version, agent, model, time_created, ?
     FROM session WHERE id = 'ses_unrelated'`,
    [now],
  )
  db.run(
    "INSERT INTO message SELECT replace(id, 'ses_unrelated', 'ses_extra'), 'ses_extra', time_created, time_updated, replace(data, 'ses_unrelated', 'ses_extra') FROM message WHERE session_id = 'ses_unrelated'",
  )
  db.run(
    "INSERT INTO part SELECT replace(id, 'ses_unrelated', 'ses_extra'), replace(message_id, 'ses_unrelated', 'ses_extra'), 'ses_extra', time_created, time_updated, data FROM part WHERE session_id = 'ses_unrelated'",
  )
  // The last write of that session's transaction fails every time.
  db.run(
    "CREATE TRIGGER refuse BEFORE INSERT ON event_sequence WHEN NEW.aggregate_id = 'ses_extra' BEGIN SELECT RAISE(ABORT, 'disk said no'); END",
  )
  closeAll()
  const settle = new SQLite(profile.store)
  settle.run("PRAGMA wal_checkpoint(TRUNCATE)")
  settle.close()
  const worktree = (name: string) => path.join(profile.work, ".kilo", "worktrees", name)
  await Promise.all(["feature-a", "feature-b", "feature-c"].map((name) => mkdir(worktree(name), { recursive: true })))
  const created = new Date(now - 60 * day).toISOString()
  const file = path.join(profile.work, ".kilo", "agent-manager.json")
  await writeFile(
    file,
    JSON.stringify(
      {
        version: 1,
        worktrees: Object.fromEntries(
          ["a", "b", "c"].map((id) => [
            `wt-${id}`,
            { branch: `feature-${id}`, path: worktree(`feature-${id}`), parentBranch: "main", createdAt: created },
          ]),
        ),
        sessions: {
          ses_recent: { worktreeId: "wt-a", createdAt: created },
          ses_unrelated: { worktreeId: "wt-b", createdAt: created },
          ses_old_root: { worktreeId: "wt-c", createdAt: created },
          ses_extra: { worktreeId: "wt-c", createdAt: created },
        },
      },
      null,
      2,
    ),
  )
  return { ...profile, file, worktree }
}

test("inspect counts the Agent Manager worktrees that hold v1 sessions, and those a window leaves behind", async () => {
  const box = await threeWorktrees()
  const migration = Migration.make({ ...box.paths, home: box.home }, { KILO_DISABLE_CHANNEL_DB: "1" })
  expect((await migration.inspect({})).agentManager).toEqual({ worktrees: 3 })
  // Only feature-b's session is outside the last 2 weeks; the skip isn't known before the move.
  expect((await migration.inspect({ since })).agentManager).toEqual({ worktrees: 3, outside: 1 })
  // Sessions the store doesn't have, such as ones an earlier v2 build wrote to the shared file, don't count.
  const file = JSON.parse(await readFile(box.file, "utf8"))
  await writeFile(box.file, JSON.stringify({ ...file, sessions: { ses_v2_only: { worktreeId: "wt-a" } } }))
  expect((await migration.inspect({ since })).agentManager).toBeUndefined()
})

test("after the move each worktree shows only its moved sessions, the report names the others, and the backup keeps the file", async () => {
  const box = await threeWorktrees()
  const original = await sha(box.file)
  await using server = await serveStdio(box)
  const location = `location[directory]=${encodeURIComponent(box.work)}`
  const rpc = async (method: string, input: unknown) => {
    const deadline = Date.now() + 60_000
    while (true) {
      const response = await server
        .request("POST", `/api/rpc/kilocode.migration/${method}?${location}`, { input })
        .catch(() => undefined)
      // Plugins load asynchronously, and the server is briefly away while it starts again.
      const body = response ? ((await response.json()) as { output?: unknown }) : undefined
      if (response?.status === 200) return body?.output
      if (Date.now() > deadline) throw new Error(`${method}: ${response?.status} ${JSON.stringify(body)}`)
      await Bun.sleep(200)
    }
  }
  const choices = { sessions: { kind: "since", since }, backup: true }
  expect(((await rpc("start", { choices, client: "test" })) as KiloMigrationRpc.Status).state).toBe("backing_up")
  const deadline = Date.now() + 120_000
  while (((await rpc("status", {})) as KiloMigrationRpc.Status).state !== "done") {
    if (Date.now() > deadline) throw new Error("the move did not finish")
    await Bun.sleep(250)
  }
  const report = (await rpc("report", {})) as KiloMigrationRpc.Report
  expect(report.sessions.skipped.map((session) => session.sessionID)).toEqual(["ses_extra"])
  // feature-b's session was outside the window, and feature-c lost its skipped session but keeps the other.
  expect(report.worktrees).toEqual([
    { project: box.work, path: box.worktree("feature-b"), branch: "feature-b", sessions: 1 },
    { project: box.work, path: box.worktree("feature-c"), branch: "feature-c", sessions: 1 },
  ])
  // The move never writes the shared file; the backup holds it byte for byte, and its README puts it back.
  expect(await sha(box.file)).toBe(original)
  const backup = report.backup!.path
  expect(await sha(path.join(backup, "projects", "1", ".kilo", "agent-manager.json"))).toBe(original)
  expect(await readFile(path.join(backup, "README.txt"), "utf8")).toContain(
    `cp -p "${path.join(backup, "projects", "1", ".kilo", "agent-manager.json")}" "${box.file}"`,
  )

  // VS Code's Agent Manager loads the shared file and drops what the server can't open, as it does when it starts.
  const state = new WorktreeStateManager(box.work, () => undefined)
  expect((await state.load()).status).toBe("loaded")
  await pruneSubagents(
    state,
    {
      getSessionInfo: async (id) => {
        const response = await server.request("GET", `/api/session/${id}?${location}`)
        if (response.status === 404) return null
        if (response.status !== 200) return undefined
        const body = (await response.json()) as { data?: unknown }
        return (body.data ?? body) as never
      },
      clearSessionDirectory: () => undefined,
    },
    () => undefined,
  )
  const shown = (id: string) => state.getSessions(id).map((session) => session.id)
  expect(shown("wt-a")).toEqual(["ses_recent"])
  expect(shown("wt-b")).toEqual([])
  expect(shown("wt-c")).toEqual(["ses_old_root"])
  expect(state.getWorktrees().map((worktree) => worktree.id)).toEqual(["wt-a", "wt-b", "wt-c"])
}, 240_000)
