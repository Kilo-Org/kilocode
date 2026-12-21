// Window scope (VS Code spawns one `kilo2 serve` per window): the shared store holds only the signed-in identity, its
// primary grant and the per-org policy cache. This process's active organization is the in-memory window policy,
// bound to the exact account (store handle, subject and session) it was resolved for, so another process signing
// out or into another account can never leave this window on the previous account's organization. Startup resolves
// `KILO_ORGANIZATION_ID` from the cached policy grant or a silent `/token` mint only, never a browser, and fails
// closed: a transient failure is never memoized and never falls back to another organization.
import type { Grant, PolicyGrant } from "./uts"
import { OrganizationAccessBlockedError } from "./uts-loopback"
import {
  ManagedAccountError,
  accountVersionFor,
  classify,
  type AccountClient,
  type ManagedDetail,
} from "./managed-shared"
import {
  silentOrganizationPolicy,
  verifyPolicy,
  verifySelection,
  type OrganizationSnapshot,
} from "./managed-organization"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** This process's organization, bound to the account it was resolved or confirmed for. */
export type WindowPolicy = { handle: string; sub: string; sid: string; policy: PolicyGrant | undefined }

// The issuer's authoritative refusals of one selection. Anything else (an unavailable context or policy, a transport
// failure, an abort, a rejected credential) is transient or fatal and fails closed instead of picking another org.
const REFUSALS: Partial<Record<ManagedDetail, true>> = {
  organization_locked: true,
  personal_account_disabled: true,
  organization_unknown: true,
  locked_organization_access_blocked: true,
  organization_access_blocked: true,
}

/** The organization needs interactive authorization (SSO); startup never opens a browser. */
class InteractionRequired extends ManagedAccountError {
  constructor() {
    super("unavailable")
  }
}

function refused(error: unknown) {
  if (error instanceof InteractionRequired || error instanceof OrganizationAccessBlockedError) return true
  return error instanceof ManagedAccountError && error.detail !== undefined && REFUSALS[error.detail] === true
}

/** A window organization value: `personal`, or an organization UUID (lowercased); anything else is `undefined`. */
function windowOrganization(raw: string) {
  if (raw === "personal") return raw
  return UUID.test(raw) ? raw.toLowerCase() : undefined
}

/**
 * Scopes this server process to `serve --org`. An explicit invalid value throws instead of silently running under
 * the shared selection, which would bill another scope than the one the caller named.
 */
export function scopeServeOrganization(
  raw: string | undefined,
  env: Record<string, string | undefined> = process.env,
) {
  if (raw === undefined) return
  const org = windowOrganization(raw)
  if (org === undefined) throw new Error("Invalid --org value: expected an organization UUID or 'personal'")
  env.KILO_ORGANIZATION_SCOPE = "window"
  env.KILO_ORGANIZATION_ID = org
  delete env.KILO_ORGANIZATION_WINDOW
}

export interface WindowDeps {
  snapshot(signal: AbortSignal): Promise<OrganizationSnapshot>
  cachedPolicy(org: string, grant: Grant, signal: AbortSignal): Promise<PolicyGrant | undefined>
  rememberWindowSession?(window: string, handle: string, sub: string, sid: string, org: string | null): Promise<void>
}

export function createWindowScope(deps: WindowDeps, env: Readonly<Record<string, string | undefined>> = process.env) {
  const enabled = env.KILO_ORGANIZATION_SCOPE === "window"
  const raw = env.KILO_ORGANIZATION_ID
  const startup = enabled && raw !== undefined ? windowOrganization(raw) : undefined
  const rawWindow = env.KILO_ORGANIZATION_WINDOW
  const windowID = enabled && rawWindow !== undefined && UUID.test(rawWindow) ? rawWindow.toLowerCase() : undefined
  // The window's desired organization: the startup override, then each confirmed in-window switch or adopted default.
  // `(sub, sid)` binds it to the exact signed-in session so a sign-out + re-login never carries it across sessions.
  let desired: { org: string | null; sub?: string; sid?: string; startup?: true } | undefined =
    startup === undefined ? undefined : { org: startup === "personal" ? null : startup, startup: true }
  let adopted: { sub: string; sid: string } | undefined
  let scoped: WindowPolicy | undefined
  let pending: Promise<WindowPolicy | undefined> | undefined
  let client: AccountClient | undefined
  let epoch = 0
  let switches = 0

  function version(handle: string, policy: PolicyGrant | undefined) {
    return enabled ? accountVersionFor(handle + "|window|" + (policy?.org ?? "personal")) : accountVersionFor(handle)
  }

  /** Forgets the window policy (and any resolution in flight) so the next read re-resolves it. */
  function drop() {
    const old = scoped
    scoped = undefined
    pending = undefined
    epoch++
    // An interactive grant has its own refresh: drop its in-memory mints. A silent one shares the primary's.
    if (old?.policy && old.policy.sid !== old.sid) client?.forget(old.policy.refresh)
  }

  /** The window policy bound to exactly this account (handle, subject and session); any other account gets none. */
  function bound(handle: string, grant?: Pick<Grant, "sub" | "sid">) {
    if (!scoped || scoped.handle !== handle) return undefined
    if (grant && (scoped.sub !== grant.sub || scoped.sid !== grant.sid)) return undefined
    // Hard backstop: a policy of another subject never applies, whatever bound it.
    if (scoped.policy && scoped.policy.sub !== scoped.sub) return undefined
    return scoped
  }

  async function lockedOrganization(oauth: AccountClient, grant: Grant, sig: AbortSignal) {
    const resolve = oauth.organizations ?? oauth.clientContext
    if (!resolve) return undefined
    const { state } = await resolve(grant, sig, true)
    return state.status === "available" && state.lockedOrganizationId ? state.lockedOrganizationId : undefined
  }

  // One selection, silently: the enterprise verification, then the cached policy grant, then the silent mint.
  async function resolveOrg(oauth: AccountClient, grant: Grant, org: string | null, sig: AbortSignal) {
    const enrollment = await verifySelection(oauth, grant, org, sig, true)
    if (org === null) return undefined
    const cached = await deps.cachedPolicy(org, grant, sig)
    if (cached && cached.sub === grant.sub) {
      try {
        await verifyPolicy(oauth, grant, cached, enrollment, sig, true)
        return cached
      } catch (error) {
        if (sig.aborted || classify(error) !== "inactive") throw error
      }
    }
    const silent = await silentOrganizationPolicy(oauth, grant, org, sig)
    if (!silent) throw new InteractionRequired()
    await verifyPolicy(oauth, grant, silent, enrollment, sig)
    return silent
  }

  // The desired selection, or — only after the issuer refused it outright or it needs SSO — the enterprise lock or
  // the verified shared selection. A lock is never left: an unresolvable lock fails closed, never runs unlocked.
  async function settle(
    oauth: AccountClient,
    grant: Grant,
    want: string | null,
    shared: PolicyGrant | undefined,
    sig: AbortSignal,
  ) {
    try {
      return await resolveOrg(oauth, grant, want, sig)
    } catch (error) {
      if (sig.aborted || !refused(error)) throw error
      const locked = await lockedOrganization(oauth, grant, sig)
      if (locked === want) throw error
      if (locked) return resolveOrg(oauth, grant, locked, sig)
      await verifySelection(oauth, grant, shared?.org ?? null, sig, true)
      return shared
    }
  }

  async function canPinPersonal(oauth: AccountClient, grant: Grant, sig: AbortSignal): Promise<boolean> {
    try {
      await verifySelection(oauth, grant, null, sig, false)
      return true
    } catch (error) {
      // Only an authoritative refusal proves an unselected org-only account; transient failures fail closed and retry.
      if (!sig.aborted && refused(error)) return false
      throw error
    }
  }

  function pickDesired(
    grant: Grant,
    windowSession: { org: string | null } | undefined,
    windowDefault: { org: string | null } | undefined,
  ): string | null | undefined {
    if (desired?.sub !== undefined && (desired.sub !== grant.sub || desired.sid !== grant.sid)) {
      desired = undefined
    }
    const first = adopted?.sub !== grant.sub || adopted.sid !== grant.sid
    // An exact-session CLI-confirmed pin (`windowSession`) always outranks an ownerless startup workspace value,
    // and keeps an already-open window pinned across same-session global switches.
    if ((first || !desired) && windowSession !== undefined) {
      adopted = { sub: grant.sub, sid: grant.sid }
      desired = { org: windowSession.org, sub: grant.sub, sid: grant.sid }
    } else if (!desired && first) {
      adopted = { sub: grant.sub, sid: grant.sid }
      if (windowDefault !== undefined) desired = { org: windowDefault.org, sub: grant.sub, sid: grant.sid }
    }
    if (desired && desired.sub === undefined) desired = { ...desired, sub: grant.sub, sid: grant.sid }
    return desired?.org
  }

  async function saveWindowPin(
    oauth: AccountClient,
    grant: Grant,
    handle: string,
    want: string | null | undefined,
    policy: PolicyGrant | undefined,
    skip: boolean,
    start: number,
    sig: AbortSignal,
  ) {
    // Persist the session pin only for CLI-confirmed scopes, fenced by the resolve epoch so a stale resolve never
    // overwrites a newer switch or persists an ownerless startup value.
    if (skip || !windowID || epoch !== start) return
    const pinOrg = policy?.org ?? null
    const ok = pinOrg !== null || want === null || (await canPinPersonal(oauth, grant, sig))
    if (!ok || epoch !== start) return
    await deps.rememberWindowSession?.(windowID, handle, grant.sub, grant.sid, pinOrg)
  }

  async function resolve(sig: AbortSignal, start: number): Promise<WindowPolicy | undefined> {
    const { oauth, record, meta, windowSession, windowDefault } = await deps.snapshot(sig)
    if (meta.revoking || record?.phase !== "active" || meta.handle === null) return undefined
    client = oauth
    const grant = record.grant
    const shared = record.policy
    if (shared && shared.sub !== grant.sub) throw new ManagedAccountError("account_busy")
    const want = pickDesired(grant, windowSession, windowDefault)
    const skip = desired?.startup === true || windowSession !== undefined
    const policy = want === undefined ? shared : await settle(oauth, grant, want, shared, sig)
    await saveWindowPin(oauth, grant, meta.handle, want, policy, skip, start, sig)
    return { handle: meta.handle, sub: grant.sub, sid: grant.sid, policy }
  }

  function raceAbort<T>(promise: Promise<T>, sig: AbortSignal): Promise<T> {
    if (sig.aborted) return Promise.reject(sig.reason ?? new DOMException("Aborted", "AbortError"))
    const gate = Promise.withResolvers<T>()
    const onAbort = () => gate.reject(sig.reason ?? new DOMException("Aborted", "AbortError"))
    sig.addEventListener("abort", onAbort, { once: true })
    promise.then(gate.resolve, gate.reject)
    return gate.promise.finally(() => sig.removeEventListener("abort", onAbort))
  }

  /** Resolves the window policy for this handle once; failures propagate unmemoized so the next read retries. */
  function ensure(sig: AbortSignal, handle: string): Promise<WindowPolicy | undefined> {
    if (!enabled) return Promise.resolve(undefined)
    const live = bound(handle)
    if (live) return Promise.resolve(live)
    // The live account moved on (another process signed out, or signed in to another account): re-resolve for it.
    if (scoped) drop()
    const start = epoch
    // Run the shared resolution under its own bounded signal so one cancelled caller never aborts concurrent waiters.
    pending ??= resolve(AbortSignal.timeout(30_000), start).then(
      (value) => {
        // A switch, logout or account change landed while resolving: never overwrite it with this older result.
        if (start !== epoch) {
          if (scoped) return scoped
          throw new ManagedAccountError("account_busy")
        }
        pending = undefined
        scoped = value
        return value
      },
      (error: unknown) => {
        if (start === epoch) pending = undefined
        throw error
      },
    )
    return raceAbort(pending, sig)
  }

  /** The policy of the window bound to this handle, resolving it first; an unbound window fails closed. */
  async function policyFor(sig: AbortSignal, handle: string) {
    const value = await ensure(sig, handle)
    if (!value || value.handle !== handle) throw new ManagedAccountError("account_busy")
    return value.policy
  }

  /** Starts one in-window switch; only the newest switch may apply its result. */
  function begin() {
    return ++switches
  }

  /** A stale cached grant may be evicted only by the newest switch, and never while it is this window's policy. */
  function evictable(ticket: number, sid: string) {
    return ticket === switches && scoped?.policy?.sid !== sid
  }

  /** Applies a confirmed in-window selection, fenced by the switch ticket and bound to this exact account. */
  function apply(ticket: number, handle: string, grant: Grant, policy: PolicyGrant | undefined) {
    if (ticket !== switches || (policy && policy.sub !== grant.sub)) throw new ManagedAccountError("account_busy")
    scoped = { handle, sub: grant.sub, sid: grant.sid, policy }
    desired = { org: policy?.org ?? null, sub: grant.sub, sid: grant.sid }
    adopted = { sub: grant.sub, sid: grant.sid }
    pending = undefined
    epoch++
  }

  /** Sign-out: forget the window policy, its desired selection and every switch in flight. */
  function reset() {
    drop()
    desired = undefined
    adopted = undefined
    switches++
  }

  /**
   * Fresh sign-in: drops any prior window state and any VS Code workspace startup override, while preserving an
   * explicit `serve --org` startup scope (a startup org with no `KILO_ORGANIZATION_WINDOW`).
   */
  function resetForLogin() {
    drop()
    adopted = undefined
    desired =
      startup !== undefined && windowID === undefined
        ? { org: startup === "personal" ? null : startup, startup: true }
        : undefined
    switches++
  }

  return { enabled, windowID, version, bound, ensure, policyFor, begin, evictable, apply, drop, reset, resetForLogin }
}
