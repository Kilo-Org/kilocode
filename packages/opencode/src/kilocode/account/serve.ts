import { createHash, randomUUID } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"
import {
  enroll,
  localAccount,
  localAccountVersion,
  revokeAccount,
  type LocalAccount,
  type LogoutOutcome,
} from "./local"
import type { AccountStore } from "./store"
import { legacyKiloPresent, removeLegacyKiloAuth } from "./legacy"
import {
  AccountError,
  environment,
  type AccountClient,
  type Environment,
  type Grant,
  type HostedScope,
  type PersonalProfile,
} from "./uts"
import { MAX_RETRY_AFTER_SECONDS, type AccountFailureReason, type AccountState, type ReconnectCompletion } from "./wire"
import { waitForAccount } from "./wait"

export interface HostedAccount {
  userID: string
  /** The Session Ingest owner of this account; acknowledged ingest for its hosted work uploads only as this owner. */
  ingestOwner: string
  signal: AbortSignal
  check(): void
  /**
   * Marks hosted work as in flight until the returned release runs. While any work is held, the account store is
   * polled so a change by another process aborts `signal`; with none held, nothing polls.
   */
  hold(): () => void
  credential(scope: HostedScope, signal: AbortSignal): Promise<string>
}

type Authorization = { attemptID: string; url: string; method: "auto"; instructions: string }
type Failed = Extract<AccountState, { state: "failed" }>
type SignedInState = Extract<AccountState, { state: "signed_in" }>
type SignedIn = SignedInState & { version: string }
type Completion = SignedIn | Failed

type AccountRead =
  | { state: Exclude<AccountState, SignedInState> }
  | { state: SignedIn; profile: PersonalProfile; balance?: number }

type FlowState =
  | {
      phase: "idle"
      settled?: {
        attemptID: string
        result: Completion
        version?: string | null
        projection?: ReconnectCompletion
        expiredHold?: boolean
      }
      failure?: Failed
    }
  | {
      phase: "enrolling"
      attemptID: string
      cancel: AbortController
      arm: () => void
      completion: Promise<Completion>
      reconnect?: Waiting
    }
  | { phase: "cancelling"; attemptID: string; finished: Promise<void> }
  | { phase: "logging_out"; finished: Promise<LogoutOutcome> }
  | { phase: "cooldown"; retryNotBefore: number }

type Lease = { version: string | null; oauth: AccountClient; grant: Grant }
type Snapshot = {
  lease: Lease
  projection: Extract<AccountRead, { state: SignedIn }>
  expiresAt: number
}

const staleRead = Symbol("stale managed account read")
const STORE_READ_WAIT_MS = 3_000
const STORE_BUSY_RETRY_MS = 100

export function accountFailure(error: unknown): Failed {
  return error instanceof AccountError ? failure(error.reason, error.retryAfterSeconds) : failure("unavailable")
}

function fail(reason: AccountFailureReason, retryAfterSeconds?: number) {
  return new AccountError("Kilo managed account operation failed", reason, retryAfterSeconds)
}

function failure(reason: AccountFailureReason, retryAfterSeconds?: number): Failed {
  return { state: "failed", reason, ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }) }
}

function project(profile: PersonalProfile, stamp: string | null): Snapshot["projection"] {
  if (stamp === null) throw fail("store_unavailable")
  // Keep the native record handle private; the public version is only for equality checks.
  const version = createHash("sha256").update("kilo-managed-account:v1:").update(stamp).digest("base64url")
  return { state: { state: "signed_in", displayName: profile.name ?? profile.email, version }, profile }
}

function ingestOwnerId(env: Environment, subject: string) {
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

export function managedAccount(
  run: LocalAccount = localAccount,
  version = localAccountVersion,
  now = Date.now,
  timeout = 600_000,
) {
  let state: FlowState = { phase: "idle" }
  let cached: Snapshot | undefined
  let hostedLease:
    | { stamp: string | null; cancel: AbortController; held: number; timer: NodeJS.Timeout | undefined }
    | undefined
  let refreshing: { owner: FlowState; version: string | null; result: Promise<Snapshot | AccountRead> } | undefined
  let storeReadReleased: Promise<void> | undefined

  function retireHostedLease() {
    if (!hostedLease) return
    const { cancel, timer } = hostedLease
    hostedLease = undefined
    clearInterval(timer)
    cancel.abort(fail("inactive"))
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
    const challenge = Promise.withResolvers<Authorization>()
    const armed = Promise.withResolvers<void>()
    const until = performance.now() + timeout
    const deadline = AbortSignal.timeout(timeout)
    const completion = Promise.resolve().then(async (): Promise<Completion> => {
      let result: Completion
      try {
        if (storeReadReleased) await waitForStoreRead(storeReadReleased, signal)
        return await run(async (store, oauth) => {
          // The only identity a reconnect may attach without asking is one this store already published after a
          // verified profile exchange; anything else waits for the user's confirmation below.
          const prior = reconnect ? store.verifiedSubject() : null
          const { grant, validated } = await enroll(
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
          const { profile, expiresAt } = validated
          if (state !== owner) {
            await revokeAccount(store, oauth, AbortSignal.timeout(40_000))
            throw fail("cancelled")
          }
          const version = store.version()
          const projection = project(profile, version)
          cached = { lease: { version, grant, oauth }, projection, expiresAt }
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
        reconnect?.report.reject(fail(result.reason, result.retryAfterSeconds))
        challenge.reject(fail(result.reason, result.retryAfterSeconds))
      }
      if (state === owner) {
        state =
          result.reason === "rate_limited" && result.retryAfterSeconds !== undefined
            ? { phase: "cooldown", retryNotBefore: now() + result.retryAfterSeconds * 1000 }
            : {
                phase: "idle",
                settled: { attemptID, result, expiredHold: reconnect?.hold && expired(reconnect.hold) },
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
      ...(reconnect ? { reconnect } : {}),
    } satisfies FlowState
    cached = undefined
    retireHostedLease()
    state = owner
    return challenge.promise
  }

  async function load(owner: Extract<FlowState, { phase: "idle" }>): Promise<Snapshot | AccountRead> {
    const signal = AbortSignal.timeout(40_000)
    const local = await coordinateStoreRead(() => {
      if (owner !== state) throw staleRead
      return run(async (store, oauth) => ({
        record: await store.read(signal),
        version: store.version(),
        oauth,
      }))
    }, signal)
    if (!local.record || local.record.phase === "enrolling") {
      const settled = owner.settled?.result
      return { state: owner.failure ?? (settled?.state === "failed" ? settled : { state: "signed_out" }) }
    }
    if (local.record.phase !== "active") return { state: failure("revocation_pending") }
    const { grant } = local.record
    const { oauth } = local
    const check = () => {
      if (owner !== state || local.version !== version()) throw staleRead
    }
    check()
    if (!(await oauth.status(grant, signal))) return { state: failure("inactive") }
    check()
    // Only a grant the issuer still proves active, and that still owns this read, may retire a leftover legacy
    // credential from a publish whose cleanup failed.
    if (legacyKiloPresent()) removeLegacyKiloAuth()
    const { profile, expiresAt } = await oauth.profile(grant, signal, check)
    return {
      lease: { version: local.version, grant, oauth },
      projection: project(profile, local.version),
      expiresAt,
    }
  }

  async function read(includeBalance = false): Promise<AccountRead> {
    for (let retry = 0; retry < 2; retry++) {
      const owner = state
      if (owner.phase === "enrolling") return { state: { state: "pending" } }
      if (owner.phase === "cancelling") return { state: failure("cancelled") }
      if (owner.phase === "logging_out") return { state: failure("revocation_pending") }
      if (owner.phase === "cooldown") {
        const seconds = retryRemaining(owner.retryNotBefore)
        if (seconds > 0) return { state: failure("rate_limited", seconds) }
        state = { phase: "idle" }
        continue
      }
      if (owner.failure) return { state: owner.failure }
      let stamp: string | null | undefined
      try {
        stamp = version()
        if (hostedLease && hostedLease.stamp !== stamp) retireHostedLease()
        let snapshot = cached
        if (snapshot && snapshot.lease.version !== stamp) snapshot.lease.oauth.forget()
        if (snapshot?.lease.version !== stamp || snapshot.expiresAt <= now()) {
          cached = undefined
          if (refreshing?.owner !== owner || refreshing.version !== stamp) {
            const current = { owner, version: stamp, result: load(owner) }
            refreshing = current
            const clear = () => {
              if (refreshing === current) refreshing = undefined
            }
            void current.result.then(clear, clear)
          }
          const loaded = await refreshing.result
          if (owner !== state || stamp !== version()) continue
          if (!("lease" in loaded)) return loaded
          if (loaded.lease.version !== stamp || loaded.expiresAt <= now()) continue
          cached = snapshot = loaded
        }
        if (!includeBalance) return snapshot.projection
        const { grant, oauth, version: leaseVersion } = snapshot.lease
        const { expiresAt } = snapshot
        const check = () => {
          if (owner !== state || leaseVersion !== version() || expiresAt <= now()) throw staleRead
        }
        const balance = await oauth.balance(grant, AbortSignal.timeout(25_000), check)
        check()
        return { ...snapshot.projection, balance: balance.balance }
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
        if (failure.reason === "inactive") cached = undefined
        return { state: failure }
      }
    }
    return { state: failure("account_busy") }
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
      if (result?.state === "failed") throw fail(result.reason, result.retryAfterSeconds)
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
      if (state === owner) {
        state = {
          phase: "idle",
          settled: { attemptID, result: cancelled },
          ...(cancelled.reason === "cancelled" ? {} : { failure: cancelled }),
        }
      }
      if (cancelled.reason !== "cancelled") throw fail(cancelled.reason, cancelled.retryAfterSeconds)
    })
    const owner = { phase: "cancelling", attemptID, finished } satisfies FlowState
    state = owner
    current.cancel.abort()
    return finished
  }

  async function gateway(accountVersion: string, url: string, init: RequestInit): Promise<Response> {
    const owner = state
    const { state: status } = await read()
    const snapshot = cached
    if (status.state !== "signed_in" || status.version !== accountVersion || !snapshot) throw fail("inactive")
    const { grant, oauth, version: stamp } = snapshot.lease
    const check = () => {
      if (state !== owner || version() !== stamp || snapshot.projection.state.version !== accountVersion) {
        throw fail("inactive")
      }
    }
    check()
    return oauth.gateway(grant, url, init, init.signal ?? AbortSignal.timeout(300_000), check)
  }

  async function hostedAccount(): Promise<HostedAccount> {
    const { state: status } = await read()
    const owner = state
    const snapshot = cached
    if (status.state === "failed") throw fail(status.reason, status.retryAfterSeconds)
    if (status.state !== "signed_in" || !snapshot) {
      throw fail(status.state === "pending" ? "sign_in_in_progress" : "inactive")
    }
    const { grant, oauth, version: stamp } = snapshot.lease
    const check = () => {
      if (state !== owner || version() !== stamp) throw fail("inactive")
    }
    check()
    const ingestOwner = ingestOwnerId(environment(process.env.KILO_CLI_UTS_ENVIRONMENT), grant.sub)
    if (hostedLease && hostedLease.stamp !== stamp) retireHostedLease()
    hostedLease ??= { stamp, cancel: new AbortController(), held: 0, timer: undefined }
    const lease = hostedLease
    const leaseSignal = lease.cancel.signal
    return {
      userID: grant.sub,
      ingestOwner,
      signal: leaseSignal,
      check,
      hold() {
        if (lease.held++ === 0 && hostedLease === lease) {
          lease.timer = setInterval(() => {
            try {
              check()
            } catch {
              retireHostedLease()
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
      async credential(scope: HostedScope, signal: AbortSignal) {
        check()
        const token = await oauth.hostedCredential(grant, scope, AbortSignal.any([signal, leaseSignal]))
        check()
        return token
      },
    }
  }

  function ingestAccountSnapshot() {
    const owner = state
    if (owner.phase !== "idle" || owner.failure) return
    let env: Environment
    let stamp: string | null
    try {
      env = environment(process.env.KILO_CLI_UTS_ENVIRONMENT)
      stamp = version()
    } catch {
      return
    }
    if (stamp === null) return
    const isCurrent = () =>
      state === owner && environment(process.env.KILO_CLI_UTS_ENVIRONMENT) === env && version() === stamp
    return { env, stamp, isCurrent }
  }

  function captureSessionIngestOwner() {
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
              if (record?.phase !== "active" || record.grant.sub !== store.verifiedSubject() || !snapshot.isCurrent())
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
    const snapshot = ingestAccountSnapshot()
    if (!snapshot) return
    const { state: status } = await read()
    const lease = cached?.lease
    if (status.state !== "signed_in" || lease?.version !== snapshot.stamp || !snapshot.isCurrent()) return
    const { grant, oauth } = lease
    const owner = ingestOwnerId(snapshot.env, grant.sub)
    if (owner !== expectedOwner) return
    const token = await oauth.ingestCredential(grant, AbortSignal.timeout(25_000))
    if (!snapshot.isCurrent()) return
    return { token, owner, isCurrent: snapshot.isCurrent }
  }

  function logout() {
    const previous = state
    if (previous.phase === "logging_out") return previous.finished
    const finished = Promise.resolve().then(async () => {
      try {
        if (previous.phase === "enrolling") await previous.completion
        if (previous.phase === "cancelling") await previous.finished.catch(() => undefined)
        const signal = AbortSignal.timeout(40_000)
        if (storeReadReleased) await waitForStoreRead(storeReadReleased, signal)
        const outcome = await run((store, oauth) => {
          oauth.forget()
          return revokeAccount(store, oauth, signal)
        })
        state = previous.phase === "cooldown" ? previous : { phase: "idle" }
        return outcome
      } catch (error) {
        const failure = accountFailure(error)
        state = { phase: "idle", failure }
        throw fail(failure.reason, failure.retryAfterSeconds)
      }
    })
    cached = undefined
    retireHostedLease()
    state = { phase: "logging_out", finished }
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
    gateway,
    hostedAccount,
    sessionIngestCredential,
    captureSessionIngestOwner,
    complete,
    confirm,
    cancelEnrollment,
    logout,
  }
}

export const serveAccount = managedAccount()
