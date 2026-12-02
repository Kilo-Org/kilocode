// The client speaks only the managed account protocol. Session sync keeps its local capture, but its legacy cloud
// transport (the old bearer, exchange and RPCs) is not part of this client: every credential read and network entry
// point is refused before any environment or store access.
import { Effect } from "effect"
import { fail } from "./protocol"

const MESSAGE = "Session sync is not available in the managed account mode"
const credentialFailure = fail("credential_unavailable", MESSAGE)
const syncFailure = fail("sync_disabled", MESSAGE)

/** A credential read that never reaches the legacy environment or store. */
export const credential = () => Effect.fail(credentialFailure)

/** Wraps an RPC that can still enter so it always refuses with the existing typed failure. */
export function refuse<A, E, R>(_run: () => Effect.Effect<A, E, R>) {
  return Effect.fail(syncFailure)
}
