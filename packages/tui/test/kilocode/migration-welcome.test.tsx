/** @jsxImportSource @opentui/solid */
// The TUI's move to Kilo v2 (src/kilocode/migration): the flow against a scripted server, the screens, and the
// wrapper that keeps the app (and its prompt history) unmounted until the move is done.
import { testRender } from "@opentui/solid"
import type { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { ClientError } from "@opencode/client"
import { expect, test } from "bun:test"
import { mkdir, utimes } from "node:fs/promises"
import { Hash } from "@opencode/util/hash"
import path from "node:path"
import { createRoot, createSignal, onMount } from "solid-js"
import { ConfigProvider } from "../../src/config"
import { ClientProvider } from "../../src/context/client"
import { ExitProvider } from "../../src/context/exit"
import { Keymap } from "../../src/context/keymap"
import { ThemeProvider } from "../../src/context/theme"
import { MigrationApi } from "../../src/kilocode/migration/api"
import { MigrationCopy } from "@kilocode/kilo-i18n/migration"
import { MigrationFlow } from "../../src/kilocode/migration/flow"
import {
  KiloMigrationWelcome,
  Welcome,
  checkLines,
  progressLine,
  reportLines,
  warnings,
} from "../../src/kilocode/migration/welcome"
import { PromptHistoryProvider } from "../../src/prompt/history"
import { FrecencyProvider } from "../../src/prompt/frecency"
import { emptyThemeSource, tmpdir } from "../fixture/fixture"
import { createApi, createEventStream, createFetch, json } from "../fixture/tui-client"
import { TestTuiContexts } from "../fixture/tui-environment"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"

type Status = KiloMigrationRpc.Status

const inventory = (selected?: number): KiloMigrationRpc.Inventory => ({
  state: "pending",
  sessions: { count: 12, oldest: "2026-01-02T00:00:00.000Z", newest: "2026-12-10T00:00:00.000Z", bytes: 2048 },
  items: [],
  backup: { path: "/m/data/kilo-legacy-v1", bytes: 4096 },
  freeBytes: 1024 ** 3,
  ...(selected === undefined ? {} : { selected: { count: selected, bytes: 1 } }),
  // Two Agent Manager worktrees hold v1 sessions; the longer window keeps one of them whole.
  agentManager: { worktrees: 2, ...(selected === undefined ? {} : { outside: selected === 7 ? 1 : 2 }) },
})

const report: KiloMigrationRpc.Report = {
  state: "done",
  completedAt: "2026-12-14T12:01:00.000Z",
  sessions: { moved: 11, left: 1, skipped: [{ sessionID: "ses_bad", title: "Broken", reason: "bad part" }] },
  items: [
    { id: "settings", handling: "carry", result: "carried" },
    { id: "tui-config", handling: "convert", result: "failed", detail: "unreadable" },
  ],
  worktrees: [{ project: "/w", path: "/w/.kilo/worktrees/feature", branch: "feature", sessions: 1 }],
  backup: { path: "/m/data/kilo-legacy-v1", state: "passed", files: 3, bytes: 4096 },
  removed: [],
}

/** A scripted server whose status the test sets; calls are recorded. */
function server(first: Status | Error) {
  const state = { status: first, calls: [] as { method: string; input?: unknown }[] }
  const refusals: { start?: Error; resume?: Error } = {}
  const answer = <A,>(value: A | Error) => (value instanceof Error ? Promise.reject(value) : Promise.resolve(value))
  const api: MigrationApi.Api = {
    status: () => {
      state.calls.push({ method: "status" })
      return answer(state.status)
    },
    inspect: async (input) => {
      state.calls.push({ method: "inspect", input })
      return inventory(input.since ? (input.since < "2026-11-20" ? 7 : 3) : undefined)
    },
    start: async (input) => {
      state.calls.push({ method: "start", input })
      if (refusals.start) throw refusals.start
      state.status = { state: "backing_up" }
      return state.status
    },
    resume: async (input) => {
      state.calls.push({ method: "resume", input })
      if (refusals.resume) throw refusals.resume
      state.status = { state: "converting" }
      return state.status
    },
    report: async () => report,
  }
  return { api, state, refusals }
}

const statusReads = (fake: ReturnType<typeof server>) =>
  fake.state.calls.filter((call) => call.method === "status").length

const refused = (type: string, data?: unknown) => Object.assign(new Error(type), { type, message: type, data })

/** A lease that waits until `free` resolves. */
function lease(free: Promise<void> = Promise.resolve()) {
  const held = { count: 0, released: 0 }
  const take: MigrationFlow.Lease = async (input) => {
    const ready = await Promise.race([free.then(() => true), Promise.resolve(false)])
    if (!ready) input.onWait()
    await free
    held.count++
    return async () => {
      held.released++
    }
  }
  return { take, held }
}

async function until(fn: () => boolean, timeout = 5000) {
  const start = Date.now()
  while (!fn()) {
    if (Date.now() - start > timeout) throw new Error("timed out waiting for condition")
    await Bun.sleep(5)
  }
}

function flowOf(api: MigrationApi.Api, take: MigrationFlow.Lease, onMoved = () => {}) {
  return createRoot((dispose) => ({
    flow: MigrationFlow.create({
      api,
      lease: take,
      onMoved,
      interval: 1,
      now: () => Date.parse("2026-12-14T12:00:00Z"),
    }),
    dispose,
  }))
}

test("the window that holds the lease asks the questions with each window's count; the others wait", async () => {
  const fake = server({ state: "pending" })
  const release = Promise.withResolvers<void>()
  const queue = lease(release.promise)
  const { flow, dispose } = flowOf(fake.api, queue.take)
  await until(() => flow.phase().kind === "waiting")
  expect(fake.state.calls.some((call) => call.method === "inspect")).toBe(false)
  release.resolve()
  await until(() => flow.phase().kind === "ask")
  const phase = flow.phase()
  if (phase.kind !== "ask") throw new Error("not asking")
  expect(phase.step).toBe("sessions")
  expect(phase.counts).toEqual({ twoWeeks: 3, month: 7 })
  expect(phase.left).toEqual({ twoWeeks: { sessions: 9, worktrees: 2 }, month: { sessions: 5, worktrees: 1 } })
  dispose()
  expect(queue.held.released).toBe(1)
})

test("another window starting cancels a waiter and releases a late lease", async () => {
  const fake = server({ state: "pending" })
  const free = Promise.withResolvers<void>()
  const queue = lease(free.promise)
  const cancelled = Promise.withResolvers<void>()
  const { flow, dispose } = flowOf(fake.api, (input) => {
    input.signal.addEventListener("abort", () => cancelled.resolve())
    return queue.take(input)
  })
  await until(() => flow.phase().kind === "waiting")
  fake.state.status = { state: "converting" }
  await cancelled.promise
  free.resolve()
  await until(() => queue.held.released === 1)
  expect(flow.phase().kind).toBe("running")
  expect(fake.state.calls.map((call) => call.method)).not.toContain("inspect")
  dispose()
  expect(queue.held.released).toBe(1)
})

test("answers go forward and back, and start sends the choices", async () => {
  const fake = server({ state: "pending" })
  const { flow, dispose } = flowOf(fake.api, lease().take)
  await until(() => flow.phase().kind === "ask")
  flow.answer({ sessions: { kind: "none" } })
  expect(flow.phase()).toMatchObject({ step: "backup", answers: { sessions: { kind: "none" } } })
  flow.answer({ backup: false })
  expect(flow.phase()).toMatchObject({ step: "ready" })
  flow.back()
  expect(flow.phase()).toMatchObject({ step: "backup", answers: { sessions: { kind: "none" } } })
  flow.back()
  expect(flow.phase()).toMatchObject({ step: "sessions", answers: {} })
  flow.answer({ sessions: { kind: "all" } })
  flow.answer({ backup: true })
  await flow.start()
  expect(fake.state.calls.find((call) => call.method === "start")?.input).toEqual({
    choices: { sessions: { kind: "all" }, backup: true },
  })
  await until(() => flow.phase().kind === "running")
  dispose()
})

test("the flow waits through the restart, then shows the report, and Continue hands over to the app", async () => {
  const fake = server({ state: "converting", progress: { unit: "sessions", done: 5, total: 12 } })
  const moved = { count: 0 }
  const { flow, dispose } = flowOf(fake.api, lease().take, () => moved.count++)
  await until(() => flow.phase().kind === "running")
  fake.state.status = new ClientError("Transport", { cause: new Error("ECONNREFUSED") })
  await until(() => flow.away())
  fake.state.status = Object.assign(new Error("rpc"), { type: "rpc.unavailable", message: "not loaded" })
  await Bun.sleep(20)
  expect(flow.away()).toBe(true)
  fake.state.status = { state: "done" }
  await until(() => flow.phase().kind === "done")
  expect(flow.away()).toBe(false)
  flow.finish()
  expect(moved.count).toBe(1)
  dispose()
})

test("a failed move offers resume; a machine without v1 data goes straight to the app", async () => {
  const fake = server({
    state: "failed",
    error: { code: "x", message: "it broke", during: "backing_up", resumable: true },
  })
  const { flow, dispose } = flowOf(fake.api, lease().take)
  await until(() => flow.phase().kind === "failed")
  await flow.resume()
  expect(fake.state.calls.some((call) => call.method === "resume")).toBe(true)
  await until(() => flow.phase().kind === "running")
  dispose()

  const none = server({ state: "no_v1_data" })
  const moved = { count: 0 }
  const second = flowOf(none.api, lease().take, () => moved.count++)
  await until(() => moved.count > 0)
  second.dispose()
})

test("a failed backup check shows what it found and the user's choices; the choice reaches the server", async () => {
  const fake = server({
    state: "failed",
    error: {
      code: "backup_damaged",
      message: "damaged",
      during: "backing_up",
      resumable: true,
      backup: { case: "damaged", path: "/m/kilo-legacy-v1", files: ["data/kilo.db.tar.gz"] },
    },
  })
  const holder = {} as { flow?: MigrationFlow.Flow }
  function Mount() {
    holder.flow = MigrationFlow.create({ api: fake.api, lease: lease().take, onMoved: () => {}, interval: 1 })
    return <Welcome flow={holder.flow} onQuit={() => {}} />
  }
  const app = await testRender(
    () => (
      <TestTuiContexts>
        <Screen>
          <Mount />
        </Screen>
      </TestTuiContexts>
    ),
    { width: 120, height: 40, kittyKeyboard: true },
  )
  app.renderer.start()
  const choice = MigrationCopy.text("migration.backup.choice.new")
  await app.waitForFrame((frame) => frame.includes(choice.slice(0, 40)))
  const frame = app.captureCharFrame()
  expect(frame).toContain(MigrationCopy.text("migration.backup.files", { files: "data/kilo.db.tar.gz" }))
  expect(frame).toContain(MigrationCopy.text("migration.backup.choice.retry"))
  expect(frame).not.toContain(MigrationCopy.text("tui.migration.resume"))
  app.mockInput.pressEnter()
  await until(() => fake.state.calls.some((call) => call.method === "resume"))
  expect(fake.state.calls.find((call) => call.method === "resume")?.input).toEqual({ backup: "new" })
  app.renderer.destroy()

  expect(
    checkLines({ case: "outdated", path: "/m/kilo-legacy-v1", updated: 3, backedUpAt: "2026-12-10T10:00:00.000Z" }),
  ).toEqual([
    MigrationCopy.text("migration.backup.outdated", { date: "2026-12-10" }),
    MigrationCopy.text("migration.backup.updated", { count: 3 }),
    MigrationCopy.text("migration.backup.outdatedWhy"),
  ])
  const lines = reportLines({
    ...report,
    backup: { path: "/m/kilo-legacy-v1", state: "skipped", declined: true, aside: ["/m/kilo-legacy-v1-set-aside-x"] },
  })
  expect(lines).toContain(MigrationCopy.text("migration.report.backupDeclined"))
  expect(lines).toContain(MigrationCopy.text("migration.report.backupAside", { path: "/m/kilo-legacy-v1-set-aside-x" }))
})

test("a move bound to another store shows only the message and Quit", async () => {
  const fake = server({ state: "backing_up", elsewhere: { store: "/m/kilo.db" } })
  const { flow, dispose } = flowOf(fake.api, lease().take)
  await until(() => flow.phase().kind === "elsewhere")
  expect(fake.state.calls.map((call) => call.method)).not.toContain("inspect")
  dispose()
})

test("start's refusals are explained; another window that started first is not an error", () => {
  expect(MigrationFlow.explain(refused("v1_running", ["Kilo (42)"]))).toBe(
    `${MigrationCopy.text("tui.migration.error.running")}\n  Kilo (42)`,
  )
  expect(MigrationFlow.explain(refused("insufficient_space", { required: 2 * 1024 ** 3, available: 1024 ** 3 }))).toBe(
    MigrationCopy.text("cli.migrate.error.space", { required: "2 GB", available: "1 GB" }),
  )
  expect(MigrationFlow.explain(refused("already_started"))).toBeUndefined()
  expect(MigrationFlow.explain(new ClientError("Transport", { cause: new Error("x") }))).toBe(
    MigrationCopy.text("tui.migration.error.lost"),
  )
})

test("a start refusal stays while pending is unchanged and clears once the move advances", async () => {
  const fake = server({ state: "pending" })
  const { flow, dispose } = flowOf(fake.api, lease().take)
  await until(() => flow.phase().kind === "ask")
  flow.answer({ sessions: { kind: "all" } })
  flow.answer({ backup: false })
  fake.refusals.start = refused("v1_running", ["Kilo (42)"])
  await flow.start()
  const refusal = `${MigrationCopy.text("tui.migration.error.running")}\n  Kilo (42)`
  expect(flow.error()).toBe(refusal)
  const reads = statusReads(fake)
  await until(() => statusReads(fake) >= reads + 3)
  expect(flow.phase().kind).toBe("ask")
  expect(flow.error()).toBe(refusal)
  fake.state.status = { state: "backing_up", progress: { unit: "bytes", done: 1, total: 4 } }
  await until(() => flow.phase().kind === "running")
  expect(flow.error()).toBeUndefined()
  dispose()
})

test("a resume refusal stays while the failure is unchanged and clears once the move advances", async () => {
  const failed: Status = {
    state: "failed",
    error: { code: "x", message: "disk full", during: "converting", resumable: true },
  }
  const fake = server(failed)
  const { flow, dispose } = flowOf(fake.api, lease().take)
  await until(() => flow.phase().kind === "failed")
  fake.refusals.resume = refused("insufficient_space", { required: 2 * 1024 ** 3, available: 1024 ** 3 })
  await flow.resume()
  const refusal = MigrationCopy.text("cli.migrate.error.space", { required: "2 GB", available: "1 GB" })
  expect(flow.error()).toBe(refusal)
  const reads = statusReads(fake)
  await until(() => statusReads(fake) >= reads + 3)
  expect(flow.phase().kind).toBe("failed")
  expect(flow.error()).toBe(refusal)
  fake.state.status = { state: "converting" }
  await until(() => flow.phase().kind === "running")
  expect(flow.error()).toBeUndefined()
  dispose()
})

test("a server failure replaces an obsolete refusal and keeps its failure and recovery", async () => {
  const fake = server({ state: "pending" })
  const { flow, dispose } = flowOf(fake.api, lease().take)
  await until(() => flow.phase().kind === "ask")
  flow.answer({ sessions: { kind: "all" } })
  flow.answer({ backup: false })
  fake.refusals.start = refused("v1_running", ["Kilo (42)"])
  await flow.start()
  expect(flow.error()).toContain("Kilo (42)")
  const failed: Status = {
    state: "failed",
    error: { code: "x", message: "it broke", during: "backing_up", resumable: true },
  }
  fake.state.status = failed
  await until(() => flow.phase().kind === "failed")
  const phase = flow.phase()
  if (phase.kind !== "failed") throw new Error("not failed")
  expect(phase.status.error).toEqual(failed.error)
  expect(flow.error()).toBeUndefined()
  dispose()
})

test("a start refusal that rejects after the status advanced does not restore an obsolete error", async () => {
  const fake = server({ state: "pending" })
  const call = Promise.withResolvers<Status>()
  const { flow, dispose } = flowOf({ ...fake.api, start: () => call.promise }, lease().take)
  await until(() => flow.phase().kind === "ask")
  flow.answer({ sessions: { kind: "all" } })
  flow.answer({ backup: false })
  const starting = flow.start()
  expect(flow.busy()).toBe(true)
  fake.state.status = { state: "backing_up" }
  await until(() => flow.phase().kind === "running")
  call.reject(refused("v1_running", ["Kilo (42)"]))
  await starting
  expect(flow.busy()).toBe(false)
  expect(flow.phase().kind).toBe("running")
  expect(flow.error()).toBeUndefined()
  dispose()
})

test("the warnings, progress and report read as on every welcome screen", () => {
  expect(warnings({ sessions: { kind: "none" }, left: { sessions: 6, worktrees: 0 }, backup: true })).toEqual([
    MigrationCopy.text("migration.warning.leftInBackup"),
    MigrationCopy.text("migration.warning.update"),
    MigrationCopy.text("migration.warning.clients"),
  ])
  // Sessions left behind without a backup: they may not be recoverable, and the Agent Manager count shows.
  expect(warnings({ sessions: { kind: "none" }, left: { sessions: 6, worktrees: 3 }, backup: false })).toEqual([
    MigrationCopy.text("migration.warning.leftLost"),
    MigrationCopy.text("migration.warning.worktrees", { count: 3 }),
    MigrationCopy.text("migration.warning.noBackup"),
    MigrationCopy.text("migration.warning.update"),
    MigrationCopy.text("migration.warning.clients"),
  ])
  // A window that holds every session leaves nothing behind.
  expect(
    warnings({ sessions: { kind: "since", since: "2026-01-01T00:00:00.000Z" }, left: { sessions: 0, worktrees: 0 }, backup: true }),
  ).toEqual([MigrationCopy.text("migration.warning.update"), MigrationCopy.text("migration.warning.clients")])
  expect(warnings({ sessions: { kind: "all" }, backup: false })).toEqual([
    MigrationCopy.text("migration.warning.noBackup"),
    MigrationCopy.text("migration.warning.update"),
    MigrationCopy.text("migration.warning.clients"),
  ])
  expect(progressLine({ state: "backing_up", progress: { unit: "bytes", done: 1024, total: 4096 } })).toBe(
    MigrationCopy.text("cli.migrate.progress.bytes", {
      step: MigrationCopy.text("migration.step.backing_up"),
      percent: 25,
      done: "1 KB",
      total: "4 KB",
    }),
  )
  const lines = reportLines(report)
  expect(lines).toContain(MigrationCopy.text("migration.report.sessions", { moved: 11, left: 1, skipped: 1 }))
  expect(lines).toContain(MigrationCopy.text("migration.items.failed", { items: "tui-config (unreadable)" }))
  expect(lines).toContain(MigrationCopy.text("migration.report.worktrees"))
  expect(lines).toContain(
    `  ${MigrationCopy.text("migration.report.worktree", { name: "feature", path: "/w/.kilo/worktrees/feature", count: 1 })}`,
  )
  expect(lines.at(-1)).toBe(
    MigrationCopy.text("migration.restore.backup", {
      readme: path.join("/m/data/kilo-legacy-v1", "README.txt"),
      url: MigrationCopy.restoreUrl,
    }),
  )
})

function Screen(props: { children: unknown }) {
  return (
    <ConfigProvider config={createTuiResolvedConfig()}>
      <ThemeProvider mode="dark" source={emptyThemeSource}>
        <Keymap.Provider>{props.children as never}</Keymap.Provider>
      </ThemeProvider>
    </ConfigProvider>
  )
}

test("the screens: questions with the keyboard, Not ready quits", async () => {
  const fake = server({ state: "pending" })
  const quit = { count: 0 }
  const holder = {} as { flow?: MigrationFlow.Flow }
  function Mount() {
    holder.flow = MigrationFlow.create({ api: fake.api, lease: lease().take, onMoved: () => {}, interval: 1 })
    return <Welcome flow={holder.flow} onQuit={() => quit.count++} />
  }
  const app = await testRender(
    () => (
      <TestTuiContexts>
        <Screen>
          <Mount />
        </Screen>
      </TestTuiContexts>
    ),
    { width: 100, height: 30, kittyKeyboard: true },
  )
  app.renderer.start()
  await app.waitForFrame((frame) => frame.includes(MigrationCopy.text("cli.migrate.ask.sessions")))
  expect(app.captureCharFrame()).toContain(MigrationCopy.text("cli.migrate.ask.sessions.all", { count: 12 }))
  app.mockInput.pressArrow("down")
  app.mockInput.pressEnter()
  await app.waitForFrame((frame) => frame.includes(MigrationCopy.text("tui.migration.backup.yes")))
  app.mockInput.pressEnter()
  await app.waitForFrame((frame) => frame.includes(MigrationCopy.text("cli.migrate.ask.ready")))
  const frame = app.captureCharFrame()
  expect(frame).toContain(MigrationCopy.text("migration.warning.leftInBackup"))
  expect(frame).toContain(MigrationCopy.text("tui.migration.notReady"))
  app.mockInput.pressArrow("down")
  app.mockInput.pressEnter()
  await until(() => quit.count === 1)
  expect(fake.state.calls.some((call) => call.method === "start")).toBe(false)
  app.renderer.destroy()
})

test("the welcome shows a start refusal while pending and drops it on the report", async () => {
  const fake = server({ state: "pending" })
  const holder = {} as { flow?: MigrationFlow.Flow }
  function Mount() {
    holder.flow = MigrationFlow.create({ api: fake.api, lease: lease().take, onMoved: () => {}, interval: 1 })
    return <Welcome flow={holder.flow} onQuit={() => {}} />
  }
  const app = await testRender(
    () => (
      <TestTuiContexts>
        <Screen>
          <Mount />
        </Screen>
      </TestTuiContexts>
    ),
    { width: 100, height: 30, kittyKeyboard: true },
  )
  app.renderer.start()
  await app.waitForFrame((frame) => frame.includes(MigrationCopy.text("cli.migrate.ask.sessions")))
  holder.flow!.answer({ sessions: { kind: "all" } })
  holder.flow!.answer({ backup: false })
  fake.refusals.start = refused("v1_running", ["Kilo (42)"])
  await holder.flow!.start()
  const refusal = MigrationCopy.text("tui.migration.error.running")
  await app.waitForFrame((frame) => frame.includes("Kilo (42)"))
  expect(app.captureCharFrame()).toContain(refusal)
  const reads = statusReads(fake)
  await until(() => statusReads(fake) >= reads + 3)
  await app.renderOnce()
  expect(app.captureCharFrame()).toContain(refusal)
  fake.state.status = { state: "done" }
  await until(() => {
    const frame = app.captureCharFrame()
    return frame.includes(MigrationCopy.text("migration.done")) && !frame.includes("Kilo (42)")
  })
  expect(app.captureCharFrame()).not.toContain(refusal)
  expect(holder.flow!.error()).toBeUndefined()
  app.renderer.destroy()
})

test("the app, its prompt and its prompt history mount only once the move is done", async () => {
  await using temporary = await tmpdir()
  const state = path.join(temporary.path, "state")
  await mkdir(state, { recursive: true })
  // A Kilo v1 prompt history line v2's TUI can't read: mounting the history provider would rewrite the file without it.
  const history = path.join(state, "prompt-history.jsonl")
  const v1 = '{"input":"from Kilo v1","parts":[],"mode":"normal"}\nnot json\n'
  await Bun.write(history, v1)
  const heartbeat = path.join(state, "locks", Hash.fast("kilo-migration-welcome") + ".lock", "heartbeat")
  await Bun.write(heartbeat, "")
  const recent = new Date(Date.now() - 120_000)
  await utimes(heartbeat, recent, recent)
  const status = { value: { state: "pending" } as Status }
  const calls = createFetch((url) => {
    if (url.pathname === "/api/rpc/kilocode.migration/status") return json({ output: status.value })
    if (url.pathname === "/api/rpc/kilocode.migration/inspect") return json({ output: inventory(2) })
    if (url.pathname === "/api/rpc/kilocode.migration/report") return json({ output: report })
    return undefined
  }, createEventStream())
  const mounted = { app: 0 }
  function AppProbe() {
    onMount(() => mounted.app++)
    return <text>the app</text>
  }
  const frecency = path.join(state, "frecency.jsonl")
  await Bun.write(frecency, v1)
  const [confirmed, confirm] = createSignal(false)
  const [migration, requireMove] = createSignal(false)
  const app = await testRender(
    () => (
      <TestTuiContexts paths={{ state }}>
        <ExitProvider exit={() => {}}>
          <ClientProvider api={createApi(calls.fetch)}>
            <ConfigProvider config={createTuiResolvedConfig()}>
              <Keymap.Provider>
                <KiloMigrationWelcome
                  startup={{ confirmed, migration, directory: () => temporary.path }}
                  mode="dark"
                  source={emptyThemeSource}
                >
                  <ThemeProvider mode="dark" source={emptyThemeSource}>
                    <PromptHistoryProvider>
                      <FrecencyProvider><AppProbe /></FrecencyProvider>
                    </PromptHistoryProvider>
                  </ThemeProvider>
                </KiloMigrationWelcome>
              </Keymap.Provider>
            </ConfigProvider>
          </ClientProvider>
        </ExitProvider>
      </TestTuiContexts>
    ),
    { width: 100, height: 40, kittyKeyboard: true },
  )
  app.renderer.start()
  await app.renderOnce()
  expect(mounted.app).toBe(0)
  expect(await Bun.file(frecency).text()).toBe(v1)
  requireMove(true)
  confirm(true)
  await app.waitForFrame((frame) => frame.includes(MigrationCopy.text("tui.migration.waiting")))
  const stale = new Date(Date.now() - 660_000)
  await utimes(heartbeat, stale, stale)
  await app.waitForFrame((frame) => frame.includes(MigrationCopy.text("cli.migrate.ask.sessions")))
  expect(await Bun.file(frecency).text()).toBe(v1)
  expect(mounted.app).toBe(0)
  expect(await Bun.file(history).text()).toBe(v1)

  status.value = { state: "done" }
  // The welcome reads the status once a second.
  await until(() => app.captureCharFrame().includes(MigrationCopy.text("migration.done")), 10_000)
  expect(mounted.app).toBe(0)
  expect(await Bun.file(history).text()).toBe(v1)
  app.mockInput.pressEnter()
  await app.waitForFrame((frame) => frame.includes("the app"))
  expect(mounted.app).toBe(1)
  app.renderer.destroy()
})

test("at startup, only a 503 from a server whose move isn't done means the welcome", async () => {
  const answers = { status: { state: "pending" } as Status | "unloaded", calls: 0 }
  using served = Bun.serve({
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname !== "/api/rpc/kilocode.migration/status")
        return new Response("no", { status: 404 })
      answers.calls++
      if (answers.status === "unloaded") {
        answers.status = { state: "converting" }
        return Response.json({ _tag: "RpcError", type: "rpc.unavailable", message: "not loaded" }, { status: 404 })
      }
      return Response.json({ output: answers.status })
    },
  })
  const endpoint = { url: served.url.toString() }
  const refused = new ClientError("UnexpectedStatus", { cause: { status: 503 } })
  const required = (error: unknown) => MigrationApi.required({ error, endpoint, directory: "/tmp", patience: 5_000 })
  expect(await required(new Error("wrapped", { cause: refused }))).toBe(true)
  // Any other failure is the startup error it was, with no call to the server.
  const before = answers.calls
  expect(await required(new ClientError("UnexpectedStatus", { cause: { status: 500 } }))).toBe(false)
  expect(await required(new ClientError("Transport", { cause: new Error("ECONNREFUSED") }))).toBe(false)
  expect(answers.calls).toBe(before)
  // The migration plugin may not be loaded yet: the client asks again.
  answers.status = "unloaded"
  expect(await required(refused)).toBe(true)
  for (const state of ["done", "no_v1_data"] as const) {
    answers.status = { state }
    expect(await required(refused)).toBe(false)
  }
})
