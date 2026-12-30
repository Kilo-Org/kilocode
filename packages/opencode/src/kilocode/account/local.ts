import { createHash, generateKeyPairSync } from "node:crypto"
import { lstat, rm } from "node:fs/promises"
import { isAbsolute, join, win32 } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { homeDir } from "@opencode-ai/core/kilocode/global"
import { defaultOrganizationId, type ClientContextResult } from "@kilocode/kilo-gateway"
import { createPolicyClient } from "@kilocode/kilo-gateway/permission-policy"
import { AccountContextError } from "../permission/account-context-wire"
import {
  AccountError,
  client,
  environment,
  issuerRefusal,
  managedFetch,
  type AccountClient,
  type Display,
  type Environment,
  type Grant,
  type PolicyGrant,
} from "./uts"
import { waitForAccount } from "./wait"
import {
  accountStoreVersion,
  withAccountStore,
  type AccountRecord,
  type AccountStore,
  type OrganizationRequired,
  type PolicyRevocations,
} from "./store"
import { keyringFor } from "./keyring"
import { windowsLocalAppData } from "./windows-shell"

export type LocalAccount = <T>(run: (store: AccountStore, oauth: AccountClient) => Promise<T>) => Promise<T>
export type LogoutOutcome = "signed_out" | "local_reset"

function windowsDataRoot(value: string | undefined) {
  if (!value) return
  const normalized = win32.normalize(value)
  if (!/^[A-Z]:\\/i.test(normalized)) return
  const rest = normalized.slice(3).replace(/\\+$/, "")
  const parts = rest ? rest.split("\\") : []
  if (parts.some((part) => !part || /[\x00-\x1f/:*?"<>|]|[. ]$/.test(part))) return
  return normalized
}

export function accountLocation(
  platform: NodeJS.Platform = process.platform,
  source: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homeDir(source, platform),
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
    const data = windowsDataRoot(source.XDG_DATA_HOME) ?? windowsLocalAppData()
    return { dir: win32.join(data, "kilo-uts"), env }
  }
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

/**
 * Retires a stored `active` grant that the issuer authoritatively reports inactive (`active: false`)
 * before a new enrollment begins. Introspection runs outside the store lock without local-clock expiry
 * heuristics, and revocation is fenced on the exact store version read so a concurrent sign-in can
 * never be evicted. Returns true only when this call actually retired the matching stored grant.
 */
export async function retireInactiveAccount(run: LocalAccount, signal: AbortSignal): Promise<boolean> {
  const snapshot = await run(async (store, oauth) => {
    const version = store.version()
    if (version === null) return undefined
    const record = await store.read(signal)
    return record?.phase === "active" ? { grant: record.grant, version, oauth } : undefined
  })
  if (!snapshot) return false
  let active: boolean
  try {
    active = await snapshot.oauth.status(snapshot.grant, signal, { checkLocalExpiry: false })
  } catch {
    signal.throwIfAborted()
    return false
  }
  if (active) return false
  return run(async (store, oauth) => {
    if (store.version() !== snapshot.version) return false
    await revokeAccount(store, oauth, signal)
    return true
  })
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
  options: { interactivePolicy?: boolean } = {},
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
  let consented: PolicyGrant | undefined
  let durable = false
  try {
    grant = await oauth.acquire(flow, key, display, open, signal, browserFallback)
    await store.write({ phase: "verifying", grant })
    durable = true
    signal.throwIfAborted()
    const { result, subject } = await beforePublish(grant)
    signal.throwIfAborted()
    // Never publish an unverified policy. Only an interactive sign-in may start a second consent, and only for an
    // organization the account cannot work without; an optional one is left to the caller after publication.
    const login = await loginPolicy(oauth, grant, signal)
    signal.throwIfAborted()
    if ("failure" in login) throw login.failure
    let policy: PolicyGrant | undefined
    let organizationRequired: OrganizationRequired | undefined
    let pendingOrganization: { org: string; name?: string } | undefined
    if ("interactionRequired" in login) {
      const { org, name, required, locked } = login.interactionRequired
      const account = grant
      if (required && !options.interactivePolicy) {
        // Non-interactive hosts (VS Code / TUI) publish the sign-in in a fail-closed
        // organization-required state so the user can pick and authorize the org in UI.
        organizationRequired = locked ? "organization_locked" : "personal_account_disabled"
      } else if (required) {
        policy = await oauth.acquirePolicy(
          org,
          account,
          display,
          open,
          signal,
          async (issued, authorized) => {
            consented = issued
            // Journal the grant first, so a failure from here on still revokes it.
            await store.rememberPolicy(issued)
            if (!authorized) return
            await verifyOrganizationSelection(org, signal)(oauth, account, issued).catch((error: unknown) => {
              if (!(error instanceof AccountContextError && error.reason === "policy_update_required")) throw error
            })
          },
          flow === "device" ? "device" : "auto",
        )
      } else if (options.interactivePolicy) {
        pendingOrganization = { org, name }
      }
    } else {
      policy = login.policy
    }
    signal.throwIfAborted()
    // Only a callback that verified the issuer profile names the subject that may be published.
    store.verify(subject)
    await store.write(
      { phase: "active", grant, policy, ...(organizationRequired ? { organizationRequired } : {}) },
      signal,
    )
    signal.throwIfAborted()
    return { result, policy, organizationRequired, pendingOrganization, organizations: login.organizations }
  } catch (error) {
    if (grant) {
      // A rejected or cancelled enrollment must not leave the minted grant and its signing key cached for later use.
      try {
        await revokeGrant(store, oauth, grant.refresh, AbortSignal.timeout(20_000), durable, consented)
      } finally {
        oauth.forget(grant.sid)
      }
    } else await store.clear()
    throw error
  }
}

export type AvailableOrganization = { id: string; name?: string }
type LoginPolicy =
  | { policy?: PolicyGrant; organizations: AvailableOrganization[] }
  | {
      // The organization a sign-in defaults to needs browser consent; `required` when the account cannot work without it.
      interactionRequired: { org: string; name?: string; required: boolean; locked: boolean }
      organizations: AvailableOrganization[]
    }
  | { failure: unknown }

async function loginPolicy(oauth: AccountClient, grant: Grant, signal: AbortSignal): Promise<LoginPolicy> {
  let context: Awaited<ReturnType<AccountClient["organizations"]>>
  try {
    context = await oauth.organizations(grant, signal, true)
  } catch (error) {
    signal.throwIfAborted()
    return { failure: error }
  }
  const { state, profile, expiresAt } = context
  if (state.status !== "available")
    return { failure: new AccountContextError({ reason: state.reason, message: state.message }) }
  if (!profile || Date.now() >= expiresAt)
    return {
      failure: new AccountContextError({
        reason: "context_unavailable",
        message: "Kilo account context is temporarily unavailable. Try again shortly.",
      }),
    }
  if (state.lockedOrganizationId && state.lockedOrganization.status === "access_blocked") return { organizations: [] }
  const organizations = state.lockedOrganizationId
    ? [
        {
          id: state.lockedOrganizationId,
          name:
            profile.organizations?.find((item) => item.id === state.lockedOrganizationId)?.name ??
            state.lockedOrganization.name,
        },
      ]
    : (profile.organizations ?? [])
        .filter((item) => state.organizations.some((enrolled) => enrolled.id === item.id))
        .map(({ id, name }) => ({ id, name }))
  const org = state.lockedOrganizationId ?? defaultOrganizationId(profile)
  if (!org || !state.organizations.some((item) => item.id === org)) {
    if (state.hasPersonalAccount && !state.lockedOrganizationId) return { organizations }
    return {
      failure: new AccountContextError({
        reason: state.hasPersonalAccount ? "organization_unknown" : "personal_account_disabled",
        message: state.hasPersonalAccount
          ? "The selected organization is no longer available."
          : "Personal account access is disabled.",
      }),
    }
  }
  const locked = state.lockedOrganizationId === org
  const required = locked || !state.hasPersonalAccount
  let policy: PolicyGrant | undefined
  try {
    policy = await oauth.silentPolicy(org, grant, signal)
  } catch (error) {
    if (required) return { failure: error }
    return { organizations }
  }
  if (!policy) {
    const name = organizations.find((item) => item.id === org)?.name
    return { interactionRequired: { org, name, required, locked }, organizations }
  }
  try {
    await verifyOrganizationSelection(org, signal)(oauth, grant, policy)
  } catch (error) {
    if (!required) return { organizations }
    if (error instanceof AccountContextError && error.reason === "policy_update_required")
      return { policy, organizations }
    return { failure: error }
  }
  return { policy, organizations }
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

const policies = createPolicyClient({ fetch: managedFetch, maxAge: 0 })
const policyOs =
  process.platform === "darwin"
    ? "macos"
    : process.platform === "win32"
      ? "windows"
      : process.platform === "linux"
        ? "linux"
        : "other"

/**
 * Verify one organization selection against the issuer's account context before anything is
 * published: a locked organization can never be left, a disabled personal account can never be
 * selected, and a managed organization's policy must verify. Shared by serve and the CLI so a
 * selection made from either surface obeys the same restrictions.
 */
export function verifyOrganizationSelection(
  org: string | null,
  signal: AbortSignal,
  check: () => void = () => signal.throwIfAborted(),
) {
  return async (oauth: AccountClient, grant: Grant, policy?: PolicyGrant) => {
    check()
    const { state, profile, expiresAt } = await oauth.organizations(grant, signal, true)
    if (state.status !== "available")
      throw new AccountContextError({ reason: state.reason, message: state.message })
    if (Date.now() >= expiresAt) throw new AccountError("Kilo managed account operation failed", "unavailable")
    if (state.lockedOrganizationId && state.lockedOrganization.status === "access_blocked")
      throw new AccountContextError({
        reason: "locked_organization_access_blocked",
        message: "Access to the required Kilo organization is blocked.",
      })
    if (state.lockedOrganizationId && state.lockedOrganizationId !== org)
      throw new AccountContextError({
        reason: "organization_locked",
        message: "This account is restricted to its required organization.",
      })
    if (org === null && !state.hasPersonalAccount)
      throw new AccountContextError({
        reason: "personal_account_disabled",
        message: "Personal account access is disabled.",
      })
    const enrollment = state.organizations.find((item) => item.id === org)
    if (
      org !== null &&
      (!enrollment || (!state.lockedOrganizationId && !profile?.organizations?.some((item) => item.id === org)))
    )
      throw new AccountContextError({
        reason: "organization_unknown",
        message: "The selected organization is no longer available.",
      })
    if (policy) {
      const { access: token, expiresAt, origin } = await oauth.policy(policy, signal)
      const result = await waitForAccount(
        policies.get({ origin, token, account: grant.sub, organization: policy.org, os: policyOs }),
        signal,
      )
      if (result.status === "unavailable" && result.reason === "unsupported-version")
        throw new AccountContextError({
          reason: "policy_update_required",
          message: "Update Kilo to use this organization's permission policy.",
        })
      if (Date.now() >= expiresAt || result.status !== "ok")
        throw new AccountContextError({
          reason: "policy_unavailable",
          message: "Could not verify the selected organization's policy. Try again.",
        })
      if (enrollment?.managed && !result.entry.policy.managed)
        throw new AccountContextError({
          reason: "policy_invalid",
          message: "The organization permission policy could not be validated. Work is blocked.",
        })
    }
    check()
  }
}

/**
 * A policy grant the issuer minted for one organization through consent. A silent policy instead rides the account
 * grant's own refresh, so it is never journaled, cached, or revoked apart from the account.
 */
function dedicated(policy: PolicyGrant, refresh: string) {
  return policy.refresh !== refresh
}

// Refusals that retire a cached organization grant: the grant is gone, or the organization now needs consent again.
const staleGrant: readonly string[] = ["invalid_grant", "interaction_required", "invalid_scope", "invalid_request"]

const organizationRefusals: readonly string[] = [
  "organization_locked",
  "personal_account_disabled",
  "organization_unknown",
  "locked_organization_access_blocked",
]

/** Whether the issuer refused an organization selection, as opposed to failing transiently. */
export function isOrganizationRefusal(error: unknown) {
  if (error instanceof AccountContextError) return organizationRefusals.includes(error.reason)
  return error instanceof AccountError && error.reason === "denied"
}

export type RequiredOrganizationRepair =
  | { status: "unchanged" }
  | { status: "repaired"; policy?: PolicyGrant; organizationRequired?: OrganizationRequired; version: string | null }

/**
 * Repairs an active policy-less record (such as one created on v7.9.0 before `organizationRequired` existed, or after
 * an admin disables Personal / locks an organization) when the issuer reports Personal is not admitted. Reuses a
 * cached or silent organization grant without opening a browser; otherwise persists `organizationRequired` under the
 * caller's exact store version fence so gated surfaces fail closed cleanly.
 */
export async function repairRequiredOrganization(
  run: LocalAccount,
  oauth: AccountClient,
  expectedVersion: string,
  grant: Grant,
  context: ClientContextResult,
  signal: AbortSignal,
  cachedOrg?: string,
): Promise<RequiredOrganizationRepair> {
  const { state, profile, expiresAt } = context
  if (state.status !== "available" || Date.now() >= expiresAt) return { status: "unchanged" }
  if (state.lockedOrganizationId === null && state.hasPersonalAccount) return { status: "unchanged" }
  const locked = state.lockedOrganizationId !== null
  const requiredKind: OrganizationRequired = locked ? "organization_locked" : "personal_account_disabled"

  const candidates: string[] = []
  let preferredWindowOrg: string | undefined
  const addCandidate = (id: string | null | undefined) => {
    if (id && !candidates.includes(id)) candidates.push(id)
  }
  if (state.lockedOrganizationId) {
    if (state.lockedOrganization.status === "available") addCandidate(state.lockedOrganizationId)
  } else {
    const stored = await withPolicyStore(run, async (store) => ({
      windowOrg: store.windowOrganization(grant.sub)?.org ?? undefined,
      cached: cachedOrg ?? store.latestCachedOrganization(grant.sub),
    })).catch(() => ({ windowOrg: undefined, cached: cachedOrg }))
    const listed = (id: string) =>
      state.organizations.some((item) => item.id === id) &&
      Boolean(profile?.organizations?.some((item) => item.id === id))
    if (stored.windowOrg && listed(stored.windowOrg)) {
      preferredWindowOrg = stored.windowOrg
      addCandidate(stored.windowOrg)
    }
    if (stored.cached && listed(stored.cached)) addCandidate(stored.cached)
    const fallback = profile ? defaultOrganizationId(profile) : undefined
    if (fallback && state.organizations.some((item) => item.id === fallback)) addCandidate(fallback)
  }

  let policy: PolicyGrant | undefined
  let transientError: unknown
  for (const candidate of candidates) {
    try {
      const silent = await silentOrganizationPolicy(run, oauth, grant, candidate, signal)
      if (!silent) continue
      try {
        await verifyOrganizationSelection(candidate, signal)(oauth, grant, silent)
        policy = silent
        break
      } catch (error) {
        if (error instanceof AccountContextError && error.reason === "policy_update_required") {
          policy = silent
          break
        }
        if (!isOrganizationRefusal(error)) {
          // Do not overwrite the user's explicit window_default with a lower-priority org on a transient outage.
          if (candidate === preferredWindowOrg) throw error
          transientError ??= error
        }
      }
    } catch (error) {
      if (!isOrganizationRefusal(error)) {
        if (candidate === preferredWindowOrg) throw error
        transientError ??= error
      }
    }
  }
  if (!policy && transientError !== undefined) throw transientError

  return withPolicyStore(run, async (store) => {
    signal.throwIfAborted()
    if (store.version() !== expectedVersion) return { status: "unchanged" as const }
    const live = await store.read(signal)
    if (live?.phase !== "active" || live.policy || live.grant.sub !== grant.sub || live.grant.sid !== grant.sid) {
      return { status: "unchanged" as const }
    }
    if (policy) {
      store.verify(grant.sub)
      await store.write({ phase: "active", grant: live.grant, policy }, signal)
      if (dedicated(policy, live.grant.refresh)) await store.cachePolicy(policy).catch(() => undefined)
      return { status: "repaired" as const, policy, version: store.version() }
    }
    if (live.organizationRequired === requiredKind) return { status: "unchanged" as const }
    store.verify(grant.sub)
    await store.write({ phase: "active", grant: live.grant, organizationRequired: requiredKind }, signal)
    return { status: "repaired" as const, organizationRequired: requiredKind, version: store.version() }
  })
}

/**
 * Finds an organization policy grant without opening a browser: the grant cached when the account last left the
 * organization, then a silent issuer mint for an organization that needs no fresh consent. Returns undefined when only
 * interactive consent can authorize the organization; a background caller must stop there.
 */
export async function silentOrganizationPolicy(
  run: LocalAccount,
  oauth: AccountClient,
  grant: Grant,
  org: string,
  signal: AbortSignal,
) {
  // A custody outage only skips reuse; it never evicts a grant that may still be valid.
  const cached = await withPolicyStore(run, (store) => store.cachedPolicy(org, grant, signal)).catch(() => undefined)
  if (cached) {
    // A refusal of the grant itself retires it; any other failure keeps it and fails this attempt.
    const outcome = await oauth.policy(cached, signal).then(
      () => "live" as const,
      (error: unknown) => {
        const code = issuerRefusal(error)
        if (code === "access_denied") return "denied" as const
        if ((code !== undefined && staleGrant.includes(code)) || (error instanceof AccountError && error.reason === "inactive"))
          return "stale" as const
        throw error
      },
    )
    if (outcome === "live") return cached
    oauth.forget(cached.sid)
    // Eviction only stops reuse; failing to record it must not stop the fallback below.
    await withPolicyStore(run, async (store) => store.evictPolicy(org, cached.sid)).catch(() => undefined)
    if (outcome === "denied") throw new AccountError("Kilo denied access to the selected organization", "denied")
  }
  return oauth.silentPolicy(org, grant, signal)
}

/**
 * Selects the organization whose policy governs this account. `global` publishes the selection to the shared store;
 * `window` only authorizes it, so one serve process can run an organization while others keep theirs. Either way an
 * organization grant is kept in the per-organization cache, so returning to an organization opens no browser.
 */
export async function selectPolicyOrganization(
  run: LocalAccount,
  org: string | null,
  display: Display,
  open: (url: string) => Promise<unknown>,
  signal: AbortSignal,
  verify?: (oauth: AccountClient, account: Grant, policy?: PolicyGrant) => Promise<void>,
  kind: "browser" | "device" | "auto" = "browser",
  scope: "global" | "window" = "global",
): Promise<{ account: Grant; policy?: PolicyGrant }> {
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
  const account = record.grant
  let fence = version
  const publish = async (policy: PolicyGrant | undefined) => {
    // Evaluate shared promotion after verify() refreshes account context so an org switch still promotes
    // record.policy even if Personal was disabled between an earlier cached read and post-consent verification.
    let promoteShared = Boolean(record.organizationRequired)
    if (scope === "window" && !promoteShared && !record.policy && policy !== undefined) {
      const context = await oauth.organizations(account, signal, false).catch(() => undefined)
      if (
        context?.state.status === "available" &&
        (!context.state.hasPersonalAccount || context.state.lockedOrganizationId !== null)
      ) {
        promoteShared = true
      }
    }
    return withPolicyStore(run, async (store) => {
      signal.throwIfAborted()
      if (store.version() !== version) {
        throw new AccountError("The Kilo account changed; select an organization again", "account_busy")
      }
      if (scope === "window" && !promoteShared) {
        // The grant is already journaled, so logout revokes it; a failed cache write only costs a later consent.
        if (policy && dedicated(policy, account.refresh)) await store.cachePolicy(policy).catch(() => undefined)
        return
      }
      // The organization being left stays cached instead of revoked, so switching back needs no consent.
      if (record.policy && dedicated(record.policy, account.refresh)) await store.cachePolicy(record.policy)
      store.verify(account.sub)
      await store.write({ phase: "active", grant: record.grant, policy }, signal)
      fence = store.version() ?? fence
      if (policy && dedicated(policy, account.refresh)) await store.cachePolicy(policy).catch(() => undefined)
    })
  }
  let issued: PolicyGrant | undefined
  let journaled = false
  let selected: PolicyGrant | undefined
  try {
    if (org === null) {
      if (scope === "window") {
        if (record.organizationRequired) await publish(undefined)
        // Window Personal never acquires or retires a policy grant; persist the window default under the live
        // account fence and return without gating on unrelated orphan revocations.
        await withPolicyStore(run, async (store) => {
          signal.throwIfAborted()
          if (store.version() !== fence) {
            throw new AccountError("The Kilo account changed; select an organization again", "account_busy")
          }
          store.rememberWindowOrganization(account.sub, null)
        })
        return { account }
      }
      if (!record.policy && !record.organizationRequired) {
        // Even when the shared selection is already Personal, an explicit global Personal selection clears any
        // prior window default so subsequent new windows also start on Personal.
        await withPolicyStore(run, async (store) => {
          signal.throwIfAborted()
          if (store.version() !== version) {
            throw new AccountError("The Kilo account changed; select an organization again", "account_busy")
          }
          store.clearWindowOrganization()
        })
        return { account }
      }
      await publish(undefined)
    } else {
      // Selecting the active organization again from the global picker is an explicit re-authorization.
      const reused =
        record.policy?.org === org
          ? scope === "window"
            ? record.policy
            : undefined
          : await silentOrganizationPolicy(run, oauth, account, org, signal)
      if (reused) {
        await verify?.(oauth, account, reused)
        await publish(reused)
        selected = reused
      } else {
        await oauth.acquirePolicy(org, account, display, open, signal, async (grant, authorized) => {
          issued = grant
          await rememberPolicy(grant, version)
          journaled = true
          if (!authorized) return
          await verify?.(oauth, account, grant)
          await publish(grant)
          selected = grant
        }, kind)
      }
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
  let recovered = false
  try {
    const pending = await withPolicyStore(run, async (store) => {
      const active = await store.read(signal)
      const except = active?.phase === "active" || active?.phase === "revoking" ? active.policy?.sid : undefined
      return store.policyRevocations(signal, { except, retiring: true })
    })
    recovered =
      (await revokePolicies(pending, oauth, signal, (sid) =>
        withPolicyStore(run, (store) => store.acknowledgePolicy(sid)),
      )) === "complete"
  } catch (error) {
    if (signal.aborted || (error instanceof AccountError && error.reason === "account_busy")) throw error
  }
  if (!recovered) {
    throw new AccountError(
      "Organization selected; revocation of earlier organization grants is unconfirmed. Run account logout to retry.",
      "revocation_pending",
    )
  }
  if (scope === "window") {
    // Only record the window default after authorization, caching, and revocation recovery all completed,
    // fenced on the same live store version so a cancelled or stale switch never updates new windows.
    await withPolicyStore(run, async (store) => {
      signal.throwIfAborted()
      if (store.version() !== fence) {
        throw new AccountError("The Kilo account changed; select an organization again", "account_busy")
      }
      store.rememberWindowOrganization(account.sub, org)
    })
  }
  return { account, policy: selected }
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
      const refresh = record.phase === "revoking" ? record.refresh : record.grant.refresh
      const policy = record.phase === "active" || record.phase === "revoking" ? record.policy : undefined
      return await revokeGrant(
        store,
        oauth,
        refresh,
        signal,
        true,
        policy && dedicated(policy, refresh) ? policy : undefined,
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
