// The move to Kilo v2 once the user confirms it (host composition, rung 2). `start` checks the user's choices against
// the inventory and writes `v2-install.json`; the runner then carries the move through its states in the background:
// the backup (when chosen), the restart onto `kilo.db`, the conversion and the report, then the cleanup of the v1
// originals a verified move made safe to remove (./cleanup). Every state lives in
// `v2-install.json`, so a server that starts again (or another server on the machine, if the one running the move is
// gone) carries on from it by itself, and `resume` carries on after a failure.
//
// One runner per machine: it holds `migration.lock` in the data folder for a whole pass. The other servers watch
// `v2-install.json`, publish its changes as `status` events, and start again on `kilo.db` when it opens the store.
// The steps' modules load when a step runs, not with the host: most servers never run a move.
// Design: migration-tracking/technical-notes/v1-to-v2-migration.md, "Running the move (step 10)".
export * as MigrationMove from "./move"

import type { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { existsSync, statSync } from "node:fs"
import os from "node:os"
import { KiloApp } from "../app"
import { KiloDatabase } from "../database"
import type { MigrationBackup } from "./backup"
import type { MigrationEngine } from "./engine"
import type { MigrationExtras } from "./extras"
import type { MigrationInventory } from "./inventory"
import type { MigrationOrganizations } from "./organizations"
import { MigrationFailure } from "./failure"
import { MigrationBind } from "./bind"
import { MigrationRecord } from "./record"

type Migration = KiloMigrationRpc.InstallRecord["migration"]

export type Context = {
  readonly paths: MigrationBackup.Paths & { readonly home?: string }
  /** The session store this build opens. */
  readonly store: string
  /** What the move is bound to (./bind): the record's, or what a move confirmed now would be. */
  readonly bound: () => KiloMigrationRpc.Bound
  readonly env: Record<string, string | undefined>
  readonly status: () => Promise<KiloMigrationRpc.Status>
  readonly inspect: (input: { readonly since?: string }) => Promise<KiloMigrationRpc.Inventory>
  /** Publishes a status change as the `status` event. */
  readonly publish: (status: KiloMigrationRpc.Status) => void
  /** Publishes the ids of a batch of converted sessions as the `sessions` event. */
  readonly sessions: (sessionIDs: readonly string[]) => void
  /** Runs the backup of a move in `backing_up` and records it; the caller holds the lock. */
  readonly backup: () => Promise<KiloMigrationRpc.Backup>
  /** Takes the machine-wide lock of the move; fails with `busy` while another process holds it. */
  readonly lock: () => Promise<() => Promise<void>>
  /** Whether this process runs on the in-memory store the store gate gave it. */
  readonly held: () => boolean
  /** Asks this process's server to start again on the session store. */
  readonly restart: () => void
  /** Engine settings, for tests. */
  readonly engine?: Pick<MigrationEngine.Options, "attempts" | "retryDelay" | "budget" | "batch">
  /** Free bytes next to a folder; the disk's own figure unless a test sets it. */
  readonly free?: (folder: string) => Promise<number>
}

/** The codes of a failed backup check (./backup `check`). */
const checks = new Set(["backup_damaged", "backup_outdated", "backup_wrong"])

/** How often the conversion records its progress, and how often a server looks at `v2-install.json`, in ms. */
const INTERVAL = 1_000

/** The states in which the move has work to do without the user. */
const active = new Set<KiloMigrationRpc.State>(["backing_up", "restarting", "converting", "cleaning"])

export function make(ctx: Context) {
  const data = ctx.paths.data
  const abort = new AbortController()
  const running = { now: false }
  const restart = { asked: false }
  const writes = { chain: Promise.resolve(), seen: fingerprint(data) }

  /** Applies `change` to the record, after the writes asked for before it, and publishes the new status. */
  function record(change: (migration: Migration) => Migration) {
    const write = writes.chain.then(async () => {
      await MigrationRecord.update(data, change)
      writes.seen = fingerprint(data)
      ctx.publish(await ctx.status())
    })
    writes.chain = write.catch(() => {})
    return write
  }

  function restartOnce() {
    if (restart.asked) return
    restart.asked = true
    ctx.restart()
  }

  async function start(input: { readonly choices: KiloMigrationRpc.Choices; readonly client?: string }) {
    const current = await ctx.status()
    if (current.state === "no_v1_data")
      throw new MigrationFailure("no_v1_data", "This machine has no Kilo v1 data to move.")
    if (current.state !== "pending")
      throw new MigrationFailure("already_started", `The move to Kilo v2 has already started (${current.state}).`)
    const choices = input.choices
    const since = choices.sessions.kind === "since" ? choices.sessions.since : undefined
    if (since !== undefined && Number.isNaN(Date.parse(since))) throw invalid(`${since} is not a date.`)
    const inventory = await ctx.inspect({ since })
    const optional = new Set(inventory.items.filter((item) => item.optional).map((item) => item.id))
    const excluded = (choices.exclude ?? []).filter((id) => !optional.has(id))
    if (excluded.length > 0) throw invalid(`These items can't be left out: ${excluded.join(", ")}.`)
    const { MigrationBackup } = await import("./backup")
    const target = MigrationBackup.target(data)
    if (choices.backup)
      await MigrationBackup.precheck({
        paths: ctx.paths,
        store: ctx.store,
        target,
        env: ctx.env,
        home: ctx.paths.home,
        free: ctx.free,
      })
    else await MigrationBackup.refuseHolders(ctx.store)
    const release = await ctx.lock().catch((error) => {
      if (error instanceof MigrationFailure && error.code === "busy")
        throw new MigrationFailure("already_started", "Another Kilo process is starting the move to Kilo v2.")
      throw error
    })
    try {
      if (KiloDatabase.readInstall(data).kind !== "missing")
        throw new MigrationFailure("already_started", "The move to Kilo v2 has already started.")
      // Without a backup the record opens the store at once: what v2's schema upgrade would replace is kept first.
      if (!choices.backup) await keepHistory()
      const found = {
        sessions: inventory.sessions.count,
        selected:
          choices.sessions.kind === "all"
            ? inventory.sessions.count
            : choices.sessions.kind === "none"
              ? 0
              : (inventory.selected?.count ?? 0),
      }
      await MigrationRecord.write(
        data,
        create({
          state: choices.backup ? "backing_up" : "restarting",
          confirmedAt: new Date().toISOString(),
          client: input.client,
          choices,
          found,
          bound: ctx.bound(),
          backup: choices.backup ? { path: target, state: "pending" } : undefined,
        }),
      )
      writes.seen = fingerprint(data)
    } finally {
      await release()
    }
    const status = await ctx.status()
    ctx.publish(status)
    void drive()
    return status
  }

  async function resume(input: { readonly backup?: KiloMigrationRpc.BackupChoice } = {}) {
    const release = await ctx.lock()
    await resumeLocked(input.backup).finally(release)
    void drive()
    return ctx.status()
  }

  async function resumeLocked(choice?: KiloMigrationRpc.BackupChoice) {
    const install = KiloDatabase.readInstall(data)
    const migration = install.kind === "found" ? install.record.migration : undefined
    if (migration?.state !== "failed" || !migration.error?.resumable)
      throw new MigrationFailure("not_resumable", "The move to Kilo v2 has not stopped with an error it can resume.")
    if (!MigrationBind.owns(ctx.bound(), ctx.store))
      throw new MigrationFailure("not_resumable", `The move to Kilo v2 runs on ${ctx.bound().store}, not on ${ctx.store}.`)
    const during = migration.error.during
    const backup = await chosen(migration, choice)
    await record((current) => ({ ...current, state: during, error: undefined, backup }))
  }

  /**
   * The backup a resume goes on with. Without a choice it is checked again; after a failed backup check the user may
   * set the folder aside for a new backup (`new`), continue without one when it is damaged (`none`), or keep one that
   * is out of date (`keep`). No backup folder is ever deleted.
   */
  async function chosen(migration: Migration, choice: KiloMigrationRpc.BackupChoice | undefined) {
    const backup = migration.backup
    if (choice === undefined) {
      // A failed check still identifies a published backup, even if its manifest is gone.
      if (migration.error?.backup) return backup
      return backup?.state === "failed" ? { ...backup, state: "pending" as const } : backup
    }
    const found = migration.error?.backup?.case
    const allowed = found === "damaged" ? ["new", "none"] : found === "outdated" ? ["new", "keep"] : []
    if (!backup || !allowed.includes(choice))
      throw invalid(`The choice ${choice} doesn't fit this failure${found ? ` (backup ${found})` : ""}.`)
    if (choice === "none") return { ...backup, state: "skipped" as const, declined: true as const }
    if (choice === "keep") return { ...backup, state: "passed" as const, outdated: true as const }
    const { MigrationBackup } = await import("./backup")
    const aside = await MigrationBackup.setAside(backup.path)
    return { path: backup.path, state: "pending" as const, aside: [...(backup.aside ?? []), ...(aside ? [aside] : [])] }
  }

  async function report() {
    const install = KiloDatabase.readInstall(data)
    const found = install.kind === "found" ? install.record.migration.report : undefined
    if (!found) throw new MigrationFailure("not_ready", "The move to Kilo v2 has not finished.")
    return found
  }

  /** Runs the move as far as it goes from where `v2-install.json` says it stands. Another process may be running it. */
  async function drive() {
    if (running.now || abort.signal.aborted) return
    // A server on another store than the move's only shows it (Decision, 2026-12-16).
    if (!MigrationBind.owns(ctx.bound(), ctx.store)) return
    running.now = true
    try {
      const release = await ctx.lock().catch(() => undefined)
      // Another process holds the lock and carries the move; this one watches.
      if (!release) return
      const restarting = await steps().finally(release)
      if (restarting) restartOnce()
    } finally {
      running.now = false
    }
  }

  /** One state after another, until the move waits for a restart, ends or fails. True when the server must restart. */
  async function steps(): Promise<boolean> {
    while (!abort.signal.aborted) {
      const install = KiloDatabase.readInstall(data)
      if (install.kind !== "found") return false
      const migration = install.record.migration
      try {
        // A record from before the binding is bound now, with the folders this server finds.
        if (migration.bound === undefined && active.has(migration.state)) {
          await record((current) => ({ ...current, bound: ctx.bound() }))
          continue
        }
        if (migration.state === "backing_up") await backingUp(migration)
        else if (migration.state === "restarting") {
          // The store is open to a server only after it starts again; the conversion runs there.
          if (ctx.held()) return true
          await record((current) => ({ ...current, state: "converting", progress: undefined }))
        } else if (migration.state === "converting") await converting(migration)
        else if (migration.state === "cleaning") await cleaning(migration)
        else return false
      } catch (error) {
        // A server that stops in the middle leaves the state as it is, so the next start carries on.
        if (abort.signal.aborted) return false
        await fail(migration.state, error)
        return false
      }
    }
    return false
  }

  async function backingUp(migration: Migration) {
    const { MigrationBackup } = await import("./backup")
    const backup = migration.backup
    // A backup this pass makes is checked as it is made. One made before (the record says it passed, or a run stopped
    // after the folder got its name and before it recorded that) is checked again, before anything opens the store.
    if (backup && !backup.declined) {
      const published = backup.state === "running" ? existsSync(backup.path) : MigrationBackup.complete(backup.path)
      if (backup.state === "passed" || backup.state === "failed" || published)
        await checkBackup(backup.path, backup.outdated === true)
      if (backup.state !== "passed") await ctx.backup()
    }
    // The restart opens `kilo.db`: a Kilo v1 app that started during the backup must quit first.
    await MigrationBackup.refuseHolders(ctx.store)
    await keepHistory()
    await record((current) => ({ ...current, state: "restarting", progress: undefined }))
  }

  /** Stops the move with what the check found, unless the backup in `folder` is whole and of this store. */
  async function checkBackup(folder: string, outdated: boolean) {
    const { MigrationBackup } = await import("./backup")
    const found = await MigrationBackup.check({ target: folder, store: ctx.store, outdated })
    if (found.case === "ok") return
    const detail: KiloMigrationRpc.BackupCheck = { ...found, path: folder }
    const message =
      found.case === "damaged"
        ? `The backup in ${folder} is damaged: ${found.files.join(", ")} missing or not matching backup.json.`
        : found.case === "outdated"
          ? `The Kilo v1 session store changed after the backup of ${found.backedUpAt}.`
          : `The backup in ${folder} is of ${found.found}, not of ${found.expected}.`
    throw new MigrationFailure(`backup_${found.case}`, message, detail)
  }

  /** Keeps the rows only v1's `session_message` holds (./history), before any server may open the store. */
  async function keepHistory() {
    const { MigrationHistory } = await import("./history")
    MigrationHistory.keep(ctx.store)
  }

  async function converting(migration: Migration) {
    const { MigrationConvert } = await import("./convert")
    const last = { at: 0 }
    const result = await MigrationConvert.run({
      ...ctx.engine,
      data,
      store: ctx.store,
      sessions: migration.choices?.sessions ?? { kind: "none" },
      signal: abort.signal,
      onProgress: async (progress) => {
        if (progress.phase !== "sessions") return
        if (progress.sessionIDs.length > 0) ctx.sessions(progress.sessionIDs)
        if (progress.done < progress.total && Date.now() - last.at < INTERVAL) return
        last.at = Date.now()
        await record((current) => ({
          ...current,
          progress: { unit: "sessions", done: progress.done, total: progress.total },
        }))
      },
    })
    const { MigrationInventory } = await import("./inventory")
    // Read before the conversions add v2's own files beside v1's. The v1 tables keep every session.
    const store = await MigrationInventory.scan(ctx.store)
    const chosen = MigrationInventory.chosen(store.sessions, migration.choices?.sessions ?? { kind: "none" })
    const skipped = new Set(result.skipped.map((session) => session.sessionID))
    const moved = [...chosen].filter((id) => !skipped.has(id))
    const worktrees = await left(store, (id) => chosen.has(id) && !skipped.has(id))
    const incomplete = await unfinished(result, moved)
    const report: KiloMigrationRpc.Report = {
      state: "done",
      completedAt: new Date().toISOString(),
      sessions: {
        moved: result.selected - result.skipped.length,
        left: result.left,
        skipped: [...result.skipped],
        ...(incomplete.length > 0 ? { incomplete } : {}),
      },
      ...(await items(migration, store, moved)),
      ...(worktrees.length > 0 ? { worktrees } : {}),
      backup: migration.backup,
      removed: [],
    }
    await record((current) => ({ ...current, state: "cleaning", progress: undefined, error: undefined, report }))
  }

  /**
   * Removes the v1 originals the cleanup check allows (./cleanup), then records the move done. A failure never fails
   * the move: the files stay, and the next server start checks again.
   */
  async function cleaning(migration: Migration) {
    const outcome = await tidy(migration).catch((error: unknown) => {
      if (abort.signal.aborted) throw error
      return undefined
    })
    await record((current) => ({
      ...current,
      state: "done",
      progress: undefined,
      error: undefined,
      ...(outcome ? { report: outcome.report, cleanup: outcome.cleanup } : { cleanup: { state: "waiting" as const } }),
    }))
  }

  async function tidy(migration: Migration) {
    const { MigrationCleanup } = await import("./cleanup")
    if (!migration.report) return undefined
    return MigrationCleanup.run({
      paths: ctx.paths,
      store: ctx.store,
      bound: migration.bound,
      choices: migration.choices ?? { sessions: { kind: "none" }, backup: false },
      backup: migration.backup,
      report: migration.report,
      planned: migration.cleanup?.planned,
      signal: abort.signal,
      start: (planned) => record((current) => ({ ...current, cleanup: { state: "removing", planned: [...planned] } })),
    })
  }

  /** At a server start, the cleanup a busy store kept waiting checks again, once. */
  async function retry() {
    const waiting = (install: ReturnType<typeof KiloDatabase.readInstall>) =>
      install.kind === "found" &&
      install.record.migration.state === "done" &&
      install.record.migration.cleanup?.state === "waiting" &&
      MigrationBind.owns(install.record.migration.bound ?? ctx.bound(), ctx.store)
    if (ctx.held() || !waiting(KiloDatabase.readInstall(data))) return
    const release = await ctx.lock().catch(() => undefined)
    if (!release) return
    try {
      const install = KiloDatabase.readInstall(data)
      if (install.kind === "found" && waiting(install)) await cleaning(install.record.migration)
    } finally {
      await release()
    }
  }

  /**
   * The moved sessions whose history didn't come over whole: what the conversion couldn't read, and the messages only
   * v1's old `session_message` table held (./history).
   */
  async function unfinished(result: MigrationEngine.Result, moved: readonly string[]) {
    const { MigrationHistory } = await import("./history")
    const kept = new Map(MigrationHistory.kept(ctx.store, moved).map((row) => [row.session_id, row]))
    const ids = [...new Set([...Object.keys(result.incomplete).filter((id) => moved.includes(id)), ...kept.keys()])].sort()
    return ids.map((sessionID): KiloMigrationRpc.IncompleteSession => {
      const warned = result.incomplete[sessionID]
      const title = warned?.title ?? kept.get(sessionID)?.title ?? undefined
      const count = kept.get(sessionID)?.count
      return {
        sessionID,
        ...(title ? { title } : {}),
        reasons: [
          ...(count ? [{ reason: "v1-session-message", count }] : []),
          ...Object.entries(warned?.reasons ?? {}).map(([reason, value]) => ({ reason, count: value })),
        ],
      }
    })
  }

  /** The Agent Manager worktrees with sessions that weren't moved: outside the chosen window, none chosen, or skipped. */
  async function left(store: MigrationInventory.Store, moved: (sessionID: string) => boolean) {
    const { MigrationAgentManager } = await import("./agent-manager")
    const known = new Set(store.sessions.map((session) => session.id))
    return MigrationAgentManager.left(await MigrationAgentManager.worktrees(store.projects, known), moved)
  }

  /**
   * Lists every Kilo-specific item found, converts the Kilo v1 files beside the sessions (./extras, ./sandbox, ./organizations), and
   * reports what the move did with each item. A file that fails to convert is reported as failed and doesn't stop the
   * move: the sessions are in. `moved` are the ids of the sessions now in the store. A step 21 item counts the values it
   * copied or verified as Kilo v2's own; the values Kilo v2 already had differently are listed in `kept`.
   */
  async function items(
    migration: Migration,
    store: MigrationInventory.Store,
    moved: readonly string[],
  ): Promise<Pick<KiloMigrationRpc.Report, "items" | "kept">> {
    const attempt = <A>(run: () => Promise<A>) =>
      run().then(
        (result) => ({ ok: true as const, result }),
        (error: unknown) => ({ ok: false as const, detail: error instanceof Error ? error.message : String(error) }),
      )
    const [{ MigrationExtras }, { MigrationItems }, { MigrationSandbox }, { MigrationOrganizations }] = await Promise.all(
      [import("./extras"), import("./items"), import("./sandbox"), import("./organizations")],
    )
    const found = await MigrationItems.detect({
      paths: ctx.paths,
      home: ctx.paths.home ?? os.homedir(),
      env: ctx.env,
      store,
    })
    const history = await attempt(() => MigrationExtras.prompts(ctx.paths, "history"))
    const stash = await attempt(() => MigrationExtras.prompts(ctx.paths, "stash"))
    const tui = await attempt(() => MigrationExtras.tuiConfig(ctx.paths))
    const sandbox = await attempt(() => MigrationSandbox.convert(ctx.paths, moved))
    const organizations = await attempt(() =>
      MigrationOrganizations.copy({ data: ctx.paths.data, store: ctx.store, sessions: moved }),
    )
    // One copy fills both items, each with its own count and kept sessions.
    const part = (pick: (copied: MigrationOrganizations.Copied) => MigrationExtras.Result) =>
      organizations.ok ? { ok: true as const, result: pick(organizations.result) } : organizations
    const extras: Record<
      string,
      { readonly ok: true; readonly result: MigrationExtras.Result | undefined } | { readonly ok: false; readonly detail: string }
    > = {
      "prompt-history": history,
      "prompt-stash": stash,
      "tui-config": tui,
      "tui-config-jsonc": tui,
      "sandbox-settings": sandbox,
      "session-billing": part((copied) => copied.billing),
      "session-organizations": part((copied) => copied.organizations),
    }
    const counted = new Set(["sandbox-settings", "session-billing", "session-organizations"])
    const excluded = new Set(migration.choices?.exclude ?? [])
    const outcomes = found.map((item) => {
      const base = { id: item.id, handling: item.handling, count: item.count }
      if (excluded.has(item.id)) return { ...base, result: "excluded" as const }
      if (item.handling === "carry") return { ...base, result: "carried" as const }
      if (item.handling === "drop") return { ...base, result: "dropped" as const }
      const extra = extras[item.id]
      if (extra && !extra.ok) return { ...base, result: "failed" as const, detail: extra.detail }
      const result = extra?.ok ? extra.result : undefined
      const count = result && counted.has(item.id) ? result.count : item.count
      return { ...base, count, result: "converted" as const, ...(result?.detail ? { detail: result.detail } : {}) }
    })
    const kept = outcomes.flatMap((outcome): KiloMigrationRpc.Kept[] => {
      const extra = extras[outcome.id]
      const value = outcome.result === "converted" && extra?.ok ? extra.result?.kept : undefined
      if (!value) return []
      return [
        {
          id: outcome.id,
          reason: "v2_value_kept",
          count: value.count,
          ...(value.sessions ? { sessions: [...value.sessions] } : {}),
          ...(value.paths ? { paths: [...value.paths] } : {}),
        },
      ]
    })
    // Other Kilo v1 files in Kilo Desktop's state folders stay where they are, and are named (Decision, 2026-12-16).
    const leftovers = MigrationBind.desktopLeftovers(ctx.paths.desktop ?? [])
    const desktop: KiloMigrationRpc.Kept[] =
      leftovers.count > 0
        ? [{ id: "desktop-state", reason: "later_version", count: leftovers.count, paths: leftovers.paths }]
        : []
    const all = [...kept, ...desktop]
    return { items: outcomes, ...(all.length > 0 ? { kept: all } : {}) }
  }

  async function fail(during: KiloMigrationRpc.State, error: unknown) {
    const code = error instanceof MigrationFailure ? error.code : "failed"
    const message = error instanceof Error ? error.message : String(error)
    // A failed backup check carries what it found; a backup of another store can't go on (Decision, 2026-12-16).
    const backup = checks.has(code) && error instanceof MigrationFailure ? (error.data as KiloMigrationRpc.BackupCheck) : undefined
    const failure = { code, message, during, resumable: code !== "backup_wrong", ...(backup ? { backup } : {}) }
    // The backup records its own failure, with its folder.
    await record((current) =>
      current.state === "failed"
        ? current
        : {
            ...current,
            state: "failed",
            progress: undefined,
            error: failure,
            // A backup that failed its check can't be the way back, so clients point to the restore page instead.
            ...(backup && current.backup ? { backup: { ...current.backup, state: "failed" as const } } : {}),
          },
    ).catch(() => {})
  }

  /**
   * Writes `v2-install.json` with `no_v1_data` on a machine without v1 data (Decision, 2026-12-13), so Kilo v1 apps
   * stop instead of running their migrations on the store v2 creates. Only for `kilo.db`: a channel build's own store
   * says nothing about the v1 store beside it.
   */
  async function mark() {
    if (ctx.store !== KiloDatabase.v1Store(data)) return
    if (KiloDatabase.readInstall(data).kind !== "missing") return
    if ((await ctx.status()).state !== "no_v1_data") return
    await MigrationRecord.write(data, create({ state: "no_v1_data" }))
    writes.seen = fingerprint(data)
  }

  /**
   * What a server does while it runs: marks a machine without v1 data, then every second publishes a change another
   * process made to `v2-install.json`, starts again on the store once the record opens it, and carries on a move that
   * has work to do. Returns the function that stops it, and stops a run in progress at its next step.
   */
  function watch() {
    const tick = async () => {
      const print = fingerprint(data)
      if (print !== writes.seen) {
        writes.seen = print
        const status = await ctx.status().catch(() => undefined)
        if (status) ctx.publish(status)
      }
      if (ctx.held() && (await KiloDatabase.opens(data, ctx.store))) return restartOnce()
      const install = KiloDatabase.readInstall(data)
      if (install.kind === "found" && active.has(install.record.migration.state)) await drive()
    }
    const loop = (async () => {
      await mark().catch(() => {})
      await tick().catch(() => {})
      await retry().catch(() => {})
    })()
    const timer = setInterval(() => void loop.then(tick).catch(() => {}), INTERVAL)
    timer.unref?.()
    return () => {
      clearInterval(timer)
      abort.abort()
    }
  }

  return { start, resume, report, drive, watch, retry }
}

function invalid(message: string) {
  return new MigrationFailure("invalid_choice", message, message)
}

/** A new install record written by this build. */
function create(migration: Migration): KiloMigrationRpc.InstallRecord {
  const now = new Date().toISOString()
  const build = { version: KiloApp.version, channel: KiloDatabase.channel }
  return {
    format: 1,
    installedAt: now,
    updatedAt: now,
    installedBy: build,
    updatedBy: build,
    platform: { os: process.platform, arch: process.arch },
    migration,
  }
}

/** Changes whenever `v2-install.json` is written. */
function fingerprint(data: string) {
  try {
    const stat = statSync(KiloDatabase.readInstall(data).file)
    return `${stat.size}:${stat.mtimeMs}:${stat.ino}`
  } catch {
    return "-"
  }
}
