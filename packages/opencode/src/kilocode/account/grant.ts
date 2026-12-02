import { setManagedKiloAccountGrantProbe } from "@opencode-ai/core/kilocode/managed-account-mode"
import { localAccountVersion } from "./local"

// A cross-process login may publish a grant while this process serves; a short cache keeps the store read off the
// per-request path while still observing that move promptly.
const CACHE_MS = 1_000
let checkedAt = 0
let active = false

function hasGrant() {
  const now = Date.now()
  if (now - checkedAt < CACHE_MS) return active
  checkedAt = now
  try {
    active = localAccountVersion() !== null
  } catch {
    // No usable account store on this platform or in this environment means no managed grant: stay legacy.
    active = false
  }
  return active
}

/**
 * Makes the managed account mode grant-aware: the legacy `kilo` credential stays usable until this store holds a
 * managed account. The account layer owns the store, so it installs the probe from the CLI bootstrap.
 */
export function installManagedKiloAccountGrantProbe() {
  setManagedKiloAccountGrantProbe(hasGrant)
}
