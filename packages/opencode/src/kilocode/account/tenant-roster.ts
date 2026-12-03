import { createHash, generateKeyPairSync } from "node:crypto"
import { join } from "node:path"
import { z } from "zod"
import { accountLocation, localAccount, localAccountVersion } from "./local"
import { keyringFor } from "./keyring"
import { withAccountStore } from "./store"
import { AccountError, client, managedSessionIngestBase, type Display } from "./uts"

const selection = z.union([z.literal("personal"), z.string().uuid()])

export type TenantRoster = {
  base: string
  tenant: string
  checkBinding: () => void
  getToken: (signal: AbortSignal) => Promise<string>
}

export async function openTenantRoster(
  tenant: string,
  display: Display,
  open: (url: string) => Promise<unknown>,
): Promise<TenantRoster> {
  const parsed = selection.safeParse(tenant)
  if (!parsed.success) throw new AccountError("Select personal or one explicit Kilo organization ID")
  const organizationId = parsed.data === "personal" ? null : parsed.data.toLowerCase()
  const { dir, env } = accountLocation()
  const base = managedSessionIngestBase(env)
  if (!base) throw new AccountError("Remote access is unavailable in this environment", "not_available_in_this_mode")
  const account = await localAccount(async (store, oauth) => {
    const record = await store.read(AbortSignal.timeout(10_000))
    const version = store.version()
    if (record?.phase !== "active" || version === null || record.grant.sub !== store.verifiedSubject()) {
      throw new AccountError("Sign in to Kilo before authorizing a roster", "inactive")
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
  const partition = createHash("sha256")
    .update(JSON.stringify([env, account.subject, organizationId]))
    .digest("hex")
  const rosterDir = join(dir, "roster-" + partition)
  const oauth = client(env)
  async function credential(enroll: boolean, signal: AbortSignal) {
    checkBinding()
    return withAccountStore(
      rosterDir,
      env,
      async (store) => {
        const record = await store.read(signal)
        if (record?.phase === "active") {
          if (record.grant.sub !== account.subject) throw new AccountError("Unexpected Kilo roster account")
          const token = await oauth.liveRosterCredential(record.grant, organizationId, signal)
          checkBinding()
          return token
        }
        if (!enroll || record) {
          throw new AccountError("Your Kilo roster grant is inactive", "inactive")
        }
        const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
          .privateKey.export({ type: "pkcs8", format: "der" })
          .toString("base64url")
        const grant = await oauth.acquireRoster(organizationId, account.subject, key, display, open, signal)
        try {
          checkBinding()
          store.verify(account.subject)
          await store.write({ phase: "active", grant }, signal)
        } catch (error) {
          await oauth.revoke(grant.refresh, AbortSignal.timeout(10_000))
          throw error
        }
        const token = await oauth.liveRosterCredential(grant, organizationId, signal)
        checkBinding()
        return token
      },
      undefined,
      (saved) => keyringFor(rosterDir, saved),
    )
  }
  let first = await credential(true, AbortSignal.timeout(600_000))
  return {
    base,
    tenant: organizationId ?? "personal",
    checkBinding,
    async getToken(signal: AbortSignal) {
      checkBinding()
      if (first.expiresAt > Date.now() + 1_000) {
        const token = first.token
        first = { token: "", expiresAt: 0 }
        return token
      }
      return (await credential(false, signal)).token
    },
  }
}
