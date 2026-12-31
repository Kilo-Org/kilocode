// `kilo migrate` (./src/migrate): the flow against a scripted server, so every branch runs without timing; the real
// command on a throwaway machine is in migrate-cli.test.ts.
import { expect, test } from "bun:test"
import type { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { MigrateChoice } from "../src/migrate/choice"
import { MigrateCopy } from "@kilocode/kilo-i18n/migration"
import path from "node:path"
import { MigrateFlow } from "../src/migrate/flow"

type Status = KiloMigrationRpc.Status
const NOW = Date.parse("2026-12-14T12:00:00.000Z")

const inventory = (state: KiloMigrationRpc.State = "pending"): KiloMigrationRpc.Inventory => ({
  state,
  sessions: { count: 12, oldest: "2026-01-02T00:00:00.000Z", newest: "2026-12-10T00:00:00.000Z", bytes: 2048 },
  items: [
    { id: "sessions", handling: "convert", count: 12, optional: false },
    { id: "settings", handling: "carry", count: 1, optional: false },
    { id: "mcp-auth", handling: "drop", optional: false },
  ],
  backup: { path: "/m/data/kilo-legacy-v1", bytes: 4096 },
  freeBytes: 1024 ** 3,
})

const report: KiloMigrationRpc.Report = {
  state: "done",
  completedAt: "2026-12-14T12:01:00.000Z",
  sessions: { moved: 11, left: 0, skipped: [{ sessionID: "ses_bad", title: "Broken", reason: "bad part" }] },
  items: [
    { id: "sessions", handling: "convert", result: "converted", count: 12 },
    { id: "settings", handling: "carry", result: "carried" },
    { id: "tui-config", handling: "convert", result: "failed", detail: "unreadable" },
  ],
  // The skipped session sat in an Agent Manager worktree.
  worktrees: [{ project: "/w", path: "/w/.kilo/worktrees/feature", branch: "feature", sessions: 1 }],
  backup: { path: "/m/data/kilo-legacy-v1", state: "passed", files: 3, bytes: 4096 },
  removed: [],
}

/**
 * A scripted server: `statuses` are the answers to `status`, one per call (the last repeats); an entry that is an
 * Error is thrown instead. Calls are recorded.
 */
function server(input: {
  statuses: (Status | Error)[]
  start?: Status | Error
  resume?: Status | Error
  inspect?: (since?: string) => KiloMigrationRpc.Inventory
}) {
  const calls: { method: string; input?: unknown }[] = []
  const queue = [...input.statuses]
  const answer = <A>(value: A | Error) => (value instanceof Error ? Promise.reject(value) : Promise.resolve(value))
  const api: MigrateFlow.Api = {
    inspect: async (request) => {
      calls.push({ method: "inspect", input: request })
      return input.inspect?.(request.since) ?? inventory()
    },
    status: () => {
      calls.push({ method: "status" })
      const next = queue.length > 1 ? queue.shift() : queue[0]
      return answer(next ?? new Error("no status"))
    },
    start: (request) => {
      calls.push({ method: "start", input: request })
      return answer(input.start ?? { state: "restarting" })
    },
    resume: (request) => {
      calls.push({ method: "resume", input: request })
      return answer(input.resume ?? { state: "converting" })
    },
    report: async () => {
      calls.push({ method: "report" })
      return report
    },
  }
  return { api, calls, methods: () => calls.map((call) => call.method) }
}

/** A terminal with a fake clock; `answers` are given to the questions in order (undefined cancels). */
function terminal(answers?: (string | boolean | undefined)[]) {
  const lines: { kind: "out" | "warn" | "error" | "progress"; text: string }[] = []
  const asked: string[] = []
  const clock = { now: NOW }
  const next = () => answers?.shift()
  const io: MigrateFlow.Io = {
    out: (text) => lines.push({ kind: "out", text }),
    warn: (text) => lines.push({ kind: "warn", text }),
    error: (text) => lines.push({ kind: "error", text }),
    progress: (text) => lines.push({ kind: "progress", text }),
    ask: answers
      ? {
          select: async (message, options) => {
            asked.push(message, ...options.map((option) => option.label))
            const value = next()
            return typeof value === "string" ? value : undefined
          },
          text: async (message, validate) => {
            asked.push(message)
            const value = next()
            if (typeof value !== "string") return undefined
            expect(validate(value)).toBeUndefined()
            return value
          },
          confirm: async (message) => {
            asked.push(message)
            const value = next()
            return typeof value === "boolean" ? value : undefined
          },
        }
      : undefined,
    sleep: async (ms) => {
      clock.now += ms
    },
    now: () => clock.now,
  }
  const text = (kind?: string) =>
    lines
      .filter((line) => kind === undefined || line.kind === kind)
      .map((line) => line.text)
      .join("\n")
  return { io, lines, asked, text }
}

const flags = (value: Partial<MigrateFlow.Flags> = {}): MigrateFlow.Flags => ({ yes: false, ...value })
const run = (api: MigrateFlow.Api, value: MigrateFlow.Flags, io: MigrateFlow.Io) =>
  MigrateFlow.migrate(api, value, io, { patience: 10_000, interval: 500 })

test("--sessions takes all, none, a duration or a past date, as the session choice the contract takes", () => {
  expect(MigrateChoice.sessions("all", NOW)).toEqual({ kind: "all" })
  expect(MigrateChoice.sessions("NONE", NOW)).toEqual({ kind: "none" })
  expect(MigrateChoice.sessions("14d", NOW)).toEqual({ kind: "since", since: "2026-11-30T12:00:00.000Z" })
  expect(MigrateChoice.sessions("2w", NOW)).toEqual({ kind: "since", since: "2026-11-30T12:00:00.000Z" })
  expect(MigrateChoice.sessions("36h", NOW)).toEqual({ kind: "since", since: "2026-12-13T00:00:00.000Z" })
  expect(MigrateChoice.sessions("2026-10-27", NOW)).toEqual({ kind: "since", since: "2026-10-27T00:00:00.000Z" })
  for (const value of ["", "14", "0d", "14x", "200000w", "100000000w", "yesterday", "2027-01-01", "2026-13-45"])
    expect(MigrateChoice.sessions(value, NOW)).toBeUndefined()
  expect(MigrateFlow.parse({ sessions: "soon", yes: true }, NOW)).toEqual({
    error: MigrateCopy.text("cli.migrate.invalidPeriod", { value: "soon" }),
  })
  expect(MigrateFlow.parse({ sessions: "none", backup: false, yes: true }, NOW)).toEqual({
    flags: { sessions: { kind: "none" }, backup: false, yes: true },
  })
})

test("a machine without v1 data has nothing to move", async () => {
  const fake = server({ statuses: [{ state: "no_v1_data" }] })
  const out = terminal()
  expect(await run(fake.api, flags({ yes: true }), out.io)).toBe(0)
  expect(out.text()).toBe(MigrateCopy.text("cli.migrate.noData"))
  expect(fake.methods()).toEqual(["status"])
})

test("--yes needs an explicit session choice and an explicit backup choice, and without a terminal so does any run", async () => {
  const cases = [
    [flags({ yes: true, backup: true }), "cli.migrate.needsSessions"],
    [flags({ yes: true, sessions: { kind: "all" } }), "cli.migrate.needsBackup"],
    [flags({ sessions: { kind: "all" }, backup: true }), "cli.migrate.needsTerminal"],
  ] as const
  for (const [value, key] of cases) {
    const fake = server({ statuses: [{ state: "pending" }] })
    const out = terminal()
    expect(await run(fake.api, value, out.io)).toBe(1)
    expect(out.text("error")).toBe(MigrateCopy.text(key, { command: "kilo migrate" }))
    expect(fake.methods()).toEqual(["status"])
  }
})

test("with flags and --yes it starts the move, waits through the restart, prints progress and the report", async () => {
  const away = new MigrateFlow.Retry("away")
  const fake = server({
    statuses: [
      new MigrateFlow.Retry("unavailable"),
      { state: "pending" },
      { state: "backing_up", progress: { unit: "bytes", done: 1024, total: 4096 } },
      { state: "restarting" },
      away,
      away,
      new MigrateFlow.Retry("unavailable"),
      { state: "converting", progress: { unit: "sessions", done: 5, total: 12 } },
      { state: "converting", progress: { unit: "sessions", done: 5, total: 12 } },
      { state: "done" },
    ],
    start: { state: "backing_up" },
  })
  const out = terminal()
  const code = await run(fake.api, flags({ yes: true, sessions: { kind: "all" }, backup: true }), out.io)
  expect(code).toBe(0)
  expect(fake.calls.find((call) => call.method === "start")?.input).toEqual({
    choices: { sessions: { kind: "all" }, backup: true },
    client: "cli",
  })
  expect(out.text("warn")).toContain(MigrateCopy.text("migration.warning.clients"))
  expect(out.text("warn")).toContain(MigrateCopy.text("migration.warning.update"))
  // All sessions with a backup: nothing is left behind and the move can be undone.
  expect(out.text("warn")).not.toContain(MigrateCopy.text("migration.warning.leftInBackup"))
  expect(out.text("warn")).not.toContain(MigrateCopy.text("migration.warning.noBackup"))
  expect(out.text("progress").split("\n")).toEqual([
    // The status `start` answers with, before the backup reports its first bytes.
    MigrateCopy.text("cli.migrate.progress.step", { step: MigrateCopy.text("migration.step.backing_up") }),
    MigrateCopy.text("cli.migrate.progress.bytes", {
      step: MigrateCopy.text("migration.step.backing_up"),
      percent: 25,
      done: "1 KB",
      total: "4 KB",
    }),
    MigrateCopy.text("cli.migrate.progress.step", { step: MigrateCopy.text("migration.step.restarting") }),
    MigrateCopy.text("cli.migrate.progress.sessions", {
      step: MigrateCopy.text("migration.step.converting"),
      done: 5,
      total: 12,
    }),
  ])
  const printed = out.text("out")
  expect(printed).toContain(MigrateCopy.text("migration.done"))
  expect(printed).toContain(MigrateCopy.text("migration.report.sessions", { moved: 11, left: 0, skipped: 1 }))
  expect(printed).toContain(MigrateCopy.text("migration.report.skipped", { session: "Broken", reason: "bad part" }))
  expect(printed).toContain(MigrateCopy.text("migration.items.failed", { items: "tui-config (unreadable)" }))
  expect(printed).toContain(MigrateCopy.text("migration.report.worktrees"))
  expect(printed).toContain(
    MigrateCopy.text("migration.report.worktree", { name: "feature", path: "/w/.kilo/worktrees/feature", count: 1 }),
  )
  expect(printed).toContain(
    MigrateCopy.text("migration.restore.backup", {
      readme: path.join("/m/data/kilo-legacy-v1", "README.txt"),
      url: MigrateCopy.restoreUrl,
    }),
  )
})

test("in a terminal it shows what it found, asks the questions, and Not ready changes nothing", async () => {
  const fake = server({
    statuses: [{ state: "pending" }],
    inspect: (since) => ({
      ...inventory(),
      ...(since ? { selected: { count: since < "2026-11-20" ? 7 : 3, bytes: 1 } } : {}),
      agentManager: { worktrees: 2, ...(since ? { outside: since < "2026-11-20" ? 1 : 2 } : {}) },
    }),
  })
  const out = terminal(["14d", false, false])
  expect(await run(fake.api, flags(), out.io)).toBe(0)
  expect(fake.methods()).not.toContain("start")
  expect(out.asked).toContain(MigrateCopy.text("cli.migrate.ask.sessions.all", { count: 12 }))
  expect(out.asked).toContain(MigrateCopy.text("cli.migrate.ask.sessions.twoWeeks", { count: 3 }))
  expect(out.asked).toContain(MigrateCopy.text("cli.migrate.ask.sessions.month", { count: 7 }))
  expect(out.asked).toContain(MigrateCopy.text("cli.migrate.ask.backup", { size: "4 KB", free: "1 GB" }))
  expect(out.asked.at(-1)).toBe(MigrateCopy.text("cli.migrate.ask.ready"))
  const printed = out.text("out")
  expect(printed).toContain(
    MigrateCopy.text("cli.migrate.found.sessions", {
      count: 12,
      oldest: "2026-01-02",
      newest: "2026-12-10",
      size: "2 KB",
    }),
  )
  expect(printed).toContain(MigrateCopy.text("cli.migrate.found.convert", { items: "sessions" }))
  expect(printed).toContain(MigrateCopy.text("migration.items.dropped", { items: "mcp-auth" }))
  // Some sessions and no backup: the user is told both what is lost and that there is no way back.
  expect(out.text("warn")).toContain(MigrateCopy.text("migration.warning.leftLost"))
  // Both Agent Manager worktrees hold a session outside the last 2 weeks: the count shows before Ready.
  expect(out.text("warn")).toContain(MigrateCopy.text("migration.warning.worktrees", { count: 2 }))
  expect(out.text("warn")).toContain(MigrateCopy.text("migration.warning.noBackup"))
  expect(out.text("warn")).toContain(MigrateCopy.text("migration.warning.clients"))
  expect(printed).toContain(MigrateCopy.text("cli.migrate.notReady", { command: "kilo migrate" }))
})

test("another period is typed in, and Ready starts the move with it", async () => {
  const fake = server({ statuses: [{ state: "pending" }, { state: "done" }] })
  const out = terminal(["period", "2026-10-27", true, true])
  expect(await run(fake.api, flags(), out.io)).toBe(0)
  expect(fake.calls.find((call) => call.method === "start")?.input).toEqual({
    choices: { sessions: { kind: "since", since: "2026-10-27T00:00:00.000Z" }, backup: true },
    client: "cli",
  })
  expect(out.text("warn")).toContain(MigrateCopy.text("migration.warning.leftInBackup"))
})

test("a cancelled question changes nothing and exits with 130", async () => {
  const fake = server({ statuses: [{ state: "pending" }] })
  expect(await run(fake.api, flags(), terminal([undefined]).io)).toBe(130)
  expect(fake.methods()).not.toContain("start")
})

test("a failed move offers resume once; a second failure prints the resume hint and the restore steps", async () => {
  const failed = (during: KiloMigrationRpc.State): Status => ({
    state: "failed",
    error: { code: "boom", message: "it broke", during, resumable: true },
  })
  const fake = server({ statuses: [failed("converting"), { state: "converting" }, failed("converting")] })
  const out = terminal([true])
  expect(await run(fake.api, flags(), out.io)).toBe(1)
  expect(fake.methods().filter((method) => method === "resume")).toHaveLength(1)
  expect(out.asked).toEqual([MigrateCopy.text("cli.migrate.ask.resume")])
  expect(out.text("error")).toContain(
    MigrateCopy.text("migration.failed", { step: MigrateCopy.text("migration.step.converting"), message: "it broke" }),
  )
  expect(out.text("out")).toContain(
    MigrateCopy.text("cli.migrate.resume.hint", { command: "kilo migrate", yes: "kilo migrate --yes" }),
  )
  expect(out.text("out")).toContain(MigrateCopy.text("migration.restore.web", { url: MigrateCopy.restoreUrl }))
})

test("--yes resumes a failed move without asking; without a terminal it only says how to resume", async () => {
  const failed: Status = {
    state: "failed",
    error: { code: "backup_folder_exists", message: "in the way", during: "backing_up", resumable: true },
    backup: { path: "/m/data/kilo-legacy-v1", state: "failed" },
  }
  const resumed = server({ statuses: [failed, { state: "done" }], resume: { state: "backing_up" } })
  expect(await run(resumed.api, flags({ yes: true }), terminal().io)).toBe(0)
  expect(resumed.methods()).toContain("resume")

  const asked = server({ statuses: [failed] })
  const out = terminal()
  expect(await run(asked.api, flags(), out.io)).toBe(1)
  expect(asked.methods()).not.toContain("resume")
  expect(out.text("out")).toContain(MigrateCopy.text("migration.restore.web", { url: MigrateCopy.restoreUrl }))
})

test("a failed backup check names what it found and lets the user choose; --yes never chooses", async () => {
  const damaged: Status = {
    state: "failed",
    error: {
      code: "backup_damaged",
      message: "damaged",
      during: "backing_up",
      resumable: true,
      backup: { case: "damaged", path: "/m/data/kilo-legacy-v1", files: ["data/kilo.db.tar.gz"] },
    },
    backup: { path: "/m/data/kilo-legacy-v1", state: "passed" },
  }
  // In a terminal: the details, then the three choices, recommended first; the choice reaches the server.
  const fake = server({ statuses: [damaged, { state: "done" }], resume: { state: "backing_up" } })
  const out = terminal(["new"])
  expect(await run(fake.api, flags(), out.io)).toBe(0)
  expect(out.text("error")).toContain(MigrateCopy.text("migration.backup.damaged", { path: "/m/data/kilo-legacy-v1" }))
  expect(out.text("error")).toContain(MigrateCopy.text("migration.backup.files", { files: "data/kilo.db.tar.gz" }))
  expect(out.asked).toEqual([
    MigrateCopy.text("cli.migrate.ask.backupChoice"),
    MigrateCopy.text("migration.backup.choice.new"),
    MigrateCopy.text("migration.backup.choice.retry"),
    MigrateCopy.text("migration.backup.choice.none"),
  ])
  expect(fake.calls.find((call) => call.method === "resume")?.input).toEqual({ backup: "new" })

  // "I'll fix it, then retry" resumes without a choice: the server checks again.
  const retry = server({ statuses: [damaged, { state: "done" }], resume: { state: "backing_up" } })
  expect(await run(retry.api, flags(), terminal(["retry"]).io)).toBe(0)
  expect(retry.calls.find((call) => call.method === "resume")?.input).toEqual({})

  // An out-of-date backup offers a new one or keeping it, with the conversations updated since.
  const outdated: Status = {
    ...damaged,
    error: {
      ...damaged.error!,
      code: "backup_outdated",
      backup: { case: "outdated", path: "/m/data/kilo-legacy-v1", updated: 3, backedUpAt: "2026-12-10T10:00:00.000Z" },
    },
  }
  const old = server({ statuses: [outdated, { state: "done" }], resume: { state: "backing_up" } })
  const seen = terminal(["keep"])
  expect(await run(old.api, flags(), seen.io)).toBe(0)
  expect(seen.text("out")).toContain(MigrateCopy.text("migration.backup.updated", { count: 3 }))
  expect(seen.asked.slice(1)).toEqual([
    MigrateCopy.text("migration.backup.choice.new"),
    MigrateCopy.text("migration.backup.choice.keep"),
  ])
  expect(old.calls.find((call) => call.method === "resume")?.input).toEqual({ backup: "keep" })

  // A script stops, says how to choose, and never resumes.
  const script = server({ statuses: [damaged] })
  const printed = terminal()
  expect(await run(script.api, flags({ yes: true }), printed.io)).toBe(1)
  expect(script.methods()).not.toContain("resume")
  expect(printed.text("out")).toContain(MigrateCopy.text("cli.migrate.backupChoice.hint", { command: "kilo migrate" }))

  // A backup of another store can't be resumed: the details, the line that says so, and the restore steps.
  const wrong: Status = {
    ...damaged,
    error: {
      ...damaged.error!,
      code: "backup_wrong",
      resumable: false,
      backup: { case: "wrong", path: "/m/data/kilo-legacy-v1", expected: "/m/data/kilo.db", found: "/m/data/kilo-local.db" },
    },
  }
  const stopped = terminal(["new"])
  expect(await run(server({ statuses: [wrong] }).api, flags(), stopped.io)).toBe(1)
  expect(stopped.text("error")).toContain(MigrateCopy.text("migration.notResumable"))
  expect(stopped.asked).toEqual([])
})

test("the report says when the user kept an out-of-date backup, continued without one, or set one aside", () => {
  const out = terminal()
  MigrateFlow.printReport(
    { ...report, backup: { ...report.backup!, outdated: true, aside: ["/m/data/kilo-legacy-v1-set-aside-20261217-101010"] } },
    out.io,
  )
  expect(out.text()).toContain(MigrateCopy.text("migration.report.backupOutdated"))
  expect(out.text()).toContain(
    MigrateCopy.text("migration.report.backupAside", { path: "/m/data/kilo-legacy-v1-set-aside-20261217-101010" }),
  )
  const declined = terminal()
  MigrateFlow.printReport({ ...report, backup: { path: "/m/data/kilo-legacy-v1", state: "skipped", declined: true } }, declined.io)
  expect(declined.text()).toContain(MigrateCopy.text("migration.report.backupDeclined"))
  expect(declined.text()).toContain(MigrateCopy.text("migration.report.noBackup"))
})

test("a move bound to another store is only named, and nothing is called", async () => {
  const fake = server({ statuses: [{ state: "converting", elsewhere: { store: "/m/data/kilo.db" } }] })
  const out = terminal([true])
  expect(await run(fake.api, flags({ yes: true }), out.io)).toBe(1)
  expect(out.text()).toContain(MigrateCopy.text("migration.elsewhere"))
  expect(fake.methods()).toEqual(["status"])
})

test("a move that is already running is followed to its report", async () => {
  const fake = server({ statuses: [{ state: "converting" }, { state: "done" }] })
  const out = terminal()
  expect(await run(fake.api, flags(), out.io)).toBe(0)
  expect(out.text("out")).toContain(MigrateCopy.text("cli.migrate.running"))
  expect(fake.methods()).not.toContain("start")
  expect(fake.methods()).toContain("report")
})

test("start's refusals are explained, and another client that started first is followed", async () => {
  const yes = flags({ yes: true, sessions: { kind: "all" }, backup: true })
  const running = server({
    statuses: [{ state: "pending" }],
    start: new MigrateFlow.Refused({ type: "v1_running", programs: ["Kilo (42)"] }),
  })
  const out = terminal()
  expect(await run(running.api, yes, out.io)).toBe(1)
  expect(out.text("error")).toBe(
    `${MigrateCopy.text("cli.migrate.error.running", { command: "kilo migrate" })}\n  Kilo (42)`,
  )

  const space = server({
    statuses: [{ state: "pending" }],
    start: new MigrateFlow.Refused({ type: "insufficient_space", required: 2 * 1024 ** 3, available: 1024 ** 3 }),
  })
  const full = terminal()
  expect(await run(space.api, yes, full.io)).toBe(1)
  expect(full.text("error")).toBe(MigrateCopy.text("cli.migrate.error.space", { required: "2 GB", available: "1 GB" }))

  const raced = server({
    statuses: [{ state: "pending" }, { state: "converting" }, { state: "done" }],
    start: new MigrateFlow.Refused({ type: "already_started" }),
  })
  expect(await run(raced.api, yes, terminal().io)).toBe(0)
  expect(raced.methods()).toContain("report")
})

test("a server that never loads the migration plugin, or stays away, ends with a message after the wait", async () => {
  const unloaded = server({ statuses: [new MigrateFlow.Retry("unavailable")] })
  const out = terminal()
  expect(await run(unloaded.api, flags(), out.io)).toBe(1)
  expect(out.text("error")).toBe(MigrateCopy.text("cli.migrate.error.unavailable"))

  const gone = server({ statuses: [{ state: "converting" }, new MigrateFlow.Retry("away")] })
  const lost = terminal()
  expect(await run(gone.api, flags(), lost.io)).toBe(1)
  expect(lost.text("error")).toBe(MigrateCopy.text("cli.migrate.error.lost", { command: "kilo migrate" }))
})

test("byte counts read as people write them", () => {
  expect([0, 512, 1024, 1536, 10 * 1024 ** 2, 150 * 1024 ** 3].map(MigrateCopy.size)).toEqual([
    "0 B",
    "512 B",
    "1 KB",
    "1.5 KB",
    "10 MB",
    "150 GB",
  ])
})
