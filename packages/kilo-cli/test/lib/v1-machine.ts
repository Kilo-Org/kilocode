// Throwaway Kilo v1 machines for the migration tests: the Kilo folders in a temporary directory and a v1 session store
// built from the v1 schema fixture. Nothing here reaches a real Kilo folder.
import { Database as SQLite } from "bun:sqlite"
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const dirs: string[] = []
const open: SQLite[] = []

/** Closes every store and removes every machine the tests made; call it in `afterEach`. */
export async function cleanup() {
  for (const db of open.splice(0)) db.close()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
}

/** Closes the stores still open, as quitting every Kilo app does. */
export function closeAll() {
  for (const db of open.splice(0)) db.close()
}

export const day = 86_400_000
export const now = Date.UTC(2026, 11, 12)

/** A machine's Kilo folders in a temporary directory: `<root>/data/kilo`, `<root>/config/kilo`, `<root>/state/kilo`. */
export async function machine() {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-migration-")))
  dirs.push(root)
  const paths = {
    data: path.join(root, "data", "kilo"),
    config: path.join(root, "config", "kilo"),
    state: path.join(root, "state", "kilo"),
  }
  await Promise.all(Object.values(paths).map((dir) => mkdir(dir, { recursive: true })))
  return { root, paths, home: path.join(root, "home"), store: path.join(paths.data, "kilo.db") }
}

/**
 * A Kilo v1 store with a session tree: a recent session with an old child and a recent grandchild, a recent child of an
 * old parent, and an old session no recent session reaches. Each session has a message and a part, and the event
 * journal holds a large row for each session, as a real v1 store does. The writer stays open in WAL mode.
 */
export async function v1Store(file: string) {
  const db = new SQLite(file)
  open.push(db)
  db.run("PRAGMA journal_mode = WAL")
  db.run("PRAGMA wal_autocheckpoint = 0")
  db.exec(await Bun.file(path.join(import.meta.dir, "..", "fixture", "kilo-v1-schema.sql")).text())
  db.run("INSERT INTO project (id, worktree, time_created, time_updated, sandboxes) VALUES ('prj', '/', 1, 2, '[]')")
  const sessions = [
    ["ses_old_root", null, now - 90 * day, now - 40 * day],
    ["ses_unrelated", null, now - 60 * day, now - 30 * day],
    ["ses_recent", null, now - 10 * day, now],
    ["ses_child_of_old", "ses_old_root", now - 50 * day, now],
    ["ses_child_of_recent", "ses_recent", now - 25 * day, now - 20 * day],
    ["ses_grandchild", "ses_child_of_recent", now - 2 * day, now],
  ] as const
  for (const [id, parent, created, updated] of sessions) {
    db.run(
      "INSERT INTO session (id, project_id, parent_id, slug, directory, path, title, version, time_created, time_updated) VALUES (?, 'prj', ?, ?, '/', '', ?, '7.0.0', ?, ?)",
      [id, parent, id, `Title ${id}`, created, updated],
    )
    db.run("INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, 1, 2, ?)", [
      `msg_${id}`,
      id,
      JSON.stringify({ role: "user" }),
    ])
    db.run("INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, 1, 2, ?)", [
      `prt_${id}`,
      `msg_${id}`,
      id,
      JSON.stringify({ type: "text", text: `hello from ${id}` }),
    ])
    db.run(
      "INSERT INTO event (id, aggregate_id, seq, type, data) VALUES (?, ?, 0, 'message.part.updated', ?)",
      [`evt_${id}`, id, JSON.stringify({ text: "x".repeat(1_000_000) })],
    )
  }
  return db
}

const model = { providerID: "kilo", modelID: "kilo-auto/free" }

/** The ids of the sessions `v1Conversations` writes, oldest tree first. */
export const conversationIDs = [
  "ses_old_root",
  "ses_unrelated",
  "ses_recent",
  "ses_child_of_old",
  "ses_child_of_recent",
  "ses_grandchild",
] as const

/**
 * A Kilo v1 store whose sessions upstream's transform can read: the session tree of `v1Store`, each session with a
 * prompt and an answer in a git project under `work`. The recent session's prompt carries a VS Code editor context and
 * its answer an ignored and a leftover transient text part; the old root names a v1 workspace. The store also holds a
 * v1 credential and account, and `events` journal rows of `eventBytes` each. The writer stays open in WAL mode.
 */
export async function v1Conversations(file: string, work: string, options: { events?: number; eventBytes?: number } = {}) {
  await mkdir(work, { recursive: true })
  const db = new SQLite(file)
  open.push(db)
  db.run("PRAGMA journal_mode = WAL")
  db.run("PRAGMA wal_autocheckpoint = 0")
  db.exec(await Bun.file(path.join(import.meta.dir, "..", "fixture", "kilo-v1-schema.sql")).text())
  db.run("INSERT INTO project (id, worktree, vcs, time_created, time_updated, sandboxes) VALUES ('prj', ?, 'git', 1, 2, '[]')", [
    work,
  ])
  db.run("INSERT INTO workspace (id, type, project_id, directory, time_used) VALUES ('wrk_v1', 'worktree', 'prj', ?, 1)", [work])
  const parents: Record<string, string | null> = {
    ses_child_of_old: "ses_old_root",
    ses_child_of_recent: "ses_recent",
    ses_grandchild: "ses_child_of_recent",
  }
  const times: Record<string, readonly [number, number]> = {
    ses_old_root: [now - 90 * day, now - 40 * day],
    ses_unrelated: [now - 60 * day, now - 30 * day],
    ses_recent: [now - 10 * day, now],
    ses_child_of_old: [now - 50 * day, now],
    ses_child_of_recent: [now - 25 * day, now - 20 * day],
    ses_grandchild: [now - 2 * day, now],
  }
  for (const id of conversationIDs) {
    const [created, updated] = times[id]!
    db.run(
      "INSERT INTO session (id, project_id, workspace_id, parent_id, slug, directory, path, title, version, agent, model, time_created, time_updated) VALUES (?, 'prj', ?, ?, ?, ?, '', ?, '7.0.0', 'code', ?, ?, ?)",
      [id, id === "ses_old_root" ? "wrk_v1" : null, parents[id] ?? null, id, work, `Title ${id}`, JSON.stringify({ id: model.modelID, providerID: model.providerID }), created, updated],
    )
    const prompt = { role: "user", time: { created }, agent: "code", model }
    db.run("INSERT INTO message VALUES (?, ?, ?, ?, ?)", [
      `msg_${id}_user`,
      id,
      created,
      created,
      JSON.stringify(id === "ses_recent" ? { ...prompt, editorContext: { activeFile: "src/app.ts", openTabs: ["src/app.ts"] } } : prompt),
    ])
    db.run("INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)", [
      `prt_${id}_user`,
      `msg_${id}_user`,
      id,
      created,
      created,
      JSON.stringify({ type: "text", text: `hello from ${id}` }),
    ])
    db.run("INSERT INTO message VALUES (?, ?, ?, ?, ?)", [
      `msg_${id}_reply`,
      id,
      created + 1,
      created + 2,
      JSON.stringify({
        role: "assistant",
        time: { created: created + 1, completed: created + 2 },
        parentID: `msg_${id}_user`,
        modelID: model.modelID,
        providerID: model.providerID,
        mode: "code",
        agent: "code",
        path: { cwd: work, root: work },
        cost: 0,
        tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
        finish: "stop",
      }),
    ])
    const answer = [
      { type: "text", text: `the real answer for ${id}` },
      ...(id === "ses_recent"
        ? [
            { type: "text", text: "hidden note", ignored: true },
            { type: "text", text: "⠋ Initializing snapshot…", metadata: { "kilocode.lifecycle": "transient" } },
          ]
        : []),
    ]
    answer.forEach((part, index) =>
      db.run("INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)", [
        `prt_${id}_reply_${index}`,
        `msg_${id}_reply`,
        id,
        created + 1,
        created + 2,
        JSON.stringify(part),
      ]),
    )
  }
  db.run(
    "INSERT INTO credential (id, integration_id, label, value, active, time_created, time_updated) VALUES ('crd_v1', 'anthropic', 'v1 key', ?, 1, 1, 1)",
    [JSON.stringify({ type: "key", key: "v1-credential-key" })],
  )
  db.run(
    "INSERT INTO account (id, email, url, access_token, refresh_token, time_created, time_updated) VALUES ('acc_v1', 'user@example.com', 'https://kilo.ai', 'access', 'refresh', 1, 1)",
  )
  const insert = db.prepare("INSERT INTO event (id, aggregate_id, seq, type, data) VALUES (?, ?, ?, 'message.part.updated', ?)")
  const payload = JSON.stringify({ text: "x".repeat(options.eventBytes ?? 1_000) })
  db.transaction(() => {
    for (let index = 0; index < (options.events ?? conversationIDs.length); index++)
      insert.run(`evt_${index}`, conversationIDs[index % conversationIDs.length]!, index, payload)
  })()
  return db
}

