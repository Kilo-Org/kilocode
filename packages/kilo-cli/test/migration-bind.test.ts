import { Database as SQLite } from "bun:sqlite"
import { afterEach, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import path from "node:path"
import { KiloDatabase } from "../src/database"
import { Migration } from "../src/migration"
import { MigrationBind } from "../src/migration/bind"
import { MigrationRecord } from "../src/migration/record"
import { MigrationSandbox } from "../src/migration/sandbox"
import { cleanup, closeAll, day, now, sandboxPolicy, sha256, v1Profile } from "./lib/v1-machine"

// The move is bound to its store and the folders it works on (PR #17023 review, Plan step 25 (c), Decision of
// 2026-12-16): a server on another store only shows it, every step works on the recorded folders, and Kilo Desktop,
// which gives its server its own state folder, carries a move begun in the TUI or VS Code, and the reverse.

afterEach(cleanup)

const shared = { KILO_DISABLE_CHANNEL_DB: "1" }
const since = new Date(now - 15 * day).toISOString()

type Profile = Awaited<ReturnType<typeof v1Profile>>
type Folders = { readonly data: string; readonly config: string; readonly state: string }

function service(
  profile: Profile,
  input: { env?: Record<string, string>; held?: boolean; paths?: Folders; restart?: () => void } = {},
) {
  return Migration.make({ ...(input.paths ?? profile.paths), home: profile.home }, input.env ?? shared, () => {}, {
    held: () => input.held ?? false,
    restart: input.restart ?? (() => {}),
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

function migration(profile: Profile) {
  const install = KiloDatabase.readInstall(profile.paths.data)
  if (install.kind !== "found") throw new Error(install.kind)
  return install.record.migration
}

/** Confirms a move with a backup on a server that waits for its restart: the move stops at `restarting`. */
async function confirmed(profile: Profile, paths?: Folders) {
  const first = service(profile, { held: true, paths })
  await first.start({ choices: { sessions: { kind: "since", since }, backup: true } })
  await until(
    () => migration(profile).state,
    (state) => state === "restarting",
  )
  return first
}

/** Runs a server start until the move is done with its cleanup. */
async function carry(profile: Profile, paths?: Folders) {
  const next = service(profile, { paths })
  const stop = next.watch()
  try {
    await until(
      () => migration(profile),
      (current) => current.state === "done" && current.cleanup !== undefined,
    )
  } finally {
    stop()
  }
}

function converted(store: string) {
  if (!existsSync(store)) return false
  const db = new SQLite(store, { readonly: true })
  const found = db.query("SELECT 1 FROM sqlite_master WHERE name = 'session_v2'").get() !== null
  db.close()
  return found
}

const visibility = (profile: Profile, id: string) =>
  path.join(profile.paths.data, "storage", "session-visibility", `${sha256(id)}.json`)

/** A Kilo Desktop state folder with v1 sandbox settings beside it: a preference and `ses_recent`'s policy. */
async function desktop(profile: Profile) {
  const state = MigrationBind.desktopCandidates({}, profile.home)[0]!
  expect(state.startsWith(profile.root + path.sep)).toBe(true)
  const policy = path.join(path.dirname(state), "kilo-sandbox-policy", sha256("ses_recent"), `${sha256(profile.work)}.json`)
  const preference = path.join(path.dirname(state), "kilo-sandbox-preference", `${sha256(profile.work)}.json`)
  await mkdir(path.dirname(policy), { recursive: true })
  await mkdir(path.dirname(preference), { recursive: true })
  await writeFile(policy, JSON.stringify({ ...sandboxPolicy, mode: "desktop" }))
  await writeFile(preference, "true")
  // A file Kilo v1's server kept in Desktop's state folder, which the move leaves where it is.
  await mkdir(state, { recursive: true })
  await writeFile(path.join(state, "model.json"), "{}")
  return { state, policy, preference }
}

test("a server on another channel's store only shows the move: no step, no cleanup, and kilo.db's server finishes it", async () => {
  const profile = await v1Profile()
  closeAll()
  await confirmed(profile)
  const local = path.join(profile.paths.data, `kilo-${KiloDatabase.channel}.db`)
  expect(local).not.toBe(profile.store)

  // Marius's repro (PR #17023 review): a server of another channel, on its own store, starts while the move waits.
  const other = service(profile, { env: {} })
  expect(other.store).toBe(local)
  const stop = other.watch()
  await Bun.sleep(2_500)
  stop()
  expect(migration(profile).state).toBe("restarting")
  expect(migration(profile).bound?.store).toBe(profile.store)
  expect(await other.status()).toMatchObject({ state: "restarting", elsewhere: { store: profile.store } })
  expect(converted(profile.store)).toBe(false)
  expect(converted(local)).toBe(false)
  // Step 19's cleanup never ran there: every v1 original stays.
  expect(migration(profile).cleanup).toBeUndefined()
  expect(existsSync(visibility(profile, "ses_recent"))).toBe(true)
  // It can't resume a failed move either.
  await MigrationRecord.update(profile.paths.data, (current) => ({
    ...current,
    state: "failed",
    error: { code: "failed", message: "stopped", during: "restarting", resumable: true },
  }))
  await expect(other.resume({})).rejects.toMatchObject({ code: "not_resumable" })
  expect(migration(profile).state).toBe("failed")

  await service(profile).resume({})
  await carry(profile)
  expect(converted(profile.store)).toBe(true)
  expect(migration(profile).report?.sessions.moved).toBe(5)
  expect(migration(profile).report?.removed).toContain(visibility(profile, "ses_recent"))

  // Once the move is done, the channel server, which the store gate keeps in memory, still shows that the move ran on
  // another store, and is never asked to start again on its own store.
  // That channel has Kilo v1 sessions of its own.
  const own = new SQLite(local)
  for (const table of ["session", "message", "part", "project", "kilo_board"]) own.run(`CREATE TABLE ${table} (id TEXT)`)
  own.run("INSERT INTO session VALUES ('ses_local')")
  own.close()
  const restarts = { count: 0 }
  const kept = service(profile, { env: {}, held: true, restart: () => restarts.count++ })
  expect(await kept.status()).toMatchObject({ state: "restarting", elsewhere: { store: profile.store } })
  const watching = kept.watch()
  await Bun.sleep(2_500)
  watching()
  expect(restarts.count).toBe(0)
  expect(converted(local)).toBe(false)
}, 60_000)

test("a move confirmed in the TUI and carried by Kilo Desktop works on the TUI's folders and each Desktop folder", async () => {
  if (process.platform === "win32") return
  const profile = await v1Profile()
  closeAll()
  const box = await desktop(profile)
  await confirmed(profile)
  expect(migration(profile).bound).toEqual({
    store: profile.store,
    config: profile.paths.config,
    state: profile.paths.state,
    desktop: [box.state],
  })

  // Kilo Desktop gives its server its own state folder.
  await carry(profile, { ...profile.paths, state: box.state })

  const report = migration(profile).report!
  // The TUI's items went to the TUI's folders, not Desktop's.
  expect(existsSync(path.join(profile.paths.state, "prompt-history.jsonl"))).toBe(true)
  expect(existsSync(path.join(box.state, "prompt-history.jsonl"))).toBe(false)
  expect(JSON.parse(await readFile(path.join(profile.paths.config, "cli.json"), "utf8"))).toMatchObject({
    theme: { name: "kilo" },
  })
  // Each folder's settings landed in its own `<state>/sandbox`.
  const policy = (state: string) => path.join(state, "sandbox", "policy", sha256("ses_recent"), `${sha256(profile.work)}.json`)
  expect(JSON.parse(await readFile(policy(box.state), "utf8"))).toMatchObject({ mode: "desktop" })
  expect(JSON.parse(await readFile(policy(profile.paths.state), "utf8"))).toMatchObject({ mode: "proxy" })
  expect(await readFile(path.join(box.state, "sandbox", "preference", `${sha256(profile.work)}.json`), "utf8")).toBe("true")
  const item = report.items.find((entry) => entry.id === "sandbox-settings")!
  expect(item.count).toBe(4)
  expect(item.detail).toContain(`Kilo Desktop (${box.state}): 2 copied`)
  // The backup holds Desktop's settings, and the README puts them back.
  const backup = report.backup!.path
  const saved = path.join(backup, "desktop-state", "1", "kilo-sandbox-policy", sha256("ses_recent"), `${sha256(profile.work)}.json`)
  expect(JSON.parse(await readFile(saved, "utf8"))).toMatchObject({ mode: "desktop" })
  expect(await readFile(path.join(backup, "README.txt"), "utf8")).toContain(
    `cp -Rp "${path.join(backup, "desktop-state", "1")}/." "${path.dirname(box.state)}"`,
  )
  // Step 19 removed Desktop's v1 files, which Kilo v2 and the backup hold byte for byte.
  expect(report.removed).toEqual(expect.arrayContaining([box.policy, box.preference]))
  for (const file of [box.policy, box.preference]) expect(existsSync(file)).toBe(false)
  // Other v1 files in Desktop's state folder are named, and stay.
  expect(report.kept).toContainEqual({ id: "desktop-state", reason: "later_version", count: 1, paths: [box.state] })
  expect(existsSync(path.join(box.state, "model.json"))).toBe(true)
}, 60_000)

test("a move confirmed in Kilo Desktop is bound to the TUI's folders, and the TUI carries it", async () => {
  if (process.platform === "win32") return
  const profile = await v1Profile()
  closeAll()
  // The TUI uses the default state folder, as it does without XDG_STATE_HOME.
  const tui = path.join(profile.home, ".local", "state", "kilo")
  await mkdir(path.dirname(path.dirname(tui)), { recursive: true })
  await rename(path.dirname(profile.paths.state), path.dirname(tui))
  const folders = { ...profile.paths, state: tui }
  const box = await desktop(profile)

  await confirmed(profile, { ...profile.paths, state: box.state })
  expect(migration(profile).bound).toEqual({ store: profile.store, config: profile.paths.config, state: tui, desktop: [box.state] })

  await carry(profile, folders)
  expect(existsSync(path.join(tui, "prompt-history.jsonl"))).toBe(true)
  expect(JSON.parse(await readFile(path.join(profile.paths.config, "cli.json"), "utf8"))).toMatchObject({
    theme: { name: "kilo" },
  })
  expect(existsSync(path.join(box.state, "sandbox", "policy", sha256("ses_recent")))).toBe(true)
  expect(existsSync(path.join(tui, "sandbox", "policy", sha256("ses_recent")))).toBe(true)
}, 60_000)

test("a record from before the binding resumes on kilo.db, and is bound then", async () => {
  const profile = await v1Profile()
  closeAll()
  await confirmed(profile)
  await MigrationRecord.update(profile.paths.data, (current) => ({ ...current, bound: undefined }))
  // A server of another channel still keeps off it.
  const other = service(profile, { env: {} })
  expect((await other.status()).elsewhere).toEqual({ store: profile.store })

  await carry(profile)
  expect(migration(profile).state).toBe("done")
  expect(migration(profile).bound).toMatchObject({ store: profile.store, state: profile.paths.state })
}, 60_000)

test("a Desktop folder that is the TUI's, or that v1 didn't use, is handled once", async () => {
  const profile = await v1Profile()
  closeAll()
  const box = await desktop(profile)
  const tui = MigrationSandbox.places(profile.paths)
  expect(tui).toHaveLength(1)
  // A user-set XDG_STATE_HOME: Desktop's server shares the TUI's state folder, so nothing extra is bound.
  expect(MigrationBind.fresh(profile.paths, profile.store, {}, profile.home).desktop).toEqual([box.state])
  expect(MigrationBind.fresh({ ...profile.paths, state: box.state }, profile.store, {}, profile.home).state).toBe(
    path.join(profile.home, ".local", "state", "kilo"),
  )
  expect(MigrationSandbox.places({ ...profile.paths, desktop: [profile.paths.state] })).toEqual(tui)
  // Once v1's fallback state folder exists, every v1 app used it: Desktop's own folder isn't read again.
  await mkdir(path.join(profile.paths.data, "state"), { recursive: true })
  const fallback = MigrationSandbox.places({ ...profile.paths, desktop: [box.state] })
  expect(fallback).toHaveLength(1)
}, 60_000)
