import { generateKeyPairSync } from "node:crypto"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import { AccountError, client, environment, type AccountClient, type Display, type Environment, type Grant } from "./uts"
import { accountStoreOwnsGateway, accountStoreVersion, withAccountStore, type AccountStore } from "./store"

export type LocalAccount = <T>(run: (store: AccountStore, oauth: AccountClient) => Promise<T>) => Promise<T>

function accountLocation() {
  if (process.platform !== "linux") {
    throw new AccountError("Kilo UTS requires Linux with Secret Service, gdbus, and secret-tool", "store_unavailable")
  }
  const env = environment(process.env.KILO_CLI_UTS_ENVIRONMENT)
  const xdg = process.env.XDG_DATA_HOME
  const dir = join(xdg && isAbsolute(xdg) ? xdg : join(homedir(), ".local", "share"), "kilo-uts")
  return { dir, env }
}

let active: { dir: string; env: Environment; oauth: AccountClient } | undefined

export const localAccount: LocalAccount = (run) => {
  const { dir, env } = accountLocation()
  if (active?.dir !== dir || active.env !== env) active = { dir, env, oauth: client(env) }
  const { oauth } = active
  return withAccountStore(dir, env, (store) => run(store, oauth))
}

export function localAccountVersion() {
  const { dir, env } = accountLocation()
  return accountStoreVersion(dir, env)
}

export function localAccountOwnsGateway() {
  try {
    const { dir, env } = accountLocation()
    return accountStoreOwnsGateway(dir, env)
  } catch {
    // An unreadable pointer cannot authorize a downgrade to the legacy credential.
    return true
  }
}

export async function enroll<T>(
  store: AccountStore,
  oauth: AccountClient,
  flow: "device" | "browser",
  display: Display,
  open: (url: string) => Promise<unknown>,
  signal: AbortSignal,
  beforePublish: (grant: Grant) => Promise<{ result: T; subject: string }>,
  browserFallback: boolean,
) {
  const record = await store.read(signal)
  if (record?.phase === "revoking" || record?.phase === "verifying") {
    throw new AccountError("Kilo sign-out is pending; run account logout again", "revocation_pending")
  }
  if (record?.phase === "active") {
    throw new AccountError("A Kilo grant already exists; run account logout before signing in again", "already_signed_in")
  }
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .privateKey.export({ type: "pkcs8", format: "der" })
    .toString("base64url")
  await store.write({ phase: "enrolling", key }, signal)
  let grant: Grant | undefined
  let durable = false
  try {
    grant = await oauth.acquire(flow, key, display, open, signal, browserFallback)
    await store.write({ phase: "verifying", grant })
    durable = true
    signal.throwIfAborted()
    const { result, subject } = await beforePublish(grant)
    signal.throwIfAborted()
    // Only a callback that verified the issuer profile names the subject that may be published.
    store.verify(subject)
    await store.write({ phase: "active", grant }, signal)
    signal.throwIfAborted()
    return result
  } catch (error) {
    if (grant) await revokeGrant(store, oauth, grant.refresh, AbortSignal.timeout(20_000), durable)
    else await store.clear()
    throw error
  }
}

async function revokeGrant(
  store: AccountStore,
  oauth: AccountClient,
  refresh: string,
  signal: AbortSignal,
  durable: boolean,
) {
  let persistence: { cause: unknown } | undefined
  try {
    if (durable) store.fenceRevocation()
    else await store.write({ phase: "revoking", refresh }, signal)
  } catch (cause) {
    if (durable) throw cause
    persistence = { cause }
  }
  try {
    await oauth.revoke(refresh, signal)
  } catch {
    if (persistence) throw new AccountError("Kilo could not persist the pending revocation", "store_unavailable")
    throw new AccountError("Kilo sign-out is pending; run account logout again", "revocation_pending")
  }
  try {
    await store.clear(signal)
  } catch {
    throw new AccountError("Kilo sign-out cleanup is pending; run account logout again", "revocation_pending")
  }
  if (persistence) throw persistence.cause
}

export async function revokeAccount(store: AccountStore, oauth: AccountClient, signal: AbortSignal) {
  const record = await store.read(signal)
  if (record && record.phase !== "enrolling") {
    await revokeGrant(store, oauth, record.phase === "revoking" ? record.refresh : record.grant.refresh, signal, true)
  } else {
    await store.clear(signal)
  }
}
