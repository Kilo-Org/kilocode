// The host's welcome card of the move to Kilo v2 (src/migration-welcome.ts): the questions in one Kilo window at a
// time, Start and Not ready, the progress, the report and resume, all through the `kilocode.migration` calls.
import { afterEach, expect, test } from "bun:test"
import { mkdtemp, rm, utimes } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { Hash } from "@opencode/util/hash"
import { createMigrationWatch } from "../src/migration-watch"
import {
  choice,
  createMigrationWelcome,
  explain,
  migrationLease,
  type MigrationApi,
  type MigrationLease,
} from "../src/migration-welcome"
import type { MigrationView } from "../src/shared/migration-state"

type Status = KiloMigrationRpc.Status

const NOW = Date.parse("2026-12-15T12:00:00.000Z")
const DAY = 86_400_000
const cleanup: (() => unknown)[] = []
afterEach(async () => {
  for (const run of cleanup.splice(0).reverse()) await run()
})

function inventory(selected?: number, outside?: number): KiloMigrationRpc.Inventory {
  return {
    state: "pending",
    sessions: { count: 10, oldest: "2026-01-02T00:00:00.000Z", newest: "2026-12-14T00:00:00.000Z", bytes: 4096 },
    ...(selected === undefined ? {} : { selected: { count: selected, bytes: 1 } }),
    items: [
      { id: "alpha", handling: "convert", optional: false },
      { id: "beta", handling: "drop", optional: false },
    ],
    backup: { path: "/backup", bytes: 2048 },
    freeBytes: 1_000_000,
    agentManager: { worktrees: 3, ...(outside === undefined ? {} : { outside }) },
  }
}

const report: KiloMigrationRpc.Report = {
  state: "done",
  completedAt: "2026-12-15T12:01:00.000Z",
  sessions: { moved: 4, left: 6, skipped: [] },
  items: [{ id: "alpha", handling: "convert", result: "converted" }],
  removed: [],
}

/** A fake server: the status the watch reads, and the calls the welcome makes. */
function server(first: Status) {
  const state = {
    status: first,
    starts: [] as KiloMigrationRpc.Choices[],
    resumes: 0,
    resumed: [] as unknown[],
    reports: 0,
    inspects: 0,
  }
  const refusals: { start?: unknown; resume?: unknown; inspect?: unknown } = {}
  const api: MigrationApi = {
    inspect: async (input) => {
      state.inspects++
      if (refusals.inspect) throw refusals.inspect
      if (!input.since) return inventory()
      const days = Math.round((NOW - Date.parse(input.since)) / DAY)
      return days === 14 ? inventory(2, 1) : inventory(5, 2)
    },
    start: async (choices) => {
      if (refusals.start) throw refusals.start
      state.starts.push(choices)
      return { state: "backing_up" }
    },
    resume: async (input) => {
      state.resumes++
      state.resumed.push(input)
      if (refusals.resume) throw refusals.resume
      return { state: "converting" }
    },
    report: async () => {
      state.reports++
      return report
    },
  }
  return { state, refusals, api }
}

function welcome(input: { first: Status; lease?: MigrationLease }) {
  const fake = server(input.first)
  const watch = createMigrationWatch({ status: async () => fake.state.status, log: () => {}, interval: 1 })
  const leases = { taken: 0, released: 0, aborted: 0 }
  const lease: MigrationLease =
    input.lease ??
    (async (options) => {
      options.signal.addEventListener("abort", () => leases.aborted++)
      leases.taken++
      return async () => void leases.released++
    })
  const card = createMigrationWelcome({ watch, api: fake.api, lease, log: () => {}, now: () => NOW, retry: 1 })
  const views: MigrationView[] = []
  card.onChange((view) => views.push(view))
  cleanup.push(
    () => card.dispose(),
    () => watch.dispose(),
  )
  return { card, watch, fake, leases, views }
}

/** Waits for `check` to hold; the watch and the welcome run on short timers. */
async function until(check: () => boolean, label: string) {
  const deadline = Date.now() + 5_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`)
    await Bun.sleep(2)
  }
}

const kind = (view: MigrationView) => (view.phase === "card" ? view.card.kind : view.phase)

test("asks the questions, starts the move, follows it and ends on the report", async () => {
  const run = welcome({ first: { state: "pending" } })
  run.card.start()
  await until(() => kind(run.card.view()) === "ask", "the questions")
  const asked = run.card.view()
  if (asked.phase !== "card" || asked.card.kind !== "ask") throw new Error("not asking")
  expect(run.leases.taken).toBe(1)
  expect(asked.card.step).toBe("sessions")
  expect(asked.card.counts).toEqual({ twoWeeks: 2, month: 5 })
  expect(asked.card.left).toEqual({
    all: { sessions: 0, worktrees: 0 },
    twoWeeks: { sessions: 8, worktrees: 1 },
    month: { sessions: 5, worktrees: 2 },
    none: { sessions: 10, worktrees: 3 },
  })

  run.card.act({ kind: "sessions", value: "twoWeeks" })
  run.card.act({ kind: "back" })
  run.card.act({ kind: "sessions", value: "month" })
  run.card.act({ kind: "backup", value: false })
  const ready = run.card.view()
  if (ready.phase !== "card" || ready.card.kind !== "ask") throw new Error("not asking")
  expect(ready.card.step).toBe("ready")
  expect(ready.card.answers).toEqual({ sessions: "month", left: { sessions: 5, worktrees: 2 }, backup: false })

  // Not ready changes nothing on the server and starts the questions again.
  run.card.act({ kind: "notReady" })
  const again = run.card.view()
  if (again.phase !== "card" || again.card.kind !== "ask") throw new Error("not asking")
  expect(again.card).toMatchObject({ step: "sessions", answers: {}, notReady: true })
  expect(run.fake.state.starts).toEqual([])

  run.card.act({ kind: "sessions", value: "twoWeeks" })
  run.card.act({ kind: "backup", value: true })
  run.card.act({ kind: "start" })
  run.card.act({ kind: "start" })
  await until(() => run.fake.state.starts.length === 1, "start")
  expect(run.fake.state.starts).toEqual([
    { sessions: { kind: "since", since: new Date(NOW - 14 * DAY).toISOString() }, backup: true },
  ])
  // The card waits for the server to confirm, then follows the move.
  expect(run.card.view()).toMatchObject({ phase: "card", busy: true })
  run.fake.state.status = { state: "backing_up", progress: { unit: "bytes", done: 1, total: 4 } }
  await until(() => kind(run.card.view()) === "running", "the progress")
  expect(run.card.view()).toMatchObject({ busy: false })
  expect(run.leases.released).toBe(1)
  run.fake.state.status = { state: "restarting" }
  await until(() => JSON.stringify(run.card.view()).includes("restarting"), "the restart")

  run.fake.state.status = { state: "done" }
  await until(() => kind(run.card.view()) === "done", "the report")
  expect(run.card.view()).toEqual({ phase: "card", card: { kind: "done", report }, busy: false })
  run.card.act({ kind: "continue" })
  expect(run.card.view()).toEqual({ phase: "open" })
  expect(run.views.at(-1)).toEqual({ phase: "open" })
})

test("a machine without v1 data, or already moved, opens the app without a card or a lease", async () => {
  for (const first of [{ state: "no_v1_data" }, { state: "done" }] as Status[]) {
    const run = welcome({ first })
    run.card.start()
    await until(() => run.card.view().phase === "open", "the app")
    expect(run.leases.taken).toBe(0)
    expect(run.fake.state.reports).toBe(0)
    expect(run.views).toEqual([{ phase: "open" }])
  }
})

test("takes no lease until the sidebar asks for the card", async () => {
  const run = welcome({ first: { state: "pending" } })
  run.watch.start()
  await until(() => kind(run.card.view()) === "checking" && run.card.view().phase === "card", "checking")
  await Bun.sleep(20)
  expect(run.leases.taken).toBe(0)
  run.card.start()
  await until(() => kind(run.card.view()) === "ask", "the questions")
  expect(run.leases.taken).toBe(1)
})

test("another window holds the questions: this one waits and follows the move it starts", async () => {
  const lease: MigrationLease = (options) =>
    new Promise((_, reject) => {
      options.onWait()
      options.signal.addEventListener("abort", () => reject(new Error("aborted")))
    })
  const run = welcome({ first: { state: "pending" }, lease })
  run.card.start()
  await until(() => kind(run.card.view()) === "waiting", "waiting")
  run.fake.state.status = { state: "converting", progress: { unit: "sessions", done: 1, total: 4 } }
  await until(() => kind(run.card.view()) === "running", "the progress")
  run.fake.state.status = { state: "done" }
  await until(() => kind(run.card.view()) === "done", "the report")
  expect(run.fake.state.inspects).toBe(0)
})

test("a refused start shows why; another client starting first is not an error", async () => {
  const run = welcome({ first: { state: "pending" } })
  run.card.start()
  await until(() => kind(run.card.view()) === "ask", "the questions")
  run.card.act({ kind: "sessions", value: "all" })
  run.card.act({ kind: "backup", value: false })
  run.fake.refusals.start = { type: "v1_running", message: "v1_running", data: ["kilo (1234)"] }
  run.card.act({ kind: "start" })
  await until(() => {
    const view = run.card.view()
    return view.phase === "card" && view.error !== undefined
  }, "the refusal")
  expect(run.card.view()).toMatchObject({ busy: false, error: { kind: "running", programs: ["kilo (1234)"] } })

  run.fake.refusals.start = { type: "already_started", message: "already_started" }
  run.card.act({ kind: "start" })
  expect(run.card.view()).toMatchObject({ busy: true })
  await until(
    () => run.card.view().phase === "card" && !JSON.stringify(run.card.view()).includes('"busy":true'),
    "settled",
  )
  const view = run.card.view()
  expect(view.phase === "card" ? view.error : "none").toBeUndefined()
})

test("a failed move offers resume; another window resuming first is not an error", async () => {
  const failed: Status = {
    state: "failed",
    error: { code: "x", message: "disk full", during: "converting", resumable: true },
  }
  const run = welcome({ first: failed })
  run.card.start()
  await until(() => kind(run.card.view()) === "failed", "the failure")
  run.fake.refusals.resume = { type: "not_resumable", message: "not_resumable" }
  run.card.act({ kind: "resume" })
  await until(() => run.fake.state.resumes === 1, "resume")
  await Bun.sleep(10)
  const view = run.card.view()
  expect(view.phase === "card" ? view.error : "none").toBeUndefined()
  run.fake.state.status = { state: "converting" }
  await until(() => kind(run.card.view()) === "running", "the progress")
})

test("after a failed backup check the card sends the user's choice with resume", async () => {
  const failed: Status = {
    state: "failed",
    error: {
      code: "backup_outdated",
      message: "outdated",
      during: "backing_up",
      resumable: true,
      backup: { case: "outdated", path: "/m/kilo-legacy-v1", updated: 2, backedUpAt: "2026-12-10T10:00:00.000Z" },
    },
  }
  const run = welcome({ first: failed })
  run.card.start()
  await until(() => kind(run.card.view()) === "failed", "the failure")
  run.card.act({ kind: "resume", backup: "keep" })
  await until(() => run.fake.state.resumes === 1, "resume")
  expect(run.fake.state.resumed).toEqual([{ backup: "keep" }])
})

test("a move bound to another store shows the read-only card", async () => {
  const run = welcome({ first: { state: "backing_up", elsewhere: { store: "/m/kilo.db" } } })
  run.card.start()
  await until(() => kind(run.card.view()) === "elsewhere", "the read-only card")
  expect(run.fake.state.inspects).toBe(0)
})

test("a finished move elsewhere stays read-only and takes no lease", async () => {
  const run = welcome({ first: { state: "done", elsewhere: { store: "other.db" } } })
  run.card.start()
  await until(() => kind(run.card.view()) === "elsewhere", "read-only")
  expect(run.leases.taken).toBe(0)
})

test("a failed lease is retried without a new status and errors clear on progress", async () => {
  let attempts = 0
  const run = welcome({ first: { state: "pending" }, lease: async () => {
    if (++attempts === 1) throw new Error("lease unavailable")
    return async () => {}
  } })
  run.card.start()
  await until(() => kind(run.card.view()) === "ask", "retry")
  expect(attempts).toBe(2)
  run.fake.state.status = { state: "failed" }
  await until(() => kind(run.card.view()) === "failed", "failure")
  run.fake.refusals.resume = new Error("refused")
  run.card.act({ kind: "resume" })
  await until(() => run.views.some((view) => view.phase === "card" && !!view.error && view.card.kind === "failed"), "refusal")
  run.fake.state.status = { state: "converting" }
  await until(() => kind(run.card.view()) === "running", "progress")
  const next = run.card.view()
  expect(next.phase === "card" && next.error).toBeUndefined()
})

test("asks again when inspect fails while the server is away", async () => {
  const run = welcome({ first: { state: "pending" } })
  run.fake.refusals.inspect = new Error("socket closed")
  run.card.start()
  await until(() => run.fake.state.inspects >= 6, "a second try")
  expect(kind(run.card.view())).toBe("checking")
  run.fake.refusals.inspect = undefined
  await until(() => kind(run.card.view()) === "ask", "the questions")
})

test("the card waits for a two-minute heartbeat and recovers a stale welcome lease", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kilo-migration-lease-"))
  cleanup.push(() => rm(dir, { recursive: true, force: true }))
  const heartbeat = path.join(dir, Hash.fast("kilo-migration-welcome") + ".lock", "heartbeat")
  await Bun.write(heartbeat, "")
  const recent = new Date(Date.now() - 120_000)
  await utimes(heartbeat, recent, recent)
  const run = welcome({ first: { state: "pending" }, lease: migrationLease(dir, { maxDelayMs: 20 }) })
  run.card.start()
  await until(() => kind(run.card.view()) === "waiting", "waiting for the holder")
  const stale = new Date(Date.now() - 660_000)
  await utimes(heartbeat, stale, stale)
  await until(() => kind(run.card.view()) === "ask", "taking over the stale lease")
})

test("two windows take turns on the lease the TUI uses", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kilo-migration-lease-"))
  cleanup.push(() => rm(dir, { recursive: true, force: true }))
  const first = welcome({ first: { state: "pending" }, lease: migrationLease(dir, { maxDelayMs: 20 }) })
  first.card.start()
  await until(() => kind(first.card.view()) === "ask", "the first window's questions")
  const second = welcome({ first: { state: "pending" }, lease: migrationLease(dir, { maxDelayMs: 20 }) })
  second.card.start()
  await until(() => kind(second.card.view()) === "waiting", "the second window waiting")
  first.card.dispose()
  await until(() => kind(second.card.view()) === "ask", "the second window taking over")
})

test("turns a session pick into the server's choice and a refusal into words", () => {
  expect(choice("all", NOW)).toEqual({ kind: "all" })
  expect(choice("none", NOW)).toEqual({ kind: "none" })
  expect(choice("month", NOW)).toEqual({ kind: "since", since: new Date(NOW - 30 * DAY).toISOString() })
  expect(explain({ type: "insufficient_space", message: "", data: { required: 2, available: 1 } })).toEqual({
    kind: "space",
    required: 2,
    available: 1,
  })
  expect(explain({ type: "invalid_choice", message: "bad" })).toEqual({ kind: "invalidChoice", message: "bad" })
  expect(explain({ type: "rpc.unavailable", message: "" })).toEqual({ kind: "lost" })
  expect(explain(new Error("boom"))).toEqual({ kind: "failed", message: "boom" })
  expect(explain({ type: "no_v1_data", message: "" })).toBeUndefined()
})
