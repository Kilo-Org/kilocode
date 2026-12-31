import { Database as SQLite } from "bun:sqlite"
import { afterEach, expect, test } from "bun:test"
import type { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { existsSync } from "node:fs"
import { readdir, readFile, rename, writeFile } from "node:fs/promises"
import path from "node:path"
import { KiloDatabase } from "../src/database"
import { Migration } from "../src/migration"
import { MigrationBackup } from "../src/migration/backup"
import { mapFiles } from "../src/migration/files"
import { MigrationRecord } from "../src/migration/record"
import { cleanup, closeAll, day, now, v1Profile } from "./lib/v1-machine"

// The backup is checked each time the move passes its step, not only when it is made (PR #17023 review, Plan step 25
// (b), Decisions of 2026-12-16 and 2026-12-17): a damaged, out-of-date or wrong backup stops the move before anything
// opens the store, the user chooses what happens, and no backup is ever deleted.

afterEach(cleanup)

test("large inventories keep order without opening a file per session at once", async () => {
  let active = 0
  let peak = 0
  const ids = Array.from({ length: 4097 }, (_, i) => `ses_${i}`)
  const result = await mapFiles(ids, async (id) => {
    peak = Math.max(peak, ++active)
    await Promise.resolve()
    active--
    return id
  })
  expect(peak).toBeLessThanOrEqual(32)
  expect(result).toEqual(ids)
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

function migration(profile: Profile) {
  const install = KiloDatabase.readInstall(profile.paths.data)
  if (install.kind !== "found") throw new Error(install.kind)
  return install.record.migration
}

/** Whether a v2 server ever opened the store: v2's schema upgrade adds `session_v2`. */
function opened(profile: Profile) {
  const db = new SQLite(profile.store, { readonly: true })
  const found = db.query("SELECT 1 FROM sqlite_master WHERE name = 'session_v2'").get() !== null
  db.close()
  return found
}

/**
 * A move confirmed with a backup whose server stopped after the backup folder got its final name and before the
 * record said the backup passed: the folder is complete, the record says `running`.
 */
async function published(profile: Profile) {
  const target = MigrationBackup.target(profile.paths.data)
  expect(target.startsWith(profile.root + path.sep)).toBe(true)
  const stamp = new Date().toISOString()
  const build = { version: "test", channel: "local" }
  await MigrationRecord.write(profile.paths.data, {
    format: 1,
    installedAt: stamp,
    updatedAt: stamp,
    installedBy: build,
    updatedBy: build,
    platform: { os: process.platform, arch: process.arch },
    migration: {
      state: "backing_up",
      confirmedAt: stamp,
      choices: { sessions: { kind: "since", since }, backup: true },
      found: { sessions: 6, selected: 5 },
      backup: { path: target, state: "running" },
    },
  })
  await MigrationBackup.run({
    paths: profile.paths,
    store: profile.store,
    target,
    env: shared,
    home: profile.home,
    free: async () => Number.MAX_SAFE_INTEGER,
  })
  return target
}

/** Runs a server start until the move stops or ends. */
async function serverStart(profile: Profile) {
  const next = service(profile)
  const stop = next.watch()
  try {
    await until(
      () => migration(profile).state,
      (state) => state === "failed" || state === "done",
    )
  } finally {
    stop()
  }
  return next
}

const archive = (target: string) => path.join(target, "data", "kilo.db.tar.gz")

test("a resumed backup whose archive is gone stops the move before the store opens, and names the file", async () => {
  const profile = await v1Profile()
  closeAll()
  const target = await published(profile)
  await rename(archive(target), `${archive(target)}.aside`)

  await serverStart(profile)

  const current = migration(profile)
  expect(current.state).toBe("failed")
  expect(current.error).toMatchObject({
    code: "backup_damaged",
    during: "backing_up",
    resumable: true,
    backup: { case: "damaged", path: target, files: [path.join("data", "kilo.db.tar.gz")] },
  })
  expect(opened(profile)).toBe(false)
  // Nothing in the backup folder was deleted.
  expect(existsSync(`${archive(target)}.aside`)).toBe(true)
}, 60_000)

test("missing and corrupt manifests keep the recovery choices across retries", async () => {
  const profile = await v1Profile()
  closeAll()
  const target = await published(profile)
  const file = path.join(target, "backup.json")
  await rename(file, `${file}.saved`)
  const first = await serverStart(profile)
  expect(migration(profile).error?.code).toBe("backup_damaged")
  await writeFile(file, "{")
  await first.resume()
  const second = await serverStart(profile)
  expect(migration(profile).error).toMatchObject({ code: "backup_damaged", backup: { case: "damaged", files: ["backup.json"] } })
  expect(opened(profile)).toBe(false)
  await second.resume({ backup: "new" })
  await serverStart(profile)
  expect(migration(profile).state).toBe("done")
  expect(await readFile(path.join(migration(profile).backup!.aside![0]!, "backup.json"), "utf8")).toBe("{")
}, 60_000)

test("a damaged backup: retry after a fix, make a new one with the old set aside, or continue without one", async () => {
  const profile = await v1Profile()
  closeAll()
  const target = await published(profile)
  const copy = path.join(target, "data", "auth.json")
  const original = await readFile(copy)
  await writeFile(copy, "changed")
  const moving = await serverStart(profile)
  expect(migration(profile).error).toMatchObject({
    code: "backup_damaged",
    backup: { case: "damaged", files: [path.join("data", "auth.json")] },
  })
  // A choice that doesn't fit the case is refused, and changes nothing.
  await expect(moving.resume({ backup: "keep" })).rejects.toMatchObject({ code: "invalid_choice" })
  expect(migration(profile).state).toBe("failed")

  // "I'll fix it, then retry": the check runs again and passes.
  await writeFile(copy, original)
  await moving.resume({})
  await serverStart(profile)
  expect(migration(profile).state).toBe("done")
  expect(migration(profile).backup).toMatchObject({ path: target, state: "passed" })
  expect(opened(profile)).toBe(true)

  // "Make a new backup": the damaged folder is renamed aside, never deleted, and a new one is made in its place.
  const renewed = await v1Profile()
  closeAll()
  const old = await published(renewed)
  await writeFile(path.join(old, "data", "auth.json"), "changed")
  const again = await serverStart(renewed)
  await again.resume({ backup: "new" })
  await serverStart(renewed)
  expect(migration(renewed).state).toBe("done")
  const aside = migration(renewed).backup?.aside ?? []
  expect(aside).toHaveLength(1)
  expect(path.basename(aside[0]!)).toMatch(/^kilo-legacy-v1-set-aside-\d{8}-\d{6}$/)
  expect(await readFile(path.join(aside[0]!, "data", "auth.json"), "utf8")).toBe("changed")
  expect(migration(renewed).backup).toMatchObject({ path: old, state: "passed" })
  expect(MigrationBackup.manifest(old)).toBeDefined()

  // "Continue without a backup": the move goes on, the report says the user chose it, and nothing is removed.
  const declined = await v1Profile()
  closeAll()
  const kept = await published(declined)
  await rename(archive(kept), `${archive(kept)}.aside`)
  const last = await serverStart(declined)
  await last.resume({ backup: "none" })
  await serverStart(declined)
  expect(migration(declined).state).toBe("done")
  const report = migration(declined).report!
  expect(report.backup).toMatchObject({ path: kept, state: "skipped", declined: true })
  expect(report.removed).toEqual([])
  expect(report.kept).toContainEqual(expect.objectContaining({ id: "session-organizations", reason: "no_backup" }))
  expect(existsSync(`${archive(kept)}.aside`)).toBe(true)
}, 120_000)

test("an out-of-date backup names the conversations updated since; keep it, or make a new one", async () => {
  const profile = await v1Profile()
  closeAll()
  const target = await published(profile)
  const db = new SQLite(profile.store)
  db.run("UPDATE session SET time_updated = ? WHERE id = 'ses_recent'", [Date.now() + 60_000])
  db.close()
  const moving = await serverStart(profile)
  const error = migration(profile).error
  expect(error).toMatchObject({
    code: "backup_outdated",
    resumable: true,
    backup: { case: "outdated", path: target, updated: 1 },
  })
  expect(error?.backup?.backedUpAt).toBeDefined()
  expect(opened(profile)).toBe(false)
  await expect(moving.resume({ backup: "none" })).rejects.toMatchObject({ code: "invalid_choice" })

  await moving.resume({ backup: "keep" })
  await serverStart(profile)
  expect(migration(profile).state).toBe("done")
  expect(migration(profile).report?.backup).toMatchObject({ path: target, state: "passed", outdated: true })
}, 60_000)

test("a backup of another store stops the move for good", async () => {
  const profile = await v1Profile()
  closeAll()
  const target = await published(profile)
  const file = path.join(target, "backup.json")
  const manifest = JSON.parse(await readFile(file, "utf8")) as MigrationBackup.Manifest
  const other = path.join(profile.paths.data, "kilo-local.db")
  await writeFile(file, JSON.stringify({ ...manifest, store: { ...manifest.store, path: other } }))

  const moving = await serverStart(profile)

  expect(migration(profile).error).toMatchObject({
    code: "backup_wrong",
    resumable: false,
    backup: { case: "wrong", path: target, expected: profile.store, found: other },
  })
  expect(opened(profile)).toBe(false)
  await expect(moving.resume({ backup: "new" })).rejects.toMatchObject({ code: "not_resumable" })
  expect((await readdir(path.dirname(target))).filter((name) => name.startsWith("kilo-legacy-v1"))).toEqual([
    path.basename(target),
  ])
}, 60_000)

test("a backup just made in this pass isn't checked twice, and passes", async () => {
  const profile = await v1Profile()
  closeAll()
  const moving = service(profile)
  await moving.start({ choices: { sessions: { kind: "since", since }, backup: true } })
  await until(
    () => migration(profile).state,
    (state) => state === "done" || state === "failed",
  )
  const current: KiloMigrationRpc.InstallRecord["migration"] = migration(profile)
  expect(current.state).toBe("done")
  expect(current.backup?.state).toBe("passed")
}, 60_000)
