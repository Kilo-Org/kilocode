// The migration service behind `kilocode.migration` (host composition, rung 2): one per server process, given to the
// Kilo migration plugin through the host (./host.ts). It answers for the whole machine, whatever Location calls it.
//
// Where the machine stands is not kept in memory: before the user confirms the move it is derived from the files (v1
// data in the session store and no `v2-install.json` means `pending`), afterwards `v2-install.json` records it. Every
// call reads them again, so all server processes on the machine agree. `inspect` and `status` write nothing; `start`,
// `resume` and the background run are in ./move.
// Design: migration-tracking/technical-notes/v1-to-v2-migration.md.
export * as Migration from "./index"

import { KiloMigration } from "@kilocode/kilo-plugin"
import type { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { Flock } from "@opencode/util/flock"
import { Global } from "@opencode/util/global"
import { KiloConfigFiles } from "@opencode/util/kilocode/config/files"
import { Effect, Layer, PubSub, Stream } from "effect"
import { existsSync, statSync } from "node:fs"
import { readFile, rename, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { KiloDatabase } from "../database"
import type { MigrationAgentManager } from "./agent-manager"
import { MigrationBind } from "./bind"
import { MigrationFailure } from "./failure"
import type { MigrationInventory } from "./inventory"
import { MigrationMove } from "./move"
import { MigrationRecord } from "./record"
import { MigrationRestart } from "./restart"

export type Paths = {
  /** The Kilo data folder, `~/.local/share/kilo`: the session store, `v2-install.json` and v1's data files. */
  readonly data: string
  /** The global Kilo config folder, `~/.config/kilo`. */
  readonly config: string
  /** The Kilo state folder, `~/.local/state/kilo`: the TUI prompt history and stash. */
  readonly state: string
  /** The home folder, where Kilo Desktop keeps its app data; the user's home unless set. */
  readonly home?: string
}

type Machine =
  | { readonly state: "no_v1_data" | "pending"; readonly store: string }
  | { readonly state: KiloMigrationRpc.State; readonly store: string; readonly record: KiloMigrationRpc.InstallRecord }

export type Options = Partial<Pick<MigrationMove.Context, "sessions" | "held" | "restart" | "engine" | "free">>

/**
 * The service for one set of folders. `env` picks the session store the way the host does (`KILO_DISABLE_CHANNEL_DB`),
 * so the service looks at the store this server would open. `publish` gets every status change this service makes or
 * sees; `options` reach the move (./move), with the process's own store gate and restart unless a test sets them.
 */
export function make(
  own: Paths,
  env: Record<string, string | undefined> = process.env,
  publish: (status: KiloMigrationRpc.Status) => void = () => {},
  options: Options = {},
) {
  const store = KiloDatabase.storeFile(env, { data: own.data, channel: KiloDatabase.channel })
  const held = options.held ?? (() => KiloDatabase.held(env))
  const home = own.home ?? os.homedir()

  /**
   * What the move is bound to (./bind) and the folders its steps work on: the record's, a record from before the
   * binding's, or, before the user confirmed, what a move confirmed by this server would be bound to.
   */
  function folders(install = KiloDatabase.readInstall(own.data)) {
    const recorded = install.kind === "found" ? install.record.migration : undefined
    const bound =
      recorded?.bound ??
      (recorded && recorded.state !== "no_v1_data" ? MigrationBind.legacy(own, env, home) : MigrationBind.fresh(own, store, env, home))
    return { bound, paths: MigrationBind.paths(bound, own) }
  }
  const scans = {
    key: "",
    store: Promise.resolve<MigrationInventory.Store>({ sessions: [], tables: {}, projects: [] }),
  }
  // The file lock below tells processes apart; this tells two runs in this process apart.
  const running = { backup: false }

  /** Where the machine stands. A `v2-install.json` that cannot be read fails, as the store gate keeps the store closed. */
  async function machine(): Promise<Machine> {
    const install = KiloDatabase.readInstall(own.data)
    if (install.kind === "unreadable")
      throw new MigrationFailure(
        "install_record_unreadable",
        `${install.file} is not a valid Kilo v2 install record, so the state of the move is unknown.`,
      )
    if (install.kind === "found") return { state: install.record.migration.state, store, record: install.record }
    if (!existsSync(store)) return { state: "no_v1_data", store }
    const { KiloV1Store } = await import("../v1-store")
    // Fails closed, as the store gate does: a store that cannot be read or is locked counts as v1 data.
    return { state: KiloV1Store.holdsV2Store(store) ? "no_v1_data" : "pending", store }
  }

  /**
   * The store's sessions, Kilo-only tables and project folders, read once per version of it: the welcome screens ask
   * again for each window the user tries, and a large store takes seconds to read. A store with a WAL changes whenever
   * a v1 app writes, which starts a new read.
   */
  function scan() {
    const key = fingerprint(store)
    if (key !== scans.key) {
      scans.key = key
      scans.store = import("./inventory").then((inventory) => inventory.MigrationInventory.scan(store))
      // A failed read is not kept, so the next call reads again.
      scans.store.catch(() => {
        if (scans.key === key) scans.key = ""
      })
    }
    return scans.store
  }

  async function status(): Promise<KiloMigrationRpc.Status> {
    const current = await machine()
    const state = MigrationRestart.seen(current.state, held())
    if (!("record" in current)) return { state }
    const migration = current.record.migration
    const owner = migration.bound?.store ?? KiloDatabase.v1Store(own.data)
    return {
      state,
      // A move bound to another store, unfinished or done: this server only shows it, and never presents its own store
      // as moved.
      ...((migration.state !== "no_v1_data" || state === "restarting") && path.resolve(owner) !== path.resolve(store)
        ? { elsewhere: { store: owner } }
        : {}),
      progress: migration.progress,
      skipped: migration.report?.sessions.skipped.length,
      confirmedAt: migration.confirmedAt,
      backup: migration.backup,
      error: migration.error,
    }
  }

  async function inspect(input: { readonly since?: string }): Promise<KiloMigrationRpc.Inventory> {
    const since = input.since === undefined ? undefined : Date.parse(input.since)
    if (since !== undefined && Number.isNaN(since))
      throw new MigrationFailure("invalid_since", `${input.since} is not a date.`)
    const [{ MigrationInventory }, { MigrationBackup }, { MigrationItems }, { MigrationAgentManager }] = await Promise.all([
      import("./inventory"),
      import("./backup"),
      import("./items"),
      import("./agent-manager"),
    ])
    const current = await machine()
    const paths = folders().paths
    const freeBytes = await MigrationInventory.free(paths.data)
    const backup = "record" in current ? current.record.migration.backup?.path : undefined
    // Only a machine that has not confirmed the move has an inventory to show; afterwards the move works from the
    // choices in `v2-install.json`, and the store is being converted.
    if (current.state !== "pending")
      return {
        state: current.state,
        sessions: { count: 0, bytes: 0 },
        items: [],
        backup: { path: backup ?? MigrationBackup.target(paths.data), bytes: 0 },
        freeBytes,
      }
    const scanned = await scan()
    const all = scanned.sessions
    const summary = MigrationInventory.summarize(all)
    const selected = since === undefined ? undefined : MigrationInventory.window(all, since)
    const [settings, skills, copied, found, managed] = await Promise.all([
      Promise.all(KiloConfigFiles.names.map((name) => MigrationInventory.size(path.join(paths.config, name)))),
      MigrationInventory.skills(paths.config),
      Promise.all(
        [
          ...MigrationBackup.storeFiles(store),
          ...MigrationBackup.sources(paths, env, paths.home, scanned.projects).map((source) => source.from),
        ].map(MigrationInventory.size),
      ),
      MigrationItems.detect({ paths, home: paths.home ?? os.homedir(), env, store: scanned }),
      MigrationAgentManager.worktrees(scanned.projects, new Set(all.map((session) => session.id))),
    ])
    const settingsSize = total(settings)
    const items: KiloMigrationRpc.Item[] = [
      ...(summary.count > 0
        ? [
            {
              id: "sessions",
              handling: "convert" as const,
              count: summary.count,
              bytes: summary.bytes,
              optional: false,
            },
          ]
        : []),
      ...(settingsSize.files > 0
        ? [
            {
              id: "settings",
              handling: "carry" as const,
              count: settingsSize.files,
              bytes: settingsSize.bytes,
              optional: false,
            },
          ]
        : []),
      ...(skills.files > 0
        ? [{ id: "skills", handling: "carry" as const, count: skills.files, bytes: skills.bytes, optional: false }]
        : []),
      ...found,
    ]
    return {
      state: "pending",
      sessions: summary,
      selected: selected && MigrationInventory.summarize(selected),
      items,
      backup: { path: MigrationBackup.target(paths.data), bytes: total(copied).bytes },
      freeBytes,
      agentManager: agentManager(managed, selected && new Set(selected.map((session) => session.id))),
    }
  }

  /**
   * Runs the backup of a move the user confirmed with a backup (state `backing_up`), records its folder, progress and
   * result in `v2-install.json`, and publishes each change as a status. A failure leaves the move `failed` during
   * `backing_up`, resumable. The store gate keeps the store closed in both states, so servers stay in memory throughout.
   */
  async function backup(): Promise<KiloMigrationRpc.Backup> {
    const release = await lock(own.data)
    try {
      return await backupLocked()
    } finally {
      await release()
    }
  }

  /** The backup, for a caller that holds the machine-wide lock. */
  async function backupLocked(): Promise<KiloMigrationRpc.Backup> {
    const install = KiloDatabase.readInstall(own.data)
    const paths = folders(install).paths
    if (install.kind !== "found" || install.record.migration.state !== "backing_up")
      throw new MigrationFailure("not_backing_up", "The move to Kilo v2 is not at its backup step.")
    if (running.backup) throw new MigrationFailure("busy", "The backup is already running in this process.")
    const { MigrationBackup } = await import("./backup")
    const folder = install.record.migration.backup?.path ?? MigrationBackup.target(paths.data)
    running.backup = true
    const writes = { chain: Promise.resolve(), last: 0, failure: undefined as unknown }
    // Record writes run one after another, in the order they were asked for.
    const record = (change: Parameters<typeof MigrationRecord.update>[1]) => {
      const write = writes.chain
        .then(() => MigrationRecord.update(paths.data, change))
        .then(async () => publish(await status()))
      writes.chain = write.catch((error) => {
        writes.failure ??= error
      })
      return write
    }
    // Folders the user set aside stay named in the record.
    const aside = install.record.migration.backup?.aside
    const kept = aside ? { aside } : {}
    try {
      await record((migration) => ({ ...migration, backup: { ...kept, path: folder, state: "running" }, error: undefined }))
      const result = await MigrationBackup.run({
        paths,
        store,
        target: folder,
        env,
        home: paths.home,
        projects: (await scan()).projects,
        progress: (done, total) => {
          if (Date.now() - writes.last < PROGRESS_INTERVAL) return
          writes.last = Date.now()
          void record((migration) => ({ ...migration, progress: { unit: "bytes", done, total } }))
        },
      })
      await writes.chain
      if (writes.failure) throw writes.failure
      const passed: KiloMigrationRpc.Backup = {
        ...kept,
        path: result.path,
        state: "passed",
        files: result.files,
        bytes: result.bytes,
        completedAt: new Date().toISOString(),
      }
      await record((migration) => ({ ...migration, backup: passed, progress: undefined }))
      return passed
    } catch (error) {
      const failed = failure(error)
      await record((migration) => ({
        ...migration,
        state: "failed",
        backup: { ...kept, path: folder, state: "failed" },
        progress: undefined,
        error: { code: failed.code, message: failed.message, during: "backing_up", resumable: true },
      })).catch(() => {})
      throw error
    } finally {
      await writes.chain.catch(() => {})
      running.backup = false
    }
  }

  const move = MigrationMove.make({
    // Every step works on the folders the move is bound to.
    get paths() {
      return folders().paths
    },
    bound: () => folders().bound,
    store,
    env,
    status,
    inspect,
    publish,
    sessions: options.sessions ?? (() => {}),
    backup: backupLocked,
    lock: () => lock(own.data),
    held,
    restart: options.restart ?? MigrationRestart.request,
    engine: options.engine,
    free: options.free,
  })

  return { store, status, inspect, backup, ...move }
}

/** How often the backup records its progress, in milliseconds. */
const PROGRESS_INTERVAL = 1_000

/**
 * Takes the machine-wide lock of the move: `migration.lock` in the shared data folder, so every server process on the
 * machine sees it (Kilo Desktop gives its server its own state folder). A lock whose process is gone is taken over.
 */
export async function lock(data: string) {
  const file = path.join(data, "migration.lock")
  // Serialize changes to the PID file, not the move. Sleep must never evict a live runner.
  const change = (fn: () => Promise<void>) => Flock.withLock("migration-owner", fn, { dir: data })
  const token = `${process.pid}:${crypto.randomUUID()}`
  await change(async () => {
    const current = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error
    })
    if (current !== undefined) {
      const pid = Number(current.split(":")[0])
      if (!Number.isSafeInteger(pid) || pid <= 0 || alive(pid))
        throw new MigrationFailure("busy", `Another Kilo process holds ${file}.`)
    }
    const temp = `${file}.${crypto.randomUUID()}.tmp`
    try {
      await writeFile(temp, token, { flag: "wx", mode: 0o600 })
      await rename(temp, file)
    } finally {
      await rm(temp, { force: true })
    }
  })
  return () => change(async () => {
    if ((await readFile(file, "utf8")) === token) await rm(file)
  })
}

function alive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH"
  }
}

/** The Agent Manager count `inspect` returns: missing when no worktree holds a v1 session. */
function agentManager(
  managed: readonly MigrationAgentManager.Worktree[],
  selected: ReadonlySet<string> | undefined,
): KiloMigrationRpc.AgentManager | undefined {
  if (managed.length === 0) return undefined
  return {
    worktrees: managed.length,
    ...(selected ? { outside: managed.filter((worktree) => worktree.sessions.some((id) => !selected.has(id))).length } : {}),
  }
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
  if (error instanceof MigrationFailure) return { code: error.code, message: error.message, data: error.data }
  return { code: "failed", message: error instanceof Error ? error.message : String(error) }
}

export const layer = Layer.effect(
  KiloMigration.Service,
  Effect.gen(function* () {
    const global = yield* Global.Service
    const changes = yield* PubSub.unbounded<KiloMigrationRpc.Status>()
    const landed = yield* PubSub.unbounded<readonly string[]>()
    const service = make(
      { data: global.data, config: global.config, state: global.state, home: global.home },
      process.env,
      (status) => Effect.runFork(PubSub.publish(changes, status)),
      { sessions: (ids) => Effect.runFork(PubSub.publish(landed, ids)) },
    )
    // The move runs beside the server: it resumes a move that has work to do, and stops at its next step when the
    // server stops, so the next start carries on.
    yield* Effect.acquireRelease(Effect.sync(service.watch), (stop) => Effect.sync(stop))
    const call = <A>(run: () => Promise<A>) => Effect.tryPromise({ try: run, catch: failure })
    return KiloMigration.Service.of({
      inspect: (input) => call(() => service.inspect(input)),
      status: () => call(() => service.status()),
      start: (input) => call(() => service.start(input)),
      resume: (input) => call(() => service.resume(input)),
      report: () => call(() => service.report()),
      changes: Stream.fromPubSub(changes),
      sessions: Stream.fromPubSub(landed),
    })
  }),
)

export const node = makeGlobalNode({ service: KiloMigration.Service, layer, deps: [Global.node] })
