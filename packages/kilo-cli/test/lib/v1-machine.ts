// Throwaway Kilo v1 machines for the migration tests: the Kilo folders in a temporary directory and a v1 session store
// built from the v1 schema fixture. Nothing here reaches a real Kilo folder.
import { Database as SQLite } from "bun:sqlite"
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { MigrationItems } from "../../src/migration/items"
import { MigrationRecord } from "../../src/migration/record"

const dirs: string[] = []
const open: SQLite[] = []

/** Closes every store and removes every machine the tests made; call it in `afterEach`. */
export async function cleanup() {
  closeAll()
  // Bun may finalize SQLite handles after close on Windows.
  if (process.platform === "win32") Bun.gc(true)
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })))
}

/** Closes the stores still open, as quitting every Kilo app does. */
export function closeAll() {
  for (const db of open.splice(0)) db.close()
}

/** Snapshot an idle writer before SQLite checkpoints and removes its WAL on last close. */
export async function closeWithWal(store: string) {
  const files = [store, `${store}-wal`]
  const bytes = await Promise.all(files.map((file) => readFile(file)))
  closeAll()
  if (existsSync(files[1])) return
  await rm(`${store}-shm`, { force: true })
  await Promise.all(files.map((file, index) => writeFile(file, bytes[index])))
}

export const day = 86_400_000
export const now = Date.UTC(2026, 11, 12)

/** Simulate a collision after confirmation but before the runner publishes its backup. */
export async function occupiedBackup(data: string, folder: string) {
  await mkdir(folder)
  await writeFile(path.join(folder, "mine.txt"), "mine")
  await MigrationRecord.write(data, {
    format: 1,
    installedAt: "2026-12-13T10:00:00.000Z",
    updatedAt: "2026-12-13T10:00:00.000Z",
    installedBy: { version: "local", channel: "local" },
    updatedBy: { version: "local", channel: "local" },
    platform: { os: process.platform, arch: process.arch },
    migration: {
      state: "backing_up",
      confirmedAt: "2026-12-13T10:00:00.000Z",
      choices: { sessions: { kind: "all" }, backup: true },
      backup: { path: folder, state: "pending" },
    },
  })
}

/** Keep drive letters out of tar arguments: some Windows runners use GNU tar's remote archive syntax. */
export async function unpackStore(backup: string, cwd: string) {
  const stdin = await readFile(path.join(backup, "data", "kilo.db.tar.gz"))
  const tar = Bun.spawnSync(["tar", "-xzf", "-"], { cwd, stdin })
  if (tar.exitCode !== 0) throw new Error(`tar exited ${tar.exitCode}: ${tar.stderr.toString()}`)
}

/** A machine's Kilo folders in a temporary directory: `<root>/data/kilo`, `<root>/config/kilo`, `<root>/state/kilo`. */
export async function machine() {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-migration-")))
  dirs.push(root)
  const paths = {
    home: path.join(root, "home"),
    data: path.join(root, "data", "kilo"),
    config: path.join(root, "config", "kilo"),
    state: path.join(root, "state", "kilo"),
  }
  await Promise.all(Object.values(paths).map((dir) => mkdir(dir, { recursive: true })))
  return { root, paths, home: paths.home, store: path.join(paths.data, "kilo.db") }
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
    db.run(
      "INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, 1, 2, ?)",
      [`prt_${id}`, `msg_${id}`, id, JSON.stringify({ type: "text", text: `hello from ${id}` })],
    )
    db.run("INSERT INTO event (id, aggregate_id, seq, type, data) VALUES (?, ?, 0, 'message.part.updated', ?)", [
      `evt_${id}`,
      id,
      JSON.stringify({ text: "x".repeat(1_000_000) }),
    ])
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
export async function v1Conversations(
  file: string,
  work: string,
  options: { events?: number; eventBytes?: number } = {},
) {
  await mkdir(work, { recursive: true })
  const db = new SQLite(file)
  open.push(db)
  db.run("PRAGMA journal_mode = WAL")
  db.run("PRAGMA wal_autocheckpoint = 0")
  db.exec(await Bun.file(path.join(import.meta.dir, "..", "fixture", "kilo-v1-schema.sql")).text())
  db.run(
    "INSERT INTO project (id, worktree, vcs, time_created, time_updated, sandboxes) VALUES ('prj', ?, 'git', 1, 2, '[]')",
    [work],
  )
  db.run(
    "INSERT INTO workspace (id, type, project_id, directory, time_used) VALUES ('wrk_v1', 'worktree', 'prj', ?, 1)",
    [work],
  )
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
      [
        id,
        id === "ses_old_root" ? "wrk_v1" : null,
        parents[id] ?? null,
        id,
        work,
        `Title ${id}`,
        JSON.stringify({ id: model.modelID, providerID: model.providerID }),
        created,
        updated,
      ],
    )
    const prompt = { role: "user", time: { created }, agent: "code", model }
    db.run("INSERT INTO message VALUES (?, ?, ?, ?, ?)", [
      `msg_${id}_user`,
      id,
      created,
      created,
      JSON.stringify(
        id === "ses_recent"
          ? { ...prompt, editorContext: { activeFile: "src/app.ts", openTabs: ["src/app.ts"] } }
          : prompt,
      ),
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
  const insert = db.prepare(
    "INSERT INTO event (id, aggregate_id, seq, type, data) VALUES (?, ?, ?, 'message.part.updated', ?)",
  )
  const payload = JSON.stringify({ text: "x".repeat(options.eventBytes ?? 1_000) })
  db.transaction(() => {
    for (let index = 0; index < (options.events ?? conversationIDs.length); index++)
      insert.run(`evt_${index}`, conversationIDs[index % conversationIDs.length]!, index, payload)
  })()
  return db
}

/**
 * A whole Kilo v1 machine with one of every Kilo-specific thing the move knows about (MigrationItems.catalog), all made
 * up: the session store of `v1Conversations` with a board, a cloud continuation and a billing pin; the data, state and
 * config folders' Kilo files; legacy Kilo Code files in the home folder and the project; the project's Agent Manager
 * files; VS Code's global storage of the v1 extension; the `kilo account` store and the sandbox settings. The project
 * folder is `<root>/work`, the one the store's project names. `itemIDs` lists what `inspect` finds on it, in order.
 */
export async function v1Profile() {
  const m = await machine()
  const work = path.join(m.root, "work")
  const db = await v1Conversations(m.store, work)
  db.run(
    "INSERT INTO kilo_board (root_session_id, objective, next_seq, message_count, message_bytes, time_created, time_updated) VALUES ('ses_recent', 'Ship the sample', 2, 1, 5, 1, 2)",
  )
  db.run(
    "INSERT INTO kilo_board_message (id, board_root_session_id, seq, time_created, sender_session_id, recipient, type, body, source_message_id, source_call_id) VALUES ('bmsg_1', 'ses_recent', 1, 1, 'ses_grandchild', 'main', 'INFO', 'hello', 'msg_ses_grandchild_reply', 'call_1')",
  )
  db.run(
    "INSERT INTO kilo_continuation_intent VALUES ('acc_v1', 'op_1', '{}', 'https://app.kilo.ai', 'kilo-cloud', '{}', 1, ?)",
    [now + 30 * day],
  )
  db.run("CREATE TABLE kilo_session_billing (id TEXT PRIMARY KEY NOT NULL, source TEXT, history TEXT, pin TEXT)")
  const billing = db.prepare("INSERT INTO kilo_session_billing VALUES (?, ?, ?, ?)")
  for (const [id, row] of Object.entries(sessionBilling)) billing.run(id, row.source, row.history, row.pin)

  const at = (dir: string, entries: Record<string, string>) =>
    Promise.all(
      Object.entries(entries).map(async ([name, text]) => {
        const file = path.join(dir, name)
        await mkdir(path.dirname(file), { recursive: true })
        await Bun.write(file, text)
      }),
    )
  const prompt = { input: "explain the sample", parts: [{ type: "text", text: "explain the sample" }], mode: "normal" }
  await Promise.all([
    at(m.paths.data, {
      "auth.json": JSON.stringify({ anthropic: { type: "api", key: "sample-key" } }),
      "mcp-auth.json": JSON.stringify({ sample: { tokens: { accessToken: "sample-token" } } }),
      "memory/work-0123456789ab/project.md": "# Sample project memory",
      "plans/1700000000000-sample.md": "# Sample plan",
      "storage/wakeup/ses_recent/wku_1.json": JSON.stringify({
        id: "wku_1",
        sessionID: "ses_recent",
        prompt: "check",
        dueAt: now,
      }),
      "storage/cron/ses_recent/crn_1.json": JSON.stringify({
        id: "crn_1",
        sessionID: "ses_recent",
        schedule: "0 9 * * *",
      }),
      "storage/session_diff/ses_recent.json": "[]",
      ...Object.fromEntries(
        Object.entries(sessionVisibility).map(([id, text]) => [`storage/session-visibility/${sha256(id)}.json`, text]),
      ),
      ...Object.fromEntries(
        Object.entries(sessionIngestOwner).map(([id, text]) => [`storage/session-ingest-owner/${sha256(id)}.json`, text]),
      ),
      "session-export.db": "sample export queue",
      "session-export-workspace.json": "{}",
      "managed-permissions-v1/sample.json": "{}",
      "retention/state.json": JSON.stringify({ last: now }),
      "telemetry-id": "00000000-0000-4000-8000-000000000000",
      "telemetry-profile.json": JSON.stringify({ token: "sample", email: "user@example.com", fetchedAt: now }),
      "worktree-pool/work-abc123/README.md": "warm worktree",
    }),
    at(m.paths.state, {
      "prompt-history.jsonl": JSON.stringify(prompt) + "\n",
      "prompt-stash.jsonl": JSON.stringify({ input: prompt.input, parts: prompt.parts, timestamp: now }) + "\n",
      "model.json": JSON.stringify({ recent: [], favorite: [] }),
      "kv.json": JSON.stringify({ theme: "kilo" }),
      "indexing/roo-index-cache-0a.json": "{}",
      "plugin-meta.json": "{}",
      "session-turn/ses_recent.1": "sample-host",
    }),
    // The sandbox settings v1 keeps beside its state folder: the last choice in the project, and the policies of a
    // recent session and of an old one no recent session reaches, which a move of the last 15 days leaves behind.
    at(path.dirname(m.paths.state), {
      [`kilo-sandbox-preference/${sha256(work)}.json`]: "true",
      [`kilo-sandbox-policy/${sha256("ses_recent")}/${sha256(work)}.json`]: JSON.stringify(sandboxPolicy),
      [`kilo-sandbox-policy/${sha256("ses_unrelated")}/${sha256(work)}.json`]: JSON.stringify({
        ...sandboxPolicy,
        mode: "deny",
        enabled: false,
      }),
    }),
    at(m.paths.config, {
      "kilo.jsonc": JSON.stringify({ model: "kilo/kilo-auto/free" }),
      "skills/review/SKILL.md": "# Review",
      "tui.json": JSON.stringify({ theme: "kilo" }),
      "tui.jsonc": JSON.stringify({ keybinds: {} }),
      "opencode.json": "{}",
      ".bash-permission-migrated": "",
      "legacy-settings.json": "{}",
    }),
    at(m.home, {
      ".kilocode/rules/style.md": "Use tabs.",
      ".kilocodemodes": "customModes: []",
      ".kilocode/.kilocodeignore": "*.pem\n",
      ".kilo/bin/kilo": "installed binary, not config",
    }),
    at(work, {
      ".kilo/agent-manager.json": JSON.stringify({
        version: 1,
        worktrees: {},
        sessions: { ses_recent: { worktreeId: null } },
      }),
      ".kilo/setup-script.sh": "#!/bin/sh\n",
      ".kilo/worktrees/feature/README.md": "a worktree",
      ".kilo/jetbrains.json": "{}",
      ".kilo/rules/project.md": "Prefer small functions.",
      ".kilo/workflows/release.md": "# Release",
      ".kilo/mcp.json": JSON.stringify({ mcpServers: {} }),
      ".kilo/tui.jsonc": JSON.stringify({ theme: "kilo" }),
      ".kilocoderules": "Legacy rule.",
      ".kilocodeignore": "secrets/\n",
      ".kilocode/config.json": JSON.stringify({ project: { id: "sample-project" } }),
      ".kilocode/rules/legacy.md": "Legacy project rule.",
    }),
    at(MigrationItems.vscodeStorage(m.home, {}), {
      "tasks/task-1/api_conversation_history.json": "[]",
      "settings/mcp_settings.json": JSON.stringify({ mcpServers: {} }),
    }),
    at(MigrationItems.accountStore(m.home, {}), { "production.keyring.sqlite": "sample" }),
  ])
  return { ...m, work, db }
}

/** The SHA-256 of `value` in hex: how Kilo v1 names a per-session or per-directory file. */
export function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex")
}

const organization = "6f1c2a8e-3b4d-4e5f-9a0b-1c2d3e4f5a6b"

/**
 * Each session's organization as `v1Profile` stores it, the text v1 writes to `storage/session-visibility`: an
 * organization, personal (`null`), and unknown (no value), for moved sessions and for one a 15-day move leaves behind.
 */
export const sessionVisibility: Record<string, string> = {
  ses_recent: JSON.stringify({ organization }),
  ses_child_of_recent: JSON.stringify({ organization: null }),
  ses_grandchild: JSON.stringify({}),
  ses_unrelated: JSON.stringify({ organization }),
}

/**
 * The `kilo_session_billing` rows of `v1Profile`: a root with a real billing pin (v1 wrote those from 2026-12-03 to
 * 2026-12-06), its child pointing at it, a session with an empty pin, and the session a 15-day move leaves behind.
 */
export const sessionBilling: Record<string, { source: string | null; history: string | null; pin: string | null }> = {
  ses_recent: {
    source: null,
    history: JSON.stringify({ organization }),
    pin: JSON.stringify({ binding: { origin: "https://api.kilo.ai", account: "a".repeat(64), organization } }),
  },
  ses_child_of_recent: { source: "ses_recent", history: null, pin: null },
  ses_old_root: { source: null, history: JSON.stringify({ fresh: true }), pin: JSON.stringify({ binding: null }) },
  ses_unrelated: { source: null, history: JSON.stringify({ organization: null }), pin: JSON.stringify({ binding: null }) },
}

/** The account hashes that own the sync of personal sessions, as v1 writes them to `storage/session-ingest-owner`. */
export const sessionIngestOwner: Record<string, string> = {
  ses_child_of_recent: JSON.stringify("b".repeat(64)),
  ses_unrelated: JSON.stringify("c".repeat(64)),
}

/** A sandbox policy as Kilo v1 writes it (`SandboxStore.Snapshot`). */
export const sandboxPolicy = {
  enabled: true,
  mode: "proxy",
  allowedHosts: ["registry.npmjs.org"],
  writablePaths: ["/tmp/sample"],
  version: 3,
}

/** What `inspect` finds on `v1Profile`, in its order: every item the move knows about. */
export const itemIDs = ["sessions", "settings", "skills", ...MigrationItems.catalog.map((item) => item.id)] as const
