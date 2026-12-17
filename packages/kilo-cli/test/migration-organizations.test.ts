import { Database as SQLite } from "bun:sqlite"
import { afterEach, expect, test } from "bun:test"
import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { KV } from "@opencode/core/kv"
import { storage } from "@opencode/core/plugin/host"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Global } from "@opencode/util/global"
import { Effect, Layer } from "effect"
import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { Migration } from "../src/migration"
import { MigrationOrganizations } from "../src/migration/organizations"
import { MigrationRecord } from "../src/migration/record"
import {
  cleanup,
  closeAll,
  day,
  now,
  sessionBilling,
  sessionIngestOwner,
  sessionVisibility,
  sha256,
  v1Profile,
} from "./lib/v1-machine"

afterEach(cleanup)

const shared = { KILO_DISABLE_CHANNEL_DB: "1" }
const since = new Date(now - 15 * day).toISOString()
/** The sessions a 15-day move takes from `v1Profile`: every one but `ses_unrelated`. */
const moved = ["ses_old_root", "ses_recent", "ses_child_of_old", "ses_child_of_recent", "ses_grandchild"]

type Profile = Awaited<ReturnType<typeof v1Profile>>

function service(profile: Profile) {
  return Migration.make({ ...profile.paths, home: profile.home }, shared, () => {}, {
    held: () => false,
    restart: () => {},
    engine: { retryDelay: 0 },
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

/** Every record, read the way a Kilo plugin with the record's id reads its storage. */
function records(profile: Profile) {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(
          AppNodeBuilder.build(LayerNode.group([Database.node, KV.node, Global.node]), [
            Database.node.replace(Database.configured({ path: profile.store })),
            Global.node.replace(Global.layerWith({ data: profile.paths.data })),
          ]),
        )
        return yield* Effect.gen(function* () {
          const result = yield* storage(yield* KV.Service, MigrationOrganizations.pluginID).scan({ prefix: "", limit: 1000 })
          return Object.fromEntries(result.entries.map((entry) => [entry.key, entry.value]))
        }).pipe(Effect.provide(context))
      }),
    ),
  )
}

/** What a moved session's record must hold: each of v1's sources, as v1 stored it. */
function expected(id: string) {
  const visibility = sessionVisibility[id]
  const billing = sessionBilling[id]
  const owner = sessionIngestOwner[id]
  return {
    format: 1,
    sessionID: id,
    ...(visibility === undefined ? {} : { visibility }),
    ...(billing === undefined ? {} : { billing }),
    ...(owner === undefined ? {} : { ingestOwner: owner }),
  }
}

/** The v1 originals: the storage files and the billing rows. */
async function originals(profile: Profile) {
  const files = await Promise.all(
    [
      ...Object.keys(sessionVisibility).map((id) => `session-visibility/${sha256(id)}.json`),
      ...Object.keys(sessionIngestOwner).map((id) => `session-ingest-owner/${sha256(id)}.json`),
    ].map(async (name) => [name, await readFile(path.join(profile.paths.data, "storage", name), "utf8")] as const),
  )
  const db = new SQLite(profile.store, { readonly: true })
  const rows = db.query("SELECT * FROM kilo_session_billing ORDER BY id").all()
  db.close()
  return { files: Object.fromEntries(files), rows }
}

async function move(profile: Profile) {
  const migration = service(profile)
  await migration.start({ choices: { sessions: { kind: "since", since }, backup: false } })
  await until(
    () => migration.status(),
    (status) => status.state === "done",
  )
  return migration
}

test("each moved session's organization data lands in its record as v1 stored it; the originals stay", async () => {
  const profile = await v1Profile()
  closeAll()
  const before = await originals(profile)
  expect(profile.store.startsWith(profile.root + path.sep)).toBe(true)

  const migration = await move(profile)

  // One record per moved session that has any of the three sources, keyed by the plain session id. `ses_child_of_old`
  // has none, and `ses_unrelated` wasn't moved.
  const found = await records(profile)
  const withData = moved.filter((id) => id in sessionVisibility || id in sessionBilling || id in sessionIngestOwner)
  expect(Object.keys(found).sort()).toEqual([...withData].sort())
  for (const id of withData) expect(found[id]).toEqual(expected(id))
  // Personal (`null`), unknown (no value), a real billing pin and an empty one are kept apart.
  expect(found.ses_child_of_recent).toMatchObject({ visibility: '{"organization":null}', ingestOwner: `"${"b".repeat(64)}"` })
  expect(found.ses_grandchild).toEqual({ format: 1, sessionID: "ses_grandchild", visibility: "{}" })
  expect(JSON.parse((found.ses_recent as { billing: { pin: string } }).billing.pin).binding).toMatchObject({
    account: "a".repeat(64),
  })
  expect(found.ses_child_of_recent).toMatchObject({ billing: { source: "ses_recent", history: null, pin: null } })

  // The rows sit in plugin storage's namespace of `kilocode.session-organization` in v2's `kv` table.
  const hex = MigrationOrganizations.pluginID
    .split("")
    .map((char) => char.charCodeAt(0).toString(16).padStart(4, "0"))
    .join("")
  const db = new SQLite(profile.store, { readonly: true })
  const keys = db.query<{ key: string }, []>("SELECT key FROM kv WHERE key LIKE 'plugin:%' ORDER BY key").all()
  db.close()
  expect(keys.map((row) => row.key)).toEqual(withData.map((id) => `plugin:${hex}:${id}`).sort())

  const report = await migration.report()
  // Each item counts the moved sessions whose data it copied: the billing rows of `ses_recent`, `ses_child_of_recent`
  // and `ses_old_root`, the files of `ses_recent`, `ses_child_of_recent` and `ses_grandchild`.
  const outcome = {
    handling: "convert",
    result: "converted",
    count: 3,
    detail: "Copied for 3 moved sessions; the data of 1 sessions that weren't moved stays only in the backup.",
  } as const
  expect(report.items.find((item) => item.id === "session-billing")).toEqual({ id: "session-billing", ...outcome })
  expect(report.items.find((item) => item.id === "session-organizations")).toEqual({
    id: "session-organizations",
    ...outcome,
  })
  expect(report.kept?.filter((entry) => entry.reason === "v2_value_kept") ?? []).toEqual([])
  // The originals stay where they are, byte for byte; the cleanup removes them later.
  expect(await originals(profile)).toEqual(before)
}, 60_000)

test("a move stopped in the copy finishes it once, and a record v2 already has is kept", async () => {
  const profile = await v1Profile()
  closeAll()
  const migration = await move(profile)
  const first = await records(profile)
  const outcome = (await migration.report()).items.find((item) => item.id === "session-organizations")

  // The server stopped after the copy wrote some records and before it recorded the move done.
  const db = new SQLite(profile.store)
  db.run("DELETE FROM kv WHERE key LIKE ?", [`%:ses_recent`])
  db.close()
  await MigrationRecord.update(profile.paths.data, (current) => ({ ...current, state: "converting", report: undefined }))
  const next = service(profile)
  const stop = next.watch()
  try {
    await until(
      () => next.status(),
      (status) => status.state === "done",
    )
  } finally {
    stop()
  }
  expect(await records(profile)).toEqual(first)
  expect((await next.report()).items.find((item) => item.id === "session-organizations")).toEqual(outcome)

  // A different record under a moved session's id is kept, and named.
  const changed = new SQLite(profile.store)
  changed.run("UPDATE kv SET value = ? WHERE key LIKE ?", [JSON.stringify({ format: 1, sessionID: "ses_recent" }), `%:ses_recent`])
  changed.close()
  await MigrationRecord.update(profile.paths.data, (current) => ({ ...current, state: "converting", report: undefined }))
  const again = await MigrationOrganizations.copy({ data: profile.paths.data, store: profile.store, sessions: moved })
  const conflict = {
    count: 2,
    detail:
      "Copied for 2 moved sessions; 1 records Kilo v2 already had were kept; the data of 1 sessions that weren't moved stays only in the backup.",
    kept: { count: 1, sessions: ["ses_recent"] },
  }
  expect(again).toEqual({ billing: conflict, organizations: conflict })
  expect((await records(profile)).ses_recent).toEqual({ format: 1, sessionID: "ses_recent" })
}, 60_000)

test("the copy refuses before the user confirmed the move, and writes nothing", async () => {
  const profile = await v1Profile()
  closeAll()
  const hash = createHash("sha256")
  hash.update(await readFile(profile.store))
  const before = hash.digest("hex")
  await expect(
    MigrationOrganizations.copy({ data: profile.paths.data, store: profile.store, sessions: moved }),
  ).rejects.toMatchObject({ code: "not_converting" })
  expect(createHash("sha256").update(await readFile(profile.store)).digest("hex")).toBe(before)
})
