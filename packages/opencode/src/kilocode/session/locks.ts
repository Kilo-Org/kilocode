import { Effect, Semaphore } from "effect"

/**
 * Per-session, in-process locks that coordinate storage maintenance with
 * operations which require a complete and contiguous durable event log.
 *
 * Event-log compaction must not delete rows while a remote `sessionWarp` is
 * reading/replaying a session's log: the warp only links the session to its
 * remote workspace after the replay finishes, so a workspace-id check alone
 * leaves a race window. Both sides take this lock for their full critical
 * section. `withPermit` releases the permit on every exit path, including
 * failure and interruption.
 *
 * Entries are reference counted: the map entry for a session is removed once
 * its last caller leaves, so long-lived servers do not retain a semaphore per
 * historical session.
 *
 * Scope: a single server/CLI writer process, matching the rest of the storage
 * upkeep. This is not a cross-process coordinator and never touches the
 * database.
 */
export namespace KiloSessionLocks {
  interface Entry {
    readonly semaphore: Semaphore.Semaphore
    count: number
  }

  const locks = new Map<string, Entry>()

  /** Run an effect while holding the session's exclusive permit. */
  export const withLock = <A, E, R>(sessionID: string, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.gen(function* () {
      // Synchronous get-or-create: no effect boundary between the lookup and the
      // count increment, so concurrent callers always share one entry.
      let entry = locks.get(sessionID)
      if (!entry) {
        entry = { semaphore: Semaphore.makeUnsafe(1), count: 0 }
        locks.set(sessionID, entry)
      }
      entry.count += 1
      const release = Effect.sync(() => {
        entry.count -= 1
        // Only delete while we still own this exact entry; a recreated entry
        // after the count reached zero must not be removed by a stale finalizer.
        if (entry.count === 0 && locks.get(sessionID) === entry) locks.delete(sessionID)
      })
      return yield* entry.semaphore.withPermit(effect).pipe(Effect.ensuring(release))
    })
}
