import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import { accountRecordVersion } from "./account/store"
import { environment } from "./account/uts"

// The CLI's managed-account target is a matched pair: the explicit selector and the host's wire capability. A host
// that sets only the selector is an old v2 host, so `serve` stays on the legacy Gateway rather than exposing a
// contract it cannot consume. Every managed surface (sign-in, reconnect, status, logout) is selected by the pair,
// so a host can offer the reconnect while the session still uses its legacy credential.
export type ManagedModeEnv = Readonly<Record<string, string | undefined>>

/** Both values are required (and exact); anything else is legacy. Pure so the host and the sync fence share it. */
export function selectsManagedAccount(env: ManagedModeEnv): boolean {
  return env.KILO_CLI_TOKEN_ISSUER === "uts" && env.KILO_CLI_MANAGED_ACCOUNT_WIRE === "1"
}

/**
 * Whether this process already holds a managed account record. A session that has not moved yet keeps the legacy
 * Gateway: its legacy credential stays usable until `kilo account login` publishes a managed record.
 */
export function managedAccountGrant(env: ManagedModeEnv = process.env): boolean {
  if (!selectsManagedAccount(env)) return false
  const xdg = env.XDG_DATA_HOME
  const dir = join(xdg && isAbsolute(xdg) ? xdg : join(homedir(), ".local", "share"), "kilo-uts")
  try {
    return accountRecordVersion(dir, environment(env.KILO_CLI_UTS_ENVIRONMENT)) !== null
  } catch {
    // No usable account store in this environment means no managed grant: stay legacy.
    return false
  }
}

/** The managed account behavior: the target pair and an existing managed grant. */
export function managedAccount(env: ManagedModeEnv): boolean {
  return selectsManagedAccount(env) && managedAccountGrant(env)
}
