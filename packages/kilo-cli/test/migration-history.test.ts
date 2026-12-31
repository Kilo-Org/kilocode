import { Database as SQLite } from "bun:sqlite"
import { afterEach, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import path from "node:path"
import { KiloDatabase } from "../src/database"
import { Migration } from "../src/migration"
import { MigrationHistory } from "../src/migration/history"
import { MigrationRecord } from "../src/migration/record"
import { cleanup, closeAll, day, now, v1Profile } from "./lib/v1-machine"

// The history a moved session couldn't bring in whole (PR #17023 review, Plan step 25 (a)): a prompt only in v1's old
// `session_message` table, which v2's schema upgrade replaces, and a message v2 can't read. Neither may vanish behind
// "5 moved, 0 skipped", and the cleanup after the move removes no v1 original while one is reported.

afterEach(cleanup)

test("history preservation never creates a missing store", async () => {
  const profile = await v1Profile()
  const file = path.join(profile.paths.data, "missing.db")
  expect(MigrationHistory.keep(file)).toBe(0)
  expect(existsSync(file)).toBe(false)
})

const shared = { KILO_DISABLE_CHANNEL_DB: "1" }
const since = new Date(now - 15 * day).toISOString()

type Profile = Awaited<ReturnType<typeof v1Profile>>

function service(profile: Profile) {
  return Migration.make({ ...profile.paths, home: profile.home }, shared, () => {}, {
    held: () => false,
    restart: () => {},
    engine: { retryDelay: 0 },
    free: async () => Number.MAX_SAFE_INTEGER,
  })
}

async function until<A>(read: () => Promise<A> | A, done: (value: A) => boolean) {
  const deadline = Date.now() + 30_000
  while (true) {
    const value = await read()
    if (done(value)) return value
    if (Date.now() > deadline) throw new Error(`timed out; last: ${JSON.stringify(value)}`)
    await Bun.sleep(20)
  }
}

async function move(profile: Profile, backup = true) {
  const migration = service(profile)
  await migration.start({ choices: { sessions: { kind: "since", since }, backup } })
  await until(
    () => migration.status(),
    (status) => status.state === "done",
  )
  return migration
}

function migration(profile: Profile) {
  const install = KiloDatabase.readInstall(profile.paths.data)
  if (install.kind !== "found") throw new Error(install.kind)
  return install.record.migration
}

/** The moved sessions' organization files, which a verified move's cleanup removes. */
function organizationFiles(profile: Profile) {
  return ["session-visibility", "session-ingest-owner"].map((folder) => path.join(profile.paths.data, "storage", folder))
}

function count(profile: Profile) {
  return organizationFiles(profile)
    .map((folder) => new Bun.Glob("*.json").scanSync(folder))
    .reduce((sum, files) => sum + [...files].length, 0)
}

test("a prompt only in v1's old session_message table is kept as stored, reported, and nothing is removed", async () => {
  const profile = await v1Profile()
  closeAll()
  expect(profile.store.startsWith(profile.root + path.sep)).toBe(true)
  const prompt = JSON.stringify({ text: "only here", time: { created: now } })
  const db = new SQLite(profile.store)
  db.run(
    "INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ["msg_only_in_session_message", "ses_recent", "user", 1, now, now, prompt],
  )
  db.close()
  const files = count(profile)

  const moved = await move(profile)

  // The row survives the schema upgrade verbatim, in a Kilo-owned table, and stays out of v2's history.
  const store = new SQLite(profile.store, { readonly: true })
  expect(
    store.query("SELECT id, session_id, type, seq, data FROM kilo_v1_session_message").all(),
  ).toEqual([{ id: "msg_only_in_session_message", session_id: "ses_recent", type: "user", seq: 1, data: prompt }])
  expect(store.query("SELECT id FROM session_message WHERE id = 'msg_only_in_session_message'").all()).toEqual([])
  store.close()
  const report = await moved.report()
  expect(report.sessions.moved).toBe(5)
  expect(report.sessions.incomplete).toEqual([
    {
      sessionID: "ses_recent",
      title: expect.any(String),
      reasons: [{ reason: "v1-session-message", count: 1 }],
    },
  ])
  // The cleanup removes no v1 original while a moved session isn't whole.
  expect(report.removed).toEqual([])
  expect(report.kept).toContainEqual({ id: "session-organizations", reason: "not_verified", count: files })
  expect(count(profile)).toBe(files)
}, 60_000)

test("a message v2 can't read is reported, the report keeps it after a restart, and nothing is removed", async () => {
  const profile = await v1Profile()
  closeAll()
  const db = new SQLite(profile.store)
  db.run("UPDATE message SET data = '{}' WHERE id = 'msg_ses_recent_reply'")
  db.close()
  const files = count(profile)

  await move(profile)
  const expected = [
    {
      sessionID: "ses_recent",
      title: expect.any(String),
      reasons: [{ reason: "invalid-message", count: 1 }],
    },
  ]
  expect(migration(profile).report?.sessions.incomplete).toEqual(expected)
  expect(migration(profile).report?.removed).toEqual([])

  // A server stopped before it recorded the report: the next one builds it again from what the conversion recorded.
  await MigrationRecord.update(profile.paths.data, (current) => ({
    ...current,
    state: "converting",
    report: undefined,
    cleanup: undefined,
  }))
  const next = service(profile)
  const stop = next.watch()
  try {
    await until(
      () => migration(profile),
      (current) => current.state === "done" && current.cleanup !== undefined,
    )
  } finally {
    stop()
  }
  expect(migration(profile).report?.sessions.incomplete).toEqual(expected)
  expect(migration(profile).report?.removed).toEqual([])
  expect(count(profile)).toBe(files)
  for (const folder of organizationFiles(profile)) expect(existsSync(folder)).toBe(true)
}, 60_000)

test("without a backup the prompt is kept before the store opens, too", async () => {
  const profile = await v1Profile()
  closeAll()
  const db = new SQLite(profile.store)
  db.run(
    "INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ["msg_only_in_session_message", "ses_grandchild", "user", 1, now, now, "{}"],
  )
  db.close()

  const moved = await move(profile, false)

  const store = new SQLite(profile.store, { readonly: true })
  expect(store.query("SELECT id, session_id FROM kilo_v1_session_message").all()).toEqual([
    { id: "msg_only_in_session_message", session_id: "ses_grandchild" },
  ])
  store.close()
  expect((await moved.report()).sessions.incomplete).toEqual([
    { sessionID: "ses_grandchild", title: expect.any(String), reasons: [{ reason: "v1-session-message", count: 1 }] },
  ])
}, 60_000)
