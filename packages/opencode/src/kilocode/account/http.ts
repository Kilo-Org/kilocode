import { Effect } from "effect"
import { usesManagedKiloAccount } from "@opencode-ai/core/kilocode/managed-account-mode"
import { AccountUnavailable, ManagedAccountApiError } from "./wire"
import type { serveAccount as ServeAccount } from "./serve"

export const denyUnsupportedKiloOperation = Effect.suspend(() =>
  usesManagedKiloAccount() ? new AccountUnavailable({ error: "not_available_in_this_mode" }) : Effect.void,
)

export function managedAccountOperation<T>(run: (account: typeof ServeAccount, signal: AbortSignal) => Promise<T>) {
  return Effect.gen(function* () {
    // Keep the Linux credential lifecycle out of legacy CLI startup.
    const { serveAccount, accountFailure } = yield* Effect.promise(() => import("./serve"))
    return yield* Effect.tryPromise({
      try: (signal) => run(serveAccount, signal),
      catch: (error) => {
        const { reason, retryAfterSeconds } = accountFailure(error)
        return new ManagedAccountApiError({
          error: reason,
          ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
        })
      },
    })
  })
}
