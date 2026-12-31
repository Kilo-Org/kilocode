import { Database as SQLite } from "bun:sqlite"
import { afterEach, expect, test } from "bun:test"
import { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { copyFile, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { KiloDatabase } from "../src/database"
import { Migration } from "../src/migration"
import { MigrationBackup } from "../src/migration/backup"
import { MigrationCleanup } from "../src/migration/cleanup"
import { MigrationRecord } from "../src/migration/record"
import { cleanup, closeAll, day, now, sha256, v1Profile } from "./lib/v1-machine"

afterEach(cleanup)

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

/** A 15-day move of `v1Profile`, which leaves `ses_unrelated` behind. */
async function move(profile: Profile, backup: boolean) {
  const migration = service(profile)
  await migration.start({ choices: { sessions: { kind: "since", since }, backup } })
  await until(
    () => migration.status(),
    (status) => status.state === "done",
  )
  // The runner publishes done before releasing its locks. Snapshot only the settled tree.
  await until(
    () => readdir(profile.paths.data),
    (files) => !files.some((name) => name.endsWith(".lock")),
  )
  return migration
}

/** A process other than this one holding the store open, as another Kilo app does. */
async function holder(profile: Profile) {
  const child = Bun.spawn(
    [
      "bun",
      "-e",
      `const db = new (require("bun:sqlite").Database)(${JSON.stringify(profile.store)}); db.query("SELECT 1").get(); console.log("open"); setInterval(() => {}, 1000)`,
    ],
    { stdout: "pipe" },
  )
  await child.stdout.getReader().read()
  return {
    async [Symbol.asyncDispose]() {
      child.kill()
      await child.exited
    },
  }
}

/**
 * A moved machine whose cleanup waited, as when another program had the store open at the end of the move: every
 * original is in place. A move with a backup can't run while a program holds the store, so this moves, then puts the
 * removed files back from the backup and records the cleanup as waiting.
 */
async function waited(profile: Profile) {
  await move(profile, true)
  const current = migration(profile)
  const manifest = JSON.parse(await readFile(path.join(current.backup!.path, "backup.json"), "utf8")) as {
    files: { path: string; from: string }[]
  }
  for (const file of current.report!.removed) {
    const entry = manifest.files.find((saved) => saved.from === file)!
    await copyFile(path.join(current.backup!.path, entry.path), file)
  }
  await MigrationRecord.update(profile.paths.data, (migration) => ({
    ...migration,
    cleanup: { state: "waiting" },
    report: {
      ...migration.report!,
      removed: [],
      kept: undefined,
      items: migration.report!.items.map((item) => ({
        ...item,
        detail: item.detail?.replace(/ ?\d+ Kilo v1 originals Kilo v2 holds were removed\./, "") || undefined,
      })),
    },
  }))
  for (const file of removable(profile)) expect(existsSync(file)).toBe(true)
}

/** Runs a server start on the profile until the record says `done` with the cleanup finished. */
async function serverStart(profile: Profile) {
  const next = service(profile)
  const stop = next.watch()
  try {
    await until(
      () => migration(profile),
      (current) => current.state === "done" && current.cleanup?.state === "done",
    )
  } finally {
    stop()
  }
}

function migration(profile: Profile) {
  const install = KiloDatabase.readInstall(profile.paths.data)
  if (install.kind !== "found") throw new Error(install.kind)
  return install.record.migration
}

function input(profile: Profile, change: Partial<MigrationCleanup.Input> = {}): MigrationCleanup.Input {
  const current = migration(profile)
  return {
    paths: profile.paths,
    store: profile.store,
    choices: current.choices!,
    backup: current.backup,
    report: current.report!,
    ...change,
  }
}

/** Every file of the profile but the store and the install record, with its hash. */
async function files(profile: Profile) {
  const entries = await readdir(profile.root, { recursive: true, withFileTypes: true })
  const found = await Promise.all(
    entries
      .filter((entry) => entry.isFile() && !entry.name.startsWith("kilo.db") && entry.name !== KiloMigrationRpc.InstallFile)
      .map(async (entry) => {
        const file = path.join(entry.parentPath, entry.name)
        return [file, createHash("sha256").update(await readFile(file)).digest("hex")] as const
      }),
  )
  return Object.fromEntries(found)
}

const parent = (profile: Profile) => path.dirname(profile.paths.state)
const visibility = (profile: Profile, id: string) =>
  path.join(profile.paths.data, "storage", "session-visibility", `${sha256(id)}.json`)
const owner = (profile: Profile, id: string) =>
  path.join(profile.paths.data, "storage", "session-ingest-owner", `${sha256(id)}.json`)
const policy = (profile: Profile, id: string) =>
  path.join(parent(profile), "kilo-sandbox-policy", sha256(id), `${sha256(profile.work)}.json`)
const preference = (profile: Profile) =>
  path.join(parent(profile), "kilo-sandbox-preference", `${sha256(profile.work)}.json`)

/** The moved sessions' originals Kilo v2 and the backup hold byte for byte: the confirmed list the cleanup removes. */
function removable(profile: Profile) {
  return [
    ...["ses_recent", "ses_child_of_recent", "ses_grandchild"].map((id) => visibility(profile, id)),
    owner(profile, "ses_child_of_recent"),
    preference(profile),
    policy(profile, "ses_recent"),
  ].sort()
}

/** Files the move itself rewrites into v2's format, before any cleanup. */
const rewritten = (profile: Profile) =>
  ["prompt-history.jsonl", "prompt-stash.jsonl"].map((name) => path.join(profile.paths.state, name))

const kept = (plan: { kept?: readonly KiloMigrationRpc.Kept[] }, id: string) =>
  (plan.kept ?? []).filter((entry) => entry.id === id).map((entry) => [entry.reason, entry.count])

test("after a verified move the cleanup removes only the confirmed list, and every other file stays", async () => {
  const profile = await v1Profile()
  closeAll()
  const before = await files(profile)
  await move(profile, true)

  const current = migration(profile)
  expect(current.cleanup).toEqual({ state: "done" })
  const report = current.report!
  expect(report.removed).toEqual(removable(profile))
  for (const file of report.removed) {
    expect(file.startsWith(profile.root + path.sep)).toBe(true)
    expect(MigrationCleanup.inside(profile.paths, file)).toBe(true)
    expect(existsSync(file)).toBe(false)
  }
  // Every other file v1 left, the project files and the carried, shared and riskier ones, byte for byte.
  const after = await files(profile)
  for (const [file, hash] of Object.entries(before)) {
    if (report.removed.includes(file) || rewritten(profile).includes(file)) continue
    expect({ file, hash: after[file] }).toEqual({ file, hash })
  }
  // `ses_unrelated` wasn't moved: its files stay for a later version.
  expect(kept(report, "session-organizations")).toEqual([["later_version", 2]])
  expect(kept(report, "sandbox-settings")).toEqual([["later_version", 1]])
  const reasons = Object.fromEntries(
    (report.kept ?? []).filter((entry) => entry.count === undefined).map((entry) => [entry.id, entry.reason]),
  )
  expect(reasons).toMatchObject({
    sessions: "later_version",
    "session-billing": "later_version",
    logins: "used_by_v2",
    plans: "used_by_v2",
    memory: "used_by_v2",
    "telemetry-id": "used_by_v2",
    "worktree-pool": "used_by_v2",
    "tui-state": "used_by_v2",
    indexing: "used_by_v2",
    "tui-config": "used_by_v2",
    "agent-manager": "used_by_v2",
    "prompt-history": "used_by_v2",
    "mcp-logins": "later_version",
    "session-diffs": "later_version",
    "tui-config-jsonc": "later_version",
    "legacy-config": "later_version",
    "jetbrains-settings": "later_version",
  })
  const detail = (id: string) => report.items.find((item) => item.id === id)?.detail
  expect(detail("session-organizations")).toEndWith("4 Kilo v1 originals Kilo v2 holds were removed.")
  expect(detail("sandbox-settings")).toEndWith("2 Kilo v1 originals Kilo v2 holds were removed.")
  // The report the clients read says the same as the record.
  expect(await service(profile).report()).toEqual(report)
}, 60_000)

test("without a backup nothing is removed", async () => {
  const profile = await v1Profile()
  closeAll()
  const before = await files(profile)
  await move(profile, false)
  const report = migration(profile).report!
  expect(report.removed).toEqual([])
  expect(kept(report, "session-organizations")).toEqual([["no_backup", 6]])
  expect(kept(report, "sandbox-settings")).toEqual([["no_backup", 3]])
  for (const file of removable(profile)) expect(await files(profile)).toHaveProperty([file], before[file])
}, 60_000)

test("while another program has the store open nothing is removed, and a later server start removes it", async () => {
  if (process.platform === "win32") return
  const profile = await v1Profile()
  closeAll()
  await waited(profile)
  {
    await using _ = await holder(profile)
    const next = service(profile)
    const stop = next.watch()
    await until(
      () => migration(profile).report?.kept,
      (found) => found !== undefined,
    )
    stop()
  }
  expect(migration(profile).cleanup).toEqual({ state: "waiting" })
  for (const file of removable(profile)) expect(existsSync(file)).toBe(true)
  expect(kept(migration(profile).report!, "session-organizations")).toEqual([["not_verified", 6]])

  await serverStart(profile)
  expect(migration(profile).report?.removed).toEqual(removable(profile))
  for (const file of removable(profile)) expect(existsSync(file)).toBe(false)
}, 60_000)

test("only the bound store can finish a waiting cleanup", async () => {
  const profile = await v1Profile()
  closeAll()
  await waited(profile)
  const before = migration(profile)
  for (const env of [{}, { KILO_DISABLE_CHANNEL_DB: "1", OPENCODE_DB: "./other.db" }]) {
    const other = Migration.make(profile.paths, env)
    expect(other.store).not.toBe(profile.store)
    await other.retry()
    expect(migration(profile)).toEqual(before)
  }
  await serverStart(profile)
  expect(migration(profile).report?.removed).toEqual(removable(profile))
}, 60_000)

test("a move that isn't verified, failed or not confirmed removes nothing", async () => {
  if (process.platform === "win32") return
  const profile = await v1Profile()
  closeAll()
  await waited(profile)
  const report = migration(profile).report!
  const cases: Partial<MigrationCleanup.Input>[] = [
    { report: { ...report, items: report.items.map((item, index) => (index === 0 ? { ...item, result: "failed" } : item)) } },
    { report: { ...report, sessions: { ...report.sessions, skipped: [{ sessionID: "ses_recent", reason: "invalid" }] } } },
    // The move ran on another channel's store.
    { store: path.join(profile.paths.data, "kilo-local.db") },
    { backup: { ...migration(profile).backup!, state: "failed" } },
    // A moved session missing from v2's store.
    { choices: { sessions: { kind: "all" }, backup: true } },
  ]
  for (const change of cases) {
    const plan = await MigrationCleanup.plan(input(profile, change))
    expect(plan.remove).toEqual([])
    expect(kept(plan, "session-organizations")).toEqual([["not_verified", 6]])
    expect(kept(plan, "sandbox-settings")).toEqual([["not_verified", 3]])
  }

  // A failed move stays failed: a server start removes nothing.
  await MigrationRecord.update(profile.paths.data, (current) => ({
    ...current,
    state: "failed",
    error: { code: "failed", message: "stopped", during: "converting", resumable: true },
  }))
  const stop = service(profile).watch()
  await Bun.sleep(1_500)
  stop()
  for (const file of removable(profile)) expect(existsSync(file)).toBe(true)

  // A machine whose user never confirmed the move has no record, and nothing runs.
  const pending = await v1Profile()
  closeAll()
  const before = await files(pending)
  const stopPending = service(pending).watch()
  await Bun.sleep(1_500)
  stopPending()
  expect(KiloDatabase.readInstall(pending.paths.data).kind).toBe("missing")
  expect(await files(pending)).toEqual(before)
}, 60_000)

test.skipIf(process.platform === "win32")("redirected copies cannot authorize deletion", async () => {
  const profile = await v1Profile()
  closeAll()
  await waited(profile)
  const target = migration(profile).backup!.path
  const original = visibility(profile, "ses_recent")
  const folder = path.join(target, "data", "storage", "session-visibility")
  await rm(folder, { recursive: true })
  await symlink(path.dirname(original), folder)
  const v2 = path.join(profile.paths.state, "sandbox", "preference", `${sha256(profile.work)}.json`)
  await rm(v2)
  await symlink(preference(profile), v2)
  await expect(MigrationBackup.copyPath(target, path.relative(target, original))).rejects.toThrow()
  expect(await MigrationBackup.check({ target, store: profile.store })).toMatchObject({ case: "damaged" })
  await serverStart(profile)
  expect(existsSync(original)).toBe(true)
  expect(existsSync(preference(profile))).toBe(true)
  expect(kept(migration(profile).report!, "sandbox-settings")).toContainEqual(["differs_from_v2", 1])
}, 60_000)

test("a file v2 holds differently, or the backup doesn't hold, stays", async () => {
  if (process.platform === "win32") return
  const profile = await v1Profile()
  closeAll()
  await waited(profile)
  await writeFile(path.join(profile.paths.state, "sandbox", "preference", `${sha256(profile.work)}.json`), "false")
  await rm(path.join(migration(profile).backup!.path, "data", "storage", "session-visibility", `${sha256("ses_recent")}.json`))

  await serverStart(profile)
  const report = migration(profile).report!
  expect(report.removed).toEqual(
    removable(profile).filter((file) => file !== preference(profile) && file !== visibility(profile, "ses_recent")),
  )
  expect(existsSync(preference(profile))).toBe(true)
  expect(existsSync(visibility(profile, "ses_recent"))).toBe(true)
  expect(kept(report, "sandbox-settings")).toEqual([
    ["differs_from_v2", 1],
    ["later_version", 1],
  ])
  expect(kept(report, "session-organizations")).toContainEqual(["not_in_backup", 1])
}, 60_000)

test("a v2 value kept over a different v1 one is listed with its sessions, counted apart, and its v1 file stays", async () => {
  if (process.platform === "win32") return
  const profile = await v1Profile()
  closeAll()
  await waited(profile)
  // Marius's repro (PR #17023 review): on a resume, v2 already holds a different sandbox policy for `ses_recent`, a
  // record whose organization differs for `ses_recent` and one whose billing differs for `ses_child_of_recent`.
  const own = path.join(profile.paths.state, "sandbox", "policy", sha256("ses_recent"), `${sha256(profile.work)}.json`)
  await writeFile(own, JSON.stringify({ mode: "allow", version: 9 }))
  const db = new SQLite(profile.store)
  const record = (id: string) =>
    JSON.parse(db.query<{ value: string }, [string]>("SELECT value FROM kv WHERE key LIKE ?").get(`%:${id}`)!.value)
  const update = (id: string, value: unknown) =>
    db.run("UPDATE kv SET value = ? WHERE key LIKE ?", [JSON.stringify(value), `%:${id}`])
  update("ses_recent", { ...record("ses_recent"), visibility: JSON.stringify({ organization: "org_other" }) })
  const child = record("ses_child_of_recent")
  update("ses_child_of_recent", { ...child, billing: { ...child.billing, pin: JSON.stringify({ binding: null }) } })
  db.close()
  await MigrationRecord.update(profile.paths.data, (current) => ({
    ...current,
    state: "converting",
    report: undefined,
    cleanup: undefined,
  }))

  await serverStart(profile)

  const report = migration(profile).report!
  const item = (id: string) => report.items.find((entry) => entry.id === id)
  // Each item stays converted, and counts only the values copied or verified as Kilo v2's own.
  expect(item("sandbox-settings")).toMatchObject({ result: "converted", count: 1 })
  expect(item("session-organizations")).toMatchObject({ result: "converted", count: 2 })
  expect(item("session-billing")).toMatchObject({ result: "converted", count: 2 })
  const conflict = (id: string) => report.kept?.filter((entry) => entry.id === id && entry.reason === "v2_value_kept")
  expect(conflict("sandbox-settings")).toEqual([
    { id: "sandbox-settings", reason: "v2_value_kept", count: 1, sessions: ["ses_recent"] },
  ])
  expect(conflict("session-organizations")).toEqual([
    { id: "session-organizations", reason: "v2_value_kept", count: 1, sessions: ["ses_recent"] },
  ])
  expect(conflict("session-billing")).toEqual([
    { id: "session-billing", reason: "v2_value_kept", count: 1, sessions: ["ses_child_of_recent"] },
  ])
  // Step 19 keeps v1's files of those values, and names them once.
  const stays = [visibility(profile, "ses_recent"), policy(profile, "ses_recent")]
  expect(report.removed).toEqual(removable(profile).filter((file) => !stays.includes(file)))
  for (const file of stays) expect(existsSync(file)).toBe(true)
  expect(kept(report, "sandbox-settings")).toEqual([
    ["v2_value_kept", 1],
    ["later_version", 1],
  ])
  expect(kept(report, "session-organizations")).toEqual([
    ["v2_value_kept", 1],
    ["later_version", 2],
  ])
}, 60_000)

test("a cleanup stopped halfway finishes at the next server start and reports every file it removed", async () => {
  if (process.platform === "win32") return
  const profile = await v1Profile()
  closeAll()
  await waited(profile)
  // The server stopped after recording its list and removing two of the files.
  const [first, second] = removable(profile)
  await MigrationRecord.update(profile.paths.data, (current) => ({
    ...current,
    state: "cleaning",
    cleanup: { state: "removing", planned: removable(profile) },
  }))
  await rm(first!)
  await rm(second!)
  expect((await service(profile).status()).state).toBe("cleaning")

  await serverStart(profile)
  expect(migration(profile).report?.removed).toEqual(removable(profile))
  for (const file of removable(profile)) expect(existsSync(file)).toBe(false)
  // Running it once more changes nothing.
  await MigrationRecord.update(profile.paths.data, (current) => ({ ...current, state: "cleaning" }))
  await serverStart(profile)
  expect(migration(profile).report?.removed).toEqual(removable(profile))
}, 60_000)

test("the backup's README restore brings every removed file and the v1 store back after the cleanup", async () => {
  if (process.platform === "win32") return
  const profile = await v1Profile()
  closeAll()
  // Settles the fixture's writer, which finishes its close after `close()` returns.
  const settle = new SQLite(profile.store)
  settle.run("PRAGMA wal_checkpoint(TRUNCATE)")
  settle.close()
  const before = await files(profile)
  const store = createHash("sha256")
    .update(await readFile(profile.store))
    .digest("hex")
  await move(profile, true)
  const report = migration(profile).report!
  expect(report.removed.length).toBe(6)

  const readme = await readFile(path.join(report.backup!.path, "README.txt"), "utf8")
  const commands = readme
    .slice(readme.indexOf("\n2. "))
    .split("\n")
    .filter((line) => line.startsWith("   "))
    .map((line) => line.trim())
    .join("\n")
  const shell = Bun.spawnSync(["sh", "-e", "-c", commands], { stderr: "pipe" })
  expect(shell.stderr.toString()).toBe("")
  expect(shell.exitCode).toBe(0)
  const after = await files(profile)
  for (const file of report.removed) expect({ file, hash: after[file] }).toEqual({ file, hash: before[file] })
  expect(createHash("sha256").update(await readFile(profile.store)).digest("hex")).toBe(store)
  expect(KiloDatabase.readInstall(profile.paths.data).kind).toBe("missing")
}, 60_000)
