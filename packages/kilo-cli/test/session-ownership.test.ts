import { expect } from "bun:test"
import { SubagentJob } from "@opencode/core/session/subagent-job"
import { SessionInboxTable } from "@opencode/core/session/sql"
import { SessionMessage } from "@opencode/schema/session-message"
import { Deferred, Effect, Exit, Layer, Scope } from "effect"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { testEffect } from "../../core/test/lib/effect"
import { boot, child, idle, parent, seed } from "./fixtures/session-owner"

const it = testEffect(Layer.empty)

it.live("a failed release cannot wedge a subsequent start on the same server", () =>
  Effect.gen(function* () {
    const root = (yield* tmpdirScoped()).path
    const runs: string[] = []
    const host = yield* boot(root, (id) => Effect.sync(() => void runs.push(id)))
    yield* seed(root, host)
    yield* host.db.run(`CREATE TEMP TRIGGER fail_release BEFORE DELETE ON _kilo_session_owner
      BEGIN SELECT RAISE(ABORT, 'simulated release failure'); END`)
    expect(Exit.isFailure(yield* Effect.exit(host.execution.resume(parent)))).toBe(true)
    yield* host.db.run("DROP TRIGGER fail_release")
    yield* host.execution.resume(parent)
    expect(runs).toEqual([parent, parent])
    expect(yield* host.store.listSuspended()).toEqual([])
  }),
)

it.live("a peer retries a late inbox wake after settlement while unrelated sessions can run", () =>
  Effect.gen(function* () {
    const root = (yield* tmpdirScoped()).path
    const running = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()
    const first = yield* boot(root, () =>
      Deferred.succeed(running, undefined).pipe(Effect.andThen(Deferred.await(release))),
    )
    yield* seed(root, first)
    const runs: string[] = []
    const peer = yield* boot(root, (id) => Effect.sync(() => void runs.push(id)))
    yield* first.execution.resume(parent).pipe(Effect.forkScoped)
    yield* Deferred.await(running)
    // Simulate admission after the first drain's final inbox check.
    yield* peer.db
      .insert(SessionInboxTable)
      .values({
        id: SessionMessage.ID.create(),
        session_id: parent,
        type: "user",
        payload: { text: "late" },
        delivery: "steer",
        enqueued_seq: 1,
      })
      .run()
    yield* peer.execution.wake(parent)
    yield* peer.execution.resume(idle)
    expect(runs).toEqual([idle])
    yield* Deferred.succeed(release, undefined)
    yield* peer.execution.awaitIdle(parent)
    expect(runs).toEqual([idle, parent])
  }),
)

it.live("a peer skips live sessions and background jobs; only one sweep recovers after a crash", () =>
  Effect.gen(function* () {
    const root = (yield* tmpdirScoped()).path
    const ready = Promise.withResolvers<void>()
    const owner = yield* Effect.acquireRelease(
      Effect.sync(() =>
        Bun.spawn({
          cmd: [process.execPath, import.meta.dir + "/fixtures/session-owner.ts", root],
          ipc: (message) => {
            if (message === "ready") ready.resolve()
          },
          stderr: "inherit",
        }),
      ),
      (owner) =>
        Effect.promise(async () => {
          if (owner.exitCode === null) owner.kill("SIGKILL")
          await owner.exited
        }),
    )
    yield* Effect.promise(() =>
      Promise.race([
        ready.promise,
        owner.exited.then((code) => {
          throw new Error(`owner exited: ${code}`)
        }),
      ]),
    )
    const runs: string[] = []
    const drain = (id: string) => Effect.sync(() => void runs.push(id))
    const peer = yield* boot(root, drain)
    yield* peer.restart
    yield* peer.execution.wake(parent)
    yield* peer.execution.awaitIdle(parent)
    expect(runs).toEqual([])
    expect(yield* peer.db.all("SELECT resume_attempts FROM session_v2 WHERE time_suspended IS NOT NULL")).toEqual([
      { resume_attempts: 0 },
      { resume_attempts: 0 },
    ])
    expect((yield* peer.jobs.pendingBackground).map((job) => job.status)).toEqual(["running", "running"])
    expect(yield* peer.db.all("SELECT id FROM session_inbox")).toEqual([])
    expect(yield* peer.store.context(parent)).toEqual([])
    expect(yield* peer.store.context(child)).toEqual([])

    const rival = yield* boot(root, drain)
    owner.kill("SIGKILL")
    yield* Effect.promise(() => owner.exited)
    yield* Effect.all([peer.restart, rival.restart], { concurrency: "unbounded" })
    for (const id of [child, parent]) {
      yield* peer.execution.awaitIdle(id)
      yield* rival.execution.awaitIdle(id)
      expect(
        (yield* peer.store.context(id)).filter((m) => m.type === "synthetic" && m.metadata?.notice === "restart"),
      ).toHaveLength(1)
    }
    expect(runs.filter((id) => id === child)).toHaveLength(1)
    expect(runs).not.toContain(idle)
    expect(yield* peer.store.listSuspended()).toEqual([])
    expect(yield* peer.jobs.pendingBackground).toEqual([])
    expect(yield* peer.db.all("SELECT id FROM session_inbox WHERE session_id = 'ses_idle'")).toHaveLength(1)
  }),
)

it.live("graceful teardown preserves the claim for a successor and releases it on completion", () =>
  Effect.gen(function* () {
    const root = (yield* tmpdirScoped()).path
    const running = yield* Deferred.make<void>()
    const scope = yield* Scope.fork(yield* Effect.scope)
    const first = yield* boot(root, () => Deferred.succeed(running, undefined).pipe(Effect.andThen(Effect.never))).pipe(
      Effect.provideService(Scope.Scope, scope),
    )
    yield* seed(root, first)
    yield* first.execution.resume(parent).pipe(Effect.forkIn(scope))
    yield* Deferred.await(running)
    yield* Scope.close(scope, Exit.void)
    const runs: string[] = []
    const resumed = yield* Deferred.make<void>()
    const second = yield* boot(root, (id) =>
      Effect.sync(() => void runs.push(id)).pipe(Effect.andThen(Deferred.succeed(resumed, undefined))),
    )
    expect(yield* second.store.listSuspended()).toEqual([parent])
    yield* second.restart
    yield* Deferred.await(resumed)
    yield* second.execution.awaitIdle(parent)
    yield* second.restart
    expect(runs).toEqual([parent])
    expect(yield* second.store.listSuspended()).toEqual([])
  }),
)

it.live("a direct resume before the next sweep recovers the child's job instead of leaving a second run", () =>
  Effect.gen(function* () {
    const root = (yield* tmpdirScoped()).path
    const running = yield* Deferred.make<void>()
    const scope = yield* Scope.fork(yield* Effect.scope)
    const first = yield* boot(root, () => Deferred.succeed(running, undefined).pipe(Effect.andThen(Effect.never))).pipe(
      Effect.provideService(Scope.Scope, scope),
    )
    yield* seed(root, first)
    yield* SubagentJob.start(first.jobs, first.execution, {
      kind: "subagent",
      parentSessionID: parent,
      childSessionID: child,
      agent: "fixture",
      description: "work",
    })
    yield* Deferred.await(running)
    const runs: string[] = []
    const peer = yield* boot(root, (id) => Effect.sync(() => void runs.push(id)))
    yield* Scope.close(scope, Exit.void)
    yield* peer.execution.resume(child)
    expect(yield* peer.jobs.pendingBackground).toEqual([])
    yield* peer.restart
    yield* peer.execution.awaitIdle(child)
    expect(runs.filter((id) => id === child)).toHaveLength(1)
  }),
)
