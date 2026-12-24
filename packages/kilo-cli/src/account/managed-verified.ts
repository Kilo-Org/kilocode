import { ManagedAccountError, type AccountClient, type ActiveAccount, type StoredAccountRecord } from "./managed-shared"
import type { Grant, PolicyGrant } from "./uts"

type Meta = { readonly handle: string | null; readonly revoking: boolean }
type Snapshot = { oauth: AccountClient; record: StoredAccountRecord | undefined; meta: Meta }

export interface OrganizationReadDeps<Live extends Meta> {
  handle(): Promise<Live>
  /** A sign-in of this process holds the store until the user approves it. */
  awaitingApproval(): boolean
  /** Tells whether the attempt, the generation or the cached account changed since the call. */
  watch(): () => boolean
  ensureScope(signal: AbortSignal, handle: string): Promise<unknown>
  cachedFor(live: Live): ActiveAccount | undefined
  /** Caches the account unless another one is cached already. */
  remember(account: ActiveAccount): void
  snapshot(signal: AbortSignal): Promise<Snapshot>
  activeAccount(oauth: AccountClient, grant: Grant, handle: string, policy?: PolicyGrant): ActiveAccount
  normalize(error: unknown, signal: AbortSignal): Error
}

export function createOrganizationReads<Live extends Meta>(deps: OrganizationReadDeps<Live>) {
  async function readOrganization(signal: AbortSignal): Promise<{ done: true; org: string | null } | { done: false }> {
    const changed = deps.watch()
    const live = await deps.handle()
    if (changed()) return { done: false }
    if (live.revoking || live.handle === null) {
      deps.cachedFor(live)
      return { done: true, org: null }
    }
    // An account change fails the window scope it replaces. That says nothing about the new account: read again.
    await deps.ensureScope(signal, live.handle).catch((error: unknown) => {
      if (!changed()) throw error
    })
    if (changed()) return { done: false }
    const warm = deps.cachedFor(live)
    if (warm) return { done: true, org: warm.policy?.org ?? null }
    const replaced = deps.watch()
    const { oauth, record, meta } = await deps.snapshot(signal)
    if (replaced()) return { done: false }
    if (meta.revoking || record?.phase !== "active" || meta.handle === null) return { done: true, org: null }
    const account = deps.activeAccount(oauth, record.grant, meta.handle, record.policy)
    if (meta.handle === live.handle) deps.remember(account)
    return { done: true, org: account.policy?.org ?? null }
  }

  async function organization(): Promise<string | null> {
    const signal = AbortSignal.timeout(10_000)
    try {
      for (let tries = 0; tries < 3; tries++) {
        const found = await readOrganization(signal)
        if (found.done) return found.org
      }
      const { oauth, record, meta } = await deps.snapshot(signal)
      if (meta.revoking || record?.phase !== "active" || meta.handle === null) return null
      return deps.activeAccount(oauth, record.grant, meta.handle, record.policy).policy?.org ?? null
    } catch (error) {
      throw deps.normalize(error, signal)
    }
  }

  /** `organization()` for a decision that must not mistake an unreadable or half-removed account for a personal one. */
  async function verifiedOrganization(): Promise<string | null> {
    const live = await deps.handle()
    if (live.revoking) throw new ManagedAccountError("revocation_pending")
    if (live.handle === null || deps.awaitingApproval()) return null
    const org = await organization()
    if (org !== null) return org
    // `null` also stands for an account that is not active: only its record tells the cases apart.
    const now = await deps.handle()
    if (!now.revoking && now.handle === live.handle && deps.cachedFor(now)) return null
    const { oauth, record, meta } = await deps.snapshot(AbortSignal.timeout(10_000))
    if (meta.revoking || record?.phase === "revoking") throw new ManagedAccountError("revocation_pending")
    if (record?.phase === "active" && meta.handle !== null)
      return deps.activeAccount(oauth, record.grant, meta.handle, record.policy).policy?.org ?? null
    if (!record && meta.handle !== null) throw new ManagedAccountError("store_unavailable")
    // The account that was there at the start is gone, and with it the answer.
    if (meta.handle !== live.handle) throw new ManagedAccountError("account_busy")
    return null
  }

  return { organization, verifiedOrganization }
}
