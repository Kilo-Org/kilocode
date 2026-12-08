import { EffectDrizzleQueryError } from "drizzle-orm/effect-core/errors"
import { Cause, Effect, Schedule } from "effect"
import { isSqlError } from "effect/sql/SqlError"

export function isLockTimeout(error: unknown): boolean {
  if (isSqlError(error)) return error.reason._tag === "LockTimeoutError"
  if (error instanceof EffectDrizzleQueryError && Cause.isCause(error.cause)) {
    return error.cause.reasons.some(
      (reason) =>
        !Cause.isInterruptReason(reason) && isLockTimeout(Cause.isFailReason(reason) ? reason.error : reason.defect),
    )
  }
  return false
}

// Another local kilo2 process (such as the VS Code extension server) shares the same SQLite database.
// Retrying transient lock timeouts during boot keeps a single busy-timeout window from wedging the daemon.
export function retryLockTimeout<A, E, R>(effect: Effect.Effect<A, E, R>) {
  return effect.pipe(
    Effect.retry({
      while: isLockTimeout,
      times: 5,
      schedule: Schedule.spaced("200 millis"),
    }),
  )
}
