import { generateKeyPairSync } from "node:crypto"
import { homedir } from "node:os"
import { isAbsolute, join, win32 } from "node:path"
import { AccountError, client, environment, type AccountClient, type Display, type Grant } from "./uts"
import { accountStoreVersion, withAccountStore, type AccountStore } from "./store"
import { probeNativeAccountStore } from "./native"

export type LocalAccount = <T>(run: (store: AccountStore, oauth: AccountClient) => Promise<T>) => Promise<T>

export function accountLocation(
  platform: NodeJS.Platform = process.platform,
  source: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir(),
) {
  const env = environment(source.KILO_CLI_UTS_ENVIRONMENT)
  if (platform === "linux") {
    const xdg = source.XDG_DATA_HOME
    return { dir: join(xdg && isAbsolute(xdg) ? xdg : join(home, ".local", "share"), "kilo-uts"), env }
  }
  if (platform === "darwin") {
    return { dir: join(home, "Library", "Application Support", "kilo-uts"), env }
  }
  if (platform === "win32") {
    const local = source.LOCALAPPDATA
    const parent = local && win32.isAbsolute(local) ? local : win32.join(home, "AppData", "Local")
    const relative = win32.relative(home, parent)
    if (relative === ".." || relative.startsWith("..\\") || win32.isAbsolute(relative)) {
      throw new AccountError("Kilo account data must be inside the Windows user profile", "store_unavailable")
    }
    return { dir: win32.join(parent, "kilo-uts"), env }
  }
  throw new AccountError("Kilo UTS requires a supported system credential store", "store_prerequisite_absent")
}

export const localAccount: LocalAccount = async (run) => {
  const { dir, env } = accountLocation()
  if (process.platform !== "linux") await probeNativeAccountStore()
  return withAccountStore(dir, env, (store) => run(store, client(env)))
}

export function localAccountVersion() {
  const { dir, env } = accountLocation()
  return accountStoreVersion(dir, env)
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
  const record = await store.read(signal).catch(async (error: unknown) => {
    if (!(error instanceof AccountError) || error.reason !== "store_inconsistent") throw error
    // There is no refresh credential to revoke on the issuer. Explicit logout can still clear the local pointer.
    await store.clear(signal)
    return "credential_missing" as const
  })
  if (record === "credential_missing") return record
  if (record && record.phase !== "enrolling") {
    await revokeGrant(store, oauth, record.phase === "revoking" ? record.refresh : record.grant.refresh, signal, true)
  } else {
    await store.clear(signal)
  }
  return "signed_out"
}
