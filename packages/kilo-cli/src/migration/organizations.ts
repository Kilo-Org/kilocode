// Each moved session's organization data, copied losslessly into a Kilo-owned record at the end of the conversion (host
// composition, rung 2; Plan step 21, Decisions of 2026-12-15). No v2 code reads Kilo v1's three sources yet; the v2
// features that will (per-session cost visibility, billing pin enforcement, the cloud sync owner) read this record:
// - `storage/session-visibility/<sha256 of session id>.json`: `{ organization }`, an organization id, `null` for
//   personal, or no value when unknown;
// - the session's row of the `kilo_session_billing` table: `source` (the root session), `history` and `pin`;
// - `storage/session-ingest-owner/<sha256 of session id>.json`: the account hash that owns a personal session's sync.
//
// The record is one row of v2's `kv` table in the plugin-storage namespace of `kilocode.session-organization`, keyed by
// the plain session id, so a Kilo plugin with that id reads it with `ctx.storage.get(sessionID)`. Each value stays the
// text v1 stored (a column as text or `null`); a missing source is a missing key, and a session with none of the three
// gets no record. The originals stay where they are; sessions that weren't moved keep theirs only in the backup.
// A record already there with the same content is this copy's own from an earlier run, so running it again changes
// nothing; a different one is kept.
// Design: migration-tracking/technical-notes/v1-to-v2-migration.md, "Each session's organization record (step 21)".
export * as MigrationOrganizations from "./organizations"

import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { KV } from "@opencode/core/kv"
import { storage } from "@opencode/core/plugin/host"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Global } from "@opencode/util/global"
import { sql } from "drizzle-orm"
import { Effect, Layer, References } from "effect"
import { createHash } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"
import { MigrationConvert } from "./convert"
import type { MigrationExtras } from "./extras"

/** The plugin id whose storage namespace holds the records. */
export const pluginID = "kilocode.session-organization"

/** One moved session's organization data, each value as Kilo v1 stored it. */
export type SessionRecord = {
  readonly format: 1
  readonly sessionID: string
  /** The text of `storage/session-visibility/<sha256 of session id>.json`. */
  readonly visibility?: string
  /** The session's `kilo_session_billing` row, each column as text or `null`. */
  readonly billing?: { readonly source: string | null; readonly history: string | null; readonly pin: string | null }
  /** The text of `storage/session-ingest-owner/<sha256 of session id>.json`. */
  readonly ingestOwner?: string
}

type BillingRow = { id: unknown; source: unknown; history: unknown; pin: unknown }

/** v1's per-session storage folders under the data folder. */
const folders = { visibility: "session-visibility", ingestOwner: "session-ingest-owner" } as const

export type Input = {
  /** The Kilo data folder: `storage/` and `v2-install.json`. */
  readonly data: string
  /** The session store, which holds `kilo_session_billing` and v2's `kv` table. */
  readonly store: string
  /** The ids of the moved sessions. */
  readonly sessions: readonly string[]
}

/** Copies the organization data of each moved session into its record. */
export async function copy(input: Input): Promise<MigrationExtras.Result | undefined> {
  MigrationConvert.requireConverting(input.data)
  const files = await Promise.all(
    Object.values(folders).map((folder) => readdir(path.join(input.data, "storage", folder)).catch(() => [])),
  )
  const moved = new Map(input.sessions.map((id) => [sha256(id), id]))
  const texts = await Promise.all(
    input.sessions.map(async (id) => ({
      id,
      visibility: await read(input.data, folders.visibility, id),
      ingestOwner: await read(input.data, folders.ingestOwner, id),
    })),
  )
  return withStore(input, write(texts, files.flat(), moved))
}

/** The records of `sessions` that v2's store holds, by session id. */
export async function records(input: Input): Promise<Map<string, SessionRecord>> {
  return withStore(
    input,
    Effect.gen(function* () {
      const store = storage(yield* KV.Service, pluginID)
      const found = new Map<string, SessionRecord>()
      for (const id of input.sessions) {
        const record = yield* store.get(id)
        if (record !== undefined) found.set(id, record as SessionRecord)
      }
      return found
    }),
  )
}

/** Runs `effect` on its own connection to the store. */
function withStore<A>(input: Input, effect: Effect.Effect<A, unknown, Database.Service | KV.Service>) {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(
          AppNodeBuilder.build(LayerNode.group([Database.node, KV.node, Global.node]), [
            Database.node.replace(Database.configured({ path: input.store })),
            Global.node.replace(Global.layerWith({ data: input.data })),
          ]),
        )
        return yield* effect.pipe(Effect.provide(context))
      }),
    ).pipe(Effect.provideService(References.MinimumLogLevel, "Warn")),
  )
}

/** The folder of Kilo v1's per-session storage files of one kind. */
export function folder(data: string, kind: keyof typeof folders) {
  return path.join(data, "storage", folders[kind])
}

/** v1's per-session storage folders under the data folder. */
export function storageFolders(data: string) {
  return Object.values(folders).map((folder) => path.join(data, "storage", folder))
}

function write(
  texts: readonly { id: string; visibility?: string; ingestOwner?: string }[],
  files: readonly string[],
  moved: ReadonlyMap<string, string>,
) {
  return Effect.gen(function* () {
    const db = (yield* Database.Service).db
    const records = storage(yield* KV.Service, pluginID)
    const rows = yield* billingRows(db)
    const billing = new Map(rows.map((row) => [text(row.id) ?? "", row]))
    const tally = { copied: 0, kept: 0 }
    for (const entry of texts) {
      const row = billing.get(entry.id)
      const record: SessionRecord = {
        format: 1,
        sessionID: entry.id,
        ...(entry.visibility === undefined ? {} : { visibility: entry.visibility }),
        ...(row ? { billing: { source: text(row.source), history: text(row.history), pin: text(row.pin) } } : {}),
        ...(entry.ingestOwner === undefined ? {} : { ingestOwner: entry.ingestOwner }),
      }
      if (record.visibility === undefined && record.billing === undefined && record.ingestOwner === undefined) continue
      const existing = yield* records.get(entry.id)
      if (existing === undefined) yield* records.set(entry.id, record)
      if (existing === undefined || JSON.stringify(existing) === JSON.stringify(record)) tally.copied++
      else tally.kept++
    }
    // The sessions with organization data that weren't moved, by the hash v1 names their files with.
    const left = new Set(
      [
        ...files.filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -".json".length)),
        ...rows.map((row) => sha256(text(row.id) ?? "")),
      ].filter((hash) => !moved.has(hash)),
    )
    const notes = [
      `copied for ${tally.copied} moved sessions`,
      tally.kept ? `${tally.kept} records Kilo v2 already had were kept` : undefined,
      left.size ? `the data of ${left.size} sessions that weren't moved stays only in the backup` : undefined,
    ].filter((note) => note !== undefined)
    return { count: tally.copied, detail: capitalize(notes.join("; ")) + "." }
  })
}

/** Every row of v1's `kilo_session_billing`, which v1 creates at first use; none when the table doesn't exist. */
function billingRows(db: Database.Interface["db"]) {
  return Effect.gen(function* () {
    const table = yield* db.get(sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'kilo_session_billing'`)
    if (!table) return []
    return yield* db.all<BillingRow>(sql`SELECT id, source, history, pin FROM kilo_session_billing`)
  }).pipe(Effect.orDie)
}

/** The text of a v1 storage file of `sessionID`, or undefined when it doesn't exist. */
async function read(data: string, folder: string, sessionID: string) {
  return readFile(path.join(data, "storage", folder, `${sha256(sessionID)}.json`), "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined
      throw error
    },
  )
}

/** A column value as text: v1 writes these columns as text, so anything else is kept as its text form. */
function text(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === "string") return value
  if (value instanceof Uint8Array) return Buffer.from(value).toString("utf8")
  return String(value)
}

function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex")
}

function capitalize(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1)
}
