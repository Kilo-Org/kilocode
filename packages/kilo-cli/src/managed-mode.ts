import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import { accountStoreOwnsGateway } from "./account/store"
import { environment } from "./account/uts"

export function selectsManagedAccount() {
  return process.env.KILO_CLI_TOKEN_ISSUER === "uts" && process.env.KILO_CLI_MANAGED_ACCOUNT_WIRE === "1"
}

export function managedAccount(selected = selectsManagedAccount()) {
  if (!selected) return false
  try {
    const xdg = process.env.XDG_DATA_HOME
    const dir = join(xdg && isAbsolute(xdg) ? xdg : join(homedir(), ".local", "share"), "kilo-uts")
    return accountStoreOwnsGateway(dir, environment(process.env.KILO_CLI_UTS_ENVIRONMENT))
  } catch {
    // An unreadable pointer cannot authorize a downgrade to the legacy credential.
    return true
  }
}
