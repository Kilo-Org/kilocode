import { generateKeyPairSync } from "node:crypto"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import { AccountError, client, environment, type Display, type Environment, type Grant } from "./uts"
import { accountHandle, withAccountStore } from "./store"

export type ManagedFailure =
  | "already_signed_in"
  | "account_busy"
  | "cancelled"
  | "denied"
  | "expired"
  | "inactive"
  | "invalid_request"
  | "not_available_in_this_mode"
  | "revocation_pending"
  | "sign_in_in_progress"
  | "store_unavailable"
  | "unavailable"

export type ManagedStatus =
  | { state: "signed_out" }
  | { state: "pending" }
  | { state: "signed_in"; displayName: string }
  | { state: "failed"; reason: ManagedFailure }

export type ManagedAuthorization = {
  url: string
  instructions: string
  expiresAt?: number
  complete: () => Promise<{ displayName: string }>
  cancel: () => void
}

export type ManagedProfile = { email: string; name: string | null }
export type ManagedBalance = { balance: number; isDepleted: boolean }

export type ManagedAccount = {
  authorize(flow: "device" | "loopback", signal: AbortSignal): Promise<ManagedAuthorization>
  status(signal: AbortSignal): Promise<ManagedStatus>
  profile(signal: AbortSignal): Promise<ManagedProfile>
  balance(signal: AbortSignal): Promise<ManagedBalance>
  logout(signal: AbortSignal): Promise<void>
}

export class ManagedAccountError extends Error {
  constructor(readonly reason: ManagedFailure) {
    super("Kilo managed account operation failed")
    this.name = "ManagedAccountError"
  }
}

export type StoredAccountRecord =
  | { phase: "enrolling"; key: string }
  | { phase: "verifying"; grant: Grant }
  | { phase: "active"; grant: Grant }
  | { phase: "revoking"; refresh: string }

export interface AccountStore {
  handle(): Promise<string | null>
  read(signal?: AbortSignal): Promise<StoredAccountRecord | undefined>
  write(record: StoredAccountRecord, signal?: AbortSignal): Promise<string>
  clear(signal?: AbortSignal): Promise<void>
}

export interface AccountClient {
  acquire(
    kind: "browser" | "device",
    key: string,
    display: Display,
    open: (url: string) => Promise<unknown>,
    signal: AbortSignal,
  ): Promise<Grant>
  status(grant: Grant, signal: AbortSignal): Promise<boolean>
  profile(grant: Grant, signal: AbortSignal): Promise<ManagedProfile>
  profileSession(
    grant: Grant,
    signal: AbortSignal,
    beforeSend?: () => void,
  ): Promise<{ profile: ManagedProfile; expiresAt: number }>
  balance(grant: Grant, signal: AbortSignal, beforeSend?: () => void): Promise<ManagedBalance>
  revoke(refresh: string, signal: AbortSignal): Promise<void>
  forget(): void
}

export type LocalAccount = {
  run: <T>(work: (store: AccountStore, oauth: AccountClient) => Promise<T>) => Promise<T>
  handle: () => Promise<string | null>
}

function localAccount(): LocalAccount {
  let shared: { env: Environment; oauth: AccountClient } | undefined
  function location() {
    if (process.platform !== "linux") throw new ManagedAccountError("store_unavailable")
    const env = environment(process.env.KILO_CLI_UTS_ENVIRONMENT)
    const xdg = process.env.XDG_DATA_HOME
    return { env, dir: join(xdg && isAbsolute(xdg) ? xdg : join(homedir(), ".local", "share"), "kilo-uts") }
  }
  return {
    run: (work) => {
      const { env, dir } = location()
      if (shared?.env !== env) shared = { env, oauth: client(env) }
      return withAccountStore(dir, env, (store) => work(store, shared!.oauth))
    },
    handle: () => {
      const { env, dir } = location()
      return accountHandle(dir, env)
    },
  }
}

function classify(error: unknown): ManagedFailure {
  if (error instanceof ManagedAccountError) return error.reason
  if (error instanceof Error && error.name === "AbortError") return "cancelled"
  if (!(error instanceof AccountError)) return "unavailable"
  const message = error.message
  if (/does not accept UTS|not available in this mode/i.test(message)) return "not_available_in_this_mode"
  if (/already exists|already signed/i.test(message)) return "already_signed_in"
  if (/Another Kilo account operation|multiple matching/i.test(message)) return "account_busy"
  if (/cancelled/i.test(message)) return "cancelled"
  if (/denied/i.test(message)) return "denied"
  if (/expired/i.test(message)) return "expired"
  if (/inactive|invalid_grant/i.test(message)) return "inactive"
  if (/revocation|sign-out is pending|sign-out cleanup/i.test(message)) return "revocation_pending"
  if (/credential|keyring|secret|account store|account directory|gdbus|secret-tool|not private|unlock/i.test(message))
    return "store_unavailable"
  return "unavailable"
}

function deviceKey() {
  return generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .privateKey.export({ type: "pkcs8", format: "der" })
    .toString("base64url")
}

type Attempt =
  | { kind: "idle"; failure?: ManagedFailure }
  | { kind: "sign_in"; revision: number; controller: AbortController }
  | { kind: "sign_out"; promise: Promise<void> }

type CachedProfile = {
  generation: number
  handle: string
  refresh: string
  expiresAt: number
  profile: ManagedProfile
  displayName: string
}

export function createManagedAccount(local: LocalAccount = localAccount()): ManagedAccount {
  let attempt: Attempt = { kind: "idle" }
  let revision = 0
  let generation = 0
  let cached: CachedProfile | undefined
  let tail = Promise.resolve()

  function queued<T>(work: () => Promise<T>): Promise<T> {
    const next = tail.then(work)
    tail = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  function current(): Attempt {
    return attempt
  }

  function normalize(error: unknown, signal: AbortSignal) {
    if (error instanceof ManagedAccountError) return error
    if (signal.aborted) return new ManagedAccountError("cancelled")
    return new ManagedAccountError(classify(error))
  }

  function fence(version: number) {
    return () => {
      if (version !== generation || current().kind !== "idle") throw new ManagedAccountError("account_busy")
    }
  }

  function remember(grant: Grant, session: { profile: ManagedProfile; expiresAt: number }, handle: string) {
    cached = {
      generation,
      handle,
      refresh: grant.refresh,
      expiresAt: session.expiresAt,
      profile: session.profile,
      displayName: session.profile.name ?? session.profile.email,
    }
  }

  async function snapshot(signal: AbortSignal) {
    return queued(() =>
      local.run(async (store, oauth) => ({
        oauth,
        record: await store.read(signal),
        handle: await store.handle(),
      })),
    )
  }

  async function start(
    rev: number,
    flow: "device" | "loopback",
    signal: AbortSignal,
    challenge: PromiseWithResolvers<{ url: string; instructions: string }>,
  ) {
    try {
      const result = await queued(() =>
        local.run(async (store, oauth) => {
          if (rev !== revision) throw new ManagedAccountError("cancelled")
          const record: StoredAccountRecord | undefined = await store.read(signal)
          if (record?.phase === "verifying" || record?.phase === "revoking")
            throw new ManagedAccountError("revocation_pending")
          if (record?.phase === "active") throw new ManagedAccountError("already_signed_in")
          const key = deviceKey()
          let enrolling = false
          let grant: Grant | undefined
          let durable = false
          try {
            await store.write({ phase: "enrolling", key }, signal)
            enrolling = true
            const acquired = await oauth.acquire(
              flow === "loopback" ? "browser" : "device",
              key,
              (value) => {
                signal.throwIfAborted()
                if (flow === "device" && value.kind !== "device") throw new ManagedAccountError("unavailable")
                if (flow === "loopback" && value.kind !== "browser") throw new ManagedAccountError("unavailable")
                challenge.resolve({
                  url: value.url,
                  instructions:
                    value.kind === "device"
                      ? "Open " + value.url + " and enter code: " + value.code
                      : "Open " + value.url + " to sign in to your Kilo account.",
                })
              },
              async () => {},
              signal,
            )
            grant = acquired
            // Persist before the profile wait so a restart or a later logout can always resume
            // revocation from a durable grant, even when the attempt is cancelled here.
            await store.write({ phase: "verifying", grant: acquired })
            durable = true
            signal.throwIfAborted()
            const session = await oauth.profileSession(acquired, signal, () => signal.throwIfAborted())
            signal.throwIfAborted()
            const handle = await store.write({ phase: "active", grant: acquired }, signal)
            remember(acquired, session, handle)
            return { displayName: session.profile.name ?? session.profile.email }
          } catch (error) {
            if (grant) {
              if (durable) {
                try {
                  await store.write({ phase: "revoking", refresh: grant.refresh })
                } catch {
                  // The verifying record still holds the same grant, so revocation remains durable.
                }
              } else {
                try {
                  await store.write({ phase: "revoking", refresh: grant.refresh })
                  durable = true
                } catch {
                  // No durable slot exists; the issuer call below is the only cleanup left.
                }
              }
              try {
                await oauth.revoke(grant.refresh, AbortSignal.timeout(10_000))
              } catch {
                throw new ManagedAccountError("revocation_pending")
              }
              try {
                await store.clear()
              } catch {
                throw new ManagedAccountError("revocation_pending")
              }
              if (!durable) throw new ManagedAccountError("store_unavailable")
            }
            if (enrolling && !grant) await store.clear().catch(() => undefined)
            cached = undefined
            throw error
          }
        }),
      )
      if (attempt.kind === "sign_in" && attempt.revision === rev) attempt = { kind: "idle" }
      return result
    } catch (error) {
      const failed = normalize(error, signal)
      if (attempt.kind === "sign_in" && attempt.revision === rev) attempt = { kind: "idle", failure: failed.reason }
      challenge.reject(failed)
      throw failed
    }
  }

  async function authorize(flow: "device" | "loopback", signal: AbortSignal): Promise<ManagedAuthorization> {
    if (signal.aborted) throw new ManagedAccountError("cancelled")
    if (attempt.kind === "sign_in") throw new ManagedAccountError("sign_in_in_progress")
    if (attempt.kind === "sign_out") throw new ManagedAccountError("account_busy")
    const rev = ++revision
    const controller = new AbortController()
    attempt = { kind: "sign_in", revision: rev, controller }
    const pending = Promise.withResolvers<{ url: string; instructions: string }>()
    const completion = start(rev, flow, AbortSignal.any([signal, controller.signal]), pending).finally(() => {
      if (attempt.kind === "sign_in" && attempt.revision === rev) attempt = { kind: "idle" }
    })
    // The host may only read the challenge and never await completion; keep that rejection handled.
    void completion.catch(() => undefined)
    let value: { url: string; instructions: string }
    try {
      value = await pending.promise
    } catch (error) {
      const failed = normalize(error, controller.signal)
      if (attempt.kind === "sign_in" && attempt.revision === rev) attempt = { kind: "idle", failure: failed.reason }
      throw failed
    }
    return {
      ...value,
      complete: () => completion,
      cancel: () => {
        if (attempt.kind === "sign_in" && attempt.revision === rev) attempt = { kind: "idle", failure: "cancelled" }
        controller.abort()
      },
    }
  }

  function attemptStatus(): ManagedStatus | undefined {
    if (current().kind === "sign_in") return { state: "pending" }
    if (current().kind === "sign_out") return { state: "failed", reason: "revocation_pending" }
    return undefined
  }

  function idleStatus(): ManagedStatus {
    const idle = current()
    if (idle.kind === "sign_in") return { state: "pending" }
    if (idle.kind === "sign_out") return { state: "failed", reason: "revocation_pending" }
    return idle.failure ? { state: "failed", reason: idle.failure } : { state: "signed_out" }
  }

  async function cachedStatus(signal: AbortSignal): Promise<ManagedStatus | undefined> {
    if (!cached || cached.generation !== generation || Date.now() >= cached.expiresAt - 1_000) return undefined
    let live: string | null
    try {
      live = await local.handle()
    } catch (error) {
      return { state: "failed", reason: normalize(error, signal).reason }
    }
    const status = attemptStatus()
    if (status) return status
    if (live === cached.handle) return { state: "signed_in", displayName: cached.displayName }
    cached = undefined
    return undefined
  }

  async function status(signal: AbortSignal): Promise<ManagedStatus> {
    if (signal.aborted) return { state: "failed", reason: "cancelled" }
    for (let tries = 0; tries < 3; tries++) {
      const phase = attemptStatus()
      if (phase) return phase
      const hit = await cachedStatus(signal)
      if (hit) return hit
      const version = generation
      let read: { oauth: AccountClient; record: StoredAccountRecord | undefined; handle: string | null }
      try {
        read = await snapshot(signal)
      } catch (error) {
        return { state: "failed", reason: normalize(error, signal).reason }
      }
      const after = attemptStatus()
      if (after) return after
      if (!read.record || read.record.phase === "enrolling" || read.handle === null) return idleStatus()
      if (read.record.phase === "verifying" || read.record.phase === "revoking")
        return { state: "failed", reason: "revocation_pending" }
      if (version !== generation) continue
      try {
        const session = await read.oauth.profileSession(read.record.grant, signal, fence(version))
        if (version !== generation) continue
        const settled = attemptStatus()
        if (settled) return settled
        remember(read.record.grant, session, read.handle)
        return { state: "signed_in", displayName: session.profile.name ?? session.profile.email }
      } catch (error) {
        return { state: "failed", reason: normalize(error, signal).reason }
      }
    }
    return { state: "failed", reason: "unavailable" }
  }

  async function active(signal: AbortSignal) {
    if (signal.aborted) throw new ManagedAccountError("cancelled")
    if (attempt.kind === "sign_in") throw new ManagedAccountError("sign_in_in_progress")
    if (attempt.kind === "sign_out") throw new ManagedAccountError("account_busy")
    const read = await snapshot(signal)
    if (current().kind !== "idle") throw new ManagedAccountError("account_busy")
    if (!read.record || read.record.phase === "enrolling" || read.handle === null)
      throw new ManagedAccountError("inactive")
    if (read.record.phase === "verifying" || read.record.phase === "revoking")
      throw new ManagedAccountError("revocation_pending")
    return { oauth: read.oauth, grant: read.record.grant, handle: read.handle }
  }

  async function profile(signal: AbortSignal): Promise<ManagedProfile> {
    try {
      const version = generation
      const { oauth, grant, handle } = await active(signal)
      const session = await oauth.profileSession(grant, signal, fence(version))
      if (version !== generation || current().kind !== "idle") throw new ManagedAccountError("account_busy")
      remember(grant, session, handle)
      return session.profile
    } catch (error) {
      throw normalize(error, signal)
    }
  }

  async function balance(signal: AbortSignal): Promise<ManagedBalance> {
    try {
      const version = generation
      const { oauth, grant } = await active(signal)
      const value = await oauth.balance(grant, signal, fence(version))
      if (version !== generation || current().kind !== "idle") throw new ManagedAccountError("account_busy")
      return value
    } catch (error) {
      throw normalize(error, signal)
    }
  }

  function logout(signal: AbortSignal): Promise<void> {
    if (attempt.kind === "sign_out") return attempt.promise
    revision++
    generation++
    cached = undefined
    if (attempt.kind === "sign_in") attempt.controller.abort()
    let failure: ManagedFailure | undefined
    let promise!: Promise<void>
    const work = queued(async () => {
      if (signal.aborted) throw new ManagedAccountError("cancelled")
      const prepared = await local.run<{ oauth: AccountClient; refresh?: string }>(async (store, oauth) => {
        const record: StoredAccountRecord | undefined = await store.read(signal)
        if (record?.phase === "active" || record?.phase === "verifying") {
          await store.write({ phase: "revoking", refresh: record.grant.refresh }, signal)
          return { oauth, refresh: record.grant.refresh }
        }
        if (record?.phase === "revoking") return { oauth, refresh: record.refresh }
        return { oauth }
      })
      prepared.oauth.forget()
      if (prepared.refresh) {
        try {
          await prepared.oauth.revoke(prepared.refresh, signal)
        } catch {
          throw new ManagedAccountError("revocation_pending")
        }
      }
      await local.run((store) => store.clear(signal))
    })
    promise = work
      .catch((error: unknown) => {
        failure = signal.aborted ? "cancelled" : classify(error)
        throw new ManagedAccountError(failure)
      })
      .finally(() => {
        if (attempt.kind === "sign_out" && attempt.promise === promise) attempt = { kind: "idle", failure }
      })
    attempt = { kind: "sign_out", promise }
    return promise
  }

  return { authorize, status, profile, balance, logout }
}
