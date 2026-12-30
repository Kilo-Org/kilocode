import { Database } from "bun:sqlite"
import { afterEach, expect, spyOn, test } from "bun:test"
import { chmod, mkdtemp, readdir, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { KiloDatabase } from "../src/database"
import { translate } from "../src/env"

const dirs: string[] = []
afterEach(() => Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))))

async function data() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kilo-database-"))
  dirs.push(dir)
  return dir
}

/** Runs `select` for a channel (the release channel unless set) and returns the store and what it printed to stderr. */
async function select(dir: string, env: Record<string, string | undefined> = {}, channel = "latest") {
  const errors = spyOn(console, "error").mockImplementation(() => {})
  try {
    const store = await KiloDatabase.select(env, { data: dir, channel })
    return { store, env, stderr: errors.mock.calls.map((call) => call.join(" ")).join("\n") }
  } finally {
    errors.mockRestore()
  }
}

/** A store with the tables of a Kilo v1 `kilo.db`. */
function v1(file: string) {
  const db = new Database(file)
  for (const table of ["session", "message", "part", "project", "kilo_board"])
    db.run(`CREATE TABLE ${table} (id TEXT)`)
  db.run("INSERT INTO session VALUES ('ses_v1')")
  db.close()
}

/** A store with the v2 session table. */
function v2(file: string) {
  const db = new Database(file)
  db.run("CREATE TABLE session_v2 (id TEXT)")
  db.run("INSERT INTO session_v2 VALUES ('ses_v2')")
  db.close()
}

async function record(dir: string, migration: Record<string, unknown>) {
  const now = "2026-12-11T10:00:00.000Z"
  const build = { version: "2.0.0", channel: "latest" }
  const value = {
    format: 1,
    installedAt: now,
    updatedAt: now,
    installedBy: build,
    updatedBy: build,
    platform: { os: "darwin", arch: "arm64" },
    migration,
  } satisfies Omit<KiloMigrationRpc.InstallRecord, "migration"> & { migration: unknown }
  await Bun.write(path.join(dir, "v2-install.json"), JSON.stringify(value))
}

const failure = (during: KiloMigrationRpc.State) => ({
  state: "failed",
  error: { code: "failed", message: "stopped", during, resumable: true },
})

async function snapshot(dir: string) {
  const names = (await readdir(dir)).toSorted()
  return { names, bytes: await Promise.all(names.map((name) => Bun.file(path.join(dir, name)).bytes())) }
}

test("the Kilo channel names the file: release channels share kilo.db, others get their own", async () => {
  const dir = await data()
  const file = (channel: string, env: Record<string, string | undefined> = {}) =>
    KiloDatabase.select(env, { data: dir, channel })
  expect(await file("latest")).toBe(path.join(dir, "kilo.db"))
  expect(await file("beta")).toBe(path.join(dir, "kilo.db"))
  expect(await file("v2")).toBe(path.join(dir, "kilo-v2.db"))
  expect(await file("local")).toBe(path.join(dir, "kilo-local.db"))
  expect(await file("feat/x y")).toBe(path.join(dir, "kilo-feat-x-y.db"))
  expect(await file("v2", { KILO_DISABLE_CHANNEL_DB: "true" })).toBe(path.join(dir, "kilo.db"))
  // Choosing the file creates nothing: the server creates the store.
  expect(await readdir(dir)).toEqual([])
})

test("KILO_DB and the store of a parent process win, and the choice reaches OPENCODE_DB", async () => {
  const dir = await data()
  const custom = path.join(dir, "sessions.db")
  const env: Record<string, string | undefined> = { KILO_DB: custom }
  translate(env)
  expect(await KiloDatabase.select(env, { data: dir, channel: "v2" })).toBe(custom)
  expect(env.OPENCODE_DB).toBe(custom)

  const parent: Record<string, string | undefined> = {}
  await KiloDatabase.select(parent, { data: dir, channel: "v2" })
  expect(parent.OPENCODE_DB).toBe(path.join(dir, "kilo-v2.db"))
  const child = { ...parent }
  expect(await KiloDatabase.select(child, { data: dir, channel: "local" })).toBe(parent.OPENCODE_DB!)

  // A child of a server on the in-memory store stays on it, also when the store has moved meanwhile.
  v2(path.join(dir, "kilo.db"))
  expect((await select(dir, { OPENCODE_DB: ":memory:" })).store).toBe(":memory:")
})

test("relative database overrides guard the file under data for both environment names", async () => {
  const dir = await data()
  v1(path.join(dir, "custom.db"))
  v1(path.join(dir, "kilo-local.db"))
  for (const key of ["KILO_DB", "OPENCODE_DB"]) {
    const env: Record<string, string> = { [key]: "./custom.db" }
    translate(env)
    await expect(select(dir, env, "local")).rejects.toThrow("Kilo v1 session store")
    env[key] = "./kilo-local.db"
    translate(env)
    expect((await select(dir, env, "local")).store).toBe(":memory:")
    const fresh = { [key]: "./new.db" }
    translate(fresh)
    expect((await select(dir, fresh)).store).toBe(path.join(dir, "new.db"))
    expect(fresh.OPENCODE_DB).toBe(path.join(dir, "new.db"))
  }
})

test("a Kilo v1 kilo.db gets an in-memory store, and the store and its directory stay byte for byte", async () => {
  const dir = await data()
  v1(path.join(dir, "kilo.db"))
  await Bun.write(path.join(dir, "auth.json"), JSON.stringify({ kilo: { type: "api", key: "v1-key" } }))
  const before = await snapshot(dir)

  const result = await select(dir)
  expect(result.store).toBe(":memory:")
  expect(result.env.OPENCODE_DB).toBe(":memory:")
  expect(result.stderr).toContain("holds Kilo v1 data that has not moved to Kilo v2")
  expect(result.stderr).toContain("keeps its sessions in memory")
  // No -wal, -shm or journal beside the store, and no change to it or to auth.json.
  expect(await snapshot(dir)).toEqual(before)
})

test("a Kilo v1 kilo.db that a running v1 app writes stays closed, with its WAL unchanged", async () => {
  const dir = await data()
  const file = path.join(dir, "kilo.db")
  v1(file)
  // An open connection keeps the last write in the WAL, as a running v1 app does.
  const app = new Database(file)
  app.run("PRAGMA journal_mode = WAL")
  app.run("PRAGMA wal_autocheckpoint = 0")
  app.run("INSERT INTO session VALUES ('ses_running')")
  try {
    const store = await Bun.file(file).bytes()
    const wal = await Bun.file(`${file}-wal`).bytes()
    expect((await select(dir)).store).toBe(":memory:")
    expect(await Bun.file(file).bytes()).toEqual(store)
    expect(await Bun.file(`${file}-wal`).bytes()).toEqual(wal)
  } finally {
    app.close()
  }
})

test("an older upstream store without Kilo tables also stays closed", async () => {
  const dir = await data()
  const db = new Database(path.join(dir, "kilo.db"))
  for (const table of ["session", "message", "part", "project"]) db.run(`CREATE TABLE ${table} (id TEXT)`)
  db.close()
  expect((await select(dir)).store).toBe(":memory:")
})

test("a store that cannot be read, or holds no tables, fails closed", async () => {
  const garbage = await data()
  await Bun.write(path.join(garbage, "kilo.db"), "not a database")
  expect((await select(garbage)).store).toBe(":memory:")
  expect(await Bun.file(path.join(garbage, "kilo.db")).text()).toBe("not a database")

  const empty = await data()
  await Bun.write(path.join(empty, "kilo.db"), "")
  expect((await select(empty)).store).toBe(":memory:")

  if (process.platform === "win32") return
  const locked = await data()
  v2(path.join(locked, "kilo.db"))
  await chmod(path.join(locked, "kilo.db"), 0o000)
  try {
    // Root reads any file, so the case only holds for a normal user.
    if (process.getuid?.() !== 0) expect((await select(locked)).store).toBe(":memory:")
  } finally {
    await chmod(path.join(locked, "kilo.db"), 0o600)
  }
})

test("a store that another process holds exclusively fails closed, also a v2 store", async () => {
  const dir = await data()
  const file = path.join(dir, "kilo.db")
  v2(file)
  const holder = new Database(file)
  holder.run("PRAGMA journal_mode = WAL")
  holder.run("PRAGMA locking_mode = EXCLUSIVE")
  holder.run("BEGIN EXCLUSIVE")
  holder.run("INSERT INTO session_v2 VALUES ('ses_held')")
  try {
    expect((await select(dir)).store).toBe(":memory:")
  } finally {
    holder.run("COMMIT")
    holder.close()
  }
}, 30_000)

test("a v2 store that a running v2 server writes opens the file", async () => {
  const dir = await data()
  const file = path.join(dir, "kilo.db")
  v2(file)
  const server = new Database(file)
  server.run("PRAGMA journal_mode = WAL")
  server.run("PRAGMA wal_autocheckpoint = 0")
  server.run("BEGIN IMMEDIATE")
  server.run("INSERT INTO session_v2 VALUES ('ses_writing')")
  try {
    expect((await select(dir)).store).toBe(file)
  } finally {
    server.run("COMMIT")
    server.close()
  }
})

test("a v2 store, or no store yet, opens the file", async () => {
  const fresh = await data()
  expect((await select(fresh)).store).toBe(path.join(fresh, "kilo.db"))

  const moved = await data()
  v2(path.join(moved, "kilo.db"))
  const before = await snapshot(moved)
  const result = await select(moved)
  expect(result.store).toBe(path.join(moved, "kilo.db"))
  expect(result.stderr).toBe("")
  expect(await snapshot(moved)).toEqual(before)
})

test("v2-install.json opens kilo.db only after the backup passed or was not asked for", async () => {
  const file = (dir: string) => path.join(dir, "kilo.db")
  for (const migration of [
    { state: "no_v1_data" },
    { state: "restarting" },
    { state: "converting" },
    { state: "cleaning" },
    { state: "done" },
    failure("restarting"),
    failure("converting"),
    failure("cleaning"),
  ]) {
    const dir = await data()
    v1(file(dir))
    await record(dir, migration)
    expect({ migration, store: (await select(dir)).store }).toEqual({ migration, store: file(dir) })
  }
  for (const migration of [{ state: "pending" }, { state: "backing_up" }, failure("backing_up"), { state: "failed" }]) {
    const dir = await data()
    v2(file(dir))
    await record(dir, migration)
    const result = await select(dir)
    expect({ migration, store: result.store }).toEqual({ migration, store: ":memory:" })
    expect(result.stderr).toContain("has not passed its backup yet")
  }
})

/** A Kilo v1 channel store with a row in v1's old `session_message` table, which v2's schema upgrade would replace. */
function v1Channel(file: string) {
  v1(file)
  const db = new Database(file)
  db.run("CREATE TABLE session_message (id TEXT, session_id TEXT, data TEXT)")
  db.run("INSERT INTO session_message VALUES ('msg_v1', 'ses_v1', '{}')")
  db.close()
}

function tables(file: string) {
  const db = new Database(file, { readonly: true })
  const found = {
    sessionV2: db.query("SELECT 1 FROM sqlite_master WHERE name = 'session_v2'").get() !== null,
    sessionMessage: db.query("SELECT id, session_id, data FROM session_message").all(),
  }
  db.close()
  return found
}

// Plan step 25 (c), the gate's part: a server of another channel, on its own store, must not open a Kilo v1 store once
// a move bound to `kilo.db` opens `kilo.db`. Opening it would run v2's schema upgrade there with no backup, and from
// then on it would count as a v2 store, so its v1 sessions could never move.
test("a v1 channel store stays closed while a move bound to kilo.db opens kilo.db, also once it is done", async () => {
  for (const state of ["restarting", "converting", "done"]) {
    const dir = await data()
    const local = path.join(dir, "kilo-local.db")
    v1Channel(local)
    v2(path.join(dir, "kilo.db"))
    await record(dir, { state, bound: { store: path.join(dir, "kilo.db"), config: "/c", state: "/s" } })
    const before = await snapshot(dir)

    const result = await select(dir, {}, "local")
    expect({ state, store: result.store }).toEqual({ state, store: ":memory:" })
    expect(KiloDatabase.held(result.env)).toBe(true)
    expect(result.stderr).toContain(`The move to Kilo v2 is bound to another store (${path.join(dir, "kilo.db")})`)
    expect(await KiloDatabase.opens(dir, local)).toBe(false)
    // kilo-local.db and everything beside it stay byte for byte: no session_v2, the same session_message rows.
    expect(await snapshot(dir)).toEqual(before)
    expect(tables(local)).toEqual({
      sessionV2: false,
      sessionMessage: [{ id: "msg_v1", session_id: "ses_v1", data: "{}" }],
    })
  }
})

test("a channel store with no v1 data opens, and so does the bound store", async () => {
  const bound = (dir: string) => ({ state: "done", bound: { store: path.join(dir, "kilo.db"), config: "/c", state: "/s" } })
  // No store yet, and a v2 store.
  const fresh = await data()
  await record(fresh, bound(fresh))
  expect((await select(fresh, {}, "local")).store).toBe(path.join(fresh, "kilo-local.db"))
  const upgraded = await data()
  v2(path.join(upgraded, "kilo-local.db"))
  await record(upgraded, bound(upgraded))
  expect((await select(upgraded, {}, "local")).store).toBe(path.join(upgraded, "kilo-local.db"))
  expect(await KiloDatabase.opens(upgraded, path.join(upgraded, "kilo-local.db"))).toBe(true)

  // The bound store opens, a v1 one too, as the move converts it; a move bound to a channel store opens that store.
  for (const state of ["restarting", "done"]) {
    const dir = await data()
    v1(path.join(dir, "kilo.db"))
    await record(dir, { ...bound(dir), state })
    expect((await select(dir)).store).toBe(path.join(dir, "kilo.db"))
  }
  const channel = await data()
  v1Channel(path.join(channel, "kilo-local.db"))
  await record(channel, { state: "restarting", bound: { store: path.join(channel, "kilo-local.db"), config: "/c", state: "/s" } })
  expect((await select(channel, {}, "local")).store).toBe(path.join(channel, "kilo-local.db"))
})

test("a record without bound is bound to kilo.db", async () => {
  for (const state of ["restarting", "done", "no_v1_data"]) {
    const dir = await data()
    v1Channel(path.join(dir, "kilo-local.db"))
    v1(path.join(dir, "kilo.db"))
    await record(dir, { state })
    expect({ state, store: (await select(dir)).store }).toEqual({ state, store: path.join(dir, "kilo.db") })
    const channel = await select(dir, {}, "local")
    expect({ state, store: channel.store }).toEqual({ state, store: ":memory:" })
    expect(channel.stderr).toContain("bound to another store")
  }
})

test("a v2-install.json that cannot be read keeps kilo.db closed", async () => {
  const invalid = await data()
  v2(path.join(invalid, "kilo.db"))
  await Bun.write(path.join(invalid, "v2-install.json"), "{")
  const result = await select(invalid)
  expect(result.store).toBe(":memory:")
  expect(result.stderr).toContain("could not be read")

  // A record of a later format, or with a state this build does not know, is not trusted either.
  const unknown = await data()
  await record(unknown, { state: "verifying" })
  expect((await select(unknown)).store).toBe(":memory:")
})

test("the database of an earlier kilo2 or upstream build is not adopted", async () => {
  const dir = await data()
  v2(path.join(dir, "opencode-v2.db"))
  v2(path.join(dir, "kilo2.db"))
  expect(await KiloDatabase.select({}, { data: dir, channel: "v2" })).toBe(path.join(dir, "kilo-v2.db"))
  expect(await Bun.file(path.join(dir, "kilo-v2.db")).exists()).toBe(false)
})

test("the v1 store is kilo.db in the data directory", async () => {
  const dir = await data()
  expect(KiloDatabase.v1Store(dir)).toBe(path.join(dir, "kilo.db"))
})

// A service the CLI starts inherits the store the CLI selected. The default store goes through the gate again, so a
// service started on a confirmed but unconverted store opens it instead of refusing it as a KILO_DB that holds v1 data.
test("an inherited default store goes through the store gate again, and so does the gate's in-memory store", async () => {
  const dir = await data()
  const file = path.join(dir, "kilo.db")
  v1(file)
  // The CLI before confirmation: the gate keeps the store closed, and says so to its children.
  const cli = await select(dir)
  expect(cli.store).toBe(":memory:")
  expect(KiloDatabase.held(cli.env)).toBe(true)
  const pending = await select(dir, { ...cli.env })
  expect(pending.store).toBe(":memory:")

  // After confirmation, the same child opens the store, and so does one that inherited the default store itself.
  await record(dir, { state: "converting" })
  const reopened = await select(dir, { ...cli.env })
  expect(reopened.store).toBe(file)
  expect(KiloDatabase.held(reopened.env)).toBe(false)
  expect((await select(dir, { OPENCODE_DB: file })).store).toBe(file)
  expect(await KiloDatabase.opens(dir, file)).toBe(true)

  // Before confirmation an inherited default store is kept closed instead of refused, and another v1 store is refused.
  const unconfirmed = await data()
  v1(path.join(unconfirmed, "kilo.db"))
  expect((await select(unconfirmed, { OPENCODE_DB: path.join(unconfirmed, "kilo.db") })).store).toBe(":memory:")
  expect(await KiloDatabase.opens(unconfirmed, path.join(unconfirmed, "kilo.db"))).toBe(false)
  await expect(select(dir, { OPENCODE_DB: path.join(unconfirmed, "kilo.db") })).rejects.toThrow("Kilo v1 session store")
  // An in-memory store the gate didn't choose stays as it is.
  expect(KiloDatabase.held({ OPENCODE_DB: ":memory:" })).toBe(false)
})

// A store named by `KILO_DB` reaches `select` as OPENCODE_DB. The server would migrate it in place, so a Kilo v1 store is
// refused, and nothing reads it as a normal store.
test("a Kilo v1 store named by KILO_DB is refused, and stays byte for byte", async () => {
  const dir = await data()
  const target = path.join(dir, "custom.db")
  v1(target)
  const before = await Bun.file(target).bytes()
  await expect(KiloDatabase.refuseV1Store(target)).rejects.toThrow("Kilo v1 session store")
  await expect(select(dir, { OPENCODE_DB: target })).rejects.toThrow("Kilo v1 session store")
  expect(await Bun.file(target).bytes()).toEqual(before)
  expect((await readdir(dir)).filter((name) => name.startsWith("custom.db"))).toEqual(["custom.db"])
})

test("a store without the tables only Kilo v1 creates is not refused as KILO_DB, and an unreadable one is", async () => {
  const dir = await data()
  // An older upstream store, or a v1 store from before its own tables: the server may open it.
  const upstream = path.join(dir, "upstream.db")
  const db = new Database(upstream)
  for (const table of ["session", "message", "part", "project"]) db.run(`CREATE TABLE ${table} (id TEXT)`)
  db.close()
  await expect(KiloDatabase.refuseV1Store(upstream)).resolves.toBeUndefined()
  expect((await select(dir, { OPENCODE_DB: upstream })).store).toBe(upstream)
  // A missing file is a new store.
  await expect(KiloDatabase.refuseV1Store(path.join(dir, "new.db"))).resolves.toBeUndefined()
  // A file the guard can't read could be a v1 store, so the start stops.
  const garbage = path.join(dir, "garbage.db")
  await Bun.write(garbage, "not a database")
  await expect(KiloDatabase.refuseV1Store(garbage)).rejects.toThrow("could not be read")
})
