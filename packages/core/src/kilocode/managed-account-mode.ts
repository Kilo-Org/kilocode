// Kilo's managed account wire is the only account protocol this client speaks. The function stays a named seam so
// the credential fences below it can be read as one rule: no Kilo bearer is ever read, stored or sent outside UTS.
export function usesManagedKiloAccount() {
  return process.env.KILO_CLI_MANAGED_ACCOUNT_WIRE === "1"
}

export function isKiloAuthKey(key: string) {
  return key.replace(/\/+$/, "") === "kilo"
}
