import { Effect } from "effect"
import { AccountUnavailable, ManagedAccountApiError } from "./wire"
import type { serveAccount as ServeAccount } from "./serve"

export const denyUnsupportedKiloOperation = Effect.suspend(
  () => new AccountUnavailable({ error: "not_available_in_this_mode" }),
)

export function managedAccountOperation<T>(run: (account: typeof ServeAccount, signal: AbortSignal) => Promise<T>) {
  return Effect.gen(function* () {
    // Keep the Linux credential lifecycle out of legacy CLI startup.
    const [{ serveAccount, accountFailure }, { AccountError }] = yield* Effect.promise(() =>
      Promise.all([import("./serve"), import("./uts")]),
    )
    return yield* Effect.tryPromise({
      try: (signal) => run(serveAccount, signal),
      catch: (error) => {
        const { reason, retryAfterSeconds } = accountFailure(error)
        return new ManagedAccountApiError({
          error: reason,
          ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
          ...((reason === "denied" || reason === "reconnect_required") && error instanceof AccountError
            ? { message: error.message }
            : {}),
        })
      },
    })
  })
}
