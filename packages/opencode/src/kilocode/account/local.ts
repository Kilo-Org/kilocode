import { generateKeyPairSync } from "node:crypto"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import { AccountError, client, environment, type AccountClient, type Display, type Grant } from "./uts"
import { withAccountStore, type AccountStore } from "./store"

export type LocalAccount = <T>(run: (store: AccountStore, oauth: AccountClient) => Promise<T>) => Promise<T>

export const localAccount: LocalAccount = async (run) => {
  if (process.platform !== "linux") {
    throw new AccountError("Kilo UTS requires Linux with Secret Service, gdbus, and secret-tool", "store_unavailable")
  }
  const env = environment(process.env.KILO_CLI_UTS_ENVIRONMENT)
  const xdg = process.env.XDG_DATA_HOME
  const dir = join(xdg && isAbsolute(xdg) ? xdg : join(homedir(), ".local", "share"), "kilo-uts")
  return withAccountStore(dir, env, (store) => run(store, client(env)))
}

export async function enroll<T>(
  store: AccountStore,
  oauth: AccountClient,
  flow: "device" | "browser",
  display: Display,
  open: (url: string) => Promise<unknown>,
  signal: AbortSignal,
  beforePublish: (grant: Grant) => Promise<T>,
  browserFallback: boolean,
) {
  const record = await store.read(signal)
  if (record?.phase === "revoking") {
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
  try {
    grant = await oauth.acquire(flow, key, display, open, signal, browserFallback)
    signal.throwIfAborted()
    const result = await beforePublish(grant)
    signal.throwIfAborted()
    await store.write({ phase: "active", grant }, signal)
    signal.throwIfAborted()
    return result
  } catch (error) {
    if (grant) {
      await store.write({ phase: "revoking", refresh: grant.refresh }).catch(() => undefined)
      try {
        await oauth.revoke(grant.refresh, AbortSignal.timeout(10_000))
      } catch {
        throw new AccountError("Kilo could not finish revoking the unsaved grant", "revocation_pending")
      }
    }
    await store.clear()
    throw error
  }
}

export async function revokeAccount(store: AccountStore, oauth: AccountClient, signal: AbortSignal) {
  const record = await store.read(signal)
  if (record && record.phase !== "enrolling") {
    const refresh = record.phase === "active" ? record.grant.refresh : record.refresh
    if (record.phase === "active") await store.write({ phase: "revoking", refresh }, signal)
    try {
      await oauth.revoke(refresh, signal)
    } catch {
      throw new AccountError("Kilo sign-out is pending; run account logout again", "revocation_pending")
    }
  }
  await store.clear(signal)
}
