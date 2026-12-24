import { describe, expect } from "bun:test"
import { Automation } from "@opencode/core/automation"
import { KiloWakeupRpc } from "@opencode/schema/kilocode/wakeup"
import { SessionID } from "@opencode/schema/session-id"
import { Effect, Layer, Schema } from "effect"
import { testEffect } from "../../core/test/lib/effect"
import { MAX_PER_SESSION, Record as WakeupRecord } from "../src/wakeup/schema"
import { makeService } from "../src/wakeup/service"

const it = testEffect(Layer.empty)

const sessionID = "ses_wakeup"
const directory = "/workspace"

function setup() {
  const memory = new Map<string, Schema.Json>()
  const events: KiloWakeupRpc.Changed[] = []
  const prompts: { sessionID: string; text: string; metadata?: Record<string, unknown> }[] = []
  const infos = new Map<string, Automation.Info>()
  const creates: { input: Parameters<Automation.Interface["create"]>[0] }[] = []
  const visibility = { disabled: false }
  let sequence = 0

  const dueAt = (input: Parameters<Automation.Interface["create"]>[0]) => {
    const trigger = input.trigger
    if (trigger.type === "at") return Date.parse(trigger.at)
    return Date.now() + 60_000
  }

  const schedules = {
    create: (input: Parameters<Automation.Interface["create"]>[0]) =>
      Effect.sync(() => {
        creates.push({ input })
        const id = Automation.ID.make(`aut_${++sequence}`)
        const now = Date.now()
        const info = {
          id,
          name: input.name,
          projectID: "prj_test",
          sessionID: input.sessionID,
          directory: input.directory ?? "/workspace",
          trigger: input.trigger,
          tz: "UTC",
          action: input.action,
          status: "active",
          nextDueAt: dueAt(input),
          runCount: 0,
          ...(input.expires === undefined ? {} : { expires: Date.parse(input.expires) }),
          time: { created: now, updated: now },
        } satisfies Record<string, unknown>
        const decoded = decodeInfo(info)
        infos.set(id, decoded)
        return decoded
      }),
    list: (input?: { sessionID?: string }) =>
      visibility.disabled ? Effect.fail(new Automation.DisabledError()) :
      Effect.sync(() =>
        [...infos.values()].filter((info) => input?.sessionID === undefined || info.sessionID === input.sessionID),
      ),
    get: (id: string) =>
      Effect.sync(() => {
        const found = infos.get(id)
        if (found === undefined) throw new Automation.NotFoundError({ automationID: id as Automation.ID })
        return found
      }),
    remove: (id: string) =>
      visibility.disabled ? Effect.fail(new Automation.DisabledError()) :
      infos.delete(id) ? Effect.void : Effect.fail(new Automation.NotFoundError({ automationID: id as Automation.ID })),
  }

  const storage = {
    get: (key: string) => Effect.sync(() => memory.get(key)),
    set: (key: string, value: Schema.Json) => Effect.sync(() => void memory.set(key, value)),
    remove: (key: string) => Effect.sync(() => void memory.delete(key)),
    scan: (options: { prefix: string; after?: string; limit?: number }) =>
      Effect.sync(() => {
        const keys = [...memory.keys()]
          .filter((key) => key.startsWith(options.prefix) && (options.after === undefined || key > options.after))
          .toSorted()
        const limit = options.limit ?? 100
        const page = keys.slice(0, limit)
        return {
          entries: page.map((key) => ({ key, value: memory.get(key)! })),
          ...(keys.length > limit ? { next: page.at(-1) } : {}),
        }
      }),
  }

  const failure: { mode?: "notfound" | "error" } = {}
  const deliver = (input: { id?: string; sessionID: SessionID; text: string; metadata?: Record<string, unknown> }) => {
    if (failure.mode === "notfound")
      return Effect.fail({ _tag: "Session.NotFoundError", message: "Session not found" })
    if (failure.mode === "error") return Effect.fail(new Error("admission failed"))
    return Effect.sync(() => void prompts.push(input))
  }

  const session = {
    get: (input: { sessionID: SessionID }) =>
      input.sessionID === sessionID
        ? Effect.succeed({ location: { directory } })
        : Effect.fail(new Error("unknown session")),
    synthetic: (input: { id?: string; sessionID: SessionID; text: string; metadata?: Record<string, unknown> }) =>
      deliver(input),
  }

  const wake = makeService(
    { session, storage },
    schedules as unknown as Automation.Interface,
    () => (event) => Effect.sync(() => void events.push(event)),
  )
  return { wake, memory, events, prompts, infos, creates, failure, visibility }
}

const decodeInfo = (value: unknown) => Schema.decodeUnknownSync(Automation.Info)(value)

const record = (id: string, scheduleID: string, over: Partial<WakeupRecord> = {}): WakeupRecord => ({
  id,
  scheduleID,
  kind: "wakeup",
  sessionID,
  directory,
  prompt: "check the build",
  created: Date.now(),
  dueAt: Date.now() + 60_000,
  ...over,
})

describe("wakeup service", () => {
  it.effect("a disabled task stays hidden without losing its owner on recovery or cancel", () =>
    Effect.gen(function* () {
      const { wake, visibility } = setup()
      const created = yield* wake.scheduleWakeup({ sessionID, prompt: "check", delay: "1m" })
      if (!created.ok) throw new Error(created.error)
      visibility.disabled = true
      yield* wake.recover(directory)
      expect(yield* wake.pending(directory)).toEqual([])
      expect(yield* wake.cancel(sessionID, created.wakeup.id)).toBeUndefined()
      visibility.disabled = false
      expect(yield* wake.list(sessionID)).toEqual([created.wakeup])
    }),
  )

  it.effect("clamps a short delay and schedules a hook action that carries its prompt for inventories", () =>
    Effect.gen(function* () {
      const { wake, creates, events, memory } = setup()
      const now = Date.now()
      const result = yield* wake.scheduleWakeup({ sessionID, prompt: "check the build", delay: "5s" })
      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.wakeup.dueAt).toBeGreaterThanOrEqual(now + 10_000)
      expect(result.wakeup.dueAt).toBeLessThan(now + 11_000)
      expect(result.notice).toContain("10-second minimum")
      expect(creates).toHaveLength(1)
      expect(creates[0]?.input.action).toEqual({ type: "hook", prompt: "check the build" })
      expect(creates[0]?.input.trigger.type).toBe("at")
      expect(memory.has(`wakeup:${result.wakeup.id}`)).toBe(true)
      expect(events.at(-1)).toMatchObject({ sessionID, directory, pending: 1 })
    }),
  )

  it.effect("rejects a time in the past without creating a schedule", () =>
    Effect.gen(function* () {
      const { wake, creates } = setup()
      const result = yield* wake.scheduleWakeup({ sessionID, prompt: "late", when: "2000-01-01T00:00:00Z" })
      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.error).toContain("not in the future")
      expect(creates).toHaveLength(0)
    }),
  )

  it.effect("holds the per-session cap", () =>
    Effect.gen(function* () {
      const { wake, memory, infos, creates } = setup()
      for (let index = 0; index < MAX_PER_SESSION; index++) {
        const id = `wku_${index}`
        const scheduleID = `aut_seed_${index}`
        infos.set(scheduleID, decodeInfo({ ...seed(scheduleID), id: scheduleID }))
        memory.set(`wakeup:${id}`, record(id, scheduleID) as Schema.Json)
      }
      const result = yield* wake.scheduleWakeup({ sessionID, prompt: "one more", delay: "1m" })
      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.error).toContain(`maximum of ${MAX_PER_SESSION}`)
      expect(creates).toHaveLength(0)
    }),
  )

  it.effect("serializes creates so parallel callers cannot exceed the cap", () =>
    Effect.gen(function* () {
      const { wake } = setup()
      const results = yield* Effect.forEach(
        Array.from({ length: MAX_PER_SESSION + 1 }, (_, index) => index),
        (index) => wake.scheduleWakeup({ sessionID, prompt: `parallel ${index}`, delay: "1m" }),
        { concurrency: "unbounded" },
      )
      expect(results.filter((result) => result.ok)).toHaveLength(MAX_PER_SESSION)
      expect(results.filter((result) => !result.ok)).toHaveLength(1)
    }),
  )

  it.effect("creates a recurring cron task that expires in seven days", () =>
    Effect.gen(function* () {
      const { wake, creates } = setup()
      const result = yield* wake.scheduleCron({ sessionID, prompt: "poll", cron: "*/5 * * * *" })
      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.wakeup.recurring).toBe(true)
      expect(result.wakeup.schedule).toBe("*/5 * * * *")
      const input = creates[0]?.input
      expect(input?.trigger).toEqual({ type: "cron", cron: "*/5 * * * *" })
      const ends = input?.expires === undefined ? undefined : Date.parse(input.expires)
      expect(ends).toBeGreaterThan(Date.now() + 6.9 * 24 * 60 * 60 * 1000)
    }),
  )

  it.effect("cancels a task and publishes the empty state", () =>
    Effect.gen(function* () {
      const { wake, infos, events, memory } = setup()
      const created = yield* wake.scheduleWakeup({ sessionID, prompt: "check", delay: "1m" })
      if (!created.ok) throw new Error(created.error)
      const id = created.wakeup.id
      const scheduleID = [...infos.keys()][0]!
      const removed = yield* wake.cancel(sessionID, id)
      expect(removed?.id).toBe(id)
      expect(infos.has(scheduleID)).toBe(false)
      expect(memory.has(`wakeup:${id}`)).toBe(false)
      expect(events.at(-1)).toMatchObject({ sessionID, pending: 0 })
      expect(yield* wake.cancel(sessionID, id)).toBeUndefined()
    }),
  )

  it.effect("fires a one-shot as a synthetic wakeup and retires it", () =>
    Effect.gen(function* () {
      const { wake, infos, prompts } = setup()
      const created = yield* wake.scheduleWakeup({ sessionID, prompt: "check the build", delay: "1m" })
      if (!created.ok) throw new Error(created.error)
      const info = [...infos.values()][0]!
      expect(yield* wake.fire(info)).toBe(true)
      expect(prompts).toHaveLength(1)
      expect(prompts[0]?.text).toStartWith("[scheduled wakeup] check the build")
      expect(prompts[0]?.text).toContain("No user is present")
      expect(prompts[0]?.metadata).toMatchObject({ wakeup: true, wakeupID: created.wakeup.id })
      expect(yield* wake.list(sessionID)).toEqual([])
    }),
  )

  for (const timing of ["when", "delay"] as const) {
    it.effect(`fires a one-shot cron task scheduled by ${timing} without promising recurrence`, () =>
      Effect.gen(function* () {
        const { wake, infos, prompts } = setup()
        const created = yield* wake.scheduleCron({
          sessionID,
          prompt: "check the deploy once",
          ...(timing === "when" ? { when: new Date(Date.now() + 60_000).toISOString() } : { delay: "1m" }),
        })
        if (!created.ok) throw new Error(created.error)
        expect(created.wakeup.recurring).toBe(false)
        expect(yield* wake.fire([...infos.values()][0]!)).toBe(true)
        expect(prompts).toHaveLength(1)
        expect(prompts[0]?.text).toStartWith("[scheduled cron task] check the deploy once")
        expect(prompts[0]?.text).toContain("one-shot task")
        expect(prompts[0]?.text).not.toContain("recurring task")
        expect(yield* wake.list(sessionID)).toEqual([])
      }),
    )
  }

  it.effect("fires a recurring task as a cron task and keeps its next slot", () =>
    Effect.gen(function* () {
      const { wake, infos, prompts } = setup()
      const created = yield* wake.scheduleCron({ sessionID, prompt: "poll the deploy", cron: "*/5 * * * *" })
      if (!created.ok) throw new Error(created.error)
      const info = [...infos.values()][0]!
      expect(yield* wake.fire(info)).toBe(true)
      expect(prompts[0]?.text).toStartWith("[scheduled cron task] poll the deploy")
      expect(prompts[0]?.text).toContain("recurring task")
      const remaining = yield* wake.list(sessionID)
      expect(remaining).toHaveLength(1)
      expect(remaining[0]?.dueAt).toBeGreaterThan(Date.now())
    }),
  )

  it.effect("fails the tick on a delivery error so the native retry re-fires it", () =>
    Effect.gen(function* () {
      const { wake, infos, failure, prompts } = setup()
      const created = yield* wake.scheduleWakeup({ sessionID, prompt: "check", delay: "1m" })
      if (!created.ok) throw new Error(created.error)
      const info = [...infos.values()][0]!

      failure.mode = "error"
      const exit = yield* Effect.exit(wake.fire(info))
      expect(exit._tag).toBe("Failure")
      expect(prompts).toHaveLength(0)
      // The record and its row survive for the retry, and the same message id makes that retry idempotent.
      expect(yield* wake.list(sessionID)).toHaveLength(1)
      expect(infos.has(info.id)).toBe(true)

      failure.mode = undefined
      expect(yield* wake.fire(info)).toBe(true)
      expect(prompts).toHaveLength(1)
      expect(yield* wake.list(sessionID)).toEqual([])
    }),
  )

  it.effect("retires a task once its session is gone", () =>
    Effect.gen(function* () {
      const { wake, infos, failure, prompts } = setup()
      yield* wake.scheduleWakeup({ sessionID, prompt: "check", delay: "1m" })
      const info = [...infos.values()][0]!

      failure.mode = "notfound"
      expect(yield* wake.fire(info)).toBe(false)
      expect(prompts).toHaveLength(0)
      expect(yield* wake.list(sessionID)).toEqual([])
      expect(infos.has(info.id)).toBe(false)
    }),
  )

  it.effect("cancel-session retires every task and its native row", () =>
    Effect.gen(function* () {
      const { wake, infos, memory } = setup()
      yield* wake.scheduleWakeup({ sessionID, prompt: "one", delay: "1m" })
      yield* wake.scheduleCron({ sessionID, prompt: "many", cron: "*/5 * * * *" })
      expect(infos.size).toBe(2)

      yield* wake.cancelSession(sessionID)
      expect(infos.size).toBe(0)
      expect(yield* wake.list(sessionID)).toEqual([])
      expect([...memory.keys()].filter((key) => key.startsWith("wakeup:"))).toEqual([])
    }),
  )

  it.effect("does not count a paused schedule as pending", () =>
    Effect.gen(function* () {
      const { wake, infos, memory } = setup()
      const created = yield* wake.scheduleWakeup({ sessionID, prompt: "check", delay: "1m" })
      if (!created.ok) throw new Error(created.error)
      const [scheduleID, info] = [...infos.entries()][0]!
      infos.set(scheduleID, { ...info, status: "paused" })
      // The native loop pauses a row whose directory disappeared, and a paused row keeps its due time.
      expect(yield* wake.pending(directory)).toEqual([])
      expect(yield* wake.list(sessionID)).toEqual([])
      expect(memory.has(`wakeup:${created.wakeup.id}`)).toBe(false)
      // The unreachable paused row is removed too, so removed worktrees do not accumulate schedules.
      expect(infos.has(scheduleID)).toBe(false)
    }),
  )

  it.effect("reads prompts without reconciling away a paused schedule or its record", () =>
    Effect.gen(function* () {
      const { wake, memory, infos } = setup()
      infos.set("aut_active", decodeInfo(seed("aut_active")))
      memory.set("wakeup:wku_active", record("wku_active", "aut_active", { prompt: "check the build" }) as Schema.Json)
      infos.set("aut_paused", decodeInfo({ ...seed("aut_paused"), status: "paused" }))
      memory.set("wakeup:wku_paused", record("wku_paused", "aut_paused", { prompt: "check the deploy" }) as Schema.Json)

      expect(yield* wake.prompts(["aut_active", "aut_paused"])).toEqual({
        aut_active: "check the build",
        aut_paused: "check the deploy",
      })
      expect(memory.has("wakeup:wku_paused")).toBe(true)
      expect(infos.has("aut_paused")).toBe(true)

      // `list` reconciles, so it drops the paused row and its record; `prompts` above left them intact.
      expect(yield* wake.list(sessionID)).toHaveLength(1)
      expect(memory.has("wakeup:wku_paused")).toBe(false)
      expect(infos.has("aut_paused")).toBe(false)
    }),
  )

  it.effect("reports only future wakeups in a directory", () =>
    Effect.gen(function* () {
      const { wake, memory, infos } = setup()
      const past = Date.now() - 1_000
      infos.set("aut_past", decodeInfo({ ...seed("aut_past"), nextDueAt: past }))
      memory.set("wakeup:wku_past", record("wku_past", "aut_past", { dueAt: past }) as Schema.Json)
      infos.set("aut_future", decodeInfo(seed("aut_future")))
      memory.set("wakeup:wku_future", record("wku_future", "aut_future") as Schema.Json)
      expect(yield* wake.pending(directory)).toEqual([
        { sessionID: SessionID.make(sessionID), directory, pending: 1, dueAt: expect.any(Number) },
      ])
    }),
  )
})

function seed(scheduleID: string) {
  const now = Date.now()
  return {
    id: scheduleID,
    name: "Wakeup",
    projectID: "prj_test",
    sessionID,
    directory,
    trigger: { type: "at" as const, at: new Date(now + 60_000).toISOString() },
    tz: "UTC",
    action: { type: "hook" as const, prompt: "" },
    status: "active" as const,
    nextDueAt: now + 60_000,
    runCount: 0,
    time: { created: now, updated: now },
  }
}
