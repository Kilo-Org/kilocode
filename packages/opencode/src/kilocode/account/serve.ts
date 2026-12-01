import { randomUUID } from "node:crypto"
import { enroll, localAccount, localAccountVersion, revokeAccount, type LocalAccount } from "./local"
import { AccountError, type AccountClient, type Grant, type PersonalProfile } from "./uts"
import type { AccountFailureReason, AccountState } from "./wire"

type Authorization = { attemptID: string; url: string; method: "auto"; instructions: string }
type Failed = Extract<AccountState, { state: "failed" }>
type SignedIn = Extract<AccountState, { state: "signed_in" }>
type Completion = SignedIn | Failed

type AccountRead =
  | { state: Exclude<AccountState, SignedIn> }
  | { state: SignedIn; profile: PersonalProfile; balance?: number }

type FlowState =
  | { phase: "idle"; settled?: { attemptID: string; result: Completion; version?: string | null }; failure?: Failed }
  | { phase: "enrolling"; attemptID: string; cancel: AbortController; completion: Promise<Completion> }
  | { phase: "cancelling"; attemptID: string; finished: Promise<void> }
  | { phase: "logging_out"; finished: Promise<void> }

type Lease = { version: string | null; oauth: AccountClient; grant: Grant }
type Snapshot = {
  lease: Lease
  projection: Extract<AccountRead, { state: SignedIn }>
  expiresAt: number
}

const staleRead = Symbol("stale managed account read")

export function accountFailure(error: unknown): AccountFailureReason {
  return error instanceof AccountError ? error.reason : "unavailable"
}

function fail(reason: AccountFailureReason) {
  return new AccountError("Kilo managed account operation failed", reason)
}

function failure(reason: AccountFailureReason): Failed {
  return { state: "failed", reason }
}

export function managedAccount(
  run: LocalAccount = localAccount,
  version = localAccountVersion,
  now = Date.now,
) {
  let state: FlowState = { phase: "idle" }
  let cached: Snapshot | undefined
  let refreshing: { owner: FlowState; version: string | null; result: Promise<Snapshot | AccountRead> } | undefined

  async function start(flow: "device" | "loopback"): Promise<Authorization> {
    if (state.phase === "enrolling" || state.phase === "cancelling") throw fail("sign_in_in_progress")
    if (state.phase === "logging_out") throw fail("account_busy")
    const attemptID = randomUUID()
    const cancel = new AbortController()
    const { signal } = cancel
    const challenge = Promise.withResolvers<Authorization>()
    const completion = Promise.resolve().then(async (): Promise<Completion> => {
      let result: Completion
      try {
        return await run(async (store, oauth) => {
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
                instructions: value.kind === "device"
                  ? `Open URL and enter code: ${value.code}`
                  : "Open URL to sign in to your Kilo account.",
              })
            },
            async () => {},
            signal,
            async (grant) => ({ grant, validated: await oauth.profile(grant, signal) }),
            false,
          )
          const { profile, expiresAt } = validated
          if (state !== owner) {
            await revokeAccount(store, oauth, AbortSignal.timeout(40_000))
            throw fail("cancelled")
          }
          const projection = { state: { state: "signed_in", displayName: profile.name ?? profile.email }, profile } as const
          const version = store.version()
          cached = { lease: { version, grant, oauth }, projection, expiresAt }
          state = { phase: "idle", settled: { attemptID, result: projection.state, version } }
          return projection.state
        })
      } catch (error) {
        result = failure(error === signal.reason && signal.aborted ? "cancelled" : accountFailure(error))
        challenge.reject(fail(result.reason))
      }
      if (state === owner) state = { phase: "idle", settled: { attemptID, result } }
      return result
    })
    const owner = { phase: "enrolling", attemptID, cancel, completion } satisfies FlowState
    cached = undefined
    state = owner
    return challenge.promise
  }

  async function load(owner: Extract<FlowState, { phase: "idle" }>): Promise<Snapshot | AccountRead> {
    const signal = AbortSignal.timeout(40_000)
    const local = await run(async (store, oauth) => ({
      record: await store.read(signal), version: store.version(), oauth,
    }))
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
    const { profile, expiresAt } = await oauth.profile(grant, signal, check)
    return {
      lease: { version: local.version, grant, oauth },
      projection: { state: { state: "signed_in", displayName: profile.name ?? profile.email }, profile },
      expiresAt,
    }
  }

  async function read(includeBalance = false): Promise<AccountRead> {
    for (let retry = 0; retry < 2; retry++) {
      const owner = state
      if (owner.phase === "enrolling") return { state: { state: "pending" } }
      if (owner.phase === "cancelling") return { state: failure("cancelled") }
      if (owner.phase === "logging_out") return { state: failure("revocation_pending") }
      if (owner.failure) return { state: owner.failure }
      try {
        const stamp = version()
        let snapshot = cached
        if (snapshot?.lease.version !== stamp || snapshot.expiresAt <= now()) {
          cached = undefined
          if (refreshing?.owner !== owner || refreshing.version !== stamp) {
            const current = { owner, version: stamp, result: load(owner) }
            refreshing = current
            const clear = () => { if (refreshing === current) refreshing = undefined }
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
        const reason = accountFailure(error)
        if (reason === "inactive") cached = undefined
        return { state: failure(reason) }
      }
    }
    return { state: failure("account_busy") }
  }

  async function complete(attemptID: string) {
    const owner = state
    if (owner.phase === "cancelling" && owner.attemptID === attemptID) throw fail("cancelled")
    const result = owner.phase === "enrolling" && owner.attemptID === attemptID
      ? await owner.completion
      : owner.phase === "idle" && owner.settled?.attemptID === attemptID ? owner.settled.result : undefined
    if (state !== owner && !(state.phase === "idle" && state.settled?.attemptID === attemptID)) throw fail("cancelled")
    if (result?.state !== "signed_in") throw fail(result?.state === "failed" ? result.reason : "invalid_request")
    if (state.phase !== "idle" || state.settled?.attemptID !== attemptID || state.settled.version !== version())
      throw fail("cancelled")
  }

  async function cancelEnrollment(attemptID: string) {
    const current = state
    if (current.phase === "idle" && current.settled?.attemptID === attemptID) return
    if (current.phase === "cancelling" && current.attemptID === attemptID) return current.finished
    if (current.phase !== "enrolling" || current.attemptID !== attemptID) throw fail("invalid_request")
    const finished = current.completion.then((result) => {
      const cancelled = result.state === "failed" && result.reason !== "cancelled" ? result : failure("cancelled")
      if (state === owner) state = { phase: "idle", settled: { attemptID, result: cancelled } }
      if (cancelled.reason !== "cancelled") throw fail(cancelled.reason)
    })
    const owner = { phase: "cancelling", attemptID, finished } satisfies FlowState
    state = owner
    current.cancel.abort()
    return finished
  }

  function logout() {
    const previous = state
    if (previous.phase === "logging_out") return previous.finished
    const finished = Promise.resolve().then(async () => {
      try {
        if (previous.phase === "enrolling") await previous.completion
        if (previous.phase === "cancelling") await previous.finished.catch(() => undefined)
        await run((store, oauth) => revokeAccount(store, oauth, AbortSignal.timeout(40_000)))
        state = { phase: "idle" }
      } catch (error) {
        const reason = accountFailure(error)
        state = { phase: "idle", failure: failure(reason) }
        throw fail(reason)
      }
    })
    cached = undefined
    state = { phase: "logging_out", finished }
    if (previous.phase === "enrolling") previous.cancel.abort()
    return finished
  }

  return { start, read, complete, cancelEnrollment, logout }
}

export const serveAccount = managedAccount()
