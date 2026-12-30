import { Database as SQLite } from "bun:sqlite"
import { afterEach, expect, test } from "bun:test"
import { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { Effect } from "effect"
import { HttpServerRequest, HttpServerResponse } from "effect/http"
import { createHash } from "node:crypto"
import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { KiloDatabase } from "../src/database"
import { Migration } from "../src/migration"
import { MigrationGate } from "../src/migration/gate"
import { MigrationRecord } from "../src/migration/record"
import { cleanup, closeAll, closeWithWal, machine, v1Store } from "./lib/v1-machine"
import { inheritedEnv, serveStdio } from "./lib/serve"

afterEach(cleanup)

test("fixture servers do not inherit Kilo credentials or profile overrides", () => {
  expect(inheritedEnv({
    PATH: "fixture", KILOCODE_TOKEN: "synthetic", kilocode_api_key: "synthetic", KILO_API_KEY: "synthetic",
    KILO2_DB: "synthetic", OPENCODE_SERVER_PASSWORD: "synthetic", XDG_CONFIG_HOME: "synthetic",
  })).toEqual({ PATH: "fixture" })
})

const password = "secret"
const authorization = `Basic ${btoa(`opencode:${password}`)}`

/** Sends one request through the gate to a stand-in server that answers 200 `served`. */
async function send(
  machine: MigrationGate.Machine,
  method: string,
  pathname: string,
  headers: Record<string, string> = { authorization },
  env: Record<string, string> = { KILO_DISABLE_CHANNEL_DB: "1" },
) {
  const request = HttpServerRequest.fromWeb(new Request(new URL(pathname, "http://localhost"), { method, headers }))
  const app = Effect.succeed(HttpServerResponse.text("served"))
  const response = await Effect.runPromise(
    MigrationGate.transform(machine.data, password, env)(app).pipe(
      Effect.provideService(HttpServerRequest.HttpServerRequest, request),
      Effect.scoped,
    ),
  )
  const web = HttpServerResponse.toWeb(response)
  return { status: web.status, text: await web.text() }
}

async function record(data: string, state: KiloMigrationRpc.State, during?: KiloMigrationRpc.State) {
  await MigrationRecord.write(data, {
    format: 1,
    installedAt: "2026-12-13T10:00:00.000Z",
    updatedAt: "2026-12-13T10:00:00.000Z",
    installedBy: { version: "local", channel: "local" },
    updatedBy: { version: "local", channel: "local" },
    platform: { os: process.platform, arch: process.arch },
    migration: {
      state,
      ...(during ? { error: { code: "failed", message: "stopped", during, resumable: true } } : {}),
    },
  })
}

test("only the move and what its screens need get through on a machine with v1 data", () => {
  expect(MigrationGate.allowed("POST", "/api/rpc/kilocode.migration/status")).toBe(true)
  expect(MigrationGate.allowed("POST", "/api/rpc/kilocode.migration/start")).toBe(true)
  expect(MigrationGate.allowed("GET", "/api/info")).toBe(true)
  expect(MigrationGate.allowed("GET", "/api/event")).toBe(true)
  expect(MigrationGate.allowed("GET", "/api/plugin")).toBe(true)
  expect(MigrationGate.allowed("GET", "/api/experimental/migration/v1")).toBe(true)
  expect(MigrationGate.allowed("GET", "/api/rpc/kilocode.migration/status")).toBe(false)
  expect(MigrationGate.allowed("POST", "/api/rpc/kilocode.remote/enable")).toBe(false)
  expect(MigrationGate.allowed("POST", "/api/rpc/kilocode.migrationx/status")).toBe(false)
  expect(MigrationGate.allowed("GET", "/api/session")).toBe(false)
  expect(MigrationGate.allowed("POST", "/api/info")).toBe(false)
  expect(MigrationGate.allowed("GET", "/remote/status")).toBe(false)
})

test("refuses every other call with its own error until the move is done, never as a missing session", async () => {
  const box = await machine()
  await v1Store(box.store)
  closeAll()
  const gate = { data: box.paths.data, store: box.store }
  const refused = await send(gate, "GET", "/api/session/ses_recent")
  expect(refused.status).toBe(503)
  const body = JSON.parse(refused.text)
  expect(body).toMatchObject({ _tag: "KiloMigrationRequired", code: "migration_required", state: "pending" })
  expect(body._tag).not.toBe("SessionNotFoundError")
  expect(body.message).toContain("kilo migrate")
  expect(body.message).toContain("VS Code")
  expect(await send(gate, "POST", "/api/rpc/kilocode.migration/status")).toEqual({ status: 200, text: "served" })
  expect(await send(gate, "GET", "/api/event")).toEqual({ status: 200, text: "served" })
  // An unauthorized call reaches the server, which refuses it as it refuses any other: the gate tells it nothing.
  expect(await send(gate, "GET", "/api/session", {})).toEqual({ status: 200, text: "served" })
})

test("follows the state of the move: closed until it is done", async () => {
  const states = KiloMigrationRpc.State.literals
  for (const state of states) {
    const box = await machine()
    await v1Store(box.store)
    closeAll()
    await record(box.paths.data, state)
    const response = await send({ data: box.paths.data, store: box.store }, "GET", "/api/session")
    const open = state === "done" || state === "no_v1_data"
    expect({ state, status: response.status }).toEqual({ state, status: open ? 200 : 503 })
  }
  const failed = await machine()
  await record(failed.paths.data, "failed", "converting")
  expect((await send({ data: failed.paths.data, store: failed.store }, "GET", "/api/session")).status).toBe(503)
})

test("keeps the gate closed while the record of the move can't be read", async () => {
  const box = await machine()
  await writeFile(path.join(box.paths.data, KiloMigrationRpc.InstallFile), "{")
  const response = await send({ data: box.paths.data, store: box.store }, "GET", "/api/session")
  expect(response.status).toBe(503)
  expect(JSON.parse(response.text)).toMatchObject({ _tag: "KiloMigrationRequired", state: "unreadable" })
})

test("held channel stays gated before watcher startup despite a no_v1_data record", async () => {
  const box = await machine()
  const data = box.paths.data
  const env = { OPENCODE_DB: "./kilo-local.db" }
  const store = path.join(data, "kilo-local.db")
  await v1Store(store)
  closeAll()
  await record(data, "no_v1_data")
  expect(await KiloDatabase.select(env, { data, channel: "local" })).toBe(":memory:")
  expect(await Migration.make(box.paths, env).status()).toMatchObject({ state: "restarting", elsewhere: { store: box.store } })
  expect((await send({ data, store }, "GET", "/api/session", { authorization }, env)).status).toBe(503)
  expect(await KiloDatabase.opens(data, store)).toBe(false)
})

test("a machine without v1 data starts and serves normally", async () => {
  const box = await machine()
  // Without a store, and with a v2 store, every call goes through.
  expect(await send({ data: box.paths.data, store: box.store }, "GET", "/api/session")).toEqual({
    status: 200,
    text: "served",
  })
  await using server = await serveStdio(box)
  const work = encodeURIComponent(box.root)
  const sessions = await server.request("GET", `/api/session?location[directory]=${work}`)
  expect(sessions.status).toBe(200)
  const v2 = await machine()
  const db = new SQLite(v2.store)
  db.run("CREATE TABLE session_v2 (id TEXT PRIMARY KEY)")
  db.close()
  expect(await send({ data: v2.paths.data, store: v2.store }, "GET", "/api/session")).toEqual({
    status: 200,
    text: "served",
  })
}, 120_000)

test("a server on a machine with v1 data serves only the move, and leaves v1's files as they are", async () => {
  const box = await machine()
  await v1Store(box.store)
  await closeWithWal(box.store)
  const sha = async (file: string) =>
    createHash("sha256")
      .update(await readFile(file))
      .digest("hex")
  const before = await Promise.all([box.store, `${box.store}-wal`].map(sha))
  {
    await using server = await serveStdio(box)
    const work = encodeURIComponent(box.root)
    const sessions = await server.request("GET", `/api/session/ses_recent?location[directory]=${work}`)
    expect(sessions.status).toBe(503)
    expect(await sessions.json()).toMatchObject({ _tag: "KiloMigrationRequired", state: "pending" })
    const info = await server.request("GET", "/api/info")
    expect(info.status).toBe(200)
    const unauthorized = await server.request("GET", `/api/session?location[directory]=${work}`, undefined, false)
    expect(unauthorized.status).toBe(401)
    // The plugin loads asynchronously, so the call is retried while the RPC is not registered yet.
    const deadline = Date.now() + 60_000
    const status = await (async function poll(): Promise<Response> {
      const response = await server.request("POST", `/api/rpc/kilocode.migration/status?location[directory]=${work}`, {
        input: {},
      })
      if (response.status === 200 || Date.now() > deadline) return response
      await Bun.sleep(250)
      return poll()
    })()
    expect(status.status).toBe(200)
    expect((await status.json()).output).toEqual({ state: "pending" })
  }
  expect(await Promise.all([box.store, `${box.store}-wal`].map(sha))).toEqual(before)
}, 120_000)
