import { afterAll, expect, test } from "bun:test"
import { Database as CoreDatabase } from "@opencode/core/database/database"
import { Global } from "@opencode/util/global"
import { sql } from "drizzle-orm"
import { Effect, Layer } from "effect"
import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Store } from "../src/session-sync/store"
import { digest } from "../src/session-sync/protocol"
import { isLockTimeout, retryLockTimeout } from "../src/sqlite-lock"
import { fakeSupervisor, prependPath } from "./fixtures/login-supervisor"

const entry = path.join(import.meta.dir, "../src/index.ts")
const transpiled = await mkdtemp(path.join(os.tmpdir(), "kilo-sync-lock-transpiler-"))
afterAll(() => rm(transpiled, { recursive: true, force: true }))

function isolatedEnv(root: string, bin: string) {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("XDG_") && !/^(OPENCODE|KILO2?)_/.test(key)),
  )
  return prependPath(
    {
      ...inherited,
      HOME: root,
      LOCALAPPDATA: root,
      USERPROFILE: root,
      KILO_TEST_HOME: root,
      XDG_CACHE_HOME: path.join(root, "cache"),
      XDG_CONFIG_HOME: path.join(root, "config"),
      XDG_DATA_HOME: path.join(root, "data"),
      XDG_STATE_HOME: path.join(root, "state"),
      OPENCODE_DISABLE_AUTOUPDATE: "1",
      OPENCODE_DISABLE_MODELS_FETCH: "1",
      BUN_RUNTIME_TRANSPILER_CACHE_PATH: transpiled,
      BUN_OPTIONS: "",
    },
    bin,
  )
}

function freePort() {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } })
  const port = probe.port
  probe.stop(true)
  return port
}

/** Spawns a separate process holding a SQLite write lock until `holdMs` elapses or `release()` is called. */
async function holdWriteLock(dbPath: string, statement: string, holdMs?: number) {
  const wait = holdMs === undefined ? "await new Response(process.stdin).text()" : `await Bun.sleep(${holdMs})`
  const child = Bun.spawn(
    [
      process.execPath,
      "-e",
      `
      import { Database } from "bun:sqlite"
      const db = new Database(${JSON.stringify(dbPath)})
      db.run("PRAGMA busy_timeout = 5000")
      db.run("BEGIN IMMEDIATE")
      db.run(${JSON.stringify(statement)})
      process.stdout.write("locked\\n")
      ${wait}
      db.run("COMMIT")
      db.close()
      `,
    ],
    { stdin: "pipe", stdout: "pipe", stderr: "pipe" },
  )
  const reader = child.stdout.getReader()
  let buffer = ""
  while (!buffer.includes("locked\n")) {
    const chunk = await reader.read()
    if (chunk.done) {
      const stderr = await new Response(child.stderr).text()
      throw new Error(`Lock holder exited before acquiring lock: ${stderr.trim()}`)
    }
    buffer += Buffer.from(chunk.value).toString("utf8")
  }
  reader.releaseLock()
  return {
    release: async () => {
      child.stdin.end()
      await child.exited
    },
    kill: async () => {
      child.kill()
      await child.exited
    },
  }
}

async function waitForFile(file: string, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const exists = await stat(file).then(
      () => true,
      () => false,
    )
    if (exists) return
    await Bun.sleep(25)
  }
  throw new Error(`Timed out waiting for ${file}`)
}

test("retryLockTimeout does not retry non-lock errors", async () => {
  let attempts = 0
  const error = new Error("disk full")
  expect(isLockTimeout(error)).toBe(false)
  const exit = await Effect.runPromiseExit(
    retryLockTimeout(
      Effect.suspend(() => {
        attempts++
        return Effect.fail(error)
      }),
    ),
  )
  expect(exit._tag).toBe("Failure")
  expect(attempts).toBe(1)
})

test("Store.initialize and Store.acknowledge wait for another process write lock instead of failing on upgrade", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-sync-lock-unit-")))
  const dbPath = path.join(root, "kilo2-test.db")
  const layer = CoreDatabase.layer({ path: dbPath }).pipe(Layer.provide(Global.layerWith({ data: root })))

  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { db } = yield* CoreDatabase.Service
        yield* Store.initialize(db)
        yield* Store.enable(db, {
          directory: root,
          destination: "http://127.0.0.1:1",
          local: true,
          organizationID: null,
          tenant: { type: "user", id: "u1" },
          userID: "u1",
        })
        yield* db.run(
          sql`INSERT INTO _kilo_sync_session(id,directory,source_id,position,acknowledged)
            VALUES('ses_lock',${root},'src_1',1,0)`,
        )
        yield* db.run(
          sql`INSERT INTO _kilo_sync_dirty(session_id,kind,id,position,op,value,cause)
            VALUES('ses_lock','session','ses_lock',1,'put','{}',NULL)`,
        )
        const body = JSON.stringify({ version: 1, sourceID: "src_1", batchID: "batch_1", after: 0, through: 1, changes: [] })
        yield* db.run(
          sql`INSERT INTO _kilo_sync_packet(session_id,batch_id,after,through,body,digest,blobs)
            VALUES('ses_lock','batch_1',0,1,${body},${digest(body)},'[]')`,
        )

        // Hold a write lock longer than a tiny busy_timeout (150ms) so both BEGIN IMMEDIATE and retryLockTimeout are exercised.
        yield* db.run("PRAGMA busy_timeout = 150")
        const lock = yield* Effect.promise(() =>
          holdWriteLock(dbPath, "UPDATE _kilo_sync_reconcile SET revision = revision + 1 WHERE id = 1", 450),
        )
        try {
          yield* Store.initialize(db)
        } finally {
          yield* Effect.promise(() => lock.release())
        }

        // Now exercise Store.acknowledge (SELECT then DELETE) under a concurrent write lock within busy_timeout.
        yield* db.run("PRAGMA busy_timeout = 5000")
        const ackLock = yield* Effect.promise(() =>
          holdWriteLock(dbPath, "UPDATE _kilo_sync_reconcile SET revision = revision + 1 WHERE id = 1", 300),
        )
        try {
          const pending = yield* Store.packet(db, "ses_lock")
          expect(pending).toBeDefined()
          yield* Store.acknowledge(db, pending!, {
            version: 1,
            sessionID: "ses_lock",
            batchID: "batch_1",
            after: 0,
            through: 1,
            digest: pending!.digest,
            revision: 1,
            changes: 0,
            committedAt: Date.now(),
          })
          expect(yield* Store.dirty(db, "ses_lock")).toEqual([])
        } finally {
          yield* Effect.promise(() => ackLock.release())
        }
      }).pipe(Effect.provide(layer)),
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 30_000)

test("background service boots cleanly while another process holds a SQLite write lock", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-service-lock-")))
  const sup = await fakeSupervisor(root)
  const env = isolatedEnv(root, sup.bin)
  const port = freePort()
  const run = async (...args: string[]) => {
    const child = Bun.spawn([process.execPath, entry, ...args], {
      cwd: path.dirname(import.meta.dir),
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      timeout: 50_000,
    })
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    return { code, stdout: stdout.trim(), stderr: stderr.trim() }
  }

  let lock: Awaited<ReturnType<typeof holdWriteLock>> | undefined
  try {
    await mkdir(path.join(root, "config", "kilo2"), { recursive: true })
    await writeFile(path.join(root, "config", "kilo2", "service-local.json"), JSON.stringify({ port }))

    const initial = await run("service", "start")
    expect(initial.code, initial.stderr).toBe(0)
    expect((await run("service", "stop")).code).toBe(0)

    const dbPath = path.join(root, "data", "kilo2", "kilo2-local.db")
    const registration = path.join(root, "state", "kilo2", "service-local.json")
    lock = await holdWriteLock(dbPath, "UPDATE _kilo_sync_reconcile SET revision = revision + 1 WHERE id = 1")

    const starting = run("service", "start")
    // Wait until the new daemon has bound and registered, then hold briefly so boot reaches Store.initialize under lock.
    await waitForFile(registration)
    await Bun.sleep(300)
    await lock.release()
    lock = undefined

    const started = await starting
    expect(started.code, started.stderr).toBe(0)
    expect(started.stdout).toBe(`http://127.0.0.1:${port}`)
    expect((await run("service", "status")).stdout).toBe(`http://127.0.0.1:${port}`)
  } finally {
    await lock?.kill().catch(() => undefined)
    await run("service", "stop").catch(() => undefined)
    await rm(root, { recursive: true, force: true })
  }
}, 60_000)
