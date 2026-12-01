import { generateKeyPairSync } from "node:crypto"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import { AccountError, RateLimitError, client, environment, type Display, type Environment, type Grant } from "./uts"
import { accountMetadata, withAccountStore, type AccountMetadata } from "./store"

export type ManagedFailure =
  | "already_signed_in"
  | "account_busy"
  | "cancelled"
  | "denied"
  | "expired"
  | "inactive"
  | "invalid_request"
  | "not_available_in_this_mode"
  | "rate_limited"
  | "revocation_pending"
  | "sign_in_in_progress"
  | "store_unavailable"
  | "unavailable"

export type ManagedStatus =
  | { state: "signed_out" }
  | { state: "pending" }
  | { state: "signed_in"; displayName: string }
  | { state: "failed"; reason: ManagedFailure; retryAfterSeconds?: number }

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
  constructor(
    readonly reason: ManagedFailure,
    readonly retryAfterSeconds?: number,
  ) {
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
  metadata(): Promise<AccountMetadata>
  fenceRevocation(): Promise<void>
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
    beforeSend?: () => void | Promise<void>,
  ): Promise<{ profile: ManagedProfile; expiresAt: number }>
  balanceSession(
    grant: Grant,
    signal: AbortSignal,
    beforeSend?: () => void | Promise<void>,
  ): Promise<{ balance: ManagedBalance; expiresAt: number }>
  balance(grant: Grant, signal: AbortSignal, beforeSend?: () => void | Promise<void>): Promise<ManagedBalance>
  revoke(refresh: string, signal: AbortSignal): Promise<void>
  forget(): void
}

export type LocalAccount = {
  run: <T>(work: (store: AccountStore, oauth: AccountClient) => Promise<T>) => Promise<T>
  handle: () => Promise<AccountMetadata>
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
      return accountMetadata(dir, env)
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

type Failure = { reason: ManagedFailure; retryAfterSeconds?: number }

type Attempt =
  | { kind: "idle"; failure?: Failure }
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

type CachedBalance = {
  generation: number
  handle: string
  refresh: string
  expiresAt: number
  value: ManagedBalance
}

export function createManagedAccount(local: LocalAccount = localAccount()): ManagedAccount {
  let attempt: Attempt = { kind: "idle" }
  let revision = 0
  let generation = 0
  let cached: CachedProfile | undefined
  let cachedBalance: CachedBalance | undefined
  let retryAt = 0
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
    if (error instanceof RateLimitError) return new ManagedAccountError("rate_limited", error.retryAfterSeconds)
    return new ManagedAccountError(classify(error))
  }

  function detail(error: ManagedAccountError): Failure {
    return error.retryAfterSeconds === undefined
      ? { reason: error.reason }
      : { reason: error.reason, retryAfterSeconds: error.retryAfterSeconds }
  }

  async function durableFence(handle: string, version: number) {
    if (version !== generation || current().kind !== "idle") throw new ManagedAccountError("account_busy")
    const live = await local.handle()
    if (live.revoking || live.handle !== handle) throw new ManagedAccountError("account_busy")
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

  async function revoking(store: AccountStore, record: StoredAccountRecord | undefined) {
    return (await store.metadata()).revoking || record?.phase === "verifying" || record?.phase === "revoking"
  }

  async function snapshot(signal: AbortSignal) {
    return queued(() =>
      local.run(async (store, oauth) => ({
        oauth,
        record: await store.read(signal),
        meta: await store.metadata(),
      })),
    )
  }

  function cooldown() {
    const seconds = Math.min(600, Math.max(1, Math.ceil((retryAt - Date.now()) / 1_000)))
    return new ManagedAccountError("rate_limited", seconds)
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
          if (await revoking(store, record)) throw new ManagedAccountError("revocation_pending")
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
            // The publish is durable before its old-item cleanup finishes, so re-check cancellation
            // after the write: a cancel that won during cleanup must still transition to revoking.
            signal.throwIfAborted()
            remember(acquired, session, handle)
            return { displayName: session.profile.name ?? session.profile.email }
          } catch (error) {
            if (grant) {
              await store.fenceRevocation().catch(() => undefined)
              if (!durable) {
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
                // The issuer failed first. Attempt the native replacement record second; if the
                // native store is also unavailable, the canonical metadata fence plus the still
                // readable verifying/active record remain recoverable on restart.
                if (durable) await store.write({ phase: "revoking", refresh: grant.refresh }).catch(() => undefined)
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
      retryAt = 0
      if (attempt.kind === "sign_in" && attempt.revision === rev) attempt = { kind: "idle" }
      return result
    } catch (error) {
      const failed = normalize(error, signal)
      if (failed.reason === "rate_limited" && failed.retryAfterSeconds !== undefined)
        retryAt = Date.now() + failed.retryAfterSeconds * 1_000
      if (attempt.kind === "sign_in" && attempt.revision === rev) attempt = { kind: "idle", failure: detail(failed) }
      challenge.reject(failed)
      throw failed
    }
  }

  async function authorize(flow: "device" | "loopback", signal: AbortSignal): Promise<ManagedAuthorization> {
    if (signal.aborted) throw new ManagedAccountError("cancelled")
    if (attempt.kind === "sign_in") throw new ManagedAccountError("sign_in_in_progress")
    if (attempt.kind === "sign_out") throw new ManagedAccountError("account_busy")
    if (flow === "device" && Date.now() < retryAt) throw cooldown()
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
      if (failed.reason === "rate_limited" && failed.retryAfterSeconds !== undefined)
        retryAt = Date.now() + failed.retryAfterSeconds * 1_000
      if (attempt.kind === "sign_in" && attempt.revision === rev) attempt = { kind: "idle", failure: detail(failed) }
      throw failed
    }
    return {
      ...value,
      complete: () => completion,
      cancel: () => {
        if (attempt.kind === "sign_in" && attempt.revision === rev)
          attempt = { kind: "idle", failure: { reason: "cancelled" } }
        controller.abort()
      },
    }
  }

  function attemptStatus(): ManagedStatus | undefined {
    if (current().kind === "sign_in") return { state: "pending" }
    if (current().kind === "sign_out") return { state: "failed", reason: "revocation_pending" }
    return undefined
  }

  function failureStatus(failure: Failure): ManagedStatus {
    if (failure.reason === "rate_limited") {
      const seconds = Math.min(600, Math.max(1, Math.ceil((retryAt - Date.now()) / 1_000)))
      return { state: "failed", reason: "rate_limited", retryAfterSeconds: seconds }
    }
    return failure.retryAfterSeconds === undefined
      ? { state: "failed", reason: failure.reason }
      : { state: "failed", reason: failure.reason, retryAfterSeconds: failure.retryAfterSeconds }
  }

  function idleStatus(): ManagedStatus {
    const idle = current()
    if (idle.kind === "sign_in") return { state: "pending" }
    if (idle.kind === "sign_out") return { state: "failed", reason: "revocation_pending" }
    return idle.failure ? failureStatus(idle.failure) : { state: "signed_out" }
  }

  async function cachedStatus(signal: AbortSignal): Promise<ManagedStatus | undefined> {
    if (!cached || cached.generation !== generation || Date.now() >= cached.expiresAt - 1_000) return undefined
    let live: AccountMetadata
    try {
      live = await local.handle()
    } catch (error) {
      return { state: "failed", reason: normalize(error, signal).reason }
    }
    const status = attemptStatus()
    if (status) return status
    if (live.revoking) {
      cached = undefined
      return { state: "failed", reason: "revocation_pending" }
    }
    if (live.handle === cached.handle) return { state: "signed_in", displayName: cached.displayName }
    cached = undefined
    return undefined
  }

  async function liveStatus(signal: AbortSignal): Promise<ManagedStatus | undefined> {
    let live: AccountMetadata
    try {
      live = await local.handle()
    } catch (error) {
      return { state: "failed", reason: normalize(error, signal).reason }
    }
    if (live.revoking) return { state: "failed", reason: "revocation_pending" }
    if (live.handle === null) return idleStatus()
    return undefined
  }

  async function status(signal: AbortSignal): Promise<ManagedStatus> {
    if (signal.aborted) return { state: "failed", reason: "cancelled" }
    for (let tries = 0; tries < 3; tries++) {
      const phase = attemptStatus()
      if (phase) return phase
      const hit = await cachedStatus(signal)
      if (hit) return hit
      const live = await liveStatus(signal)
      if (live) return live
      const version = generation
      let read: { oauth: AccountClient; record: StoredAccountRecord | undefined; meta: AccountMetadata }
      try {
        read = await snapshot(signal)
      } catch (error) {
        return { state: "failed", reason: normalize(error, signal).reason }
      }
      const after = attemptStatus()
      if (after) return after
      if (read.meta.revoking) return { state: "failed", reason: "revocation_pending" }
      if (!read.record || read.record.phase === "enrolling" || read.meta.handle === null) return idleStatus()
      if (read.record.phase === "verifying" || read.record.phase === "revoking")
        return { state: "failed", reason: "revocation_pending" }
      if (version !== generation) continue
      const handle = read.meta.handle
      if (handle === null) return idleStatus()
      try {
        const check = () => durableFence(handle, version)
        const session = await read.oauth.profileSession(read.record.grant, signal, check)
        await check()
        const settled = attemptStatus()
        if (settled) return settled
        remember(read.record.grant, session, handle)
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
    if (read.meta.revoking) throw new ManagedAccountError("revocation_pending")
    if (!read.record || read.record.phase === "enrolling" || read.meta.handle === null)
      throw new ManagedAccountError("inactive")
    if (read.record.phase === "verifying" || read.record.phase === "revoking")
      throw new ManagedAccountError("revocation_pending")
    return { oauth: read.oauth, grant: read.record.grant, handle: read.meta.handle }
  }

  async function profile(signal: AbortSignal): Promise<ManagedProfile> {
    try {
      signal.throwIfAborted()
      if (attempt.kind === "sign_in") throw new ManagedAccountError("sign_in_in_progress")
      if (attempt.kind === "sign_out") throw new ManagedAccountError("account_busy")
      const live = await local.handle()
      if (live.revoking) {
        cached = undefined
        cachedBalance = undefined
        throw new ManagedAccountError("revocation_pending")
      }
      if (cached && cached.generation === generation && Date.now() < cached.expiresAt - 1_000) {
        if (live.handle === cached.handle) return cached.profile
        cached = undefined
      }
      if (live.handle === null) throw new ManagedAccountError("inactive")
      const version = generation
      const { oauth, grant, handle } = await active(signal)
      const check = () => durableFence(handle, version)
      const session = await oauth.profileSession(grant, signal, check)
      await check()
      remember(grant, session, handle)
      return session.profile
    } catch (error) {
      throw normalize(error, signal)
    }
  }

  async function balance(signal: AbortSignal): Promise<ManagedBalance> {
    try {
      signal.throwIfAborted()
      if (attempt.kind === "sign_in") throw new ManagedAccountError("sign_in_in_progress")
      if (attempt.kind === "sign_out") throw new ManagedAccountError("account_busy")
      const live = await local.handle()
      if (live.revoking) {
        cachedBalance = undefined
        cached = undefined
        throw new ManagedAccountError("revocation_pending")
      }
      if (cachedBalance && cachedBalance.generation === generation && Date.now() < cachedBalance.expiresAt - 1_000) {
        if (live.handle === cachedBalance.handle) return cachedBalance.value
        cachedBalance = undefined
      }
      if (live.handle === null) throw new ManagedAccountError("inactive")
      const version = generation
      const { oauth, grant, handle } = await active(signal)
      const check = () => durableFence(handle, version)
      const session = await oauth.balanceSession(grant, signal, check)
      await check()
      cachedBalance = {
        generation,
        handle,
        refresh: grant.refresh,
        expiresAt: session.expiresAt,
        value: session.balance,
      }
      return session.balance
    } catch (error) {
      throw normalize(error, signal)
    }
  }

  function logout(signal: AbortSignal): Promise<void> {
    if (attempt.kind === "sign_out") return attempt.promise
    revision++
    generation++
    cached = undefined
    cachedBalance = undefined
    if (attempt.kind === "sign_in") attempt.controller.abort()
    let failure: Failure | undefined
    let promise!: Promise<void>
    const work = queued(async () => {
      if (signal.aborted) throw new ManagedAccountError("cancelled")
      // Hold the cross-process store lock through issuer revocation and clear. A process that
      // starts a new sign-in cannot acquire the same store until this logout has finished.
      await local.run(async (store, oauth) => {
        const record: StoredAccountRecord | undefined = await store.read(signal)
        let refresh: string | undefined
        if (record?.phase === "active" || record?.phase === "verifying") {
          refresh = record.grant.refresh
          // Durable metadata fence before the issuer call and before the native write, so a
          // failed native write still leaves another process reading this grant as revoking.
          await store.fenceRevocation()
          try {
            await store.write({ phase: "revoking", refresh }, signal)
          } catch {
            // The fence is durable; continue to the issuer revocation.
          }
        } else if (record?.phase === "revoking") {
          refresh = record.refresh
        }
        oauth.forget()
        if (refresh) {
          try {
            await oauth.revoke(refresh, signal)
          } catch {
            throw new ManagedAccountError("revocation_pending")
          }
        }
        await store.clear(signal)
      })
    })
    promise = work
      .catch((error: unknown) => {
        const failed = new ManagedAccountError(signal.aborted ? "cancelled" : classify(error))
        failure = detail(failed)
        throw failed
      })
      .finally(() => {
        if (attempt.kind === "sign_out" && attempt.promise === promise) attempt = { kind: "idle", failure }
      })
    attempt = { kind: "sign_out", promise }
    return promise
  }

  return { authorize, status, profile, balance, logout }
}
