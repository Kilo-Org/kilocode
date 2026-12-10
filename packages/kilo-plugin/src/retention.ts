import { Config } from "@opencode/core/config"
import { Database } from "@opencode/core/database/database"
import { Job } from "@opencode/core/job"
import { KiloConfigPolicy } from "@opencode/core/kilocode/config/policy"
import { Session } from "@opencode/core/session"
import { SessionStore } from "@opencode/core/session/store"
import { define } from "@opencode/plugin/effect/plugin"
import { KiloRetentionRpc } from "@opencode/schema/kilocode/retention"
import type { SessionID } from "@opencode/schema/session-id"
import { Global } from "@opencode/util/global"
import { Cause, Clock, DateTime, Deferred, Effect, Option, Schedule, Schema, Scope } from "effect"
import { reclaim } from "./retention-reclaim"

const DAY = 86_400_000
const decode = Schema.decodeUnknownOption(KiloRetentionRpc.Result)
type Row = { id: SessionID; parentID?: SessionID; fork?: { sessionID: SessionID }; time: { updated: DateTime.Utc } }

// Session.remove cascades: a fresh child protects its ancestors and an old child stays with its fresh parent.
function groupTrees(rows: readonly Row[], parent: (row: Row) => SessionID | undefined) {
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
}

export function expiredTrees(rows: readonly Row[], cutoff: number) {
  return groupTrees(rows, (row) => row.parentID ?? row.fork?.sessionID)
    .filter((tree) => tree.every((row) => DateTime.toEpochMillis(row.time.updated) <= cutoff))
    .flatMap((tree) => {
      const family = new Set(tree.map((row) => row.id))
      // Session.remove cascades parentID, but v2 stores a fork as an independent physical root.
      return groupTrees(tree, (row) => row.parentID).map((members) => ({ family, members }))
    })
}

type Progress = { -readonly [K in keyof KiloRetentionRpc.Progress]: KiloRetentionRpc.Progress[K] }
type Pass = { progress: Progress; done: Deferred.Deferred<void>; sealed: boolean }
const passes = new WeakMap<SessionStore.Interface, Pass>()

export const KiloRetentionPlugin = define<SessionStore.Service | Database.Service | Global.Service | Scope.Scope>({
  id: KiloRetentionRpc.Definition.id,
  effect: Effect.fn("KiloRetention")(function* (ctx) {
    const store = yield* SessionStore.Service
    const database = yield* Database.Service
    const global = yield* Global.Service
    const scope = yield* Scope.Scope
    // The supervisor supplies Location config and the process-global session and job services.
    const config = yield* Effect.serviceOption(Config.Service)
    const sessions = yield* Effect.serviceOption(Session.Service)
    const jobs = yield* Effect.serviceOption(Job.Service)
    if (Option.isNone(config) || Option.isNone(sessions) || Option.isNone(jobs))
      return yield* Effect.die(new Error("Session retention requires config, sessions and jobs"))
    const policy = config.value.entries().pipe(
      Effect.map((entries) => {
        const raw = KiloConfigPolicy.retentionConfig(entries, global.config)
        const days = raw.maxAgeDays
        return {
          enabled: raw.enabled === true,
          maxAgeDays: days !== undefined && Number.isSafeInteger(days) && days >= 1 ? days : 30,
        }
      }),
    )
    const last = ctx.storage.get("last").pipe(Effect.map((value) => Option.getOrUndefined(decode(value))))
    const status = Effect.gen(function* () {
      const settings = yield* policy
      const result = yield* last
      const pass = passes.get(store)
      return { policy: settings, ...(result && { last: result }), ...(pass && { progress: { ...pass.progress } }) }
    })
    const busy = Effect.gen(function* () {
      const ids = new Set(yield* store.listSuspended())
      for (const job of yield* jobs.value.backgroundJobs) {
        ids.add(job.sessionID)
        if (job.kind === "subagent") ids.add(job.childSessionID)
      }
      for (const id of yield* sessions.value.active) ids.add(id)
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
      progress.total = trees.reduce((count, tree) => count + tree.members.length, 0)
      if (progress.phase !== "cancelling") progress.phase = "deleting"
      const cancelled = () => progress.phase === "cancelling"
      for (const { family, members } of trees) {
        if (cancelled()) break
        const active = yield* busy
        // Read only rows touched since the scan. A resumed member or a newly created child/fork of any member
        // now protects this family, even if its execution has already released its claim.
        const changed = yield* store.list({
          order: "asc",
          anchor: { direction: "next", time: at - 1, id: members[0]!.id },
        })
        // A Settings edit can withdraw consent or extend the age limit during a long pass.
        const current = yield* policy
        if (!current.enabled || current.maxAgeDays > settings.maxAgeDays) progress.phase = "cancelling"
        if (cancelled()) break
        if (
          !family.isDisjointFrom(active) ||
          changed.some(
            (row) =>
              family.has(row.id) ||
              (row.parentID && family.has(row.parentID)) ||
              (row.fork && family.has(row.fork.sessionID)),
          )
        ) {
          progress.skippedActive += members.length
          progress.total -= members.length
          continue
        }
        const removed = yield* sessions.value.remove(members[0]!.id).pipe(Effect.exit)
        if (removed._tag === "Failure" && Cause.hasInterrupts(removed.cause)) return yield* Effect.interrupt
        const left =
          removed._tag === "Success"
            ? []
            : yield* Effect.filter(members, (row) => store.get(row.id).pipe(Effect.map(Boolean)))
        progress.failed += left.length
        progress.deleted += members.length - left.length
        progress.processed += members.length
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
      Effect.catchCause((cause) => Effect.logWarning("Scheduled session retention failed", { cause })),
      Effect.repeat(Schedule.spaced("1 day")),
      Effect.delay("2 minutes"),
      Effect.forkScoped,
    )
  }),
})
