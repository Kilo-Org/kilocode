export function usesManagedKiloAccount(env: Readonly<Record<string, string | undefined>> = process.env) {
  return env.KILO_CLI_TOKEN_ISSUER === "uts" && env.KILO_CLI_MANAGED_ACCOUNT_WIRE === "1"
}

export function isKiloAuthKey(key: string) {
  return key.replace(/\/+$/, "") === "kilo"
}
