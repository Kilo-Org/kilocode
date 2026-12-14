import type { KiloReviewRpc } from "@opencode/schema/kilocode/review"
import type { SessionID } from "@opencode/schema/session-id"
import { Cause, Deferred, Effect } from "effect"

export const IDLE_REVIEW_STATUS: KiloReviewRpc.ReviewStatus = {
  active: false,
  kind: null,
  phase: null,
  reviewId: null,
  completedBatches: 0,
  totalBatches: 0,
}

export interface ActiveReviewHandle {
  readonly bindReview: (reviewId: string) => Effect.Effect<boolean>
  readonly setRunning: (input: { readonly reviewId: string; readonly totalBatches: number }) => Effect.Effect<boolean>
  readonly markBatchCompleted: () => Effect.Effect<void>
  readonly isActive: () => boolean
}

export type ReviewRunOutcome<A> =
  | { readonly kind: "busy" }
  | { readonly kind: "completed"; readonly value: A }
  | { readonly kind: "cancelled"; readonly reviewId: string | null }

export interface ReviewRunController {
  readonly getStatus: (sessionID: SessionID) => KiloReviewRpc.ReviewStatus
  readonly isActive: (sessionID: SessionID) => boolean
  readonly setEmitter: (emit: (event: KiloReviewRpc.StatusUpdated) => Effect.Effect<void, unknown>) => void
  readonly run: <A, E, R>(input: {
    readonly sessionID: SessionID
    readonly kind: KiloReviewRpc.ReviewKind
    readonly work: (handle: ActiveReviewHandle) => Effect.Effect<A, E, R>
  }) => Effect.Effect<ReviewRunOutcome<A>, E, R>
  readonly cancel: (sessionID: SessionID) => Effect.Effect<boolean>
  readonly cancelByKind: (kind: KiloReviewRpc.ReviewKind) => Effect.Effect<number>
}

type ActiveEntry = {
  status: KiloReviewRpc.ReviewStatus
  cancelled: boolean
  readonly cancelSignal: Deferred.Deferred<void>
}

/**
 * Coordinates one active review per session across manual `/review` and `/autoreview`.
 * Racing the review workflow against a cancellation signal lets callers abort at any stage—while gathering
 * diffs, building the ChangeGraph, or mid-fan-out before later chunks have allocated sub-agents.
 */
export function createReviewController(): ReviewRunController {
  const entries = new Map<SessionID, ActiveEntry>()
  let emit: (event: KiloReviewRpc.StatusUpdated) => Effect.Effect<void, unknown> = () => Effect.void

  const publish = (sessionID: SessionID, status: KiloReviewRpc.ReviewStatus) =>
    emit({ sessionID, status }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("Could not emit review status RPC update", {
              sessionID,
              cause: Cause.pretty(cause),
            }),
      ),
    )

  return {
    getStatus: (sessionID) => entries.get(sessionID)?.status ?? IDLE_REVIEW_STATUS,
    isActive: (sessionID) => entries.has(sessionID),
    setEmitter: (next) => {
      emit = next
    },
    cancel: (sessionID) =>
      Effect.gen(function* () {
        const entry = entries.get(sessionID)
        if (!entry || entry.cancelled) return false
        entry.cancelled = true
        yield* Deferred.succeed(entry.cancelSignal, undefined).pipe(Effect.ignore)
        return true
      }),
    cancelByKind: (kind) =>
      Effect.gen(function* () {
        let count = 0
        for (const entry of entries.values()) {
          if (entry.status.kind !== kind || entry.cancelled) continue
          entry.cancelled = true
          count += 1
          yield* Deferred.succeed(entry.cancelSignal, undefined).pipe(Effect.ignore)
        }
        return count
      }),
    run: ({ sessionID, kind, work }) =>
      Effect.gen(function* () {
        const cancelSignal = yield* Deferred.make<void>()
        const entry: ActiveEntry = {
          status: {
            active: true,
            kind,
            phase: "preparing",
            reviewId: null,
            completedBatches: 0,
            totalBatches: 0,
          },
          cancelled: false,
          cancelSignal,
        }
        const claimed = yield* Effect.sync(() => {
          if (entries.has(sessionID)) return false
          entries.set(sessionID, entry)
          return true
        })
        if (!claimed) return { kind: "busy" } as const

        const handle: ActiveReviewHandle = {
          bindReview: (reviewId) =>
            Effect.sync(() => {
              if (entries.get(sessionID) !== entry || entry.cancelled) return false
              entry.status = { ...entry.status, reviewId }
              return true
            }),
          setRunning: ({ reviewId, totalBatches }) =>
            Effect.gen(function* () {
              const active = yield* Effect.sync(() => {
                if (entries.get(sessionID) !== entry || entry.cancelled) return false
                entry.status = {
                  active: true,
                  kind,
                  phase: "running",
                  reviewId,
                  completedBatches: 0,
                  totalBatches,
                }
                return true
              })
              if (!active) return false
              yield* publish(sessionID, entry.status)
              return true
            }),
          markBatchCompleted: () =>
            Effect.gen(function* () {
              if (entries.get(sessionID) !== entry || entry.cancelled) return
              entry.status = {
                ...entry.status,
                completedBatches: Math.min(entry.status.totalBatches, entry.status.completedBatches + 1),
              }
              yield* publish(sessionID, entry.status)
            }),
          isActive: () => entries.get(sessionID) === entry && !entry.cancelled,
        }

        return yield* Effect.gen(function* () {
          yield* publish(sessionID, entry.status)
          let completedBeforeCancel = false
          const outcome = yield* Effect.raceFirst(
            work(handle).pipe(
              // Read `entry.cancelled` and store the value in one synchronous step: whichever of work/signal settles
              // first, no `cancel()` can interleave between the final value and the observation of the flag.
              Effect.flatMap((value) =>
                Effect.sync(() => {
                  completedBeforeCancel = !entry.cancelled
                  return { kind: "completed" as const, value }
                }),
              ),
            ),
            Deferred.await(cancelSignal).pipe(
              Effect.map(() => ({ kind: "cancelled" as const, reviewId: entry.status.reviewId })),
            ),
          )
          // A workflow that completed before any `cancel()` must keep its result: cancelling a near-complete review
          // must not discard the value the harness already produced or mark its already-landed graph cancelled.
          // Otherwise work that observed `entry.cancelled` (e.g. `setRunning`/`bindReview` returned false) and exited
          // before the `cancelSignal` fiber won `raceFirst` still reports cancellation, so callers emit the notice.
          if (outcome.kind === "completed" && completedBeforeCancel) return outcome
          if (outcome.kind === "completed" || entry.cancelled)
            return { kind: "cancelled" as const, reviewId: entry.status.reviewId }
          return outcome
        }).pipe(
          Effect.ensuring(
            Effect.gen(function* () {
              const removed = yield* Effect.sync(() => {
                if (entries.get(sessionID) !== entry) return false
                entries.delete(sessionID)
                return true
              })
              if (removed) yield* publish(sessionID, IDLE_REVIEW_STATUS)
            }),
          ),
        )
      }),
  }
}
