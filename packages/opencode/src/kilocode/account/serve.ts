import { createHash, randomUUID } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"
import { HEADER_ORGANIZATIONID, type ClientContextState } from "@kilocode/kilo-gateway"
import type { OrganizationRequired } from "./store"
import { z } from "zod"
import { AccountContextError } from "../permission/account-context-wire"
import {
  accountVersionStamp,
  enroll,
  isOrganizationRefusal,
  localAccount,
  localAccountVersion,
  repairRequiredOrganization,
  retireInactiveAccount,
  revokeAccount,
  selectPolicyOrganization,
  silentOrganizationPolicy,
  verifyOrganizationSelection,
  type LocalAccount,
  type LogoutOutcome,
} from "./local"
import type { AccountStore } from "./store"
import { legacyKiloPresent, removeLegacyKiloAuth } from "./legacy-presence"
import {
  AccountError,
  environment,
  type AccountClient,
  type Environment,
  type Grant,
  type HostedCredentialScope,
  type PersonalProfile,
  type PolicyGrant,
  type SessionReadRequest,
} from "./uts"
import { MAX_RETRY_AFTER_SECONDS, type AccountFailureReason, type AccountState, type ReconnectCompletion } from "./wire"
import { waitForAccount } from "./wait"
import { resolveKey } from "../provider/static-key"

export interface HostedAccount {
  userID: string
  organizationID?: string
  /** The Session Ingest owner of this account; acknowledged ingest for its hosted work uploads only as this owner. */
  ingestOwner: string
  signal: AbortSignal
  check(): void
  /**
   * Marks hosted work as in flight until the returned release runs. While any work is held, the account store is
   * polled so a change by another process aborts `signal`; with none held, nothing polls.
   */
  hold(): () => void
  credential(scope: HostedCredentialScope, signal: AbortSignal): Promise<string>
}

type Authorization = { attemptID: string; url: string; method: "auto"; instructions: string; expiresAt?: number }

/** The first answer of a challenge-aware organization switch: done without consent, or waiting on the user. */
export type OrganizationStart =
  | { status: "completed" }
  | { status: "pending"; attemptID: string; kind: "browser"; url: string }
  | {
      status: "pending"
      attemptID: string
      kind: "device"
      url: string
      completeUrl?: string
      code: string
      expiresAt: number
    }

/**
 * The one organization switch a host may run in steps. `starting` waits for the first challenge, `challenged` waits for
 * the host to attach (and expires when it never does), `completing` is attached.
 */
type OrganizationSwitch =
  | { phase: "starting"; attemptID: string; cancel: AbortController; done: Promise<void> }
  | { phase: "challenged"; attemptID: string; cancel: AbortController; done: Promise<void>; timer: NodeJS.Timeout }
  | { phase: "completing"; attemptID: string; cancel: AbortController; done: Promise<void> }

const ORGANIZATION_PICKUP_MS = 60_000

type Failed = Extract<AccountState, { state: "failed" }>
type SignedInState = Extract<AccountState, { state: "signed_in" }>
type SignedIn = SignedInState & { version: string }
type Completion = SignedIn | Failed

/** A managed account read: signed in with the verified profile and this process's organization, or another state. */
export type AccountRead =
  | { state: Exclude<AccountState, SignedInState> }
  | {
      state: SignedIn
      profile: PersonalProfile
      balance?: number
      balanceScope?: "organization" | "personal"
      organization?: string
    }

type FlowState =
  | {
      phase: "idle"
      settled?: {
        attemptID: string
        result: Completion
        version?: string | null
        projection?: ReconnectCompletion
        expiredHold?: boolean
        message?: string
      }
      failure?: { stamp: string | null; result: Failed }
    }
  | {
      phase: "enrolling"
      attemptID: string
      cancel: AbortController
      arm: () => void
      completion: Promise<Completion>
      refusalMessage: () => string | undefined
      reconnect?: Waiting
    }
  | { phase: "cancelling"; attemptID: string; finished: Promise<void> }
  | { phase: "logging_out"; finished: Promise<LogoutOutcome> }
  | { phase: "cooldown"; retryNotBefore: number }

/** `organization` is the stored organization selection of the record this lease was read from. */
type Lease = {
  version: string | null
  oauth: AccountClient
  grant: Grant
  organization?: string
  policy?: PolicyGrant
  organizationRequired?: OrganizationRequired
}
type RelayBinding = { accountVersion: string; environment: Environment; owner: string }
type Snapshot = {
  lease: Lease
  projection: Extract<AccountRead, { state: SignedIn }>
  expiresAt: number
}
type Flight = {
  owner: FlowState
  version: string | null
  force: boolean
  generation: number
  result: Promise<Snapshot | AccountRead>
}
export type PresenceSession = {
  signal: AbortSignal
  isCurrent: () => boolean
  requestTicket: (base: string, signal: AbortSignal) => Promise<Response | undefined>
}

const staleRead = Symbol("stale managed account read")
const STORE_READ_WAIT_MS = 3_000
const STORE_BUSY_RETRY_MS = 100

const blockedContextReasons: Readonly<Record<string, true>> = {
  organization_access_blocked: true,
  organization_locked: true,
  locked_organization_access_blocked: true,
  personal_account_disabled: true,
  lock_conflict: true,
  locked_elsewhere: true,
}

export function accountFailure(error: unknown): Failed {
  if (error instanceof AccountError) return failure(error.reason, error.retryAfterSeconds)
  if (error instanceof AccountContextError) {
    if (Object.hasOwn(blockedContextReasons, error.reason)) return failure("organization_access_blocked")
    if (error.reason === "credential_rejected") return failure("inactive")
  }
  return failure("unavailable")
}

function fail(
  reason: AccountFailureReason,
  retryAfterSeconds?: number,
  message = "Kilo managed account operation failed",
) {
  return new AccountError(message, reason, retryAfterSeconds)
}

function failure(reason: AccountFailureReason, retryAfterSeconds?: number): Failed {
  return { state: "failed", reason, ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }) }
}

function project(profile: PersonalProfile, version: string, organization?: string): Snapshot["projection"] {
  return {
    state: { state: "signed_in", displayName: profile.name ?? profile.email, version },
    profile,
    ...(organization ? { organization } : {}),
  }
}

export function ingestOwnerId(env: Environment, subject: string) {
  return createHash("sha256")
    .update(JSON.stringify(["session-ingest", env, subject]))
    .digest("hex")
}

/**
 * The two-phase reconnect result. A host finishes the browser/device attempt with `complete`: a known prior identity is
 * published on the spot (`confirmationRequired: false`), while an unknown one stays non-active as `pending` and names
 * the verified account so the user can choose it. `confirm` then publishes exactly that attempt; cancelling or a
 * stale confirmation never replaces the current state.
 */
type Waiting = {
  report: PromiseWithResolvers<ReconnectCompletion>
  confirmed: PromiseWithResolvers<void>
  hold?: Hold
  projection?: ReconnectCompletion
}

type Hold = { deadline: AbortSignal; expiresAt: number; projection: ReconnectCompletion }

function expired(hold: Hold) {
  return hold.deadline.aborted || performance.now() >= hold.expiresAt
}

/** `org` is a starting preference: an organization id, or null for the personal account. */
export type OrganizationScope = { window: boolean; org?: string | null }

/**
 * How a serve process holds its organization. `KILO_ORGANIZATION_SCOPE=window` keeps a selection in this process (one
 * editor window) instead of the shared store, so concurrent windows can run different organizations of one sign-in.
 * `KILO_ORGANIZATION_ID` names an organization, or `personal`, that the process prefers over the stored selection.
 */
export function organizationScope(env: Readonly<Record<string, string | undefined>>): OrganizationScope {
  const id = env.KILO_ORGANIZATION_ID?.trim().toLowerCase()
  const org = id === "personal" ? null : z.uuid().safeParse(id).data
  return { window: env.KILO_ORGANIZATION_SCOPE === "window", ...(org === undefined ? {} : { org }) }
}

/** Whether the account's lock and personal-access rules admit `org`; an unreadable context decides nothing here. */
function admitted(state: ClientContextState, org: string | null) {
  if (state.status !== "available") return true
  if (state.lockedOrganizationId) return state.lockedOrganizationId === org
  return org !== null || state.hasPersonalAccount
}

export function managedAccount(
  run: LocalAccount = localAccount,
  version = localAccountVersion,
  now = Date.now,
  timeout = 600_000,
  scope: OrganizationScope = organizationScope(process.env),
) {
  let state: FlowState = { phase: "idle" }
  // This process's own organization choice and, once the issuer admitted it for one grant, the policy that serves it.
  let preference: { org: string | null; sub?: string; sid?: string } | undefined =
    scope.org === undefined ? undefined : { org: scope.org }
  let resolved: { sub: string; sid: string; org: string | null; policy?: PolicyGrant } | undefined
  let startupDefault: { sub: string; sid: string } | undefined
  // The store version and organization of the last verified snapshot. Unlike `cached`, an unrelated failed sign-in
  // does not clear it, so a live relay bound to that projection keeps its binding.
  let published: { version: string | null; organization?: string } | undefined
  // A process that can hold its own organization folds it into the public version, so work evaluated under one
  // organization can never dispatch under another. Other processes keep the store's version unchanged.
  const folded = scope.window || scope.org !== undefined

  function projectedVersion(stamp: string | null, organization?: string | null) {
    // Keep the native record handle private; the public version is only for equality checks.
    if (stamp === null) throw fail("store_unavailable")
    return accountVersionStamp(folded ? stamp + "\n" + (organization ?? "personal") : stamp)
  }

  function leaseVersion(lease: Lease) {
    return lease.version === null ? undefined : projectedVersion(lease.version, lease.organization)
  }
  let cached: Snapshot | undefined
  type HostedLease = {
    key: string
    stamp: string | null
    cancel: AbortController
    held: number
    timer: NodeJS.Timeout | undefined
  }
  const hostedLeases = new Map<string, HostedLease>()
  let refreshing: Flight | undefined
  let flightGeneration = 0
  let throttled: { stamp: string | null; until: number } | undefined
  let storeReadReleased: Promise<void> | undefined
  let presence: { stamp: string | null; cancel: AbortController; session: PresenceSession } | undefined
  let organizationSwitch: OrganizationSwitch | undefined

  function retirePresence() {
    const previous = presence
    presence = undefined
    previous?.cancel.abort()
  }

  function availableVersion(read: () => string | null) {
    try {
      return read()
    } catch {
      return undefined
    }
  }

  function retireHostedLease(lease: HostedLease) {
    if (hostedLeases.get(lease.key) !== lease) return
    hostedLeases.delete(lease.key)
    const { cancel, timer } = lease
    clearInterval(timer)
    cancel.abort(fail("inactive"))
  }

  function retireHostedLeases() {
    for (const lease of hostedLeases.values()) retireHostedLease(lease)
  }

  async function waitForStoreRead(released: Promise<void>, signal: AbortSignal) {
    try {
      await waitForAccount(released, AbortSignal.any([signal, AbortSignal.timeout(STORE_READ_WAIT_MS)]))
    } catch {
      signal.throwIfAborted()
      throw fail("store_unavailable")
    }
    signal.throwIfAborted()
  }

  async function coordinateStoreRead<T>(open: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    while (storeReadReleased) {
      if (signal) await waitForStoreRead(storeReadReleased, signal)
      else await storeReadReleased
    }
    signal?.throwIfAborted()
    const reading = open()
    const clear = () => {
      storeReadReleased = undefined
    }
    storeReadReleased = reading.then(clear, clear)
    return reading
  }

  function retryRemaining(retryNotBefore: number) {
    return Math.min(MAX_RETRY_AFTER_SECONDS, Math.ceil((retryNotBefore - now()) / 1000))
  }

  async function start(flow: "device" | "loopback", reconnect?: Waiting): Promise<Authorization> {
    if (state.phase === "enrolling" || state.phase === "cancelling") throw fail("sign_in_in_progress")
    if (state.phase === "logging_out") throw fail("account_busy")
    if (state.phase === "cooldown") {
      const seconds = retryRemaining(state.retryNotBefore)
      if (seconds > 0) throw fail("rate_limited", seconds)
    }
    const attemptID = randomUUID()
    const cancel = new AbortController()
    const { signal } = cancel
    retireOrganizationSwitch()
    const challenge = Promise.withResolvers<Authorization>()
    const armed = Promise.withResolvers<void>()
    const until = performance.now() + timeout
    const deadline = AbortSignal.timeout(timeout)
    let message: string | undefined
    const completion = Promise.resolve().then(async (): Promise<Completion> => {
      let result: Completion
      try {
        if (storeReadReleased) await waitForStoreRead(storeReadReleased, signal)
        if (await retireInactiveAccount(run, signal)) {
          // Preserve an unbound env/workspace preference for reconnect or explicit non-window overrides;
          // drop any preference bound to the retired session or an unbound window preference on ordinary login.
          if (preference?.sub !== undefined || (scope.window && !reconnect)) {
            preference = undefined
            resolved = undefined
          }
          startupDefault = undefined
          published = undefined
          selection = undefined
          retirePresence()
        }
        return await run(async (store, oauth) => {
          // The only identity a reconnect may attach without asking is one this store already published after a
          // verified profile exchange; anything else waits for the user's confirmation below.
          const prior = reconnect ? store.verifiedSubject() : null
          const { result, policy, organizationRequired } = await enroll(
            store,
            oauth,
            flow === "device" ? "device" : "browser",
            (value) => {
              signal.throwIfAborted()
              challenge.resolve({
                attemptID,
                url: value.url,
                method: "auto",
                instructions:
                  value.kind === "device"
                    ? `Open URL and enter code: ${value.code}`
                    : "Open URL to sign in to your Kilo account.",
                ...(reconnect && value.kind === "device"
                  ? {
                      expiresAt: Math.min(
                        value.expiresAt,
                        Date.now() + Math.max(0, Math.floor(until - performance.now())),
                      ),
                    }
                  : {}),
              })
            },
            async () => {},
            signal,
            async (grant) => {
              const approvalSignal = AbortSignal.any([signal, deadline])
              try {
                await waitForAccount(armed.promise, approvalSignal)
              } catch (error) {
                signal.throwIfAborted()
                if (deadline.aborted) throw fail("expired")
                throw error
              }
              const validated = await oauth.profile(grant, signal)
              signal.throwIfAborted()
              if (reconnect) {
                const displayName = validated.profile.name ?? validated.profile.email
                const account = { email: validated.profile.email, name: validated.profile.name }
                reconnect.projection = { displayName, account, confirmationRequired: false }
                if (prior !== null) {
                  // The profile exchange proved this subject is the grant's; it must also be the one published here.
                  if (grant.sub !== prior) throw fail("account_mismatch")
                  reconnect.report.resolve(reconnect.projection)
                } else {
                  reconnect.hold = { deadline, expiresAt: until, projection: reconnect.projection }
                  reconnect.report.resolve({ ...reconnect.projection, confirmationRequired: true })
                  try {
                    await waitForAccount(reconnect.confirmed.promise, AbortSignal.any([signal, deadline]))
                  } catch (error) {
                    signal.throwIfAborted()
                    if (deadline.aborted) throw fail("expired")
                    throw error
                  }
                  signal.throwIfAborted()
                }
              }
              return { result: { grant, validated }, subject: grant.sub }
            },
            false,
          )
          const { grant, validated } = result
          const { profile, expiresAt } = validated
          if (state !== owner) {
            await revokeAccount(store, oauth, AbortSignal.timeout(40_000))
            throw fail("cancelled")
          }
          // A verified managed publish retires a leftover legacy credential; the old value is never used.
          if (legacyKiloPresent()) removeLegacyKiloAuth()
          const version = store.version()
          const organization = policy?.org
          const projection = project(profile, projectedVersion(version, organization), organization)
          // Drop any preference bound to an earlier session (e.g. after external sign-out) and any unbound
          // window preference unless reconnect verified the same prior subject; preserve explicit non-window
          // overrides and verified same-account reconnect workspace preferences.
          if (
            preference &&
            (preference.sub !== undefined
              ? preference.sub !== grant.sub || preference.sid !== grant.sid
              : scope.window && (!reconnect || prior === null))
          ) {
            preference = undefined
            resolved = undefined
          }
          // A window preference is resolved by the next read, so this sign-in never serves the stored selection instead.
          if (scope.window && !preference) startupDefault = { sub: grant.sub, sid: grant.sid }
          cached = preference
            ? undefined
            : { lease: { version, grant, oauth, organization, policy, organizationRequired }, projection, expiresAt }
          published = preference ? undefined : { version, organization }
          state = {
            phase: "idle",
            settled: {
              attemptID,
              result: projection.state,
              version,
              ...(reconnect?.projection
                ? { projection: { ...reconnect.projection, confirmationRequired: false } }
                : {}),
            },
          }
          return projection.state
        })
      } catch (error) {
        result = error === signal.reason && signal.aborted ? failure("cancelled") : accountFailure(error)
        message = result.reason === "denied" && error instanceof AccountError ? error.message : undefined
        reconnect?.report.reject(fail(result.reason, result.retryAfterSeconds, message))
        challenge.reject(fail(result.reason, result.retryAfterSeconds, message))
      }
      if (state === owner) {
        state =
          result.reason === "rate_limited" && result.retryAfterSeconds !== undefined
            ? { phase: "cooldown", retryNotBefore: now() + result.retryAfterSeconds * 1000 }
            : {
                phase: "idle",
                settled: { attemptID, result, message, expiredHold: reconnect?.hold && expired(reconnect.hold) },
              }
      }
      return result
    })
    const owner = {
      phase: "enrolling",
      attemptID,
      cancel,
      arm: armed.resolve,
      completion,
      refusalMessage: () => message,
      ...(reconnect ? { reconnect } : {}),
    } satisfies FlowState
    cached = undefined
    retireHostedLeases()
    state = owner
    return challenge.promise
  }

  function startFlight(owner: Extract<FlowState, { phase: "idle" }>, stamp: string | null, force: boolean): Flight {
    const generation = ++flightGeneration
    const result = load(owner, () => generation === flightGeneration)
    const created: Flight = { owner, version: stamp, force, generation, result }
    refreshing = created
    const clear = () => {
      if (refreshing === created) refreshing = undefined
    }
    void result.then(clear, clear)
    return created
  }

  async function load(
    owner: Extract<FlowState, { phase: "idle" }>,
    current: () => boolean,
  ): Promise<Snapshot | AccountRead> {
    const signal = AbortSignal.timeout(40_000)
    const local = await coordinateStoreRead(() => {
      if (owner !== state) throw staleRead
      return run(async (store, oauth) => {
        const record = await store.read(signal)
        const windowDefault =
          scope.window && record?.phase === "active" ? store.windowOrganization(record.grant.sub) : undefined
        const cachedOrg =
          record?.phase === "active" && !record.policy && !record.organizationRequired
            ? store.latestCachedOrganization(record.grant.sub)
            : undefined
        return { record, version: store.version(), oauth, windowDefault, cachedOrg }
      })
    }, signal)
    if (!local.record || local.record.phase === "enrolling") {
      const settled = owner.settled?.result
      if (!local.record && settled?.state === "failed" && settled.reason === "unavailable") {
        return { state: { ...settled, version: null } }
      }
      return { state: settled?.state === "failed" ? settled : { state: "signed_out" } }
    }
    if (local.record.phase !== "active") return { state: failure("revocation_pending") }
    const { grant } = local.record
    const { oauth } = local
    const check = () => {
      if (owner !== state || local.version !== version() || !current()) throw staleRead
    }
    check()
    if (!(await oauth.status(grant, signal))) {
      // The grant is dead at the issuer: its scoped tokens must never be served again, even
      // when this process held no snapshot for them.
      oauth.forget(grant.sid)
      if (local.record.policy) oauth.forget(local.record.policy.sid)
      return { state: failure("inactive") }
    }
    check()
    const { profile, expiresAt } = await oauth.profile(grant, signal, check)
    check()
    const selected = await effectiveOrganization(local.record, oauth, signal, check, local.windowDefault)
    check()
    // Only repair in load() when this process would otherwise serve an unadmitted Personal selection; a window
    // running its own resolved organization must never fail on an unrelated cached organization's policy path.
    if (
      !selected.policy &&
      local.version !== null &&
      !local.record.policy &&
      !local.record.organizationRequired &&
      local.cachedOrg
    ) {
      const context = await oauth.organizations(grant, signal, false)
      check()
      if (!admitted(context.state, null)) {
        const repaired = await repairRequiredOrganization(
          run,
          oauth,
          local.version,
          grant,
          context,
          signal,
          local.cachedOrg,
        )
        if (repaired.status === "repaired") throw staleRead
      }
    }
    const organizationRequired = selected.policy ? undefined : local.record.organizationRequired
    return {
      lease: {
        version: local.version,
        grant,
        oauth,
        organization: selected.org,
        policy: selected.policy,
        organizationRequired,
      },
      projection: project(profile, projectedVersion(local.version, selected.org), selected.org),
      expiresAt,
    }
  }

  /**
   * The organization this process runs: its preference once the issuer admits it without a browser, else the stored
   * selection. A preference that needs consent, or that the account's lock or personal-access rules refuse, is
   * dropped for this process; the stored selection was verified when it was published. Any other failure is
   * transient: the read fails and the preference is kept for the next one.
   */
  function ownedPreference(sub: string, sid: string) {
    if (!preference) return undefined
    if (preference.sub !== undefined && (preference.sub !== sub || preference.sid !== sid)) return undefined
    return preference
  }

  async function effectiveOrganization(
    record: { grant: Grant; policy?: PolicyGrant },
    oauth: AccountClient,
    signal: AbortSignal,
    check: () => void,
    windowDefault?: { org: string | null },
  ) {
    const { sub, sid } = record.grant
    // Discard any preference bound to an earlier account session (e.g. standalone CLI sign-out/sign-in).
    if (preference && !ownedPreference(sub, sid)) {
      preference = undefined
      resolved = undefined
    }
    // A fresh window with no explicit workspace organization adopts this account's last confirmed window selection
    // once; a window that started with an explicit workspace override also records startup as resolved for this
    // session so a refused override falls back cleanly to the stored selection instead of looping.
    if (scope.window && (startupDefault?.sub !== sub || startupDefault.sid !== sid)) {
      startupDefault = { sub, sid }
      if (!preference && windowDefault !== undefined) preference = { org: windowDefault.org, sub, sid }
    }
    // Bind an initial env preference to the first active session so a later replacement account cannot inherit it.
    if (preference && preference.sub === undefined) preference = { org: preference.org, sub, sid }
    const wanted = preference
    const stored = record.policy?.org
    if (!wanted) return { org: stored, policy: record.policy }
    if (wanted.org === (stored ?? null)) {
      resolved = { sub, sid, org: wanted.org, policy: record.policy }
      return { org: stored, policy: record.policy }
    }
    if (resolved?.sub === sub && resolved.sid === sid && resolved.org === wanted.org)
      return { org: resolved.org ?? undefined, policy: resolved.policy }
    try {
      const policy =
        wanted.org === null ? undefined : await silentOrganizationPolicy(run, oauth, record.grant, wanted.org, signal)
      if (wanted.org !== null && !policy) throw fail("denied")
      await verifyOrganizationSelection(wanted.org, signal, check)(oauth, record.grant, policy)
      if (preference === wanted) resolved = { sub, sid, org: wanted.org, policy }
      return { org: wanted.org ?? undefined, policy }
    } catch (error) {
      if (!isOrganizationRefusal(error)) throw error
      if (preference === wanted) preference = undefined
      return { org: stored, policy: record.policy }
    }
  }

  async function read(includeBalance = false, refresh = false): Promise<AccountRead> {
    for (let retry = 0; retry < 3; retry++) {
      const owner = state
      if (owner.phase === "enrolling") return { state: { state: "pending" } }
      // A cancellation whose DELETE reply was lost still holds the attempt: report it as in progress, not as a
      // settled cancellation, so a host cannot reopen enrollment until a later read sees the settled state.
      if (owner.phase === "cancelling") return { state: { state: "pending" } }
      if (owner.phase === "logging_out") return { state: failure("revocation_pending") }
      if (owner.phase === "cooldown") {
        const seconds = retryRemaining(owner.retryNotBefore)
        if (seconds > 0) return { state: failure("rate_limited", seconds) }
        state = { phase: "idle" }
        continue
      }
      let stamp: string | null | undefined
      let readGeneration = flightGeneration
      try {
        stamp = version()
        for (const lease of hostedLeases.values()) {
          if (lease.stamp !== stamp) retireHostedLease(lease)
        }
        const force = refresh && retry === 0
        let snapshot = cached
        if (snapshot && snapshot.lease.version !== stamp) snapshot.lease.oauth.forget()
        const hit = snapshot?.lease.version === stamp && snapshot.expiresAt > now() ? snapshot : undefined
        if (throttled?.stamp === stamp && now() < throttled.until) {
          if (!force && !includeBalance && hit) return hit.projection
          return { state: failure("rate_limited", Math.max(1, Math.ceil((throttled.until - now()) / 1000))) }
        }
        if (owner.failure?.stamp === stamp && !force) return { state: owner.failure.result }
        if (owner.failure) delete owner.failure
        if (!hit || force) {
          // A forced read never joins a flight started before it: that flight's introspection may
          // have begun before a revocation. The newer flight supersedes it, and the older one
          // settles as stale instead of publishing its snapshot.
          const existing = refreshing
          const flight =
            existing && existing.owner === owner && existing.version === stamp && (existing.force || !force)
              ? existing
              : startFlight(owner, stamp, force)
          readGeneration = flight.generation
          const loaded = await flight.result
          if (owner !== state || stamp !== version()) continue
          if (flight.generation !== flightGeneration) continue
          if (!("lease" in loaded)) {
            if (cached?.lease.version === stamp) cached = undefined
            if (published?.version === stamp) published = undefined
            return loaded
          }
          if (loaded.lease.version !== stamp || loaded.expiresAt <= now()) continue
          throttled = undefined
          cached = snapshot = loaded
          published = { version: loaded.lease.version, organization: loaded.lease.organization }
        } else snapshot = hit
        if (!includeBalance) return snapshot.projection
        // An account awaiting required-organization authorization has no personal billing scope yet.
        if (snapshot.lease.organizationRequired && !snapshot.lease.policy) return snapshot.projection
        const { grant, oauth, version: leaseVersion } = snapshot.lease
        const { expiresAt } = snapshot
        const generation = flightGeneration
        const expected = snapshot
        const check = () => {
          if (
            owner !== state ||
            leaseVersion !== version() ||
            expiresAt <= now() ||
            cached !== expected ||
            flightGeneration !== generation
          )
            throw staleRead
        }
        const balance = await oauth.balance(grant, AbortSignal.timeout(25_000), check, snapshot.lease.policy)
        check()
        return { ...snapshot.projection, balance: balance.balance, balanceScope: balance.scope }
      } catch (error) {
        if (error === staleRead || owner !== state) continue
        if (stamp !== undefined) {
          try {
            if (stamp !== version()) continue
          } catch (error) {
            return { state: accountFailure(error) }
          }
        }
        const failure = accountFailure(error)
        if (failure.reason === "inactive" && readGeneration === flightGeneration) {
          if (stamp === undefined || cached?.lease.version === stamp) cached = undefined
          if (stamp === undefined || published?.version === stamp) published = undefined
        }
        if (failure.reason === "rate_limited" && stamp !== undefined)
          throttled = { stamp, until: now() + (failure.retryAfterSeconds ?? 60) * 1000 }
        return { state: failure }
      }
    }
    return { state: failure("account_busy") }
  }

  async function profile(refresh: boolean, signal: AbortSignal) {
    const result = await waitForAccount(read(true, refresh), signal)
    signal.throwIfAborted()
    if (!("profile" in result)) return result
    const owner = state
    const snapshot = cached
    const lease = snapshot?.lease
    if (!lease || leaseVersion(lease) !== result.state.version) throw fail("account_busy")
    const generation = flightGeneration
    const context = await lease.oauth.organizations(lease.grant, signal, refresh)
    signal.throwIfAborted()
    if (!admitted(context.state, lease.organization ?? null)) {
      if (preference) {
        // The account's lock or personal-access rules changed: this process returns to the stored selection.
        preference = undefined
        resolved = undefined
        cached = undefined
        published = undefined
        flightGeneration++
        return profile(refresh, signal)
      }
      if (!lease.organization && !lease.organizationRequired && lease.version !== null) {
        const repaired = await repairRequiredOrganization(run, lease.oauth, lease.version, lease.grant, context, signal)
        if (repaired.status === "repaired") {
          cached = undefined
          published = undefined
          flightGeneration++
          return profile(refresh, signal)
        }
      }
    }
    if (state !== owner || lease.version !== version() || cached !== snapshot || flightGeneration !== generation) {
      const again = await waitForAccount(read(true, refresh), signal)
      signal.throwIfAborted()
      if (!("profile" in again)) return again
      throw fail("account_busy")
    }
    return { ...result, organization: lease.organization, context }
  }

  async function organization(org: string | null, open: (url: string) => Promise<unknown>, signal: AbortSignal) {
    const owner = state
    if (owner.phase !== "idle" || organizationSwitch) throw fail("account_busy")
    signal.throwIfAborted()
    const attemptID = randomUUID()
    const cancel = new AbortController()
    const check = () => {
      cancel.signal.throwIfAborted()
      if (state !== owner) throw fail("account_busy")
    }
    const done = selectPolicyOrganization(
      run,
      org,
      () => undefined,
      open,
      cancel.signal,
      verifyOrganizationSelection(org, cancel.signal, check),
      "browser",
      scope.window ? "window" : "global",
    ).then((selected) => {
      check()
      adoptOrganization(org, selected)
    })
    done.catch(() => undefined)
    organizationSwitch = { phase: "completing", attemptID, cancel, done }
    const stop = () => cancel.abort(signal.reason)
    signal.addEventListener("abort", stop, { once: true })
    if (signal.aborted) stop()
    try {
      await done
      return true
    } finally {
      signal.removeEventListener("abort", stop)
      releaseOrganizationSwitch(attemptID)
    }
  }

  /**
   * Start an organization switch that answers at its first consent challenge instead of holding the request open.
   * A switch that needs no consent (Personal, a cached grant, a silent mint) completes here. Otherwise the challenge
   * is returned while the selection keeps running under `attemptID` for `completeOrganization`.
   */
  async function startOrganization(
    org: string | null,
    flow: "auto" | "browser" | "device",
    open: (url: string) => Promise<unknown>,
    signal: AbortSignal,
  ): Promise<OrganizationStart> {
    const owner = state
    if (owner.phase !== "idle" || organizationSwitch) throw fail("account_busy")
    signal.throwIfAborted()
    const attemptID = randomUUID()
    const cancel = new AbortController()
    const challenge = Promise.withResolvers<OrganizationStart>()
    const check = () => {
      cancel.signal.throwIfAborted()
      if (state !== owner) throw fail("account_busy")
    }
    const done = selectPolicyOrganization(
      run,
      org,
      (value) => {
        // A device code is the challenge; a browser challenge counts only once the browser actually opened.
        if (value.kind === "device" && !cancel.signal.aborted)
          challenge.resolve({ status: "pending", attemptID, ...value })
      },
      async (url) => {
        await open(url)
        if (!cancel.signal.aborted) challenge.resolve({ status: "pending", attemptID, kind: "browser", url })
      },
      cancel.signal,
      verifyOrganizationSelection(org, cancel.signal, check),
      flow,
      scope.window ? "window" : "global",
    ).then(
      (selected) => {
        check()
        adoptOrganization(org, selected)
      },
      (error: unknown) => {
        if (!cancel.signal.aborted || error instanceof AccountError || error instanceof AccountContextError) throw error
        throw fail("cancelled")
      },
    )
    // The outcome belongs to `completeOrganization`; an attempt nobody completes must not surface as unhandled.
    done.catch(() => undefined)
    organizationSwitch = { phase: "starting", attemptID, cancel, done }
    const stop = () => cancel.abort(fail("cancelled"))
    signal.addEventListener("abort", stop, { once: true })
    let retired = false
    try {
      const result = await Promise.race([
        challenge.promise,
        done.then((): OrganizationStart => ({ status: "completed" })),
      ])
      if (cancel.signal.aborted) {
        retired = true
        retireOrganizationSwitch(attemptID)
        throw fail("cancelled")
      }
      if (result.status === "completed") releaseOrganizationSwitch(attemptID)
      else {
        const timer = setTimeout(retireOrganizationSwitch, Math.min(ORGANIZATION_PICKUP_MS, timeout), attemptID)
        timer.unref()
        organizationSwitch = { phase: "challenged", attemptID, cancel, done, timer }
      }
      return result
    } catch (error) {
      if (!retired) releaseOrganizationSwitch(attemptID)
      throw error
    } finally {
      signal.removeEventListener("abort", stop)
    }
  }

  /** Wait for the switch `startOrganization` returned as pending. Aborting `signal` cancels it. */
  async function completeOrganization(attemptID: string, signal: AbortSignal) {
    const current = organizationSwitch
    if (current?.attemptID !== attemptID || current.phase === "starting") throw fail("invalid_request")
    if (current.phase === "challenged") {
      clearTimeout(current.timer)
      organizationSwitch = { phase: "completing", attemptID, cancel: current.cancel, done: current.done }
    }
    const stop = () => current.cancel.abort(fail("cancelled"))
    signal.addEventListener("abort", stop, { once: true })
    if (signal.aborted) stop()
    try {
      await current.done
      return true
    } finally {
      signal.removeEventListener("abort", stop)
      releaseOrganizationSwitch(attemptID)
    }
  }

  /** Cancel the active stepped switch, or only `attemptID` when given. False when there is none to cancel. */
  function cancelOrganization(attemptID?: string) {
    if (!organizationSwitch || (attemptID !== undefined && organizationSwitch.attemptID !== attemptID)) return false
    retireOrganizationSwitch()
    return true
  }

  function retireOrganizationSwitch(attemptID?: string) {
    const current = organizationSwitch
    if (!current || (attemptID !== undefined && current.attemptID !== attemptID)) return
    if (current.phase === "challenged") clearTimeout(current.timer)
    current.cancel.abort(fail("cancelled"))
    // Release only once it settled, so an unpublished grant is revoked before another switch may begin.
    void current.done.then(
      () => releaseOrganizationSwitch(current.attemptID),
      () => releaseOrganizationSwitch(current.attemptID),
    )
  }

  function releaseOrganizationSwitch(attemptID: string) {
    const current = organizationSwitch
    if (current?.attemptID !== attemptID) return
    if (current.phase === "challenged") clearTimeout(current.timer)
    organizationSwitch = undefined
  }

  function adoptOrganization(org: string | null, selected: { account: Grant; policy?: PolicyGrant }) {
    // A global selection supersedes this process's preference; a window selection becomes it.
    const { sub, sid } = selected.account
    preference = scope.window ? { org, sub, sid } : undefined
    resolved = scope.window ? { sub, sid, org, policy: selected.policy } : undefined
    startupDefault = scope.window ? { sub, sid } : undefined
    cached = undefined
    published = undefined
    selection = undefined
    flightGeneration++
    retireHostedLeases()
  }

  /** Adopts the stored window default once for a fresh window-scoped process, before callers snapshot its selection. */
  async function settleWindow() {
    if (!scope.window || startupDefault !== undefined) return
    await read()
  }

  /**
   * This process's resolved organization for `grant` when it may differ from the stored selection, so managed policy
   * follows this window. Undefined when the process follows the stored selection; a preference that is not resolved
   * for this grant fails closed instead of falling back to the stored selection.
   */
  async function windowSelection(grant: Grant) {
    const current = () => ownedPreference(grant.sub, grant.sid)
    const held = () => {
      const pref = current()
      return pref && resolved?.sub === grant.sub && resolved.sid === grant.sid && resolved.org === pref.org
        ? resolved
        : undefined
    }
    const needsAdopt = () =>
      scope.window && !current() && (startupDefault?.sub !== grant.sub || startupDefault.sid !== grant.sid)
    if (!current() && !needsAdopt()) return undefined
    if (!held()) await read()
    if (needsAdopt()) throw fail("unavailable")
    if (!current()) return undefined
    const own = held()
    if (!own) throw fail("unavailable")
    return { org: own.org, policy: own.policy }
  }

  /** The verified subject and organization behind the account projection `accountVersion`, if this process holds it. */
  function identity(accountVersion: string) {
    const lease = cached?.lease
    if (!lease || leaseVersion(lease) !== accountVersion) return undefined
    return { subject: lease.grant.sub, organization: lease.organization ?? null }
  }

  async function complete(attemptID: string): Promise<ReconnectCompletion | void> {
    const owner = state
    if (owner.phase === "cancelling" && owner.attemptID === attemptID) throw fail("cancelled")
    let result: Completion | undefined
    let projection: ReconnectCompletion | undefined
    if (owner.phase === "enrolling" && owner.attemptID === attemptID) {
      owner.arm()
      if (owner.reconnect) {
        const held = await owner.reconnect.report.promise
        projection = held
        // An unknown identity that is still held is not published: return it so the host can ask the user. Once a
        // confirmation has cleared the hold, join the in-flight publish and report its terminal outcome instead.
        const hold = owner.reconnect.hold
        if (held.confirmationRequired && hold) {
          if (state !== owner) throw fail("cancelled")
          if (expired(hold)) throw fail("expired")
          return held
        }
      }
      result = await owner.completion
    } else if (owner.phase === "idle" && owner.settled?.attemptID === attemptID) {
      if (owner.settled.expiredHold) throw fail("expired")
      result = owner.settled.result
      // A retried callback reports the terminal outcome of this attempt, never a stale confirmation request.
      if (owner.settled.projection) projection = owner.settled.projection
    }
    if (state !== owner && !(state.phase === "idle" && state.settled?.attemptID === attemptID)) throw fail("cancelled")
    if (result?.state !== "signed_in") {
      if (result?.state === "failed") {
        const message =
          state.phase === "idle" && state.settled?.attemptID === attemptID ? state.settled.message : undefined
        throw fail(result.reason, result.retryAfterSeconds, message)
      }
      throw fail("invalid_request")
    }
    if (state.phase !== "idle" || state.settled?.attemptID !== attemptID || state.settled.version !== version())
      throw fail("cancelled")
    if (projection) return { ...projection, confirmationRequired: false }
  }

  async function confirm(attemptID: string): Promise<ReconnectCompletion> {
    const owner = state
    if (owner.phase === "idle" && owner.settled?.attemptID === attemptID && owner.settled.expiredHold)
      throw fail("expired")
    if (owner.phase !== "enrolling" || owner.attemptID !== attemptID || !owner.reconnect) throw fail("account_busy")
    const { reconnect } = owner
    const { hold } = reconnect
    if (!hold) throw fail("account_busy")
    if (expired(hold)) throw fail("expired")
    reconnect.hold = undefined
    reconnect.confirmed.resolve()
    const result = await owner.completion
    if (result.state !== "signed_in") throw fail(result.reason, result.retryAfterSeconds)
    if (state.phase !== "idle" || state.settled?.attemptID !== attemptID) throw fail("account_busy")
    return hold.projection
  }

  async function cancelEnrollment(attemptID: string) {
    const current = state
    if (current.phase === "idle" && current.settled?.attemptID === attemptID) return
    if (current.phase === "cancelling" && current.attemptID === attemptID) return current.finished
    if (current.phase !== "enrolling" || current.attemptID !== attemptID) throw fail("invalid_request")
    const finished = current.completion.then((result) => {
      const cancelled = result.state === "failed" && result.reason !== "cancelled" ? result : failure("cancelled")
      const message = cancelled.reason === "denied" ? current.refusalMessage() : undefined
      if (state === owner) {
        const stamp = cancelled.reason === "cancelled" ? undefined : availableVersion(version)
        state = {
          phase: "idle",
          settled: { attemptID, result: cancelled, ...(message ? { message } : {}) },
          ...(stamp === undefined ? {} : { failure: { stamp, result: cancelled } }),
        }
      }
      if (cancelled.reason !== "cancelled") throw fail(cancelled.reason, cancelled.retryAfterSeconds, message)
    })
    const owner = { phase: "cancelling", attemptID, finished } satisfies FlowState
    state = owner
    current.cancel.abort()
    return finished
  }

  async function dispatch<T>(
    accountVersion: string | undefined,
    init: RequestInit,
    timeoutMs: number,
    call: (
      grant: Grant,
      oauth: AccountClient,
      organization: string | undefined,
      signal: AbortSignal,
      check: () => void,
      policy?: PolicyGrant,
    ) => Promise<T>,
  ): Promise<T> {
    const owner = state
    const signal = init.signal ?? AbortSignal.timeout(timeoutMs)
    signal.throwIfAborted()
    const { state: status } = await waitForAccount(read(), signal)
    if (owner !== state) throw fail("inactive")
    if (status.state === "failed") throw fail(status.reason, status.retryAfterSeconds)
    if (status.state === "pending") throw fail("sign_in_in_progress")
    const snapshot = cached
    if (status.state !== "signed_in" || (accountVersion !== undefined && status.version !== accountVersion) || !snapshot)
      throw fail("inactive")
    const { grant, oauth, organization, policy, organizationRequired, version: stamp } = snapshot.lease
    if (organizationRequired && !policy) {
      throw fail("organization_access_blocked", undefined, "Authorize your required Kilo organization to continue")
    }
    // An unversioned caller binds to the tenant it started with: a refresh of the same lease keeps it current,
    // while a cleared or switched organization selection does not.
    const sameTenant = () => {
      const lease = cached?.lease
      return lease !== undefined && lease.organization === organization && lease.policy?.refresh === policy?.refresh
    }
    const check = () => {
      if (
        state !== owner ||
        version() !== stamp ||
        cached?.projection.state.version !== status.version ||
        (accountVersion === undefined && !sameTenant())
      ) {
        throw fail("inactive")
      }
    }
    check()
    return call(grant, oauth, organization, signal, check, policy)
  }

  function gateway(accountVersion: string, url: string, init: RequestInit, dispatchSignal?: () => AbortSignal) {
    return dispatch(accountVersion, init, 300_000, (grant, oauth, organization, signal, check) => {
      // Only the version-checked account selection can route the authenticated Gateway request.
      const headers = new Headers(init.headers)
      if (organization) headers.set(HEADER_ORGANIZATIONID, organization)
      else headers.delete(HEADER_ORGANIZATIONID)
      return oauth.gateway(grant, url, { ...init, headers }, signal, check, dispatchSignal)
    })
  }

  async function autoRouting(accountVersion: string, url: string, init: RequestInit): Promise<Response> {
    if (await selectedOrganization())
      throw new AccountError(
        "Organization-scoped custom auto routing is not available in this account mode. Clear the selected organization to use personal routers.",
        "not_available_in_this_mode",
      )
    return dispatch(accountVersion, init, 30_000, (grant, oauth, _organization, signal, check) =>
      oauth.autoRouting(grant, url, init, signal, check),
    )
  }

  async function exa(body: string, signal: AbortSignal) {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(25_000)])
    const { state: status } = await waitForAccount(read(), bounded)
    if (status.state !== "signed_in") return
    return dispatch(status.version, { signal: bounded }, 25_000, (grant, oauth, organization, signal, check) =>
      oauth.exa(grant, organization, body, signal, check),
    ).catch((error: unknown) => {
      bounded.throwIfAborted()
      if (
        error instanceof AccountError &&
        (error.reason === "inactive" ||
          error.reason === "revocation_pending" ||
          error.reason === "organization_access_blocked")
      )
        return undefined
      throw error
    })
  }

  function readSessions(queries: readonly SessionReadRequest[], signal: AbortSignal) {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
    return dispatch(undefined, { signal: bounded }, 30_000, async (grant, oauth, organization, signal, check, policy) => {
      if (organization !== policy?.org) throw fail("inactive")
      const env = environment(process.env.KILO_CLI_UTS_ENVIRONMENT)
      const results = await Promise.all(queries.map(async (query) => {
        const response = await oauth.sessionRead(grant, policy, query, signal, check)
        const data: unknown = await waitForAccount(response.json().catch(() => undefined), signal)
        check()
        return { status: response.status, data }
      }))
      check()
      return { results, organization: organization ?? null, owner: ingestOwnerId(env, grant.sub), check }
    })
  }

  // Observers can detect local account changes without retrying a refused or throttled issuer operation.
  function revision() {
    const stamp = version()
    return stamp === null ? state.phase : state.phase + ":" + createHash("sha256").update(stamp).digest("base64url")
  }

  function ingestAccountSnapshot() {
    const owner = state
    if (owner.phase !== "idle") return
    let env: Environment
    let stamp: string | null
    try {
      env = environment(process.env.KILO_CLI_UTS_ENVIRONMENT)
      stamp = version()
    } catch {
      return
    }
    if (stamp === null || owner.failure?.stamp === stamp) return
    const isCurrent = () =>
      state === owner && environment(process.env.KILO_CLI_UTS_ENVIRONMENT) === env && version() === stamp
    return { env, stamp, isCurrent }
  }

  function captureSessionIngestOwner() {
    // A KILO_API_KEY run is not the saved login's: its sessions never sync into that account's history (D15).
    if (resolveKey().kind !== "none") return
    const snapshot = ingestAccountSnapshot()
    if (!snapshot) return
    return async () => {
      let retry: AbortSignal | undefined
      while (true) {
        try {
          return await coordinateStoreRead(async () => {
            if (retry?.aborted || !snapshot.isCurrent()) return
            return run(async (store) => {
              if (retry?.aborted || store.version() !== snapshot.stamp || !snapshot.isCurrent()) return
              const record = await store.read(AbortSignal.timeout(STORE_READ_WAIT_MS))
              if (
                record?.phase !== "active" ||
                (record.organizationRequired && !record.policy) ||
                record.grant.sub !== store.verifiedSubject() ||
                !snapshot.isCurrent()
              )
                return
              return ingestOwnerId(snapshot.env, record.grant.sub)
            })
          }, retry)
        } catch (error) {
          if (retry?.aborted && error === retry.reason) return
          if (!(error instanceof AccountError) || error.reason !== "account_busy") throw error
        }
        retry ??= AbortSignal.timeout(STORE_READ_WAIT_MS)
        try {
          await sleep(STORE_BUSY_RETRY_MS, undefined, { signal: retry })
        } catch (error) {
          if (retry.aborted) return
          throw error
        }
      }
    }
  }

  async function sessionIngestCredential(expectedOwner: string) {
    // No upload into the saved login's history while KILO_API_KEY is set, even for a session it already owns (D15).
    if (resolveKey().kind !== "none") return
    const snapshot = ingestAccountSnapshot()
    if (!snapshot) return
    const { state: status } = await read()
    const lease = cached?.lease
    if (
      status.state !== "signed_in" ||
      lease?.version !== snapshot.stamp ||
      (lease.organizationRequired && !lease.policy) ||
      !snapshot.isCurrent()
    )
      return
    const { grant, oauth } = lease
    const owner = ingestOwnerId(snapshot.env, grant.sub)
    if (owner !== expectedOwner) return
    const token = await oauth.ingestCredential(grant, AbortSignal.timeout(25_000))
    if (!snapshot.isCurrent()) return
    return { token, owner, isCurrent: snapshot.isCurrent }
  }

  /** Captures the account generation before any issuer or receiver request. */
  function presenceSession(): PresenceSession | undefined {
    if (state.phase !== "idle") return undefined
    const stamp = version()
    if (presence?.stamp === stamp) return presence.session
    retirePresence()
    const cancel = new AbortController()
    const check = () => {
      cancel.signal.throwIfAborted()
      if (state.phase !== "idle" || version() !== stamp) throw fail("account_busy")
    }
    const session: PresenceSession = {
      signal: cancel.signal,
      isCurrent: () => {
        try {
          check()
          return true
        } catch {
          return false
        }
      },
      async requestTicket(base, attempt) {
        const signal = AbortSignal.any([cancel.signal, attempt])
        signal.throwIfAborted()
        check()
        if (stamp === null) return undefined
        const prepared = AbortSignal.any([signal, AbortSignal.timeout(40_000)])
        const { state: status } = await waitForAccount(read(), prepared)
        check()
        if (status.state === "signed_out") return undefined
        if (status.state !== "signed_in") throw fail(status.state === "failed" ? status.reason : "account_busy")
        const snapshot = cached
        if (snapshot?.lease.version !== stamp) throw fail("account_busy")
        if (snapshot.lease.organizationRequired && !snapshot.lease.policy) return undefined
        const { grant, oauth } = snapshot.lease
        return oauth.eventTicket(grant, base, signal, check)
      },
    }
    presence = { stamp, cancel, session }
    return session
  }

  // The stored organization selection per account store version, read locally: no issuer request and no policy mint.
  let selection: { stamp: string | null; org: string | undefined; grant?: { sub: string; sid: string } } | undefined
  async function selectedOrganization() {
    const unresolvedWindow = (grant?: { sub: string; sid: string }) =>
      preference !== undefined ||
      (scope.window &&
        (!startupDefault || (grant !== undefined && (startupDefault.sub !== grant.sub || startupDefault.sid !== grant.sid))))
    const resolveWindow = async (grant?: { sub: string; sid: string }) => {
      const { state: status } = await read()
      const lease = cached?.lease
      if (lease && lease.version === version()) return lease.organization
      // An unresolved window preference never falls back to the stored selection; the read reports why.
      if (unresolvedWindow(grant)) {
        if (status.state === "failed") throw fail(status.reason, status.retryAfterSeconds)
        if (status.state === "pending") throw fail("sign_in_in_progress")
        if (status.state === "signed_in") throw fail("unavailable")
        return undefined
      }
      return undefined
    }
    if (unresolvedWindow()) return resolveWindow()
    if (selection?.stamp !== version()) {
      const signal = AbortSignal.timeout(STORE_READ_WAIT_MS)
      selection = await coordinateStoreRead(
        () =>
          run(async (store) => {
            const record = await store.read(signal)
            return {
              stamp: store.version(),
              org: record?.phase === "active" ? record.policy?.org : undefined,
              grant: record?.phase === "active" ? { sub: record.grant.sub, sid: record.grant.sid } : undefined,
            }
          }),
        signal,
      )
    }
    if (unresolvedWindow(selection.grant)) return resolveWindow(selection.grant)
    return selection.org
  }

  /** The managed account for hosted work, bound to either Personal or the selected organization policy. */
  async function hostedAccount(options?: { personal?: boolean }): Promise<HostedAccount> {
    const { state: status } = await read()
    const owner = state
    const snapshot = cached
    if (status.state === "failed") throw fail(status.reason, status.retryAfterSeconds)
    if (status.state !== "signed_in" || !snapshot) {
      throw fail(status.state === "pending" ? "sign_in_in_progress" : "inactive")
    }
    const { grant, oauth, version: stamp, organization, policy, organizationRequired } = snapshot.lease
    if ((organizationRequired && !policy) || (!options?.personal && organization !== policy?.org)) {
      throw fail("organization_access_blocked", undefined, "Authorize the selected organization to use hosted sessions")
    }
    const tenant = { organization, policy }
    const bound = options?.personal ? undefined : organization
    const credentialPolicy = options?.personal ? undefined : policy
    const check = () => {
      const current = cached?.lease
      if (
        !current ||
        state !== owner ||
        version() !== stamp ||
        current.organization !== tenant.organization ||
        current.policy?.refresh !== tenant.policy?.refresh
      ) {
        throw fail("inactive")
      }
    }
    check()
    const ingestOwner = ingestOwnerId(environment(process.env.KILO_CLI_UTS_ENVIRONMENT), grant.sub)
    const key = [stamp, options?.personal ? "personal" : "organization", organization, policy?.sid].join(":")
    const lease =
      hostedLeases.get(key) ??
      (() => {
        const created: HostedLease = { key, stamp, cancel: new AbortController(), held: 0, timer: undefined }
        hostedLeases.set(key, created)
        return created
      })()
    const leaseSignal = lease.cancel.signal
    return {
      userID: grant.sub,
      ...(bound ? { organizationID: bound } : {}),
      ingestOwner,
      signal: leaseSignal,
      check,
      hold() {
        if (lease.held++ === 0 && hostedLeases.get(key) === lease) {
          lease.timer = setInterval(() => {
            try {
              check()
            } catch {
              retireHostedLease(lease)
            }
          }, 500).unref()
        }
        let held = true
        return () => {
          if (!held) return
          held = false
          if (--lease.held > 0) return
          clearInterval(lease.timer)
          lease.timer = undefined
        }
      },
      async credential(scope: HostedCredentialScope, signal: AbortSignal) {
        check()
        const token = await oauth.hostedCredential(
          grant,
          credentialPolicy,
          scope,
          AbortSignal.any([signal, leaseSignal]),
        )
        check()
        return token
      },
    }
  }

  function checkLiveConnectBinding(binding: RelayBinding) {
    if (state.phase === "logging_out") throw fail("inactive")
    const stamp = version()
    const current =
      stamp === null
        ? undefined
        : folded
          ? published?.version === stamp
            ? projectedVersion(stamp, published.organization)
            : undefined
          : accountVersionStamp(stamp)
    if ((process.env.KILO_CLI_UTS_ENVIRONMENT ?? "production") !== binding.environment || current !== binding.accountVersion)
      throw fail("inactive")
  }

  async function relayLease(binding: RelayBinding, signal: AbortSignal): Promise<Lease> {
    checkLiveConnectBinding(binding)
    const lease = cached?.lease ?? await run(async (store, oauth) => {
      const record = await store.read(signal)
      if (record?.phase !== "active") throw fail("inactive")
      const stamp = store.version()
      // The organization this process last verified for the same store version names the relay's projection.
      const organization = published?.version === stamp ? published.organization : undefined
      return {
        grant: record.grant,
        oauth,
        version: stamp,
        organization,
        policy: record.policy,
        organizationRequired: record.organizationRequired,
      }
    })
    signal.throwIfAborted()
    checkLiveConnectBinding(binding)
    if (leaseVersion(lease) !== binding.accountVersion) throw fail("inactive")
    if (lease.organizationRequired && !lease.policy) {
      throw fail("organization_access_blocked", undefined, "Authorize your required Kilo organization to continue")
    }
    return lease
  }

  async function registerRelaySession(binding: RelayBinding, session: { sessionId: string; parentSessionId?: string }) {
    const signal = AbortSignal.timeout(20_000)
    const lease = await relayLease(binding, signal)
    await lease.oauth.registerRelaySession(lease.grant, session, signal, () => checkLiveConnectBinding(binding))
  }

  async function liveConnectCredential(expected?: RelayBinding, signal = AbortSignal.timeout(30_000)) {
    if (expected) {
      const lease = await relayLease(expected, signal)
      const credential = await lease.oauth.liveConnectCredential(lease.grant, signal)
      signal.throwIfAborted()
      checkLiveConnectBinding(expected)
      return { ...credential, binding: expected }
    }
    const env = environment(process.env.KILO_CLI_UTS_ENVIRONMENT)
    const { state: status } = await read()
    if (status.state === "failed") throw fail(status.reason, status.retryAfterSeconds)
    if (status.state === "signed_out") return undefined
    if (status.state === "pending") throw fail("sign_in_in_progress")
    const lease = cached?.lease
    if (!lease || leaseVersion(lease) !== status.version) throw fail("inactive")
    if (lease.organizationRequired && !lease.policy) {
      throw fail("organization_access_blocked", undefined, "Authorize your required Kilo organization to continue")
    }
    const binding = { accountVersion: status.version, environment: env, owner: ingestOwnerId(env, lease.grant.sub) }
    const owner = state
    checkLiveConnectBinding(binding)
    const credential = await lease.oauth.liveConnectCredential(lease.grant, signal)
    if (state !== owner) throw fail("inactive")
    checkLiveConnectBinding(binding)
    return { ...credential, binding }
  }

  function logout() {
    const previous = state
    if (previous.phase === "logging_out") return previous.finished
    const finished = Promise.resolve().then(async () => {
      let stamp = availableVersion(version)
      try {
        if (previous.phase === "enrolling") await previous.completion
        if (previous.phase === "cancelling") await previous.finished.catch(() => undefined)
        const signal = AbortSignal.timeout(40_000)
        if (storeReadReleased) await waitForStoreRead(storeReadReleased, signal)
        const outcome = await run(async (store, oauth) => {
          oauth.forget()
          try {
            return await revokeAccount(store, oauth, signal)
          } catch (error) {
            // Read the revocation fence while the local store lock still belongs to this logout.
            stamp = availableVersion(store.version)
            throw error
          }
        })
        // The next sign-in may be another account: no organization choice carries over to it. A failed logout keeps
        // the window's choice for the account that is still signed in.
        preference = undefined
        startupDefault = undefined
        state = previous.phase === "cooldown" ? previous : { phase: "idle" }
        return outcome
      } catch (error) {
        const failure = accountFailure(error)
        state = { phase: "idle", ...(stamp === undefined ? {} : { failure: { stamp, result: failure } }) }
        throw fail(failure.reason, failure.retryAfterSeconds)
      }
    })
    cached = undefined
    published = undefined
    resolved = undefined
    retireHostedLeases()
    retireOrganizationSwitch()
    state = { phase: "logging_out", finished }
    retirePresence()
    if (previous.phase === "enrolling") previous.cancel.abort()
    return finished
  }

  return {
    start,
    reconnect: (flow: "device" | "loopback") => {
      const reconnect = {
        report: Promise.withResolvers<ReconnectCompletion>(),
        confirmed: Promise.withResolvers<void>(),
      }
      // A host may start and never complete; keep the unobserved report rejection handled.
      reconnect.report.promise.catch(() => undefined)
      return start(flow, reconnect)
    },
    read,
    profile,
    organization,
    startOrganization,
    completeOrganization,
    cancelOrganization,
    selectedOrganization,
    settleWindow,
    windowSelection,
    windowScoped: () => scope.window,
    windowOrganization: () => preference?.org,
    windowScope: () => (preference === undefined ? "inherited" : preference.org === null ? "personal" : `org:${preference.org}`),
    identity,
    projectedVersion,
    gateway,
    autoRouting,
    exa,
    readSessions,
    hostedAccount,
    liveConnectCredential,
    checkLiveConnectBinding,
    registerRelaySession,
    revision,
    sessionIngestCredential,
    captureSessionIngestOwner,
    presenceSession,
    complete,
    confirm,
    cancelEnrollment,
    logout,
  }
}

export const serveAccount = managedAccount()
