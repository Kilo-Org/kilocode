import { expect, test } from "bun:test"
import type { StandardSchemaV1 } from "@standard-schema/spec"
import { Schema } from "effect"
import { KiloMigrationRpc } from "../../src/kilocode/migration.js"

const validate = async (schema: unknown, value: unknown) => {
  const result = await (schema as StandardSchemaV1)["~standard"].validate(value)
  return result.issues === undefined
}

const build = { version: "2.3.0", channel: "latest" }

const record = {
  format: 1,
  installedAt: "2026-12-10T01:30:00.000Z",
  updatedAt: "2026-12-10T01:42:10Z",
  installedBy: build,
  updatedBy: build,
  platform: { os: "darwin", arch: "arm64" },
  migration: {
    state: "converting",
    confirmedAt: "2026-12-10T01:30:00.000Z",
    client: "cli",
    choices: { sessions: { kind: "since", since: "2026-09-01T00:00:00.000Z" }, backup: true },
    found: { sessions: 1200, selected: 300 },
    backup: { path: "/home/user/kilo-v1-backup-2026-12-10", state: "passed", files: 64721, bytes: 1_000_000 },
    progress: { unit: "sessions", done: 120, total: 300 },
  },
}

test("names the RPC and its calls and events", () => {
  expect(KiloMigrationRpc.Definition.id).toBe("kilocode.migration")
  expect(Object.keys(KiloMigrationRpc.Definition.methods).toSorted()).toEqual([
    "inspect",
    "report",
    "resume",
    "start",
    "status",
  ])
  expect(Object.keys(KiloMigrationRpc.Definition.events).toSorted()).toEqual(["sessions", "status"])
  expect(KiloMigrationRpc.InstallFile).toBe("v2-install.json")
})

test("accepts only UTC ISO timestamps", () => {
  const decode = Schema.decodeUnknownSync(KiloMigrationRpc.Time)
  expect(decode("2026-12-10T01:30:00Z")).toBe("2026-12-10T01:30:00Z")
  expect(decode("2026-12-10T01:30:00.123Z")).toBe("2026-12-10T01:30:00.123Z")
  expect(() => decode("2026-12-10")).toThrow()
  expect(() => decode("2026-12-10T01:30:00+01:00")).toThrow()
  expect(() => decode(1765330200000)).toThrow()
})

test("session choices are all, a window since a date, or none", () => {
  const decode = Schema.decodeUnknownSync(KiloMigrationRpc.SessionChoice)
  expect(decode({ kind: "all" })).toEqual({ kind: "all" })
  expect(decode({ kind: "none" })).toEqual({ kind: "none" })
  expect(decode({ kind: "since", since: "2026-09-01T00:00:00Z" })).toEqual({
    kind: "since",
    since: "2026-09-01T00:00:00Z",
  })
  expect(() => decode({ kind: "since" })).toThrow()
  expect(() => decode({ kind: "recent" })).toThrow()
})

test("items form an open list of stable ids", () => {
  const decode = Schema.decodeUnknownSync(KiloMigrationRpc.Item)
  const item = { id: "agent-manager", handling: "convert", count: 3, optional: false } as const
  expect(decode(item)).toEqual(item)
  expect(decode({ id: "a-future.item_2", handling: "drop", optional: true })).toEqual({
    id: "a-future.item_2",
    handling: "drop",
    optional: true,
  })
  expect(() => decode({ ...item, id: "Agent Manager" })).toThrow()
  expect(() => decode({ ...item, id: "" })).toThrow()
  expect(() => decode({ ...item, handling: "move" })).toThrow()
  expect(() => decode({ ...item, count: -1 })).toThrow()
})

test("the install record decodes, ignores fields it does not know, and rejects another format", () => {
  const decode = Schema.decodeUnknownSync(KiloMigrationRpc.InstallRecord)
  expect(decode(record)).toEqual(record as KiloMigrationRpc.InstallRecord)
  expect(decode({ ...record, later: { field: true } })).toEqual(record as KiloMigrationRpc.InstallRecord)
  expect(() => decode({ ...record, format: 2 })).toThrow()
  expect(() => decode({ ...record, migration: { ...record.migration, state: "moving" } })).toThrow()

  const fresh = { ...record, migration: { state: "not_needed" } }
  expect(decode(fresh)).toEqual(fresh as KiloMigrationRpc.InstallRecord)
  expect(Schema.encodeSync(KiloMigrationRpc.InstallRecord)(decode(record))).toEqual(record as never)
})

test("status carries progress and a failure that says whether it can resume", () => {
  const decode = Schema.decodeUnknownSync(KiloMigrationRpc.Status)
  const status = {
    state: "failed",
    skipped: 2,
    error: { code: "disk_full", message: "No space left", during: "backing_up", resumable: true },
  } as const
  expect(decode(status)).toEqual(status)
  expect(decode({ state: "pending" })).toEqual({ state: "pending" })
  expect(() => decode({ state: "converting", progress: { unit: "rows", done: 1, total: 2 } })).toThrow()
})

test("the report lists moved, left and skipped sessions and each item's outcome", () => {
  const decode = Schema.decodeUnknownSync(KiloMigrationRpc.Report)
  const report = {
    state: "done",
    completedAt: "2026-12-10T02:00:00Z",
    sessions: { moved: 298, left: 900, skipped: [{ sessionID: "ses_1", reason: "invalid message data" }] },
    items: [
      { id: "sessions", handling: "convert", result: "converted", count: 298 },
      { id: "kilo-board", handling: "drop", result: "dropped", count: 4 },
    ],
    removed: ["/home/user/.local/share/kilo/mcp-auth.json"],
  } as const
  expect(decode(report)).toEqual(report)
})

test("the portable method schemas validate client input", async () => {
  const methods = KiloMigrationRpc.Definition.methods
  expect(await validate(methods.start.input, { choices: { sessions: { kind: "all" }, backup: true } })).toBeTrue()
  expect(
    await validate(methods.start.input, {
      choices: { sessions: { kind: "none" }, backup: false, exclude: ["agent-manager"] },
      client: "vscode",
    }),
  ).toBeTrue()
  expect(await validate(methods.start.input, { choices: { sessions: { kind: "all" } } })).toBeFalse()
  expect(await validate(methods.inspect.input, {})).toBeTrue()
  expect(await validate(methods.inspect.input, { since: "yesterday" })).toBeFalse()
  expect(await validate(KiloMigrationRpc.Definition.events.sessions.schema, { sessionIDs: ["ses_1"] })).toBeTrue()
})
