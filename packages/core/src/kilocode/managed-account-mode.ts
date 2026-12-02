export function selectsManagedKiloAccount(env: Readonly<Record<string, string | undefined>> = process.env) {
  return env.KILO_CLI_TOKEN_ISSUER === "uts" && env.KILO_CLI_MANAGED_ACCOUNT_WIRE === "1"
}

let ownsGateway: (() => boolean) | undefined

export function setManagedKiloAccountGrantProbe(probe: () => boolean) {
  ownsGateway = probe
}

export function usesManagedKiloAccount() {
  return selectsManagedKiloAccount() && (ownsGateway?.() ?? true)
}

export function isKiloAuthKey(key: string) {
  return key.replace(/\/+$/, "") === "kilo"
}
