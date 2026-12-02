/**
 * The managed Kilo account target: the explicit selector and the host's wire capability, exactly. A host that sets
 * only the selector is an older host, so `serve` keeps the legacy Gateway at startup. Every managed route (sign-in,
 * reconnect, status, logout) is selected by this pair so it exists before the session has an active grant.
 */
export function selectsManagedKiloAccount(env: Readonly<Record<string, string | undefined>> = process.env) {
  return env.KILO_CLI_TOKEN_ISSUER === "uts" && env.KILO_CLI_MANAGED_ACCOUNT_WIRE === "1"
}

let grant: (() => boolean) | undefined

/**
 * The CLI installs a probe for its managed account store before any command runs. Until the store holds a managed
 * grant, the legacy `kilo` credential stays readable and the legacy Gateway stays usable, so an already-signed-in
 * session keeps working until it moves. Entry points that do not run the account layer keep the target's behavior.
 */
export function setManagedKiloAccountGrantProbe(probe: (() => boolean) | undefined) {
  grant = probe
}

/**
 * Managed behavior that hides or replaces the legacy `kilo` credential. It needs an active managed grant, not just
 * the target pair: a session that has not moved yet keeps its legacy account.
 */
export function usesManagedKiloAccount(env: Readonly<Record<string, string | undefined>> = process.env) {
  return selectsManagedKiloAccount(env) && (grant ? grant() : true)
}

export function isKiloAuthKey(key: string) {
  return key.replace(/\/+$/, "") === "kilo"
}
