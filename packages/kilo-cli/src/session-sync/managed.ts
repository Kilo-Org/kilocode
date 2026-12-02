// The managed-account fence of the session-sync transport. The node still exists so local capture
// keeps working, but the legacy Kilo credential, admission and RPCs never run: every read or mutation is refused before
// it starts. Keeping the fence here keeps the legacy composition in `index.ts` unchanged.
import { KiloAccount } from "@kilocode/gateway-core"
import { Credential } from "@opencode/core/credential"
import { IntegrationID } from "@opencode/schema/integration-id"
import { Effect } from "effect"
import { managedAccount } from "../managed-mode"
import { fail } from "./protocol"

const MESSAGE = "Session sync is not available in the managed account mode"
const credentialFailure = fail("credential_unavailable", MESSAGE)
const syncFailure = fail("sync_disabled", MESSAGE)

/** The legacy Kilo credential read, refused in managed mode before any environment or store access. */
export function makeCredential(credentials: Credential.Interface) {
  return Effect.fn("SessionSync.credential")(function* () {
    if (managedAccount()) return yield* Effect.fail(credentialFailure)
    const override = KiloAccount.envToken() ?? KiloAccount.authContent()
    if (override) return override.token
    if (override === null)
      return yield* fail("credential_unavailable", "Sign in with a personal Kilo account to synchronize sessions")
    const saved = (yield* credentials.list(IntegrationID.make("kilo"))).at(-1)?.value
    if (!saved || saved.type === "external")
      return yield* fail("credential_unavailable", "Sign in with a personal Kilo account to synchronize sessions")
    return saved.type === "oauth" ? saved.access : saved.key
  })
}

/** Wraps an RPC that can still enter so managed mode refuses it with the existing typed failure. */
export function refuse<A, E, R>(run: () => Effect.Effect<A, E, R>) {
  return Effect.suspend<A, E | typeof syncFailure, R>(() => (managedAccount() ? Effect.fail(syncFailure) : run()))
}
