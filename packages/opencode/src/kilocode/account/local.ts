import { createHash, generateKeyPairSync } from "node:crypto"
import { lstat, rm } from "node:fs/promises"
import { homedir } from "node:os"
import { isAbsolute, join, win32 } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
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
import { accountStoreVersion, withAccountStore, type AccountRecord, type AccountStore, type PolicyRevocations } from "./store"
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

export function rosterDirectory(dir: string, env: Environment, subject: string) {
  const partition = createHash("sha256").update(JSON.stringify([env, subject, null])).digest("hex")
  return join(dir, "roster-" + partition)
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

async function withPolicyStore<T>(run: LocalAccount, use: (store: AccountStore) => Promise<T>) {
  const deadline = performance.now() + 5_000
  for (;;) {
    let entered = false
    try {
      return await run((store) => {
        entered = true
        return use(store)
      })
    } catch (error) {
      const left = deadline - performance.now()
      if (entered || left <= 0 || !(error instanceof AccountError) || error.reason !== "account_busy") throw error
      await sleep(Math.min(50, left))
    }
  }
}

export async function selectPolicyOrganization(
  run: LocalAccount,
  org: string | null,
  display: Display,
  open: (url: string) => Promise<unknown>,
  signal: AbortSignal,
  verify?: (oauth: AccountClient, account: Grant, policy?: PolicyGrant) => Promise<void>,
) {
  const { record, oauth, version, rememberPolicy } = await run(async (store, oauth) => ({
    record: await store.read(signal),
    version: store.version(),
    oauth,
    rememberPolicy: store.rememberPolicy,
  }))
  if (!version || record?.phase !== "active" || !(await oauth.status(record.grant, signal))) {
    throw new AccountError("Sign in to your Kilo account before selecting an organization", "inactive")
  }
  await verify?.(oauth, record.grant)
  const publish = (policy: PolicyGrant | undefined) =>
    withPolicyStore(run, async (store) => {
      signal.throwIfAborted()
      if (store.version() !== version) {
        throw new AccountError("The Kilo account changed; select an organization again", "account_busy")
      }
      if (record.policy) await store.rememberPolicy(record.policy)
      store.verify(record.grant.sub)
      await store.write({ ...record, policy }, signal)
    })
  let issued: PolicyGrant | undefined
  let journaled = false
  try {
    if (org === null) {
      if (!record.policy) return
      await publish(undefined)
    } else {
      await oauth.acquirePolicy(org, record.grant, display, open, signal, async (grant, authorized) => {
        issued = grant
        await rememberPolicy(grant, version)
        journaled = true
        if (!authorized) return
        await verify?.(oauth, record.grant, grant)
        await publish(grant)
      })
    }
  } catch (error) {
    if (issued) {
      const { sid, refresh } = issued
      for (let remaining = journaled ? 0 : 2; ; remaining--) {
        try {
          await oauth.revoke(refresh, AbortSignal.timeout(10_000))
          break
        } catch {
          if (remaining === 0) {
            throw journaled
              ? new AccountError("Kilo organization revocation is pending; run account logout", "revocation_pending")
              : new AccountError(
                  "Kilo could not save the organization grant or confirm its revocation",
                  "store_unavailable",
                )
          }
          await sleep(250)
        }
      }
      oauth.forget(sid)
      await withPolicyStore(run, (store) => store.acknowledgePolicy(sid)).catch(() => undefined)
    }
    throw error
  }
  try {
    const pending = await withPolicyStore(run, async (store) => {
      const active = await store.read(signal)
      const except = active?.phase === "active" || active?.phase === "revoking" ? active.policy?.sid : undefined
      return store.policyRevocations(signal, { except, retiring: true })
    })
    const recovery = await revokePolicies(pending, oauth, signal, (sid) =>
      withPolicyStore(run, (store) => store.acknowledgePolicy(sid)),
    )
    if (recovery === "complete") return
  } catch (error) {
    if (signal.aborted) throw error
  }
  throw new AccountError(
    "Organization selected; revocation of earlier organization grants is unconfirmed. Run account logout to retry.",
    "revocation_pending",
  )
}

async function revokePolicies(
  pending: PolicyRevocations,
  oauth: AccountClient,
  signal: AbortSignal,
  acknowledge: (sid: string) => Promise<void>,
) {
  let failed = pending.failed
  for (const { refresh, sid } of pending.grants) {
    try {
      await oauth.revoke(refresh, signal)
      oauth.forget(sid)
      await acknowledge(sid)
    } catch {
      failed = true
    }
  }
  if (failed) throw new AccountError("Kilo organization revocation is pending", "revocation_pending")
  return pending.recovery
}

async function revokeStoredPolicies(store: AccountStore, oauth: AccountClient, signal: AbortSignal, fallback?: PolicyGrant) {
  return revokePolicies(await store.policyRevocations(signal, { fallback }), oauth, signal, store.acknowledgePolicy)
}

async function revokeStoredRoster(store: AccountStore, oauth: AccountClient, signal: AbortSignal) {
  const subject = store.verifiedSubject()
  if (!subject) return
  const { dir, env } = store.location
  const path = rosterDirectory(dir, env, subject)
  try {
    await lstat(path)
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return
    throw error
  }
  await withAccountStore(path, env, async (roster) => {
    const record = await roster.read(signal, "logout")
    if (record && record.phase !== "enrolling") {
      roster.fenceRevocation()
      await oauth.revoke(record.phase === "revoking" ? record.refresh : record.grant.refresh, signal)
      if (record.phase !== "revoking") oauth.forget(record.grant.sid)
    }
    await roster.clear(signal)
  }, undefined, (saved) => keyringFor(path, saved))
  await rm(path, { recursive: true, force: true })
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
  const [personal, organizations, roster] = await Promise.allSettled([
    oauth.revoke(refresh, signal),
    revokeStoredPolicies(store, oauth, signal, policy),
    revokeStoredRoster(store, oauth, signal),
  ])
  if (personal.status === "rejected" || organizations.status === "rejected" || roster.status === "rejected") {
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
    await Promise.all([
      revokeStoredPolicies(store, oauth, signal),
      revokeStoredRoster(store, oauth, signal),
    ]).catch(() => {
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
  const [recovery] = await Promise.all([
    revokeStoredPolicies(store, oauth, signal),
    revokeStoredRoster(store, oauth, signal),
  ])
  await store.clear(signal)
  return recovery === "complete" ? "signed_out" : "local_reset"
}
