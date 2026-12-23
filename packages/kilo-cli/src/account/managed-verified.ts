import { ManagedAccountError } from "./managed-shared"

type Meta = { readonly handle: string | null; readonly revoking: boolean }

/** `organization()` for a decision that must not mistake an unreadable or half-removed account for a personal one. */
export function verifiedOrganization<Live extends Meta>(deps: {
  handle: () => Promise<Live>
  organization: () => Promise<string | null>
  cachedFor: (live: Live) => unknown
  snapshot: (signal: AbortSignal) => Promise<{ record: unknown; meta: Meta }>
}) {
  const live = async () => {
    const found = await deps.handle()
    if (found.revoking) throw new ManagedAccountError("revocation_pending")
    return found
  }
  return async () => {
    await live()
    const org = await deps.organization()
    const after = await live()
    if (org !== null || after.handle === null || deps.cachedFor(after)) return org
    const { record, meta } = await deps.snapshot(AbortSignal.timeout(10_000))
    if (meta.revoking) throw new ManagedAccountError("revocation_pending")
    if (!record && meta.handle !== null) throw new ManagedAccountError("store_unavailable")
    return null
  }
}
