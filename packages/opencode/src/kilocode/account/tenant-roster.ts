import { generateKeyPairSync } from "node:crypto"
import { accountLocation, localAccount, localAccountVersion, rosterDirectory } from "./local"
import { keyringFor } from "./keyring"
import { withAccountStore } from "./store"
import { ingestOwnerId } from "./serve"
import { AccountError, client, managedSessionIngestBase, type Display } from "./uts"
import { RemoteAccessError } from "@/kilo-sessions/remote-access"

export type TenantRoster = {
  base: string
  tenant: "personal"
  /** The session-ingest owner of this account: the same rule the account relay and session sync use. */
  owner: string
  checkBinding: () => void
  getToken: (signal: AbortSignal) => Promise<string>
  register: (session: { sessionId: string; parentSessionId?: string }) => Promise<void>
}

/**
 * Authorize the selected-tenant roster. Only the personal tenant is available: a managed session
 * carries no verified organization and inference bills the personal account, so an organization
 * selection is refused rather than inferred from the roster choice.
 */
export async function openTenantRoster(
  tenant: string,
  display: Display,
  open: (url: string) => Promise<unknown>,
): Promise<TenantRoster> {
  if (tenant !== "personal") {
    throw new AccountError("Only the personal roster is available", "not_available_in_this_mode")
  }
  const { dir, env } = accountLocation()
  const base = managedSessionIngestBase(env)
  if (!base) throw new AccountError("Remote access is unavailable in this environment", "not_available_in_this_mode")
  const account = await localAccount(async (store, oauth) => {
    const record = await store.read(AbortSignal.timeout(10_000))
    const version = store.version()
    if (!record) throw new RemoteAccessError("signed_out", "Sign in to Kilo. Run `kilo account login`.")
    if (record.phase !== "active" || version === null || record.grant.sub !== store.verifiedSubject()) {
      throw new AccountError("Your Kilo sign-in is inactive", "inactive")
    }
    if (!(await oauth.status(record.grant, AbortSignal.timeout(10_000)))) {
      throw new AccountError("Your Kilo sign-in is inactive", "inactive")
    }
    return { subject: record.grant.sub, version }
  })
  const checkBinding = () => {
    const current = accountLocation()
    if (current.dir !== dir || current.env !== env || localAccountVersion() !== account.version) {
      throw new AccountError("Your Kilo account changed; restart remote access", "inactive")
    }
  }
  const path = rosterDirectory(dir, env, account.subject)
  const oauth = client(env)
  const { grant, credential } = await withAccountStore(path, env, async (store) => {
    checkBinding()
    const signal = AbortSignal.timeout(30_000)
    const record = await store.read(signal)
    if (record?.phase === "active") {
      if (record.grant.sub !== account.subject) throw new AccountError("Unexpected Kilo roster account")
      try {
        const credential = await oauth.liveRosterCredential(record.grant, signal)
        checkBinding()
        return { grant: record.grant, credential }
      } catch (error) {
        checkBinding()
        if (!(error instanceof AccountError) || error.reason !== "inactive") throw error
        await store.clear(signal)
      }
    } else if (record) {
      throw new AccountError("Your Kilo roster grant is inactive", "inactive")
    }
    const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
      .privateKey.export({ type: "pkcs8", format: "der" })
      .toString("base64url")
    const grant = await oauth.acquireRoster(key, account.subject, display, open, AbortSignal.timeout(600_000))
    try {
      checkBinding()
      const signal = AbortSignal.timeout(30_000)
      const credential = await oauth.liveRosterCredential(grant, signal)
      checkBinding()
      store.verify(account.subject)
      await store.write({ phase: "active", grant }, signal)
      return { grant, credential }
    } catch (error) {
      await oauth.revoke(grant.refresh, AbortSignal.timeout(10_000))
      throw error
    }
  }, undefined, (saved) => keyringFor(path, saved))
  checkBinding()
  let first: typeof credential | undefined = credential
  return {
    base,
    tenant: "personal",
    owner: ingestOwnerId(env, account.subject),
    checkBinding,
    async getToken(signal) {
      checkBinding()
      const pending = first
      first = undefined
      if (pending && pending.expiresAt > Date.now() + 1_000) return pending.token
      const minted = await oauth.liveRosterCredential(grant, signal)
      checkBinding()
      return minted.token
    },
    async register(session) {
      const signal = AbortSignal.timeout(20_000)
      checkBinding()
      await oauth.registerRelaySession(grant, session, signal, checkBinding)
    },
  }
}
