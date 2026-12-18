import { Database } from "@opencode/core/database/database"
import { Job } from "@opencode/core/job"
import { RetentionRemoval } from "@opencode/core/kilocode/session/retention-removal"
import { Session } from "@opencode/core/session"
import { SessionStore } from "@opencode/core/session/store"
import { define } from "@opencode/plugin/effect/plugin"
import { KiloRetentionRpc } from "@opencode/schema/kilocode/retention"
import type { SessionID } from "@opencode/schema/session-id"
import { Global } from "@opencode/util/global"
import { Cause, Clock, DateTime, Deferred, Effect, Option, Schedule, Schema, Scope } from "effect"
import { reclaim } from "./retention-reclaim"
import { readRetentionConfig } from "./retention-policy"
import { protectedSessions } from "./retention-readiness"

const DAY = 86_400_000
const decode = Schema.decodeUnknownOption(KiloRetentionRpc.Result)
type Row = { id: SessionID; parentID?: SessionID; fork?: { sessionID: SessionID }; time: { updated: DateTime.Utc } }

// Forks and subagents share their family's age. Process leaves first, without cascading into new children.
export function expiredTrees(rows: readonly Row[], cutoff: number) {
  const parent = (row: Row) => row.parentID ?? row.fork?.sessionID
  const ids = new Set(rows.map((row) => row.id))
  const children = Map.groupBy(rows, parent)
  return rows
    .filter((row) => {
      const id = parent(row)
      return !id || !ids.has(id)
    })
    .map((root) => {
      const tree = [root]
      for (const row of tree) {
        for (const child of children.get(row.id) ?? []) tree.push(child)
      }
      return tree
    })
    .filter((tree) => tree.every((row) => DateTime.toEpochMillis(row.time.updated) <= cutoff))
    .map((tree) => tree.toReversed().map((row) => row.id))
}

type Progress = { -readonly [K in keyof KiloRetentionRpc.Progress]: KiloRetentionRpc.Progress[K] }
type Pass = { progress: Progress; done: Deferred.Deferred<void>; sealed: boolean }
const passes = new WeakMap<SessionStore.Interface, Pass>()

export const KiloRetentionPlugin = define<
  SessionStore.Service | Database.Service | Global.Service | RetentionRemoval.Service | Scope.Scope
>({
  id: KiloRetentionRpc.Definition.id,
  effect: Effect.fn("KiloRetention")(function* (ctx) {
    const store = yield* SessionStore.Service
    const database = yield* Database.Service
    const removal = yield* RetentionRemoval.Service
    const global = yield* Global.Service
    const scope = yield* Scope.Scope
    const sessions = yield* Effect.serviceOption(Session.Service)
    const jobs = yield* Effect.serviceOption(Job.Service)
    if (Option.isNone(sessions) || Option.isNone(jobs))
      return yield* Effect.die(new Error("Session retention requires sessions and jobs"))
    const policy = readRetentionConfig(global.config).pipe(
      Effect.map((raw) => ({ enabled: raw.enabled === true, maxAgeDays: raw.maxAgeDays ?? 30 })),
    )
    const last = ctx.storage.get("last").pipe(Effect.map((value) => Option.getOrUndefined(decode(value))))
    const status = Effect.gen(function* () {
      const settings = yield* policy
      const result = yield* last
      const pass = passes.get(store)
      return { policy: settings, ...(result && { last: result }), ...(pass && { progress: { ...pass.progress } }) }
    })
    const busy = Effect.gen(function* () {
      const ids = new Set(yield* sessions.value.active)
      for (const job of yield* jobs.value.backgroundJobs) {
        ids.add(job.sessionID)
        if (job.kind === "subagent") ids.add(job.childSessionID)
      }
      return ids
    })
    const sweep = Effect.fn("KiloRetention.sweep")(function* (pass: Pass, force: boolean) {
      const at = yield* Clock.currentTimeMillis
      const settings = yield* policy
      if (!settings.enabled) return
      const previous = yield* last
      if (!force && previous && at - previous.at < (23 * DAY) / 24) return
      const cutoff = at - settings.maxAgeDays * DAY
      const rows = yield* store.list()
      const trees = expiredTrees(rows, cutoff)
      const progress = pass.progress
      progress.total = trees.reduce((count, tree) => count + tree.length, 0)
      if (progress.phase !== "cancelling") progress.phase = "deleting"
      const cancelled = () => progress.phase === "cancelling"
      for (const members of trees) {
        const family = new Set(members)
        // Consent and in-memory activity are read once per family, outside the delete transaction.
        // The durable signals (claims, jobs, inbox, transcript writes, links) are rechecked for every leaf.
        const current = yield* policy
        if (!current.enabled || current.maxAgeDays > settings.maxAgeDays) progress.phase = "cancelling"
        if (cancelled()) break
        const active = !family.isDisjointFrom(yield* busy)
        const eligible = Effect.suspend(() =>
          active || cancelled()
            ? Effect.succeed(false)
            : protectedSessions(database.db, cutoff, family).pipe(Effect.map((ids) => ids.size === 0)),
        )
        for (const [index, id] of members.entries()) {
          if (cancelled()) break
          const outcome = yield* removal.removeLeaf(id, eligible).pipe(Effect.exit)
          if (outcome._tag === "Failure") {
            if (Cause.hasInterrupts(outcome.cause)) return yield* Effect.interrupt
            yield* Effect.logWarning("Session retention could not remove family", { id, cause: outcome.cause })
            progress.failed += members.length - index
            progress.processed += members.length - index
            break
          }
          if (!outcome.value) {
            if (cancelled()) break
            progress.skippedActive += members.length - index
            progress.total -= members.length - index
            break
          }
          progress.deleted++
          progress.processed++
        }
        if (cancelled()) break
      }
      pass.sealed = true
      const reclaimedBytes = cancelled() ? undefined : yield* reclaim(database.db)
      yield* ctx.storage.set("last", {
        at,
        scanned: rows.length,
        durationMs: (yield* Clock.currentTimeMillis) - at,
        deleted: progress.deleted,
        failed: progress.failed,
        skippedActive: progress.skippedActive,
        ...(cancelled() && { cancelled: true }),
        ...(reclaimedBytes !== undefined && { reclaimedBytes }),
      } satisfies KiloRetentionRpc.Result)
    })
    const run = Effect.fn("KiloRetention.run")(function* (force: boolean) {
      const current = passes.get(store)
      if (current) return yield* Deferred.await(current.done)
      const pass: Pass = {
        done: Deferred.makeUnsafe(),
        sealed: false,
        progress: { phase: "scanning", total: 0, processed: 0, deleted: 0, failed: 0, skippedActive: 0 },
      }
      passes.set(store, pass)
      yield* sweep(pass, force).pipe(
        Effect.onExit((exit) => {
          passes.delete(store)
          return Deferred.done(pass.done, exit)
        }),
        Effect.forkIn(scope),
      )
      yield* Deferred.await(pass.done)
    })
    yield* ctx.rpc
      .register(KiloRetentionRpc.Definition, {
        status: () => status,
        run: ({ force }) => run(force === true).pipe(Effect.andThen(status)),
        cancel: () =>
          Effect.sync(() => {
            const pass = passes.get(store)
            if (!pass || pass.sealed) return { requested: false }
            pass.progress.phase = "cancelling"
            return { requested: true }
          }),
      })
      .pipe(Effect.orDie)
    // Each Location's timer dies with its plugin; overlapping Locations join one pass and share the persistent gate.
    yield* run(false).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("Scheduled session retention failed", { cause }),
      ),
      Effect.repeat(Schedule.spaced("1 day")),
      Effect.delay("2 minutes"),
      Effect.forkScoped,
    )
  }),
})
