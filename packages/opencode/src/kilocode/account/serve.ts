import { enroll, localAccount, revokeAccount, type LocalAccount } from "./local"
import { AccountError, type PersonalProfile } from "./uts"
import type { AccountFailureReason, AccountState } from "./wire"

type Authorization = { url: string; method: "auto"; instructions: string }
type Failed = Extract<AccountState, { state: "failed" }>
type SignedIn = Extract<AccountState, { state: "signed_in" }>
type Completion = SignedIn | Failed

type AccountRead =
  | { state: Exclude<AccountState, SignedIn> }
  | { state: SignedIn; profile: PersonalProfile; balance?: number }

type Attempt = { cancel: AbortController; completion: Promise<Completion> }

function failed(error: unknown): Failed {
  return { state: "failed", reason: error instanceof AccountError ? error.reason : "unavailable" }
}

function fail(reason: AccountFailureReason) {
  return new AccountError("Kilo managed account operation failed", reason)
}

export function managedAccount(run: LocalAccount = localAccount) {
  let attempt: Attempt | undefined
  let signOut: Promise<void> | undefined
  let settled: Completion | undefined
  let revision = 0
  let tail = Promise.resolve()

  function queued<T>(work: () => Promise<T>) {
    const next = tail.then(work)
    tail = next.then(() => undefined, () => undefined)
    return next
  }

  async function start(flow: "device" | "loopback"): Promise<Authorization> {
    if (signOut) throw fail("account_busy")
    revision++
    settled = undefined
    attempt?.cancel.abort()
    const cancel = new AbortController()
    const { signal } = cancel
    const challenge = Promise.withResolvers<Authorization>()
    const completion = queued(async (): Promise<Completion> => {
      let result: Completion
      try {
        signal.throwIfAborted()
        const profile = await run((store, oauth) => enroll(
          store,
          oauth,
          flow === "device" ? "device" : "browser",
          (value) => {
            signal.throwIfAborted()
            challenge.resolve({
              url: value.url,
              method: "auto",
              instructions: value.kind === "device"
                ? `Open URL and enter code: ${value.code}`
                : "Open URL to sign in to your Kilo account.",
            })
          },
          async () => {},
          signal,
          (grant) => oauth.profile(grant, signal),
          false,
        ))
        result = { state: "signed_in", displayName: profile.name ?? profile.email }
      } catch (error) {
        const failure = failed(error)
        result = signal.aborted && failure.reason !== "revocation_pending" ? failed(fail("cancelled")) : failure
        challenge.reject(fail(result.reason))
      }
      if (attempt?.cancel === cancel) {
        attempt = undefined
        settled = result
      }
      return result
    })
    attempt = { cancel, completion }
    return challenge.promise
  }

  async function read(includeBalance = false): Promise<AccountRead> {
    if (signOut) return { state: failed(fail("revocation_pending")) }
    if (attempt) return { state: { state: "pending" } }
    const before = revision
    const result: AccountRead | undefined = await queued(async (): Promise<AccountRead | undefined> => {
      if (before !== revision) return
      try {
        return await run(async (store, oauth): Promise<AccountRead> => {
          const signal = AbortSignal.timeout(40_000)
          const record = await store.read(signal)
          if (!record || record.phase === "enrolling") {
            return { state: settled?.state === "failed" ? settled : { state: "signed_out" } }
          }
          if (record.phase === "revoking") return { state: failed(fail("revocation_pending")) }
          if (!(await oauth.status(record.grant, signal))) return { state: failed(fail("inactive")) }
          const profile = await oauth.profile(record.grant, signal)
          const balance = includeBalance ? (await oauth.balance(record.grant, signal)).balance : undefined
          return { state: { state: "signed_in", displayName: profile.name ?? profile.email }, profile, balance }
        })
      } catch (error) {
        return { state: failed(error) }
      }
    })
    return result && before === revision ? result : read(includeBalance)
  }

  async function complete() {
    const current = attempt
    const before = revision
    const result = current ? await current.completion : settled
    if (before !== revision) throw fail("cancelled")
    if (result?.state === "signed_in") return
    throw fail(result?.state === "failed" ? result.reason : "invalid_request")
  }

  async function cancelEnrollment() {
    const current = attempt
    if (!current) return
    const before = ++revision
    attempt = undefined
    settled = { state: "failed", reason: "cancelled" }
    current.cancel.abort()
    const result = await current.completion
    if (result.state === "failed" && result.reason === "revocation_pending") {
      if (before === revision) settled = result
      throw fail(result.reason)
    }
  }

  function logout() {
    if (signOut) return signOut
    revision++
    settled = undefined
    attempt?.cancel.abort()
    attempt = undefined
    signOut = queued(() => run((store, oauth) => revokeAccount(store, oauth, AbortSignal.timeout(40_000))))
      .catch((error: unknown) => {
        const result = failed(error)
        settled = result
        throw fail(result.reason)
      })
      .finally(() => { signOut = undefined })
    return signOut
  }

  return { start, read, complete, cancelEnrollment, logout }
}

export const serveAccount = managedAccount()

export function accountFailure(error: unknown) {
  return failed(error).reason
}
