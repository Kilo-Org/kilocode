// Kilo's session database file (host composition, rung 2). The host chooses the store before a server starts and gives
// it to the server as OPENCODE_DB, so the file name depends only on the Kilo build channel. A git branch or an upstream
// file name never selects it, and a rebuild from another branch opens the same sessions.
//
// The store is `kilo.db` in the `kilo` data directory, the file Kilo v1 uses. Opening a store runs the v2 schema
// migrations, the import of `auth.json` and upstream's startup conversion, which rewrite a v1 store in place, so the host
// gives the server an in-memory store until `v2-install.json` says the user confirmed the move and any backup passed
// (design: migration-tracking/technical-notes/v1-to-v2-migration.md, "Which store the server uses"). The guard fails
// closed: a store it cannot read, or one that is locked, counts as unconverted v1 data.
export * as KiloDatabase from "./database"

import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { Global } from "@opencode/util/global"
import { Option, Schema } from "effect"

declare const KILO_BUILD_CHANNEL: string | undefined

/** The build channel (`KILO_CHANNEL` when `script/build.ts` ran). A run from source is `local`. */
export const channel = typeof KILO_BUILD_CHANNEL === "string" ? KILO_BUILD_CHANNEL : "local"

/** The release channels share `kilo.db`. Each other channel has its own file, so a preview never migrates it. */
const release = ["latest", "beta", "prod"]

/** The store a server gets while the session store may hold Kilo v1 data the user has not moved. */
export const memory = ":memory:"

/**
 * Sets OPENCODE_DB to the store the server opens and returns it: the Kilo database file, or `:memory:` while that file
 * may hold Kilo v1 data the user has not moved to v2 (see the file comment). `KILO_DB` (copied to OPENCODE_DB by ./env)
 * wins, and a child process keeps another store its parent named. An inherited default store, or an in-memory store the
 * gate gave the parent, goes through the gate again. `KILO_DISABLE_CHANNEL_DB` puts every channel in `kilo.db`.
 */
export async function select(
  env: Record<string, string | undefined>,
  input = { data: Global.Path.data, channel },
): Promise<string> {
  if (env.OPENCODE_DB === memory && env[HELD] !== "1") return memory
  const file = channelFile(env, input)
  const selected = storeFile(env, input)
  // A store named by `KILO_DB` is refused when it is a Kilo v1 store: the server would migrate it in place, and only
  // the move to v2 converts the v1 store. The default store, which a child inherits from the process that selected it
  // (a service started by the CLI), goes through the store gate again instead: the move may have opened it since.
  if (selected !== file) {
    await refuseV1Store(selected)
    env.OPENCODE_DB = selected
    return selected
  }
  const held = await hold(file, input.data)
  if (held) console.error(`kilo: ${held} This run keeps its sessions in memory, so they are gone when it stops.`)
  env.OPENCODE_DB = held ? memory : file
  if (held) env[HELD] = "1"
  else delete env[HELD]
  return env.OPENCODE_DB
}

/**
 * Set beside OPENCODE_DB when the store gate gave the in-memory store, so a child that inherits it applies the gate
 * again, and a server knows it must start again on the store once the move opens it (./migration/restart).
 */
const HELD = "KILO_STORE_HELD"

/** Whether the store gate keeps this process in memory because the session store is not open to it yet. */
export function held(env: Record<string, string | undefined>) {
  return env.OPENCODE_DB === memory && env[HELD] === "1"
}

/**
 * Whether `v2-install.json` in `data` opens `file` to this server: the user confirmed the move, any backup passed, and
 * `file` is the store the move is bound to or holds no Kilo v1 data. The store gate applies the same rule.
 */
export async function opens(data: string, file: string) {
  const install = readInstall(data)
  return install.kind !== "missing" && (await hold(file, data)) === undefined
}

/** Match databasePath in the server, retaining the intended channel store during a hold. */
export function storeFile(env: Record<string, string | undefined>, input = { data: Global.Path.data, channel }) {
  if (!env.OPENCODE_DB || held(env)) return channelFile(env, input)
  return env.OPENCODE_DB === memory ? memory : path.resolve(input.data, env.OPENCODE_DB)
}

/**
 * The session store file of this build when `KILO_DB` names none: `kilo.db` for the release channels and with
 * `KILO_DISABLE_CHANNEL_DB`, `kilo-<channel>.db` otherwise. The move to v2 converts this file.
 */
function channelFile(env: Record<string, string | undefined>, input: { data: string; channel: string }) {
  const shared = env.KILO_DISABLE_CHANNEL_DB === "1" || env.KILO_DISABLE_CHANNEL_DB === "true"
  // kilo_port(unattributed:core/database:a155cf41e765)
  return shared || release.includes(input.channel)
    ? path.join(input.data, "kilo.db")
    : path.join(input.data, `kilo-${safe(input.channel)}.db`)
}

function safe(value: string) {
  return value.replace(/[^a-zA-Z0-9._-]/g, "-")
}

/** Why the server must keep off `file`, or undefined when it may open it. */
async function hold(file: string, data: string) {
  const install = readInstall(data)
  if (install.kind !== "missing") {
    const state = confirmed(install)
    if (state === "open" && install.kind === "found") return elsewhere(file, install, data)
    if (state === "unreadable")
      return `${install.file} could not be read, so ${file} stays closed until the file is valid again.`
    return `The move to Kilo v2 has not passed its backup yet, so ${file} stays as it is.`
  }
  if (!existsSync(file)) return undefined
  const { KiloV1Store } = await import("./v1-store")
  if (KiloV1Store.holdsV2Store(file)) return undefined
  return `${file} holds Kilo v1 data that has not moved to Kilo v2, or could not be read, so it stays as it is.`
}

/**
 * Why a server must keep off `file` although the record opens the store, or undefined when it may open it: the move is
 * bound to another store (a record from before the binding is bound to `kilo.db`, as ./migration/bind says), and
 * `file` may hold Kilo v1 data. Opening it would run v2's schema upgrade on it with no backup, and from then on it would
 * count as a v2 store, so its v1 sessions could never move (Plan step 25 (c)).
 */
async function elsewhere(file: string, install: Extract<Install, { kind: "found" }>, data: string) {
  const bound = install.record.migration.bound?.store ?? v1Store(data)
  if (path.resolve(bound) === path.resolve(file)) return undefined
  if (!existsSync(file)) return undefined
  const { KiloV1Store } = await import("./v1-store")
  if (KiloV1Store.holdsV2Store(file)) return undefined
  return `The move to Kilo v2 is bound to another store (${bound}), so ${file}, which may hold Kilo v1 data, stays as it is.`
}

const decodeInstall = Schema.decodeUnknownOption(Schema.fromJsonString(KiloMigrationRpc.InstallRecord))

/** `v2-install.json` in the data directory: missing, present but not a valid record, or the record. */
export type Install =
  | { readonly kind: "missing"; readonly file: string }
  | { readonly kind: "unreadable"; readonly file: string }
  | { readonly kind: "found"; readonly file: string; readonly record: KiloMigrationRpc.InstallRecord }

/** Reads `v2-install.json` from `data`. It only reads: the store gate and the migration service share it. */
export function readInstall(data = Global.Path.data): Install {
  const file = path.join(data, KiloMigrationRpc.InstallFile)
  if (!existsSync(file)) return { kind: "missing", file }
  const text = (() => {
    try {
      return readFileSync(file, "utf8")
    } catch {
      return undefined
    }
  })()
  const decoded = text === undefined ? Option.none() : decodeInstall(text)
  if (Option.isNone(decoded)) return { kind: "unreadable", file }
  return { kind: "found", file, record: decoded.value }
}

/** States after which the backup passed (or was not asked for) and the server may open `kilo.db`. */
const opened = new Set<KiloMigrationRpc.State>(["no_v1_data", "restarting", "converting", "cleaning", "done"])

/**
 * Whether `v2-install.json` opens the store: the user confirmed the move and any backup passed. A move that failed
 * during the backup left the store as it was, so it stays closed; a record that cannot be read keeps it closed too.
 */
function confirmed(install: Exclude<Install, { kind: "missing" }>): "open" | "closed" | "unreadable" {
  if (install.kind === "unreadable") return "unreadable"
  const migration = install.record.migration
  if (opened.has(migration.state)) return "open"
  if (migration.state === "failed" && migration.error && opened.has(migration.error.during)) return "open"
  return "closed"
}

/**
 * The release session store of Kilo v1: `kilo.db` in the data directory. Kilo v2 shares the directory and the file, and
 * converts the v1 data in it in place once the user confirms the move.
 */
export function v1Store(data = Global.Path.data) {
  return path.join(data, "kilo.db")
}

/**
 * Refuses to open a Kilo v1 store named by `KILO_DB` (or inherited as OPENCODE_DB). The server would migrate that file
 * in place, which rewrites the user's only copy, and v1 could no longer read it; only the move to v2 converts the v1
 * store, after the user confirmed it.
 */
export async function refuseV1Store(file: string) {
  if (!existsSync(file)) return
  const { KiloV1Store } = await import("./v1-store")
  const verdict = KiloV1Store.inspect(file)
  // Silence is only safe when the file is known not to be a v1 store, so an unreadable file stops the start instead.
  if (verdict === "unreadable")
    throw new Error(
      `${file} could not be read, so Kilo cannot check that it is not a Kilo v1 session store. Fix its permissions or move it away, then start Kilo again.`,
    )
  if (verdict !== "v1") return
  throw new Error(
    `${file} is a Kilo v1 session store, and Kilo never opens it as KILO_DB: the server would migrate it in place and v1 could no longer read it. Point KILO_DB at another file, or unset it to use the store the move to Kilo v2 converts.`,
  )
}
