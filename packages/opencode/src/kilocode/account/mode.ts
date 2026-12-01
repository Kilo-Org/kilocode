export function usesManagedKiloAccount() {
  return process.env.KILO_CLI_TOKEN_ISSUER === "uts"
}

export function isKiloAuthKey(key: string) {
  return key.replace(/\/+$/, "") === "kilo"
}
