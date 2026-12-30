import { Database as SQLite } from "bun:sqlite"
import { afterEach, expect, test } from "bun:test"
import { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { KiloDatabase } from "../src/database"
import { Migration } from "../src/migration"
import { MigrationRecord } from "../src/migration/record"
import { serveStdio } from "./lib/serve"
import { MigrationItems } from "../src/migration/items"
import {
  cleanup,
  closeAll,
  conversationIDs,
  day,
  machine,
  now,
  sandboxPolicy,
  sha256,
  v1Conversations,
  v1Profile,
} from "./lib/v1-machine"

afterEach(cleanup)

const shared = { KILO_DISABLE_CHANNEL_DB: "1" }
const sha = async (file: string) =>
  createHash("sha256")
    .update(await readFile(file))
    .digest("hex")
const all = { sessions: { kind: "all" }, backup: false } as const

/** A v1 machine with closed v1 apps, a v1 login and the sample conversations. */
async function v1Machine() {
  const box = await machine()
  const work = path.join(box.root, "work")
  await v1Conversations(box.store, work)
  closeAll()
  // Settles the fixture's writer, which finishes its close after `close()` returns, so later hashes compare the store
  // as v1 left it.
  const settle = new SQLite(box.store)
  settle.run("PRAGMA wal_checkpoint(TRUNCATE)")
  settle.close()
  await writeFile(path.join(box.paths.data, "auth.json"), JSON.stringify({ anthropic: { type: "api", key: "k" } }))
  return { ...box, work }
}

/** The migration service of one server process on `box`, recording what it publishes. */
function service(box: Awaited<ReturnType<typeof machine>>, options: Migration.Options = {}) {
  const statuses: KiloMigrationRpc.Status[] = []
  const batches: string[][] = []
  const restarts = { count: 0 }
  const migration = Migration.make({ ...box.paths, home: box.home }, shared, (status) => statuses.push(status), {
    held: () => false,
    restart: () => restarts.count++,
    sessions: (ids) => batches.push([...ids]),
    engine: { retryDelay: 0 },
    ...options,
  })
  return { migration, statuses, batches, restarts }
}

async function until<A>(read: () => Promise<A> | A, done: (value: A) => boolean, ms = 30_000) {
  const deadline = Date.now() + ms
  while (true) {
    const value = await read()
    if (done(value)) return value
    if (Date.now() > deadline) throw new Error(`timed out; last: ${JSON.stringify(value)}`)
    await Bun.sleep(20)
  }
}

const record = (data: string) => {
  const install = KiloDatabase.readInstall(data)
  if (install.kind !== "found") throw new Error(`no record: ${install.kind}`)
  return install.record
}

function converted(store: string) {
  const db = new SQLite(store, { readonly: true })
  try {
    return db
      .query<{ id: string }, []>("SELECT id FROM session_v2 ORDER BY id")
      .all()
      .map((row) => row.id)
  } finally {
    db.close()
  }
}

test("start refuses choices the inventory doesn't allow, and writes nothing", async () => {
  const box = await v1Machine()
  const files = [box.store, `${box.store}-wal`, path.join(box.paths.data, "auth.json")].filter((file) =>
    existsSync(file),
  )
  const before = await Promise.all(files.map(sha))
  const { migration } = service(box)
  await expect(migration.start({ choices: { ...all, exclude: ["sessions"] } })).rejects.toMatchObject({
    code: "invalid_choice",
  })
  await expect(migration.start({ choices: { ...all, exclude: ["no-such-item"] } })).rejects.toMatchObject({
    code: "invalid_choice",
  })
  expect(KiloDatabase.readInstall(box.paths.data).kind).toBe("missing")
  expect(await Promise.all(files.map(sha))).toEqual(before)
  expect(await migration.status()).toEqual({ state: "pending" })
  await expect(migration.resume()).rejects.toMatchObject({ code: "not_resumable" })
  await expect(migration.report()).rejects.toMatchObject({ code: "not_ready" })

  const empty = await machine()
  await expect(service(empty).migration.start({ choices: all })).rejects.toMatchObject({ code: "no_v1_data" })
})

test("a confirmed move without a backup converts every session in the background and writes the report", async () => {
  const box = await v1Machine()
  const { migration, statuses, batches } = service(box)
  const started = await migration.start({ choices: all, client: "test" })
  expect(started.state).toBe("restarting")
  const written = record(box.paths.data)
  expect(written.migration).toMatchObject({
    client: "test",
    choices: all,
    found: { sessions: 6, selected: 6 },
  })
  expect(written.migration.confirmedAt).toBeString()
  await expect(migration.start({ choices: all })).rejects.toMatchObject({ code: "already_started" })
  const done = await until(
    () => migration.status(),
    (status) => status.state === "done",
  )
  expect(done.skipped).toBe(0)
  expect(converted(box.store)).toEqual([...conversationIDs].sort())
  expect(new Set(batches.flat())).toEqual(new Set(conversationIDs))
  expect(statuses.map((status) => status.state)).toContain("converting")
  expect(statuses.at(-1)?.state).toBe("done")
  const report = await migration.report()
  expect(report).toMatchObject({ state: "done", sessions: { moved: 6, left: 0, skipped: [] }, removed: [] })
  expect(report.backup).toBeUndefined()
  await expect(migration.start({ choices: all })).rejects.toMatchObject({ code: "already_started" })
})

test("a window of sessions moves only those, and counts the rest as left behind", async () => {
  const box = await v1Machine()
  const { migration } = service(box)
  const since = new Date(now - 15 * day).toISOString()
  await migration.start({ choices: { sessions: { kind: "since", since }, backup: false } })
  expect(record(box.paths.data).migration.found).toEqual({ sessions: 6, selected: 5 })
  await until(
    () => migration.status(),
    (status) => status.state === "done",
  )
  const report = await migration.report()
  expect(report.sessions).toEqual({ moved: 5, left: 1, skipped: [] })
  // Each recent session comes with its whole tree; the old session no recent one reaches stays behind.
  expect(converted(box.store)).not.toContain("ses_unrelated")
  expect(converted(box.store)).toHaveLength(5)
})

test("with a backup, the backup passes before the store is opened, then the move goes on", async () => {
  const box = await v1Machine()
  const { migration, statuses } = service(box, { free: async () => Number.MAX_SAFE_INTEGER })
  const before = await sha(box.store)
  const started = await migration.start({ choices: { ...all, backup: true } })
  expect(started.state).toBe("backing_up")
  await until(
    () => migration.status(),
    (status) => status.state === "done",
  )
  const states = statuses.map((status) => status.state)
  expect(states.indexOf("backing_up")).toBeLessThan(states.indexOf("restarting"))
  const report = await migration.report()
  expect(report.backup).toMatchObject({
    state: "passed",
    path: path.join(path.dirname(box.paths.data), "kilo-legacy-v1"),
  })
  // The archive holds the store as it was before the move.
  const out = path.join(box.root, "unpacked")
  await mkdir(out)
  const tar = Bun.spawnSync(["tar", "-xzf", "kilo.db.tar.gz", "-C", out], { cwd: path.join(report.backup!.path, "data") })
  expect(tar.exitCode).toBe(0)
  expect(await sha(path.join(out, "kilo.db"))).toBe(before)
}, 60_000)

test("a server on the in-memory store asks to start again on kilo.db, and the restarted server converts", async () => {
  const box = await v1Machine()
  const before = await sha(box.store)
  const held = service(box, { held: () => true })
  await held.migration.start({ choices: all })
  await until(
    () => held.restarts.count,
    (count) => count > 0,
  )
  // The process on the in-memory store never opened the store.
  expect(record(box.paths.data).migration.state).toBe("restarting")
  expect(await sha(box.store)).toBe(before)
  const stop = held.migration.watch()
  await Bun.sleep(1_200)
  stop()
  expect(held.restarts.count).toBe(1)

  const restarted = service(box)
  const stopRestarted = restarted.migration.watch()
  try {
    await until(
      () => restarted.migration.status(),
      (status) => status.state === "done",
    )
  } finally {
    stopRestarted()
  }
  expect(converted(box.store)).toHaveLength(6)
})

test("a move stopped halfway resumes in the next server without converting a session twice", async () => {
  const box = await v1Machine()
  const stopped = { stop: () => {}, batches: 0 }
  const halted = Migration.make({ ...box.paths, home: box.home }, shared, () => {}, {
    held: () => false,
    restart: () => {},
    // The server stops as soon as the first batch lands, as a killed or restarted server does.
    sessions: () => {
      stopped.batches++
      stopped.stop()
    },
    engine: { batch: 1, retryDelay: 0 },
  })
  stopped.stop = halted.watch()
  await halted.start({ choices: all })
  await until(
    () => stopped.batches,
    (count) => count > 0,
  )
  // The stopped run leaves the move where it was and releases the lock.
  await until(
    () => existsSync(path.join(box.paths.data, "migration.lock")),
    (held) => !held,
  )
  const middle = record(box.paths.data).migration
  expect(middle.state).toBe("converting")
  const landed = converted(box.store)
  expect(landed.length).toBeGreaterThan(0)
  expect(landed.length).toBeLessThan(6)

  const next = service(box)
  const stopNext = next.migration.watch()
  try {
    await until(
      () => next.migration.status(),
      (status) => status.state === "done",
    )
  } finally {
    stopNext()
  }
  expect(converted(box.store)).toEqual([...conversationIDs].sort())
  // The next server converts only what the first left.
  expect(next.batches.flat().filter((id) => landed.includes(id))).toEqual([])
  expect((await next.migration.report()).sessions).toEqual({ moved: 6, left: 0, skipped: [] })
}, 60_000)

test("a failed move stays failed until resume, which carries on from where it stopped", async () => {
  const box = await v1Machine()
  const folder = path.join(box.root, "in-the-way")
  await mkdir(folder)
  await writeFile(path.join(folder, "mine.txt"), "mine")
  await MigrationRecord.write(box.paths.data, {
    format: 1,
    installedAt: "2026-12-13T10:00:00.000Z",
    updatedAt: "2026-12-13T10:00:00.000Z",
    installedBy: { version: "local", channel: "local" },
    updatedBy: { version: "local", channel: "local" },
    platform: { os: process.platform, arch: process.arch },
    migration: {
      state: "backing_up",
      confirmedAt: "2026-12-13T10:00:00.000Z",
      choices: { ...all, backup: true },
      backup: { path: folder, state: "pending" },
    },
  })
  const { migration } = service(box, { free: async () => Number.MAX_SAFE_INTEGER })
  await migration.drive()
  const failed = await migration.status()
  expect(failed).toMatchObject({
    state: "failed",
    error: { code: "backup_folder_exists", during: "backing_up", resumable: true },
  })
  // Nothing carries on by itself after a failure.
  await migration.drive()
  expect((await migration.status()).state).toBe("failed")
  expect(await readFile(path.join(folder, "mine.txt"), "utf8")).toBe("mine")

  await rm(folder, { recursive: true })
  expect((await migration.resume()).state).toBe("backing_up")
  await until(
    () => migration.status(),
    (status) => status.state === "done",
  )
  expect((await migration.report()).backup).toMatchObject({ path: folder, state: "passed" })
}, 60_000)

test("a server on a machine without v1 data records it, so v1 apps stop; a v1 machine gets no record", async () => {
  const empty = await machine()
  const stop = service(empty).migration.watch()
  try {
    const written = await until(
      () => KiloDatabase.readInstall(empty.paths.data),
      (install) => install.kind === "found",
    )
    expect(written.kind === "found" && written.record.migration).toEqual({ state: "no_v1_data" })
  } finally {
    stop()
  }
  // A channel build's own store says nothing about the v1 store beside it.
  const channel = await machine()
  const stopChannel = Migration.make({ ...channel.paths, home: channel.home }, {}).watch()
  await Bun.sleep(300)
  stopChannel()
  expect(KiloDatabase.readInstall(channel.paths.data).kind).toBe("missing")

  const v1 = await v1Machine()
  const stopV1 = service(v1).migration.watch()
  await Bun.sleep(300)
  stopV1()
  expect(KiloDatabase.readInstall(v1.paths.data).kind).toBe("missing")
})

// The whole move through the API of a real server: the server starts on the in-memory store, the move confirms, the
// server starts again on `kilo.db` on the same address, converts, and then serves the sessions.
test("a real server runs the move through the API, starts again on kilo.db, and serves the sessions after", async () => {
  const box = await v1Machine()
  await using server = await serveStdio(box)
  const location = `location[directory]=${encodeURIComponent(box.work)}`
  const rpc = async (method: string, input: unknown) => {
    const deadline = Date.now() + 60_000
    while (true) {
      const response = await server
        .request("POST", `/api/rpc/kilocode.migration/${method}?${location}`, { input })
        .catch(() => undefined)
      // Plugins load asynchronously, and the server is briefly away while it starts again.
      const body = response ? ((await response.json()) as { output?: unknown; type?: string }) : undefined
      if (response?.status === 200) return body?.output as KiloMigrationRpc.Status
      if (Date.now() > deadline) throw new Error(`${method}: ${response?.status} ${JSON.stringify(body)}`)
      await Bun.sleep(200)
    }
  }
  expect((await rpc("status", {})).state).toBe("pending")
  const refused = await server.request("GET", `/api/session?${location}`)
  expect(refused.status).toBe(503)
  expect((await rpc("start", { choices: all, client: "test" })).state).toBe("restarting")
  const deadline = Date.now() + 90_000
  while ((await rpc("status", {})).state !== "done") {
    if (Date.now() > deadline) throw new Error("the move did not finish")
    await Bun.sleep(250)
  }
  const report = (await rpc("report", {})) as unknown as KiloMigrationRpc.Report
  expect(report.sessions).toEqual({ moved: 6, left: 0, skipped: [] })
  const sessions = await server.request("GET", `/api/session?${location}`)
  expect(sessions.status).toBe(200)
  const listed = ((await sessions.json()) as { data: { id: string }[] }).data.map((session) => session.id)
  expect(listed.length).toBeGreaterThan(0)
  expect(conversationIDs).toEqual(expect.arrayContaining(listed))
  expect(converted(box.store)).toEqual([...conversationIDs].sort())
}, 180_000)

test("a second server on the machine follows a move another server runs, and serves the moved sessions after", async () => {
  const box = await v1Machine()
  // Two clients, each with its own server, as two VS Code windows or a TUI beside VS Code: both start on the v1 machine.
  await using first = await serveStdio(box)
  await using second = await serveStdio(box)
  const location = `location[directory]=${encodeURIComponent(box.work)}`
  const rpc = async (server: typeof first, method: string, input: unknown) => {
    const deadline = Date.now() + 60_000
    while (true) {
      const response = await server
        .request("POST", `/api/rpc/kilocode.migration/${method}?${location}`, { input })
        .catch(() => undefined)
      const body = response ? ((await response.json()) as { output?: unknown }) : undefined
      if (response?.status === 200) return body?.output as KiloMigrationRpc.Status
      if (Date.now() > deadline) throw new Error(`${method}: ${response?.status} ${JSON.stringify(body)}`)
      await Bun.sleep(200)
    }
  }
  expect((await rpc(second, "status", {})).state).toBe("pending")
  expect((await rpc(first, "start", { choices: all, client: "test" })).state).toBe("restarting")
  const deadline = Date.now() + 90_000
  while ((await rpc(second, "status", {})).state !== "done") {
    if (Date.now() > deadline) throw new Error("the second server never saw the move finish")
    await Bun.sleep(250)
  }
  // Once it says done, the second server serves the converted store, not the empty in-memory one it started on: a
  // client that prunes what the server reports missing (VS Code's Agent Manager) keeps the moved sessions.
  const found = await second.request("GET", `/api/session/ses_recent?${location}`)
  expect(found.status).toBe(200)
  const sessions = await second.request("GET", `/api/session?${location}`)
  const listed = ((await sessions.json()) as { data: { id: string }[] }).data.map((session) => session.id)
  expect(listed).toContain("ses_recent")
}, 240_000)

test("the report lists every Kilo-specific item with what the move did, and the prompts and TUI config are converted", async () => {
  const profile = await v1Profile()
  closeAll()
  // v1 used its fallback state folder for the stash on this machine.
  await mkdir(path.join(profile.paths.data, "state"))
  await rename(
    path.join(profile.paths.state, "prompt-stash.jsonl"),
    path.join(profile.paths.data, "state", "prompt-stash.jsonl"),
  )
  const { migration } = service(profile)
  const found = (await migration.inspect({})).items.filter(
    (item) => !["sessions", "settings", "skills"].includes(item.id),
  )
  await migration.start({ choices: all })
  await until(
    () => migration.status(),
    (status) => status.state === "done",
  )
  const report = await migration.report()
  const results = Object.fromEntries(report.items.map((item) => [item.id, item.result]))
  // Every catalog item the profile has, in catalog order.
  expect(report.items.map((item) => item.id)).toEqual(MigrationItems.catalog.map((item) => item.id))
  for (const item of MigrationItems.catalog) {
    const expected: string = { convert: "converted", carry: "carried", drop: "dropped" }[item.handling]
    expect({ id: item.id, result: results[item.id] as string }).toEqual({ id: item.id, result: expected })
  }
  // Counted as the user saw them before the move, not with the files the conversions wrote; the step 21 items count
  // what they copied (Decision, 2026-12-16): no sandbox file, because v1 used its fallback state folder here, and the
  // moved sessions with billing or organization data.
  const copied: Record<string, number> = { "sandbox-settings": 0, "session-billing": 4, "session-organizations": 4 }
  expect(report.items.map((item) => [item.id, item.count])).toEqual(
    found.map((item) => [item.id, copied[item.id] ?? item.count]),
  )
  expect(MigrationItems.catalog.find((item) => item.id === "tui-config-jsonc")?.handling).toBe("convert")
  expect(MigrationItems.catalog.find((item) => item.id === "project-tui-config")?.handling).toBe("drop")
  const history = (await readFile(path.join(profile.paths.state, "prompt-history.jsonl"), "utf8")).trim()
  expect(JSON.parse(history)).toEqual({ text: "explain the sample", files: [], agents: [], pasted: [], mode: "normal" })
  const stash = (await readFile(path.join(profile.paths.state, "prompt-stash.jsonl"), "utf8")).trim()
  expect(JSON.parse(stash)).toMatchObject({ prompt: { text: "explain the sample", pasted: [] }, timestamp: now })
  expect(JSON.parse(await readFile(path.join(profile.paths.config, "cli.json"), "utf8"))).toMatchObject({
    theme: { name: "kilo" },
  })
}, 60_000)

test("the sandbox settings of the moved sessions are converted, and a move stopped in the conversions finishes them once", async () => {
  const profile = await v1Profile()
  closeAll()
  const { migration } = service(profile)
  const since = new Date(now - 15 * day).toISOString()
  await migration.start({ choices: { sessions: { kind: "since", since }, backup: false } })
  await until(
    () => migration.status(),
    (status) => status.state === "done",
  )
  const sandbox = path.join(profile.paths.state, "sandbox")
  const policy = path.join(sandbox, "policy", sha256("ses_recent"), `${sha256(profile.work)}.json`)
  const preference = path.join(sandbox, "preference", `${sha256(profile.work)}.json`)
  const expected = {
    id: "sandbox-settings",
    handling: "convert",
    result: "converted",
    // The preference and `ses_recent`'s policy were copied; `ses_unrelated`'s policy was left out.
    count: 2,
    detail: "1 policies of sessions that weren't moved were left out.",
  } as const
  expect((await migration.report()).items.find((item) => item.id === "sandbox-settings")).toEqual(expected)
  expect(JSON.parse(await readFile(policy, "utf8"))).toEqual(sandboxPolicy)
  expect(await readFile(preference, "utf8")).toBe("true")
  // `ses_unrelated` stayed behind, and so did its policy.
  expect(existsSync(path.join(sandbox, "policy", sha256("ses_unrelated")))).toBe(false)

  // The server stopped after the conversions had copied one file and before it recorded the move done.
  await rm(policy)
  await MigrationRecord.update(profile.paths.data, (current) => ({ ...current, state: "converting", report: undefined }))
  expect((await migration.status()).state).toBe("converting")
  const next = service(profile)
  const stop = next.migration.watch()
  try {
    await until(
      () => next.migration.status(),
      (status) => status.state === "done",
    )
  } finally {
    stop()
  }
  expect((await migration.report()).items.find((item) => item.id === "sandbox-settings")).toEqual(expected)
  expect(JSON.parse(await readFile(policy, "utf8"))).toEqual(sandboxPolicy)
  expect((await readdir(path.join(sandbox, "policy"))).sort()).toEqual([sha256("ses_recent")])
  expect(await readdir(path.join(sandbox, "preference"))).toEqual([`${sha256(profile.work)}.json`])
}, 60_000)
