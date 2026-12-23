import { ManagedAccountError, type AccountClient, type StoredAccountRecord } from "./managed-shared"

type Meta = { readonly handle: string | null; readonly revoking: boolean }
type Active = Extract<StoredAccountRecord, { phase: "active" }>
type Snapshot = { oauth: AccountClient; record: StoredAccountRecord | undefined; meta: Meta }

export interface OrganizationReadDeps<Live extends Meta> {
  handle(): Promise<Live>
  /** A sign-in of this process holds the store until the user approves it. */
  awaitingApproval(): boolean
  readOrganization(signal: AbortSignal): Promise<{ done: true; org: string | null } | { done: false }>
  cachedFor(live: Live): { policy?: { org: string } } | undefined
  snapshot(signal: AbortSignal): Promise<Snapshot>
  policyOf(oauth: AccountClient, record: Active, handle: string): { org: string } | undefined
  normalize(error: unknown, signal: AbortSignal): Error
}

export function createOrganizationReads<Live extends Meta>(deps: OrganizationReadDeps<Live>) {
  async function organization(): Promise<string | null> {
    const signal = AbortSignal.timeout(10_000)
    try {
      for (let tries = 0; tries < 3; tries++) {
        const found = await deps.readOrganization(signal)
        if (found.done) return found.org
      }
      const { oauth, record, meta } = await deps.snapshot(signal)
      if (meta.revoking || record?.phase !== "active" || meta.handle === null) return null
      return deps.policyOf(oauth, record, meta.handle)?.org ?? null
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
      return deps.policyOf(oauth, record, meta.handle)?.org ?? null
    if (!record && meta.handle !== null) throw new ManagedAccountError("store_unavailable")
    // The account that was there at the start is gone, and with it the answer.
    if (meta.handle !== live.handle) throw new ManagedAccountError("account_busy")
    return null
  }

  return { organization, verifiedOrganization }
}
