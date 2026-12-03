import { createHash, generateKeyPairSync } from "node:crypto"
import { homedir } from "node:os"
import { isAbsolute, join, win32 } from "node:path"
import {
  AccountError,
  client,
  environment,
  type AccountClient,
  type Display,
  type Environment,
  type Grant,
  type PolicyGrant,
} from "./uts"
import { accountStoreVersion, withAccountStore, type AccountRecord, type AccountStore } from "./store"
import { keyringFor } from "./keyring"
import { windowsLocalAppData } from "./windows-shell"

export type LocalAccount = <T>(run: (store: AccountStore, oauth: AccountClient) => Promise<T>) => Promise<T>
export type LogoutOutcome = "signed_out" | "local_reset"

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
  if (platform === "win32") return { dir: win32.join(windowsLocalAppData(), "kilo-uts"), env }
  throw new AccountError("Kilo UTS requires a supported system credential store", "store_prerequisite_absent")
}

let active: { dir: string; env: Environment; oauth: AccountClient } | undefined

export const localAccount: LocalAccount = async (run) => {
  const { dir, env } = accountLocation()
  if (active?.dir !== dir || active.env !== env) {
    active = { dir, env, oauth: client(env) }
  }
  return withAccountStore(dir, env, (store) => run(store, active!.oauth), undefined, (saved) =>
    keyringFor(dir, saved),
  )
}

export function localAccountVersion() {
  const { dir, env } = accountLocation()
  return accountStoreVersion(dir, env)
}

export function accountVersionStamp(version: string) {
  return createHash("sha256").update("kilo-managed-account:v1:").update(version).digest("base64url")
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
    throw new AccountError(
      "A Kilo grant already exists; run account logout before signing in again",
      "already_signed_in",
    )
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
    if (grant) {
      // A rejected or cancelled enrollment must not leave the minted grant and its signing key cached for later use.
      try {
        await revokeGrant(store, oauth, grant.refresh, AbortSignal.timeout(20_000), durable)
      } finally {
        oauth.forget(grant.sid)
      }
    } else await store.clear()
    throw error
  }
}

export async function selectPolicyOrganization(
  run: LocalAccount,
  org: string,
  display: Display,
  open: (url: string) => Promise<unknown>,
  signal: AbortSignal,
) {
  const { record, oauth, version } = await run(async (store, oauth) => ({
    record: await store.read(signal),
    version: store.version(),
    oauth,
  }))
  if (record?.phase !== "active" || !(await oauth.status(record.grant, signal))) {
    throw new AccountError("Sign in to your Kilo account before selecting an organization")
  }
  let issued: PolicyGrant | undefined
  try {
    const policy = await oauth.acquirePolicy(org, record.grant, display, open, signal, async (grant) => {
      issued = grant
      await run((store) => store.rememberPolicy(grant))
    })
    await run(async (store) => {
      signal.throwIfAborted()
      if (store.version() !== version) {
        throw new AccountError("The Kilo account changed; select an organization again", "account_busy")
      }
      if (record.policy) await store.rememberPolicy(record.policy)
      store.verify(record.grant.sub)
      await store.write({ ...record, policy }, signal)
    })
  } catch (error) {
    if (issued) {
      const { sid } = issued
      await oauth.revoke(issued.refresh, AbortSignal.timeout(10_000)).catch(() => {
        throw new AccountError("Kilo organization revocation is pending; run account logout", "revocation_pending")
      })
      oauth.forget(sid)
      await run((store) => store.acknowledgePolicy(sid))
    }
    throw error
  }
  if (record.policy) {
    const previous = record.policy
    try {
      await oauth.revoke(previous.refresh, signal)
      oauth.forget(previous.sid)
      await run((store) => store.acknowledgePolicy(previous.sid))
    } catch {
      throw new AccountError(
        "Organization selected; revocation of the previous organization is pending. Run account logout to retry.",
        "revocation_pending",
      )
    }
  }
}

async function revokePolicies(store: AccountStore, oauth: AccountClient, signal: AbortSignal, fallback?: PolicyGrant) {
  return store.revokePolicies(async (refresh, sid) => {
    await oauth.revoke(refresh, signal)
    oauth.forget(sid)
  }, signal, fallback)
}

async function revokeGrant(
  store: AccountStore,
  oauth: AccountClient,
  refresh: string,
  signal: AbortSignal,
  durable: boolean,
  policy?: PolicyGrant,
): Promise<LogoutOutcome> {
  let persistence: { cause: unknown } | undefined
  try {
    if (durable) store.fenceRevocation()
    else await store.write({ phase: "revoking", refresh }, signal)
  } catch (cause) {
    if (durable) throw cause
    persistence = { cause }
  }
  const [personal, organizations] = await Promise.allSettled([
    oauth.revoke(refresh, signal),
    revokePolicies(store, oauth, signal, policy),
  ])
  if (personal.status === "rejected" || organizations.status === "rejected") {
    if (persistence) throw new AccountError("Kilo could not persist the pending revocation", "store_unavailable")
    throw new AccountError("Kilo sign-out is pending; run account logout again", "revocation_pending")
  }
  try {
    await store.clear(signal)
  } catch {
    throw new AccountError("Kilo sign-out cleanup is pending; run account logout again", "revocation_pending")
  }
  if (persistence) throw persistence.cause
  return organizations.value === "complete" ? "signed_out" : "local_reset"
}

export async function revokeAccount(
  store: AccountStore,
  oauth: AccountClient,
  signal: AbortSignal,
): Promise<LogoutOutcome> {
  let record: AccountRecord | undefined
  try {
    record = await store.read(signal, "logout")
  } catch (error) {
    if (!(error instanceof AccountError) || error.reason !== "store_inconsistent") throw error
    await revokePolicies(store, oauth, signal).catch(() => {
      throw new AccountError("Kilo sign-out is pending; run account logout again", "revocation_pending")
    })
    await store.clear(signal)
    return "local_reset"
  }
  if (record && record.phase !== "enrolling") {
    try {
      return await revokeGrant(
        store,
        oauth,
        record.phase === "revoking" ? record.refresh : record.grant.refresh,
        signal,
        true,
        record.phase === "active" || record.phase === "revoking" ? record.policy : undefined,
      )
    } finally {
      oauth.forget(record.phase === "revoking" ? undefined : record.grant.sid)
    }
  }
  const recovery = await revokePolicies(store, oauth, signal)
  await store.clear(signal)
  return recovery === "complete" ? "signed_out" : "local_reset"
}
