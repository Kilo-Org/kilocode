// What `kilo migrate` does, as a client of the `kilocode.migration` RPC: it reads where the machine stands, asks the
// welcome questions (or takes them as flags), starts the move, follows its progress across the server's restart onto
// `kilo.db`, and prints the report, or the failure with resume and the restore steps. The server runs the move; this
// only shows it. The API and the terminal are passed in (./run gives the real ones), so tests drive the flow directly.
export * as MigrateFlow from "./flow"

import type { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import path from "node:path"
import { KiloBinary } from "../binary"
import { MigrateChoice } from "./choice"
import { MigrateCopy } from "./copy"

type Status = KiloMigrationRpc.Status

export type Api = {
  readonly inspect: (input: { readonly since?: string }) => Promise<KiloMigrationRpc.Inventory>
  readonly status: () => Promise<Status>
  readonly start: (input: { readonly choices: KiloMigrationRpc.Choices; readonly client: string }) => Promise<Status>
  /** `backup` is the user's choice after a failed backup check; without one the server checks again. */
  readonly resume: (input?: { readonly backup?: KiloMigrationRpc.BackupChoice }) => Promise<Status>
  readonly report: () => Promise<KiloMigrationRpc.Report>
}

/** The server is away (it starts again during the move) or hasn't loaded the migration plugin yet: ask again. */
export class Retry extends Error {
  constructor(readonly reason: "away" | "unavailable") {
    super(reason)
  }
}

/** An error of the contract, with its data checked at the boundary (./run). */
export type Refusal =
  | { readonly type: "insufficient_space"; readonly required: number; readonly available: number }
  | { readonly type: "v1_running"; readonly programs: readonly string[] }
  | { readonly type: "invalid_choice" | "failed"; readonly message: string }
  | { readonly type: "no_v1_data" | "already_started" | "not_resumable" | "not_ready" }

export class Refused extends Error {
  constructor(readonly refusal: Refusal) {
    super(refusal.type)
  }
}

/** The terminal's questions. Each answers undefined when the user cancels. */
export type Ask = {
  readonly select: (
    message: string,
    options: readonly { value: string; label: string }[],
  ) => Promise<string | undefined>
  readonly text: (message: string, validate: (value: string) => string | undefined) => Promise<string | undefined>
  readonly confirm: (message: string, initial: boolean) => Promise<boolean | undefined>
}

export type Io = {
  readonly out: (line: string) => void
  readonly warn: (line: string) => void
  readonly error: (line: string) => void
  /** A progress line; a terminal may overwrite the previous one. */
  readonly progress: (line: string) => void
  /** Missing without a terminal to ask in. */
  readonly ask?: Ask
  readonly sleep: (ms: number) => Promise<void>
  readonly now: () => number
}

export type Flags = {
  readonly sessions?: KiloMigrationRpc.SessionChoice
  readonly backup?: boolean
  readonly yes: boolean
}

export type Options = {
  /** How long to keep asking a server that is away or hasn't loaded the migration plugin, in ms. */
  readonly patience?: number
  /** How often to read the status while the move runs, in ms. */
  readonly interval?: number
}

/** The flags as typed, or the message for a `--sessions` value that is none of the accepted forms. */
export function parse(
  input: { readonly sessions?: string; readonly backup?: boolean; readonly yes: boolean },
  now: number,
) {
  if (input.sessions === undefined) return { flags: { backup: input.backup, yes: input.yes } satisfies Flags }
  const sessions = MigrateChoice.sessions(input.sessions, now)
  if (!sessions) return { error: MigrateCopy.text("cli.migrate.invalidPeriod", { value: input.sessions }) }
  return { flags: { sessions, backup: input.backup, yes: input.yes } satisfies Flags }
}

const command = `${KiloBinary} migrate`
const DAY = 86_400_000

/** Runs the flow and returns the exit code. */
export async function migrate(api: Api, flags: Flags, io: Io, options: Options = {}): Promise<number> {
  const patience = options.patience ?? 120_000
  const interval = options.interval ?? 500

  /** Calls the server, asking again while it is away or loading its plugins, up to `patience`. */
  async function patient<A>(call: () => Promise<A>): Promise<A> {
    const deadline = io.now() + patience
    while (true) {
      try {
        return await call()
      } catch (error) {
        if (!(error instanceof Retry)) throw error
        if (io.now() >= deadline)
          throw new Exit(
            error.reason === "unavailable"
              ? MigrateCopy.text("cli.migrate.error.unavailable")
              : MigrateCopy.text("cli.migrate.error.lost", { command }),
          )
        await io.sleep(interval)
      }
    }
  }

  async function dispatch(status: Status): Promise<number> {
    // The move runs on another session store: this build can only say so (Decision, 2026-12-16).
    if (status.elsewhere) return stop(io, MigrateCopy.text("migration.elsewhere"))
    if (status.state === "no_v1_data") return noData()
    if (status.state === "done") return done()
    if (status.state === "failed") return failed(status, true)
    if (status.state === "pending") return welcome()
    io.out(MigrateCopy.text("cli.migrate.running"))
    io.warn(MigrateCopy.text("migration.warning.clients"))
    return follow(status)
  }

  function noData() {
    io.out(MigrateCopy.text("cli.migrate.noData"))
    return 0
  }

  async function welcome(): Promise<number> {
    const missing = requirement(flags, io)
    if (missing) return stop(io, missing)
    const inventory = await patient(() => api.inspect({}))
    // Another client confirmed the move since the status was read.
    if (inventory.state !== "pending") return dispatch(await patient(api.status))
    describe(inventory, io)
    const sessions = flags.sessions ?? (await askSessions(inventory))
    if (!sessions) return cancelled(io)
    const backup =
      flags.backup ??
      (await io.ask?.confirm(
        MigrateCopy.text("cli.migrate.ask.backup", {
          size: MigrateCopy.size(inventory.backup.bytes),
          free: MigrateCopy.size(inventory.freeBytes),
        }),
        true,
      ))
    if (backup === undefined) return cancelled(io)
    warnings({ sessions, backup }, await behind(inventory, sessions), io)
    if (!flags.yes) {
      const ready = await io.ask?.confirm(MigrateCopy.text("cli.migrate.ask.ready"), false)
      if (ready === undefined) return cancelled(io)
      if (!ready) return notReady(io, 0)
    }
    return start({ sessions, backup })
  }

  /** What the session choice leaves behind: sessions, and Agent Manager worktrees that lose a conversation. */
  async function behind(inventory: KiloMigrationRpc.Inventory, choice: KiloMigrationRpc.SessionChoice) {
    if (choice.kind === "all") return { sessions: 0, worktrees: 0 }
    if (choice.kind === "none")
      return { sessions: inventory.sessions.count, worktrees: inventory.agentManager?.worktrees ?? 0 }
    const window = await patient(() => api.inspect({ since: choice.since }))
    return {
      sessions: inventory.sessions.count - (window.selected?.count ?? 0),
      worktrees: window.agentManager?.outside ?? 0,
    }
  }

  async function askSessions(inventory: KiloMigrationRpc.Inventory) {
    const ask = io.ask
    if (!ask) return undefined
    if (inventory.sessions.count === 0) return { kind: "all" } as const
    const now = io.now()
    const window = (days: number) =>
      patient(() => api.inspect({ since: new Date(now - days * DAY).toISOString() })).then(
        (found) => found.selected?.count ?? 0,
      )
    const [twoWeeks, month] = await Promise.all([window(14), window(30)])
    const value = await ask.select(MigrateCopy.text("cli.migrate.ask.sessions"), [
      { value: "all", label: MigrateCopy.text("cli.migrate.ask.sessions.all", { count: inventory.sessions.count }) },
      { value: "14d", label: MigrateCopy.text("cli.migrate.ask.sessions.twoWeeks", { count: twoWeeks }) },
      { value: "30d", label: MigrateCopy.text("cli.migrate.ask.sessions.month", { count: month }) },
      { value: "period", label: MigrateCopy.text("cli.migrate.ask.sessions.period") },
      { value: "none", label: MigrateCopy.text("cli.migrate.ask.sessions.none") },
    ])
    if (value === undefined) return undefined
    if (value !== "period") return MigrateChoice.sessions(value, now)
    const period = await ask.text(MigrateCopy.text("cli.migrate.ask.period"), (typed) =>
      MigrateChoice.sessions(typed, now) ? undefined : MigrateCopy.text("cli.migrate.invalidPeriod", { value: typed }),
    )
    return period === undefined ? undefined : MigrateChoice.sessions(period, now)
  }

  async function start(choices: KiloMigrationRpc.Choices): Promise<number> {
    const started = await patient(() => api.start({ choices, client: "cli" })).catch((error: unknown) => {
      if (error instanceof Refused) return error.refusal
      throw error
    })
    if ("state" in started) {
      io.out(MigrateCopy.text("cli.migrate.started"))
      io.warn(MigrateCopy.text("migration.warning.clients"))
      return follow(started)
    }
    if (started.type === "already_started") return dispatch(await patient(api.status))
    if (started.type === "no_v1_data") return noData()
    return stop(io, refusal(started))
  }

  /** Reads the status until the move ends, printing each change of its progress. */
  async function follow(first: Status): Promise<number> {
    const current = { status: first, line: "" }
    while (true) {
      const status = current.status
      if (status.state === "done") return done()
      if (status.state === "failed") return failed(status, false)
      if (status.state === "no_v1_data") return noData()
      // Only a restore by hand brings a confirmed move back to `pending`.
      if (status.state === "pending") return stop(io, MigrateCopy.text("cli.migrate.error.lost", { command }))
      const line = progress(status)
      if (line !== current.line) io.progress(line)
      current.line = line
      await io.sleep(interval)
      current.status = await patient(api.status)
    }
  }

  async function done(): Promise<number> {
    printReport(await patient(api.report), io)
    return 0
  }

  /** Prints the failure; offers resume when `offer` is set (once, so a move that fails again doesn't loop). */
  async function failed(status: Status, offer: boolean): Promise<number> {
    const error = status.error
    io.error(
      MigrateCopy.text("migration.failed", {
        step: error ? step(error.during) : step("failed"),
        message: error?.message ?? "",
      }),
    )
    if (error?.backup) checked(error.backup, io)
    if (!error?.resumable) {
      io.error(MigrateCopy.text("migration.notResumable"))
      restore(status.backup, io)
      return 1
    }
    if (error.backup) return choose(status, error.backup, offer)
    const resume = offer && (flags.yes || (await io.ask?.confirm(MigrateCopy.text("cli.migrate.ask.resume"), true)))
    if (!resume) {
      io.out(MigrateCopy.text("cli.migrate.resume.hint", { command, yes: `${command} --yes` }))
      restore(status.backup, io)
      return 1
    }
    return resumeWith({})
  }

  /**
   * After a failed backup check the user chooses; a script never does (Decision, 2026-12-17): with `--yes` or without
   * a terminal, the flow stops and says how to choose.
   */
  async function choose(status: Status, check: KiloMigrationRpc.BackupCheck, offer: boolean): Promise<number> {
    const value = offer && !flags.yes ? await io.ask?.select(MigrateCopy.text("cli.migrate.ask.backupChoice"), choices(check)) : undefined
    if (!value) {
      io.out(MigrateCopy.text("cli.migrate.backupChoice.hint", { command }))
      restore(status.backup, io)
      return 1
    }
    return resumeWith(value === "retry" ? {} : { backup: value as KiloMigrationRpc.BackupChoice })
  }

  async function resumeWith(input: { readonly backup?: KiloMigrationRpc.BackupChoice }): Promise<number> {
    io.out(MigrateCopy.text("cli.migrate.resuming"))
    io.warn(MigrateCopy.text("migration.warning.clients"))
    const resumed = await patient(() => api.resume(input)).catch((cause: unknown) => {
      // Another client resumed it first.
      if (cause instanceof Refused && cause.refusal.type === "not_resumable") return patient(api.status)
      throw cause
    })
    return follow(resumed)
  }

  try {
    return await dispatch(await patient(api.status))
  } catch (error) {
    if (error instanceof Exit) return stop(io, error.message)
    if (error instanceof Refused) return stop(io, refusal(error.refusal))
    throw error
  }
}

/** What the backup check found, in the user's words. */
function checked(check: KiloMigrationRpc.BackupCheck, io: Io) {
  if (check.case === "wrong")
    return io.error(
      MigrateCopy.text("migration.backup.wrong", { path: check.path, found: check.found ?? "", expected: check.expected ?? "" }),
    )
  if (check.case === "damaged") {
    io.error(MigrateCopy.text("migration.backup.damaged", { path: check.path }))
    return io.error(`  ${MigrateCopy.text("migration.backup.files", { files: (check.files ?? []).join(", ") })}`)
  }
  io.error(MigrateCopy.text("migration.backup.outdated", { date: MigrateCopy.day(check.backedUpAt ?? "") }))
  io.out(`  ${MigrateCopy.text("migration.backup.updated", { count: check.updated ?? 0 })}`)
  io.out(`  ${MigrateCopy.text("migration.backup.outdatedWhy")}`)
}

/** The choices after a failed backup check, the recommended one first. */
function choices(check: KiloMigrationRpc.BackupCheck) {
  const choice = (value: string, key: MigrateCopy.Key) => ({ value, label: MigrateCopy.text(key) })
  if (check.case === "damaged")
    return [
      choice("new", "migration.backup.choice.new"),
      choice("retry", "migration.backup.choice.retry"),
      choice("none", "migration.backup.choice.none"),
    ]
  return [choice("new", "migration.backup.choice.new"), choice("keep", "migration.backup.choice.keep")]
}

/** Ends the flow with a message for the user. */
class Exit extends Error {}

/** What `--yes` or a missing terminal still needs before the move can start, if anything. */
function requirement(flags: Flags, io: Io) {
  if (!flags.yes) return io.ask ? undefined : MigrateCopy.text("cli.migrate.needsTerminal", { command })
  if (!flags.sessions) return MigrateCopy.text("cli.migrate.needsSessions")
  if (flags.backup === undefined) return MigrateCopy.text("cli.migrate.needsBackup")
  return undefined
}

function stop(io: Io, message: string) {
  io.error(message)
  return 1
}

function notReady(io: Io, code: number) {
  io.out(MigrateCopy.text("cli.migrate.notReady", { command }))
  return code
}

/** A question the user cancelled (Ctrl+C or Escape): nothing changed. */
function cancelled(io: Io) {
  return notReady(io, 130)
}

function describe(inventory: KiloMigrationRpc.Inventory, io: Io) {
  const sessions = inventory.sessions
  io.out(MigrateCopy.text("cli.migrate.found.title"))
  io.out(
    sessions.count === 0
      ? MigrateCopy.text("cli.migrate.found.noSessions")
      : MigrateCopy.text("cli.migrate.found.sessions", {
          count: sessions.count,
          oldest: sessions.oldest ? MigrateCopy.day(sessions.oldest) : "?",
          newest: sessions.newest ? MigrateCopy.day(sessions.newest) : "?",
          size: MigrateCopy.size(sessions.bytes),
        }),
  )
  io.out(MigrateCopy.text("cli.migrate.found.carry"))
  const ids = (handling: KiloMigrationRpc.Item["handling"]) =>
    inventory.items.filter((item) => item.handling === handling).map((item) => item.id)
  const groups = [
    ["cli.migrate.found.convert", ids("convert")],
    ["migration.items.carried", ids("carry")],
    ["migration.items.dropped", ids("drop")],
  ] as const
  for (const [key, items] of groups) if (items.length > 0) io.out(MigrateCopy.text(key, { items: items.join(", ") }))
}

function warnings(choices: KiloMigrationRpc.Choices, left: { sessions: number; worktrees: number }, io: Io) {
  if (left.sessions > 0)
    io.warn(MigrateCopy.text(choices.backup ? "migration.warning.leftInBackup" : "migration.warning.leftLost"))
  if (left.worktrees > 0) io.warn(MigrateCopy.text("migration.warning.worktrees", { count: left.worktrees }))
  if (!choices.backup) io.warn(MigrateCopy.text("migration.warning.noBackup"))
  io.warn(MigrateCopy.text("migration.warning.update"))
  io.warn(MigrateCopy.text("migration.warning.clients"))
}

function refusal(refused: Refusal) {
  if (refused.type === "insufficient_space")
    return MigrateCopy.text("cli.migrate.error.space", {
      required: MigrateCopy.size(refused.required),
      available: MigrateCopy.size(refused.available),
    })
  if (refused.type === "v1_running")
    return [
      MigrateCopy.text("cli.migrate.error.running", { command }),
      ...refused.programs.map((name) => `  ${name}`),
    ].join("\n")
  if (refused.type === "invalid_choice")
    return MigrateCopy.text("cli.migrate.error.invalidChoice", { message: refused.message })
  if (refused.type === "failed") return MigrateCopy.text("cli.migrate.error.failed", { message: refused.message })
  return MigrateCopy.text("cli.migrate.error.failed", { message: refused.type })
}

const steps: Partial<Record<KiloMigrationRpc.State, MigrateCopy.Key>> = {
  backing_up: "migration.step.backing_up",
  restarting: "migration.step.restarting",
  converting: "migration.step.converting",
  cleaning: "migration.step.cleaning",
}

function step(state: KiloMigrationRpc.State) {
  const key = steps[state]
  return key ? MigrateCopy.text(key) : state
}

/** The progress line of a running move. */
export function progress(status: Status) {
  const label = step(status.state)
  const current = status.progress
  if (!current) return MigrateCopy.text("cli.migrate.progress.step", { step: label })
  if (current.unit === "sessions")
    return MigrateCopy.text("cli.migrate.progress.sessions", { step: label, done: current.done, total: current.total })
  return MigrateCopy.text("cli.migrate.progress.bytes", {
    step: label,
    percent: current.total === 0 ? 100 : Math.floor((current.done / current.total) * 100),
    done: MigrateCopy.size(current.done),
    total: MigrateCopy.size(current.total),
  })
}

export function printReport(report: KiloMigrationRpc.Report, io: Io) {
  io.out(MigrateCopy.text("migration.done"))
  io.out(
    MigrateCopy.text("migration.report.sessions", {
      moved: report.sessions.moved,
      left: report.sessions.left,
      skipped: report.sessions.skipped.length,
    }),
  )
  for (const skipped of report.sessions.skipped)
    io.out(
      `  ${MigrateCopy.text("migration.report.skipped", { session: skipped.title ?? skipped.sessionID, reason: skipped.reason })}`,
    )
  const results = [
    ["converted", "migration.items.converted"],
    ["carried", "migration.items.carried"],
    ["dropped", "migration.items.dropped"],
    ["excluded", "migration.items.excluded"],
    ["failed", "migration.items.failed"],
  ] as const
  for (const [result, key] of results) {
    const items = report.items
      .filter((item) => item.result === result)
      .map((item) => (result === "failed" && item.detail ? `${item.id} (${item.detail})` : item.id))
    if (items.length > 0) io.out(MigrateCopy.text(key, { items: items.join(", ") }))
  }
  if (report.worktrees?.length) io.out(MigrateCopy.text("migration.report.worktrees"))
  for (const worktree of report.worktrees ?? [])
    io.out(
      `  ${MigrateCopy.text("migration.report.worktree", {
        name: worktree.branch ?? path.basename(worktree.path),
        path: worktree.path,
        count: worktree.sessions,
      })}`,
    )
  const backup = report.backup
  for (const aside of backup?.aside ?? []) io.out(MigrateCopy.text("migration.report.backupAside", { path: aside }))
  if (backup?.declined) io.out(MigrateCopy.text("migration.report.backupDeclined"))
  if (backup?.state !== "passed") return io.out(MigrateCopy.text("migration.report.noBackup"))
  io.out(MigrateCopy.text("migration.report.backup", { path: backup.path, size: MigrateCopy.size(backup.bytes ?? 0) }))
  if (backup.outdated) io.out(MigrateCopy.text("migration.report.backupOutdated"))
  restore(backup, io)
}

/** The restore steps: the backup's README with this machine's paths when the backup passed, else the web page. */
function restore(backup: KiloMigrationRpc.Backup | undefined, io: Io) {
  if (backup?.state === "passed")
    return io.out(
      MigrateCopy.text("migration.restore.backup", {
        readme: path.join(backup.path, "README.txt"),
        url: MigrateCopy.restoreUrl,
      }),
    )
  io.out(MigrateCopy.text("migration.restore.web", { url: MigrateCopy.restoreUrl }))
}
