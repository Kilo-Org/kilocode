import { afterEach, expect, test } from "bun:test"
import type { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { createHash } from "node:crypto"
import { readdir, readFile, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { KiloDatabase } from "../src/database"
import { Migration } from "../src/migration"
import { MigrationCleanup } from "../src/migration/cleanup"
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

async function until<A>(read: () => Promise<A>, done: (value: A) => boolean) {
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
  return migration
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

/** Every file of the profile outside the store, with its hash: what a check must leave as it is. */
async function files(profile: Profile) {
  const entries = await readdir(profile.root, { recursive: true, withFileTypes: true })
  const found = await Promise.all(
    entries
      .filter((entry) => entry.isFile() && !entry.name.startsWith("kilo.db") && entry.name !== "v2-install.json")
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

/** The moved sessions' originals Kilo v2 and the backup hold byte for byte: what may be removed. */
function removable(profile: Profile) {
  return [
    ...["ses_recent", "ses_child_of_recent", "ses_grandchild"].map((id) => visibility(profile, id)),
    owner(profile, "ses_child_of_recent"),
    preference(profile),
    policy(profile, "ses_recent"),
  ].sort()
}

const kept = (plan: { kept: readonly KiloMigrationRpc.Kept[] }, id: string) =>
  plan.kept.filter((entry) => entry.id === id).map((entry) => [entry.reason, entry.count])

test("after a verified move, only the moved sessions' originals v2 and the backup hold are removable", async () => {
  const profile = await v1Profile()
  closeAll()
  await move(profile, true)
  const before = await files(profile)

  const plan = await MigrationCleanup.plan(input(profile))
  expect(plan.waiting).toBe(false)
  expect(plan.remove.map((candidate) => candidate.path).sort()).toEqual(removable(profile))
  for (const candidate of plan.remove) {
    expect(candidate.path.startsWith(profile.root + path.sep)).toBe(true)
    expect(MigrationCleanup.inside(profile.paths, candidate.path)).toBe(true)
  }
  // `ses_unrelated` wasn't moved: its files stay for a later version.
  expect(kept(plan, "session-organizations")).toEqual([["later_version", 2]])
  expect(kept(plan, "sandbox-settings")).toEqual([["later_version", 1]])
  // What v2 reads stays for v2, and every other item waits for a later version.
  const reasons = Object.fromEntries(plan.kept.filter((entry) => entry.count === undefined).map((entry) => [entry.id, entry.reason]))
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
  // The move recorded the same in the report, and the check changed no file.
  expect((migration(profile).report?.kept ?? []).slice().sort((a, b) => a.id.localeCompare(b.id))).toEqual(
    plan.kept.slice().sort((a, b) => a.id.localeCompare(b.id)),
  )
  expect(migration(profile).report?.removed).toEqual([])
  expect(await files(profile)).toEqual(before)
}, 60_000)

test("without a backup nothing is removable", async () => {
  const profile = await v1Profile()
  closeAll()
  await move(profile, false)
  const plan = await MigrationCleanup.plan(input(profile))
  expect(plan.remove).toEqual([])
  expect(kept(plan, "session-organizations")).toEqual([["no_backup", 6]])
  expect(kept(plan, "sandbox-settings")).toEqual([["no_backup", 3]])
}, 60_000)

test("a move that isn't verified makes nothing removable", async () => {
  const profile = await v1Profile()
  closeAll()
  await move(profile, true)
  const report = migration(profile).report!
  const cases: Partial<MigrationCleanup.Input>[] = [
    { report: { ...report, items: report.items.map((item, index) => (index === 0 ? { ...item, result: "failed" } : item)) } },
    { report: { ...report, sessions: { ...report.sessions, skipped: [{ sessionID: "ses_recent", reason: "invalid" }] } } },
    // The move ran on another channel's store.
    { store: path.join(profile.paths.data, "kilo-local.db") },
    { backup: { ...migration(profile).backup!, state: "failed" } },
  ]
  for (const change of cases) {
    const plan = await MigrationCleanup.plan(input(profile, change))
    expect(plan.remove).toEqual([])
    expect(kept(plan, "session-organizations")).toEqual([["not_verified", 6]])
    expect(kept(plan, "sandbox-settings")).toEqual([["not_verified", 3]])
  }
  // A moved session missing from v2's store.
  const choices = { sessions: { kind: "all" }, backup: true } as const
  expect((await MigrationCleanup.plan(input(profile, { choices }))).remove).toEqual([])
}, 60_000)

test("a file v2 holds differently, or the backup doesn't hold, stays", async () => {
  const profile = await v1Profile()
  closeAll()
  await move(profile, true)
  await writeFile(path.join(profile.paths.state, "sandbox", "preference", `${sha256(profile.work)}.json`), "false")
  const backup = migration(profile).backup!.path
  await rm(path.join(backup, "data", "storage", "session-visibility", `${sha256("ses_recent")}.json`))

  const plan = await MigrationCleanup.plan(input(profile))
  expect(plan.remove.map((candidate) => candidate.path).sort()).toEqual(
    removable(profile).filter((file) => file !== preference(profile) && file !== visibility(profile, "ses_recent")),
  )
  expect(kept(plan, "sandbox-settings")).toEqual([
    ["differs_from_v2", 1],
    ["later_version", 1],
  ])
  expect(kept(plan, "session-organizations")).toContainEqual(["not_in_backup", 1])
}, 60_000)

test("while another program has the store open, nothing is removable and the check waits", async () => {
  if (process.platform === "win32") return
  const profile = await v1Profile()
  closeAll()
  await move(profile, true)
  const holder = Bun.spawn(
    [
      "bun",
      "-e",
      `const db = new (require("bun:sqlite").Database)(${JSON.stringify(profile.store)}); db.query("SELECT 1").get(); console.log("open"); setInterval(() => {}, 1000)`,
    ],
    { stdout: "pipe" },
  )
  try {
    await holder.stdout.getReader().read()
    const plan = await MigrationCleanup.plan(input(profile))
    expect(plan.waiting).toBe(true)
    expect(plan.remove).toEqual([])
    expect(kept(plan, "session-organizations")).toEqual([["not_verified", 6]])
  } finally {
    holder.kill()
    await holder.exited
  }
}, 60_000)
