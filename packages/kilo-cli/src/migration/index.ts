// The migration service behind `kilocode.migration` (host composition, rung 2): one per server process, given to the
// Kilo migration plugin through the host (./host.ts). It answers for the whole machine, whatever Location calls it.
//
// Where the machine stands is not kept in memory: before the user confirms the move it is derived from the files (v1
// data in the session store and no `v2-install.json` means `pending`), afterwards `v2-install.json` records it. Every
// call reads them again, so all server processes on the machine agree. Nothing here writes a file.
// Design: migration-tracking/technical-notes/v1-to-v2-migration.md.
export * as Migration from "./index"

import { KiloMigration } from "@kilocode/kilo-plugin"
import type { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { Global } from "@opencode/util/global"
import { KiloConfigFiles } from "@opencode/util/kilocode/config/files"
import { Effect, Layer } from "effect"
import { existsSync, statSync } from "node:fs"
import path from "node:path"
import { KiloDatabase } from "../database"
import type { MigrationInventory } from "./inventory"

export type Paths = {
  /** The Kilo data folder, `~/.local/share/kilo`: the session store, `v2-install.json` and v1's data files. */
  readonly data: string
  /** The global Kilo config folder, `~/.config/kilo`. */
  readonly config: string
  /** The Kilo state folder, `~/.local/state/kilo`: the TUI prompt history and stash. */
  readonly state: string
}

/** The default backup folder, `<XDG data home>/kilo-legacy-v1`, beside the Kilo data folder. */
export function backupFolder(data: string) {
  return path.join(path.dirname(data), "kilo-legacy-v1")
}

/**
 * What the backup copies (Decisions, 2026-12-11): the session store with its WAL, v1's credentials, memory, plans and
 * storage, the TUI prompt history and stash, and the whole global config folder.
 */
function backupSources(paths: Paths, store: string) {
  return [
    store,
    `${store}-wal`,
    ...["auth.json", "mcp-auth.json", "memory", "plans", "storage"].map((name) => path.join(paths.data, name)),
    ...["prompt-history.jsonl", "prompt-stash.jsonl"].map((name) => path.join(paths.state, name)),
    paths.config,
  ]
}

/** A failure the RPC reports as `failed`, with a stable code clients can label. */
class Failure extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

type Machine =
  | { readonly state: "not_needed" | "pending"; readonly store: string }
  | { readonly state: KiloMigrationRpc.State; readonly store: string; readonly record: KiloMigrationRpc.InstallRecord }

/**
 * The service for one set of folders. `env` picks the session store the way the host does (`KILO_DISABLE_CHANNEL_DB`),
 * so the service looks at the store this server would open.
 */
export function make(paths: Paths, env: Record<string, string | undefined> = process.env) {
  const store = KiloDatabase.storeFile(env, { data: paths.data, channel: KiloDatabase.channel })
  const scans = { key: "", sessions: Promise.resolve<MigrationInventory.Session[]>([]) }

  /** Where the machine stands. A `v2-install.json` that cannot be read fails, as the store gate keeps the store closed. */
  async function machine(): Promise<Machine> {
    const install = KiloDatabase.readInstall(paths.data)
    if (install.kind === "unreadable")
      throw new Failure(
        "install_record_unreadable",
        `${install.file} is not a valid Kilo v2 install record, so the state of the move is unknown.`,
      )
    if (install.kind === "found") return { state: install.record.migration.state, store, record: install.record }
    if (!existsSync(store)) return { state: "not_needed", store }
    const { KiloV1Store } = await import("../v1-store")
    // Fails closed, as the store gate does: a store that cannot be read or is locked counts as v1 data.
    return { state: KiloV1Store.holdsV2Store(store) ? "not_needed" : "pending", store }
  }

  /**
   * The sessions of the store, read once per version of it: the welcome screens ask again for each window the user
   * tries, and a large store takes seconds to read. A store with a WAL changes whenever a v1 app writes, which starts
   * a new read.
   */
  function sessions() {
    const key = fingerprint(store)
    if (key !== scans.key) {
      scans.key = key
      scans.sessions = import("./inventory").then((inventory) => inventory.MigrationInventory.scan(store))
      // A failed read is not kept, so the next call reads again.
      scans.sessions.catch(() => {
        if (scans.key === key) scans.key = ""
      })
    }
    return scans.sessions
  }

  async function status(): Promise<KiloMigrationRpc.Status> {
    const current = await machine()
    if (!("record" in current)) return { state: current.state }
    const migration = current.record.migration
    return {
      state: migration.state,
      progress: migration.progress,
      skipped: migration.report?.sessions.skipped.length,
      confirmedAt: migration.confirmedAt,
      backup: migration.backup,
      error: migration.error,
    }
  }

  async function inspect(input: { readonly since?: string }): Promise<KiloMigrationRpc.Inventory> {
    const since = input.since === undefined ? undefined : Date.parse(input.since)
    if (since !== undefined && Number.isNaN(since)) throw new Failure("invalid_since", `${input.since} is not a date.`)
    const { MigrationInventory } = await import("./inventory")
    const current = await machine()
    const freeBytes = await MigrationInventory.free(paths.data)
    const backup = "record" in current ? current.record.migration.backup?.path : undefined
    // Only a machine that has not confirmed the move has an inventory to show; afterwards the move works from the
    // choices in `v2-install.json`, and the store is being converted.
    if (current.state !== "pending")
      return {
        state: current.state,
        sessions: { count: 0, bytes: 0 },
        items: [],
        backup: { path: backup ?? backupFolder(paths.data), bytes: 0 },
        freeBytes,
      }
    const all = await sessions()
    const summary = MigrationInventory.summarize(all)
    const [settings, skills, copied] = await Promise.all([
      Promise.all(KiloConfigFiles.names.map((name) => MigrationInventory.size(path.join(paths.config, name)))),
      MigrationInventory.skills(paths.config),
      Promise.all(backupSources(paths, store).map(MigrationInventory.size)),
    ])
    const settingsSize = total(settings)
    const items: KiloMigrationRpc.Item[] = [
      ...(summary.count > 0
        ? [{ id: "sessions", handling: "convert" as const, count: summary.count, bytes: summary.bytes, optional: false }]
        : []),
      ...(settingsSize.files > 0
        ? [{ id: "settings", handling: "carry" as const, count: settingsSize.files, bytes: settingsSize.bytes, optional: false }]
        : []),
      ...(skills.files > 0
        ? [{ id: "skills", handling: "carry" as const, count: skills.files, bytes: skills.bytes, optional: false }]
        : []),
    ]
    return {
      state: "pending",
      sessions: summary,
      selected: since === undefined ? undefined : MigrationInventory.summarize(MigrationInventory.window(all, since)),
      items,
      backup: { path: backupFolder(paths.data), bytes: total(copied).bytes },
      freeBytes,
    }
  }

  return { store, status, inspect }
}

function total(sizes: readonly MigrationInventory.Size[]) {
  return sizes.reduce((sum, size) => ({ files: sum.files + size.files, bytes: sum.bytes + size.bytes }), {
    files: 0,
    bytes: 0,
  })
}

/** Changes whenever the store or its WAL does. */
function fingerprint(store: string) {
  const stat = (file: string) => {
    try {
      const value = statSync(file)
      return `${value.size}:${value.mtimeMs}`
    } catch {
      return "-"
    }
  }
  return `${stat(store)}|${stat(`${store}-wal`)}`
}

function failure(error: unknown): KiloMigration.Failure {
  if (error instanceof Failure) return { code: error.code, message: error.message }
  return { code: "failed", message: error instanceof Error ? error.message : String(error) }
}

export const layer = Layer.effect(
  KiloMigration.Service,
  Effect.gen(function* () {
    const global = yield* Global.Service
    const service = make({ data: global.data, config: global.config, state: global.state })
    return KiloMigration.Service.of({
      inspect: (input) => Effect.tryPromise({ try: () => service.inspect(input), catch: failure }),
      status: () => Effect.tryPromise({ try: () => service.status(), catch: failure }),
    })
  }),
)

export const node = makeGlobalNode({ service: KiloMigration.Service, layer, deps: [Global.node] })
