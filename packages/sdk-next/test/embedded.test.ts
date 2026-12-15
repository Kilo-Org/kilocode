import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtemp, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Deferred, Effect, Latch, Option, Schema, Stream } from "effect"
import type { OpenCodeEvent } from "../src"

// kilocode_change start - use a signed-out host without background watchers/scans for real session admission
const env = new Map<string, string | undefined>()
const flags = {
  fff: Flag.KILO_DISABLE_FFF,
  models: Flag.KILO_DISABLE_MODELS_FETCH,
  plugins: Flag.KILO_DISABLE_DEFAULT_PLUGINS,
}
beforeAll(() => {
  for (const key of [
    "KILO_AUTH_CONTENT",
    "KILO_API_KEY",
    "KILO_ORG_ID",
    "KILO_EXPERIMENTAL_DISABLE_FILEWATCHER",
    "KILO_DISABLE_PROJECT_CONFIG",
  ]) {
    env.set(key, process.env[key])
    delete process.env[key]
  }
  process.env.KILO_AUTH_CONTENT = "{}"
  process.env.KILO_EXPERIMENTAL_DISABLE_FILEWATCHER = "true"
  process.env.KILO_DISABLE_PROJECT_CONFIG = "true"
  Flag.KILO_DISABLE_FFF = true
  Flag.KILO_DISABLE_MODELS_FETCH = true
  Flag.KILO_DISABLE_DEFAULT_PLUGINS = true
})
afterAll(() => {
  for (const [key, value] of env) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  Flag.KILO_DISABLE_FFF = flags.fff
  Flag.KILO_DISABLE_MODELS_FETCH = flags.models
  Flag.KILO_DISABLE_DEFAULT_PLUGINS = flags.plugins
})
// kilocode_change end

// kilocode_change start - retry Windows SQLite locks until GC finalizers release them
const cleanup = async (dir: string, retries = 30): Promise<void> => {
  try {
    await rm(dir, { recursive: true, force: true })
  } catch (error) {
    if (retries === 0 || !error || typeof error !== "object" || !("code" in error) || error.code !== "EBUSY")
      throw error
    Bun.gc(true)
    await Bun.sleep(100)
    return cleanup(dir, retries - 1)
  }
}
// kilocode_change end

test("independent embedded hosts do not share live notifications", async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "opencode-embedded-hosts-"))) // kilocode_change - match canonical process.cwd() so LocationMiddleware reuses one location
  const previousCwd = process.cwd() // kilocode_change - keep LocationMiddleware inside the empty temp dir
  const database = Flag.KILO_DB
  Flag.KILO_DB = join(directory, "opencode.sqlite")
  const { AbsolutePath, Agent, Location, OpenCode, Session } = await import("../src")
  const sessionID = Session.ID.make(`ses_embedded_${crypto.randomUUID()}`)

  try {
    process.chdir(directory) // kilocode_change - avoid booting a second Location on the monorepo cwd
    const program = Effect.gen(function* () {
      const first = yield* OpenCode.create()
      const second = yield* OpenCode.create()
      const firstReady = yield* Latch.make(false)
      const secondReady = yield* Latch.make(false)
      const firstEvent = yield* Latch.make(false)
      const secondEvent = yield* Latch.make(false)
      const observe = (ready: Latch.Latch, event: Latch.Latch) =>
        Stream.runForEach((notification: OpenCodeEvent) =>
          notification.type === "server.connected"
            ? ready.open
            : notification.type === "session.next.agent.switched" && notification.data.sessionID === sessionID
              ? event.open
              : Effect.void,
        )

      // kilocode_change start - subscribing both hosts at once races their first lazy layer
      // build against the shared SQLite database (migrations and legacy credential imports),
      // which can drop one host's server.connected and hang the readiness waits. Build the
      // hosts sequentially instead.
      yield* first.events.subscribe().pipe(observe(firstReady, firstEvent), Effect.forkScoped)
      yield* firstReady.await
      yield* second.events.subscribe().pipe(observe(secondReady, secondEvent), Effect.forkScoped)
      yield* secondReady.await
      // kilocode_change end
      yield* first.sessions.create({
        id: sessionID,
        location: Location.Ref.make({ directory: AbsolutePath.make(directory) }),
      })
      yield* first.sessions.switchAgent({ sessionID, agent: Agent.ID.make("plan") })

      yield* firstEvent.await.pipe(Effect.timeout("5 seconds")) // kilocode_change - allow slower CI runners
      expect(Option.isNone(yield* secondEvent.await.pipe(Effect.timeoutOption("100 millis")))).toBe(true)
    })
    await Effect.runPromise(Effect.scoped(program))
  } finally {
    // kilocode_change start - restore cwd before Windows cleanup while still resetting DB and temp dir if chdir fails
    try {
      process.chdir(previousCwd)
    } finally {
      Flag.KILO_DB = database
      await cleanup(directory)
    }
    // kilocode_change end
  }
}, 30_000) // kilocode_change - match test:ci timeout for dual cold embedded hosts

test("embedded client is available as a Layer service", async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "opencode-embedded-layer-"))) // kilocode_change - match canonical process.cwd() so LocationMiddleware reuses one location
  const previousCwd = process.cwd() // kilocode_change - keep LocationMiddleware inside the empty temp dir
  const database = Flag.KILO_DB
  Flag.KILO_DB = join(directory, "opencode.sqlite")
  const { AbsolutePath, Location, OpenCode, Session } = await import("../src")
  const sessionID = Session.ID.make(`ses_embedded_${crypto.randomUUID()}`)

  try {
    process.chdir(directory) // kilocode_change - avoid booting a second Location on the monorepo cwd
    const created = await Effect.runPromise(
      Effect.gen(function* () {
        const opencode = yield* OpenCode.Service
        return yield* opencode.sessions.create({
          id: sessionID,
          location: Location.Ref.make({ directory: AbsolutePath.make(directory) }),
        })
      }).pipe(Effect.provide(OpenCode.layer), Effect.scoped),
    )

    expect(created.id).toBe(sessionID)
  } finally {
    // kilocode_change start - restore cwd before Windows cleanup while still resetting DB and temp dir if chdir fails
    try {
      process.chdir(previousCwd)
    } finally {
      Flag.KILO_DB = database
      await cleanup(directory)
    }
    // kilocode_change end
  }
}, 30_000) // kilocode_change - allow cold embedded host startup on slower CI runners
