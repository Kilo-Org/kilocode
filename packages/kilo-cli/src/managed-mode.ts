// The CLI's managed-account mode is a matched pair: the explicit selector and the host's wire capability. A host that
// sets only the selector is an old v2 host, so `serve` stays on the legacy Gateway at startup rather than exposing a
// contract it cannot consume. The ordinary `account` commands key on the selector alone.
export type ManagedModeEnv = Readonly<Record<string, string | undefined>>

/** Both values are required (and exact); anything else is legacy. Pure so the host and the sync fence share it. */
export function managedAccount(env: ManagedModeEnv): boolean {
  return env.KILO_CLI_TOKEN_ISSUER === "uts" && env.KILO_CLI_MANAGED_ACCOUNT_WIRE === "1"
}
