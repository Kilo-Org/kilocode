import { Database as SQLite } from "bun:sqlite"
import { afterEach, expect, test } from "bun:test"
import { fixture } from "@kilocode/gateway-core/testing"
import { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { createHash } from "node:crypto"
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { MigrationConvert } from "../src/migration/convert"
import type { MigrationEngine } from "../src/migration/engine"
import { MigrationFailure } from "../src/migration/failure"
import { MigrationRecord } from "../src/migration/record"
import { inheritedEnv } from "./lib/serve"
import { cleanup, closeAll, closeWithWal, conversationIDs, day, machine, now, v1Conversations } from "./lib/v1-machine"

afterEach(cleanup)

const sha = async (file: string) => createHash("sha256").update(await readFile(file)).digest("hex")

/** A v1 machine with closed v1 apps whose move the user confirmed; `state` is where the move stands. */
async function confirmed(options: { events?: number; eventBytes?: number; state?: KiloMigrationRpc.State } = {}) {
  const box = await machine()
  const work = path.join(box.root, "work")
  await v1Conversations(box.store, work, options)
  closeAll()
  if (options.state) await record(box.paths.data, options.state)
  return { ...box, work }
}

async function record(data: string, state: KiloMigrationRpc.State, during?: KiloMigrationRpc.State) {
  await MigrationRecord.write(data, {
    format: 1,
    installedAt: "2026-12-12T10:00:00.000Z",
    updatedAt: "2026-12-12T10:00:00.000Z",
    installedBy: { version: "local", channel: "local" },
    updatedBy: { version: "local", channel: "local" },
    platform: { os: process.platform, arch: process.arch },
    migration: {
      state,
      confirmedAt: "2026-12-12T10:00:00.000Z",
      choices: { sessions: { kind: "all" }, backup: false },
      ...(during ? { error: { code: "failed", message: "stopped", during, resumable: true } } : {}),
    },
  })
}

function read<A>(file: string, fn: (db: SQLite) => A) {
  const db = new SQLite(file)
  try {
    return fn(db)
  } finally {
    db.close()
  }
}

const converted = (store: string) =>
  read(store, (db) => db.query<{ id: string }, []>("SELECT id FROM session_v2 ORDER BY id").all().map((row) => row.id))

const all = { kind: "all" } as const

test("converts every session in place under its v1 id, clears the journal and keeps the v1 rows", async () => {
  const box = await confirmed({ state: "converting" })
  const result = await MigrationConvert.run({ data: box.paths.data, store: box.store, sessions: all })
  expect(result).toEqual({ selected: 6, left: 0, skipped: [], incomplete: {} })
  // The v1 ids carry over, so the Agent Manager's tabs in `.kilo/agent-manager.json` still name the same sessions.
  expect(converted(box.store)).toEqual([...conversationIDs].toSorted())
  read(box.store, (db) => {
    const messages = db.query<{ id: string }, []>("SELECT id FROM session_message ORDER BY id").all().map((row) => row.id)
    expect(messages).toEqual(conversationIDs.flatMap((id) => [`msg_${id}_reply`, `msg_${id}_user`]).toSorted())
    expect(db.query("SELECT count(*) AS n FROM event").get()).toEqual({ n: 0 })
    expect(db.query("SELECT count(*) AS n FROM event_sequence").get()).toEqual({ n: 6 })
    expect(JSON.parse(db.query<{ value: string }, []>("SELECT value FROM kv WHERE key = 'migration.v1-v2'").get()!.value)).toEqual({
      phase: "completed",
    })
    // The v1 tables stay for the cleanup step.
    expect(db.query("SELECT count(*) AS n FROM session").get()).toEqual({ n: 6 })
    expect(db.query("SELECT count(*) AS n FROM part").get()).toEqual({ n: 14 })
  })
  // A second run finds the store done.
  expect(await MigrationConvert.run({ data: box.paths.data, store: box.store, sessions: all })).toEqual(result)
})

test("the Kilo steps: hidden and transient text dropped, editor context kept, no v1 workspace, logins kept", async () => {
  const box = await confirmed({ state: "converting" })
  await writeFile(path.join(box.paths.data, "auth.json"), JSON.stringify({ openai: { type: "api", key: "authjson-key" } }))
  await MigrationConvert.run({ data: box.paths.data, store: box.store, sessions: all })
  read(box.store, (db) => {
    const reply = db.query<{ data: string }, []>("SELECT data FROM session_message WHERE id = 'msg_ses_recent_reply'").get()!
    expect(reply.data).toContain("the real answer for ses_recent")
    expect(reply.data).not.toContain("hidden note")
    expect(reply.data).not.toContain("Initializing snapshot")
    const prompt = db.query<{ data: string }, []>("SELECT data FROM session_message WHERE id = 'msg_ses_recent_user'").get()!
    expect(JSON.parse(prompt.data).metadata["kilocode.editorContext"]).toEqual({ activeFile: "src/app.ts", openTabs: ["src/app.ts"] })
    expect(JSON.parse(prompt.data).text).toBe("hello from ses_recent")
    expect(db.query("SELECT workspace_id FROM session_v2 WHERE id = 'ses_old_root'").get()).toEqual({ workspace_id: null })
    // v1 logins carry over (Decision, 2026-12-11): the v1 credential and account stay, and `auth.json` is imported.
    expect(db.query("SELECT id FROM credential WHERE id = 'crd_v1'").get()).toEqual({ id: "crd_v1" })
    expect(db.query("SELECT count(*) AS n FROM credential WHERE integration_id = 'openai'").get()).toEqual({ n: 1 })
    expect(db.query("SELECT id FROM account").get()).toEqual({ id: "acc_v1" })
  })
})

test("a window converts each recent session with its whole tree; none converts nothing but still clears the journal", async () => {
  const windowed = await confirmed({ state: "converting" })
  const since = new Date(now - 7 * day).toISOString()
  expect(
    await MigrationConvert.run({ data: windowed.paths.data, store: windowed.store, sessions: { kind: "since", since } }),
  ).toEqual({ selected: 5, left: 1, skipped: [], incomplete: {} })
  expect(converted(windowed.store)).toEqual(conversationIDs.filter((id) => id !== "ses_unrelated").toSorted())

  const none = await confirmed({ state: "converting" })
  expect(await MigrationConvert.run({ data: none.paths.data, store: none.store, sessions: { kind: "none" } })).toEqual({
    selected: 0,
    left: 6,
    skipped: [],
    incomplete: {},
  })
  expect(converted(none.store)).toEqual([])
  read(none.store, (db) => expect(db.query("SELECT count(*) AS n FROM event").get()).toEqual({ n: 0 }))
})

test("a large excluded tail needs no conversion batches and sparse selections stay responsive", async () => {
  for (const sessions of [{ kind: "none" }, { kind: "since", since: new Date(now - 7 * day).toISOString() }] as const) {
    const box = await confirmed({ state: "converting" })
    read(box.store, (db) => db.run(`
      INSERT INTO session (id, project_id, slug, directory, path, title, version, time_created, time_updated)
      WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i < 4096)
      SELECT 'ses_old_' || i, 'prj', 'old', '/', '', 'old', '7.0.0', 1, 1 FROM ids`))
    const batches: string[][] = []
    let ticks = 0
    const timer = setInterval(() => ticks++, 0)
    try {
      const result = await MigrationConvert.run({ data: box.paths.data, store: box.store, sessions, batch: 1,
        onProgress: async (progress) => {
          if (progress.phase === "sessions") batches.push([...progress.sessionIDs])
        },
      })
      expect(result.selected).toBe(sessions.kind === "none" ? 0 : 5)
      expect(result.left).toBe(4102 - result.selected)
      expect(batches.flat()).toHaveLength(result.selected)
      expect(ticks).toBeGreaterThan(0)
    } finally {
      clearInterval(timer)
    }
  }
}, 60_000)

test("a session that keeps failing is retried, then skipped with its reason, and the others still move", async () => {
  const box = await confirmed({ state: "converting" })
  // The last write of a session's transaction fails for one session, every time.
  read(box.store, (db) =>
    db.run(
      "CREATE TRIGGER refuse BEFORE INSERT ON event_sequence WHEN NEW.aggregate_id = 'ses_unrelated' BEGIN SELECT RAISE(ABORT, 'disk said no'); END",
    ),
  )
  const started = performance.now()
  const result = await MigrationConvert.run({
    data: box.paths.data,
    store: box.store,
    sessions: all,
    attempts: 3,
    retryDelay: "300 millis",
  })
  // Three tries: waits of 300 and 600 ms between them.
  expect(performance.now() - started).toBeGreaterThanOrEqual(850)
  expect(result.selected).toBe(6)
  expect(result.skipped).toHaveLength(1)
  expect(result.skipped[0]).toMatchObject({ sessionID: "ses_unrelated", title: "Title ses_unrelated" })
  expect(result.skipped[0]!.reason).toContain("disk said no")
  expect(converted(box.store)).toEqual(conversationIDs.filter((id) => id !== "ses_unrelated").toSorted())
  // Nothing of the failed session stayed behind, and the skip survives a restart.
  read(box.store, (db) =>
    expect(db.query("SELECT count(*) AS n FROM session_message WHERE session_id = 'ses_unrelated'").get()).toEqual({ n: 0 }),
  )
  expect(await MigrationConvert.run({ data: box.paths.data, store: box.store, sessions: all })).toEqual(result)
})

test("a stopped run carries on from its cursor and converts no session twice", async () => {
  const box = await confirmed({ state: "converting" })
  const stop = new AbortController()
  const first: MigrationEngine.Progress[] = []
  await expect(
    MigrationConvert.run({
      data: box.paths.data,
      store: box.store,
      sessions: all,
      batch: 2,
      signal: stop.signal,
      onProgress: (progress) => {
        first.push(progress)
        if (progress.phase === "sessions") stop.abort()
      },
    }),
  ).rejects.toThrow()
  const landed = first.flatMap((progress) => (progress.phase === "sessions" ? progress.sessionIDs : []))
  expect(landed).toHaveLength(2)
  expect(converted(box.store)).toEqual([...landed].toSorted())
  // A message only a reconversion would delete: the message rewrite replaces all of a session's v2 messages.
  read(box.store, (db) =>
    db.run(
      "INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES ('msg_marker', ?, 'synthetic', 99, 1, 1, '{}')",
      [landed[0]!],
    ),
  )
  const second: MigrationEngine.Progress[] = []
  const result = await MigrationConvert.run({
    data: box.paths.data,
    store: box.store,
    sessions: all,
    batch: 2,
    onProgress: (progress) => void second.push(progress),
  })
  expect(result).toEqual({ selected: 6, left: 0, skipped: [], incomplete: {} })
  expect(converted(box.store)).toEqual([...conversationIDs].toSorted())
  const again = second.flatMap((progress) => (progress.phase === "sessions" ? progress.sessionIDs : []))
  expect(again.filter((id) => landed.includes(id))).toEqual([])
  expect(second.find((progress) => progress.phase === "sessions")).toMatchObject({ done: 4, total: 6 })
  // The journal was cleared before the stop and isn't cleared again.
  expect(second.some((progress) => progress.phase === "journal")).toBe(false)
  read(box.store, (db) => expect(db.query("SELECT count(*) AS n FROM session_message WHERE id = 'msg_marker'").get()).toEqual({ n: 1 }))
})

test("a process killed during the move leaves a store the next run finishes without converting a session twice", async () => {
  const box = await confirmed({ state: "converting" })
  const child = Bun.spawn([process.execPath, path.join(import.meta.dir, "lib", "migration-run.ts"), box.paths.data, box.store], {
    env: {
      ...process.env,
      XDG_DATA_HOME: path.dirname(box.paths.data),
      XDG_CONFIG_HOME: path.dirname(box.paths.config),
      XDG_STATE_HOME: path.dirname(box.paths.state),
      XDG_CACHE_HOME: path.join(box.root, "cache"),
    },
    stdout: "pipe",
    stderr: "pipe",
  })
  const reader = child.stdout.getReader()
  const lines = { text: "" }
  while (!lines.text.includes('"phase":"sessions"')) {
    const chunk = await reader.read()
    if (chunk.done) throw new Error(`the run ended early: ${await new Response(child.stderr).text()}`)
    lines.text += new TextDecoder().decode(chunk.value)
  }
  // The child waits after its first batch; SIGKILL gives it no chance to close the store.
  child.kill("SIGKILL")
  await child.exited
  const landed = converted(box.store)
  expect(landed).toHaveLength(2)
  read(box.store, (db) =>
    db.run(
      "INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES ('msg_marker', ?, 'synthetic', 99, 1, 1, '{}')",
      [landed[0]!],
    ),
  )
  expect(await MigrationConvert.run({ data: box.paths.data, store: box.store, sessions: all })).toEqual({
    selected: 6,
    left: 0,
    skipped: [],
    incomplete: {},
  })
  expect(converted(box.store)).toEqual([...conversationIDs].toSorted())
  read(box.store, (db) => expect(db.query("SELECT count(*) AS n FROM session_message WHERE id = 'msg_marker'").get()).toEqual({ n: 1 }))
}, 60_000)

test("the journal is cleared in short transactions while the event loop keeps running", async () => {
  const box = await confirmed({ state: "converting", events: 400, eventBytes: 100_000 })
  const ticks = { total: 0, atFirst: 0, atLast: 0 }
  const timer = setInterval(() => void ticks.total++, 0)
  const journal: number[] = []
  try {
    await MigrationConvert.run({
      data: box.paths.data,
      store: box.store,
      sessions: all,
      // A budget of zero closes each transaction after one chunk, so the split doesn't depend on how fast the disk is.
      budget: 0,
      onProgress: async (progress) => {
        if (progress.phase !== "journal") return
        if (journal.length === 0) ticks.atFirst = ticks.total
        ticks.atLast = ticks.total
        journal.push(progress.deleted)
      },
    })
  } finally {
    clearInterval(timer)
  }
  // The first chunk is 16 rows, and the chunk halves after each slow one, so 400 rows take many transactions.
  expect(journal.length).toBeGreaterThan(10)
  expect(journal.at(-1)).toBe(400)
  // Timers ran between the journal's transactions, not only after it.
  expect(ticks.atLast).toBeGreaterThan(ticks.atFirst)
  read(box.store, (db) => expect(db.query("SELECT count(*) AS n FROM event").get()).toEqual({ n: 0 }))
})

test("an interrupted journal resumes, but never clears events after advancing to sessions", async () => {
  const box = await confirmed({ state: "converting", events: 32 })
  const input = { data: box.paths.data, store: box.store, sessions: all, budget: 0, batch: 1 }
  for (const phase of ["journal", "sessions"]) {
    const stop = new AbortController()
    await expect(MigrationConvert.run({ ...input, signal: stop.signal, onProgress(progress) {
      if (progress.phase === phase) stop.abort()
    } })).rejects.toThrow()
    read(box.store, (db) => expect(db.query("SELECT count(*) AS n FROM event").get()).toEqual({ n: phase === "journal" ? 16 : 0 }))
  }
  read(box.store, (db) => db.run("INSERT INTO event (id, aggregate_id, seq, type, data) VALUES ('evt_later', 'ses_later', 0, 'session.created', '{}')"))
  await MigrationConvert.run(input)
  await MigrationConvert.run(input)
  read(box.store, (db) =>
    expect(db.query<{ id: string }, []>("SELECT id FROM event").all()).toEqual([{ id: "evt_later" }]),
  )
})

test("refuses before the move is confirmed and past its backup, and kilo.db, its WAL and auth.json stay byte for byte", async () => {
  const box = await machine()
  await v1Conversations(box.store, path.join(box.root, "work"))
  await closeWithWal(box.store)
  await writeFile(path.join(box.paths.data, "auth.json"), JSON.stringify({ openai: { type: "api", key: "authjson-key" } }))
  const files = [box.store, `${box.store}-wal`, path.join(box.paths.data, "auth.json")]
  const before = await Promise.all(files.map(sha))
  const names = await readdir(box.paths.data)
  const refused = (code: string) => (error: unknown) => error instanceof MigrationFailure && error.code === code
  const attempt = () => MigrationConvert.run({ data: box.paths.data, store: box.store, sessions: all })
  // Not confirmed: no `v2-install.json`.
  expect(await attempt().catch(refused("not_converting"))).toBe(true)
  await record(box.paths.data, "backing_up")
  expect(await attempt().catch(refused("not_converting"))).toBe(true)
  await record(box.paths.data, "failed", "backing_up")
  expect(await attempt().catch(refused("not_converting"))).toBe(true)
  await writeFile(path.join(box.paths.data, KiloMigrationRpc.InstallFile), "{")
  expect(await attempt().catch(refused("install_record_unreadable"))).toBe(true)
  expect(await Promise.all(files.map(sha))).toEqual(before)
  expect((await readdir(box.paths.data)).filter((name) => name !== KiloMigrationRpc.InstallFile)).toEqual(names)
  // A failure during the conversion is where `resume` carries on.
  await record(box.paths.data, "failed", "converting")
  expect((await attempt()).selected).toBe(6)
})

// Upstream starts its own V1 conversion with every server, over every session and with no backup. The host turns it off
// (`v1Migration: false`), so a server on a confirmed store opens it and converts nothing until the engine runs. A move
// that failed during the conversion keeps the store open and the Kilo runner waiting for `resume` (./migration/move),
// so anything converted here would be upstream's.
test("a server the host starts on a confirmed store converts nothing by itself", async () => {
  const box = await confirmed()
  await record(box.paths.data, "failed", "converting")
  using backend = fixture()
  const env = {
    ...inheritedEnv(process.env),
    HOME: box.home,
    USERPROFILE: box.home,
    TMPDIR: path.join(box.root, "tmp"),
    TEMP: path.join(box.root, "tmp"),
    TMP: path.join(box.root, "tmp"),
    XDG_DATA_HOME: path.dirname(box.paths.data),
    XDG_CONFIG_HOME: path.dirname(box.paths.config),
    XDG_STATE_HOME: path.dirname(box.paths.state),
    XDG_CACHE_HOME: path.join(box.root, "cache"),
    KILO_DISABLE_CHANNEL_DB: "1",
    KILO_API_URL: backend.url,
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    OPENCODE_SERVER_PASSWORD: "secret",
  }
  await mkdir(env.TMPDIR, { recursive: true })
  const child = Bun.spawn([process.execPath, path.join(import.meta.dir, "../src/index.ts"), "serve", "--stdio"], {
    cwd: path.dirname(import.meta.dir),
    env,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  })
  try {
    const reader = child.stdout.getReader()
    const text = { value: "" }
    while (!text.value.includes("\n")) {
      const chunk = await reader.read()
      if (chunk.done) throw new Error(`the server ended early: ${await new Response(child.stderr).text()}`)
      text.value += new TextDecoder().decode(chunk.value)
    }
    const url = (JSON.parse(text.value.slice(0, text.value.indexOf("\n"))) as { url: string }).url
    reader.releaseLock()
    // The first request boots a Location; upstream's conversion would start with the server and finish in moments.
    const response = await fetch(new URL(`/api/plugin?location[directory]=${encodeURIComponent(box.work)}`, url), {
      headers: { authorization: `Basic ${btoa("opencode:secret")}` },
      signal: AbortSignal.timeout(30_000),
    })
    expect(response.status).toBe(200)
    await Bun.sleep(1_500)
  } finally {
    child.stdin.end()
    await child.exited
  }
  read(box.store, (db) => {
    // The server opened the store: v2's tables are there.
    expect(db.query("SELECT name FROM sqlite_master WHERE name = 'session_v2'").get()).toEqual({ name: "session_v2" })
    expect(db.query("SELECT count(*) AS n FROM session_v2").get()).toEqual({ n: 0 })
    expect(db.query("SELECT count(*) AS n FROM event").get()).toEqual({ n: 6 })
    expect(db.query("SELECT value FROM kv WHERE key = 'migration.v1-v2'").get()).toBeNull()
  })
}, 120_000)
