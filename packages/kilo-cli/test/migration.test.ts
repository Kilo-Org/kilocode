import { Database as SQLite } from "bun:sqlite"
import { afterEach, expect, test } from "bun:test"
import { OpenCode } from "@opencode/client"
import { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { createRoutes } from "@opencode/server/routes"
import { Global } from "@opencode/util/global"
import { Context, Effect, Layer, References } from "effect"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { KiloDatabase } from "../src/database"
import { KiloHost } from "../src/host"
import { Migration } from "../src/migration"
import { loadPlugins } from "./lib/plugins"
import { cleanup, closeAll, day, machine, now, v1Store } from "./lib/v1-machine"

const dirs: string[] = []
afterEach(async () => {
  await cleanup()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

const shared = { KILO_DISABLE_CHANNEL_DB: "1" }

const sha = async (file: string) => createHash("sha256").update(await readFile(file)).digest("hex")

test("a machine without a session store has nothing to move", async () => {
  const { root, paths } = await machine()
  const migration = Migration.make(paths, shared)
  expect(await migration.status()).toEqual({ state: "no_v1_data" })
  const inventory = await migration.inspect({})
  expect(inventory).toMatchObject({
    state: "no_v1_data",
    sessions: { count: 0, bytes: 0 },
    items: [],
    backup: { path: path.join(root, "data", "kilo-legacy-v1"), bytes: 0 },
  })
  expect(inventory.freeBytes).toBeGreaterThan(0)
  expect(existsSync(path.join(paths.data, KiloMigrationRpc.InstallFile))).toBe(false)
})

test("a store that already holds v2 sessions has nothing to move", async () => {
  const { paths, store } = await machine()
  const db = new SQLite(store)
  db.run("CREATE TABLE session_v2 (id TEXT PRIMARY KEY)")
  db.close()
  expect(await Migration.make(paths, shared).status()).toEqual({ state: "no_v1_data" })
})

test("a v1 store is pending, and the inventory counts what moves without the event journal", async () => {
  const { paths, store } = await machine()
  await v1Store(store)
  await writeFile(path.join(paths.config, "kilo.jsonc"), "{}")
  await mkdir(path.join(paths.config, "skills", "review"), { recursive: true })
  await writeFile(path.join(paths.config, "skills", "review", "SKILL.md"), "# review")
  await writeFile(path.join(paths.config, "skills", "review", "notes.txt"), "not a skill")
  await mkdir(path.join(paths.config, "skill"), { recursive: true })
  await writeFile(path.join(paths.config, "skill", "flat.md"), "# flat")
  const migration = Migration.make(paths, shared)

  expect(await migration.status()).toEqual({ state: "pending" })
  const inventory = await migration.inspect({ since: new Date(now - 7 * day).toISOString() })
  expect(inventory.state).toBe("pending")
  expect(inventory.sessions).toMatchObject({
    count: 6,
    oldest: new Date(now - 90 * day).toISOString(),
    newest: new Date(now).toISOString(),
  })
  // Each session carries a 1 MB event; none of it moves.
  expect(inventory.sessions.bytes).toBeGreaterThan(0)
  expect(inventory.sessions.bytes).toBeLessThan(10_000)
  // The window keeps whole trees: the old root comes with its recent child, the old child with its recent grandchild.
  expect(inventory.selected).toMatchObject({ count: 5, oldest: new Date(now - 90 * day).toISOString() })
  expect(inventory.selected!.bytes).toBeLessThan(inventory.sessions.bytes)
  expect(inventory.items).toEqual([
    { id: "sessions", handling: "convert", count: 6, bytes: inventory.sessions.bytes, optional: false },
    { id: "settings", handling: "carry", count: 1, bytes: 2, optional: false },
    { id: "skills", handling: "carry", count: 2, bytes: 14, optional: false },
  ])
  // The backup copies the whole store, event journal included, and the config folder.
  expect(inventory.backup.bytes).toBeGreaterThan(6_000_000)
  expect(inventory.freeBytes).toBeGreaterThan(0)
})

test("the session bytes grow with what a session holds", async () => {
  const { paths, store } = await machine()
  const db = await v1Store(store)
  const before = (await Migration.make(paths, shared).inspect({})).sessions.bytes
  const text = "y".repeat(10_000)
  db.run("INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES ('prt_big', 'msg_ses_recent', 'ses_recent', 3, 4, ?)", [text])
  const after = (await Migration.make(paths, shared).inspect({})).sessions.bytes
  expect(after - before).toBeGreaterThanOrEqual(text.length)
  expect(after - before).toBeLessThan(text.length + 100)
})

test("inspecting leaves a running v1 store and its WAL byte for byte", async () => {
  const { paths, store } = await machine()
  await v1Store(store)
  const before = [await sha(store), await sha(`${store}-wal`)]
  const migration = Migration.make(paths, shared)
  expect((await migration.inspect({})).sessions.count).toBe(6)
  await migration.status()
  expect([await sha(store), await sha(`${store}-wal`)]).toEqual(before)
})

test("inspecting a v1 store at rest creates no file beside it", async () => {
  const { root, paths, store } = await machine()
  // A store a closed v1 app left behind: a single file, without -wal or -shm.
  const db = await v1Store(path.join(root, "source.db"))
  db.run("VACUUM INTO ?", [store])
  expect([existsSync(`${store}-wal`), existsSync(`${store}-shm`)]).toEqual([false, false])
  const before = await sha(store)
  const migration = Migration.make(paths, shared)
  expect((await migration.inspect({})).sessions.count).toBe(6)
  expect(await migration.status()).toEqual({ state: "pending" })
  expect(await sha(store)).toBe(before)
  expect(existsSync(`${store}-wal`)).toBe(false)
  expect(existsSync(`${store}-shm`)).toBe(false)
})

test("after the user confirmed, the install record says where the move stands", async () => {
  const { paths, store } = await machine()
  await v1Store(store)
  const record: KiloMigrationRpc.InstallRecord = {
    format: 1,
    installedAt: "2026-12-12T10:00:00.000Z",
    updatedAt: "2026-12-12T10:05:00.000Z",
    installedBy: { version: "7.9.0", channel: "latest" },
    updatedBy: { version: "7.9.0", channel: "latest" },
    platform: { os: "darwin", arch: "arm64" },
    migration: {
      state: "converting",
      confirmedAt: "2026-12-12T10:00:00.000Z",
      choices: { sessions: { kind: "all" }, backup: true },
      backup: { path: "/backups/kilo-legacy-v1", state: "passed" },
      progress: { unit: "sessions", done: 2, total: 6 },
    },
  }
  await writeFile(path.join(paths.data, KiloMigrationRpc.InstallFile), JSON.stringify(record))
  const migration = Migration.make(paths, shared)
  expect(await migration.status()).toEqual({
    state: "converting",
    confirmedAt: "2026-12-12T10:00:00.000Z",
    backup: { path: "/backups/kilo-legacy-v1", state: "passed" },
    progress: { unit: "sessions", done: 2, total: 6 },
  })
  expect(await migration.inspect({})).toMatchObject({
    state: "converting",
    sessions: { count: 0, bytes: 0 },
    items: [],
    backup: { path: "/backups/kilo-legacy-v1", bytes: 0 },
  })
})

test("an install record that cannot be read fails instead of guessing the state", async () => {
  const { paths, store } = await machine()
  await v1Store(store)
  await writeFile(path.join(paths.data, KiloMigrationRpc.InstallFile), "{ not json")
  const migration = Migration.make(paths, shared)
  await expect(migration.status()).rejects.toMatchObject({ code: "install_record_unreadable" })
  await expect(migration.inspect({})).rejects.toMatchObject({ code: "install_record_unreadable" })
})

test("kilocode.migration answers through the Kilo host for any Location", async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-migration-rpc-")))
  dirs.push(directory)
  // The host's service looks at the store this build opens in the global data folder (the test preload's).
  const store = KiloDatabase.storeFile(process.env, { data: Global.Path.data, channel: KiloDatabase.channel })
  await mkdir(path.dirname(store), { recursive: true })
  await v1Store(store)
  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(
            createRoutes(
              {
                password: "secret",
                database: { path: ":memory:" },
                models: { fetch: false },
                fs: { filewatcher: false },
                config: { directory, project: false },
              },
              () => [],
              KiloHost.overrides,
            ).pipe(Layer.provide(HttpServer.layerServices)),
          )
          const handler = Context.get(context, HttpRouter.HttpRouter)
            .asHttpEffect()
            .pipe(HttpEffect.toWebHandlerWith(context))
          const client = OpenCode.make({
            baseUrl: "http://kilo.local",
            headers: { authorization: `Basic ${btoa("opencode:secret")}` },
            fetch: Object.assign(
              async (input: string | URL | Request, init?: RequestInit) =>
                handler(input instanceof Request ? input : new Request(input, init)),
              { preconnect: fetch.preconnect },
            ),
          })
          const other = path.join(directory, "other")
          yield* Effect.promise(() => mkdir(other))
          yield* loadPlugins(context, directory)
          yield* loadPlugins(context, other)

          yield* Effect.promise(async () => {
            const rpc = client.rpc(KiloMigrationRpc.Definition)
            const here = { location: { directory } }
            const there = { location: { directory: other } }
            expect(await rpc.status({}, here)).toEqual({ state: "pending" })
            const inventory = await rpc.inspect({}, here)
            expect(inventory.sessions.count).toBe(6)
            // Free space moves between two calls; everything else is the same answer.
            expect({ ...(await rpc.inspect({}, there)), freeBytes: 0 }).toEqual({ ...inventory, freeBytes: 0 })
            // The contract's errors reach the client by name, with their data.
            await expect(
              rpc.start({ choices: { sessions: { kind: "all" }, backup: true, exclude: ["sessions"] } }, here),
            ).rejects.toMatchObject({ type: "invalid_choice" })
            await expect(rpc.resume({}, here)).rejects.toMatchObject({ type: "not_resumable" })
            await expect(rpc.report({}, here)).rejects.toMatchObject({ type: "not_ready" })
            expect(existsSync(path.join(Global.Path.data, KiloMigrationRpc.InstallFile))).toBe(false)

            closeAll()
            for (const suffix of ["", "-wal", "-shm"]) await rm(`${store}${suffix}`, { force: true })
            expect(await rpc.status({}, there)).toEqual({ state: "no_v1_data" })
            await expect(
              rpc.start({ choices: { sessions: { kind: "none" }, backup: false } }, here),
            ).rejects.toMatchObject({ type: "no_v1_data" })
          })
        }),
      ).pipe(Effect.provideService(References.MinimumLogLevel, "Warn")),
    )
  } finally {
    closeAll()
    for (const suffix of ["", "-wal", "-shm"]) await rm(`${store}${suffix}`, { force: true })
  }
}, 60_000)
