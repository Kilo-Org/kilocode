import { beforeEach, describe, expect, test } from "bun:test"
import {
  accountCurrent,
  accountGeneration,
  accountPhase,
  accountPhaseSnapshot,
  accountScope,
  awaitSignOutSettlement,
  beginReconnect,
  endReconnect,
  nameReconnectAttempt,
  beginSignOut,
  claimAccount,
  claimFrom,
  completeSignOut,
  cliAccountVersion,
  cliAccountVersionIs,
  recordCliAccountVersion,
  completedSignOutSerial,
  resetAccountForTests,
  signOutEpoch,
  signOutSerial,
  signedOutCount,
} from "../../src/kilo-provider/account-generation"
import {
  handleLogin,
  handleLogout,
  handleRefreshProfile,
  publishConfirmedAccount,
  sendProfile,
  type AuthContext,
} from "../../src/kilo-provider/handlers/auth"

/**
 * The account/sign-in state machine, driven state by event: every row scripts the CLI confirmations
 * (authorize, callback, credential removal, profile reads) in the order a race can actually deliver them,
 * then asserts the posted messages and the phase the machine ends in. Rows named for a review finding fail
 * against the pre-redesign code, where the sign-out outcome was recorded after host cleanup instead of at
 * the confirmed account mutation.
 */

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void }

function deferred<T>(): Deferred<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>()
  return { promise, resolve, reject }
}

const tick = async (times = 3) => {
  for (let i = 0; i < times; i++) await Promise.resolve()
}

const email = (who: string) => ({ profile: { email: `${who}@example.test` } })
const versioned = (who: string, version: string) => ({ ...email(who), accountVersion: version })

function postedType(message: unknown): string | undefined {
  if (typeof message !== "object" || message === null || !("type" in message)) return undefined
  return typeof message.type === "string" ? message.type : undefined
}

const has = (posted: unknown[], type: string) => posted.some((message) => postedType(message) === type)
const profiles = (posted: unknown[]) =>
  posted.filter(
    (message): message is { type: string; data: unknown } =>
      typeof message === "object" && message !== null && postedType(message) === "profileData" && "data" in message,
  )

/** One scripted surface: its own panel posts and broadcasts, over deferred CLI answers the row controls. */
function surface() {
  const posted: unknown[] = []
  const broadcasts: unknown[] = []
  const authorize = deferred<unknown>()
  const callback = deferred<unknown>()
  const remove = deferred<unknown>()
  const dispose = deferred<unknown>()
  const reads: Array<Deferred<unknown>> = []
  let authorizeCalls = 0
  let authorizeError: Error | undefined
  let authStatusResult: unknown = { data: null }
  const client = {
    provider: {
      oauth: {
        authorize: () => {
          authorizeCalls++
          return authorizeError ? Promise.reject(authorizeError) : authorize.promise
        },
        callback: () => callback.promise,
      },
    },
    auth: { remove: () => remove.promise },
    kilo: {
      profile: () => {
        const read = deferred<unknown>()
        reads.push(read)
        return read.promise
      },
      authStatus: () => Promise.resolve(authStatusResult),
    },
    global: { dispose: () => Promise.resolve() },
  }
  const ctx = {
    client,
    postMessage: (message: unknown) => posted.push(message),
    getWorkspaceDirectory: () => "/workspace",
    disposeGlobal: () => dispose.promise,
    invalidateProviderUsage: () => undefined,
    invalidateProviders: () => undefined,
    fetchAndSendProviders: () => Promise.resolve(),
    fetchAndSendAgents: () => Promise.resolve(),
    fetchAndSendSpeechToTextModels: () => Promise.resolve(),
    setManagedAttempt: () => undefined,
    cancelManagedAttempt: async () => undefined,
    clearManagedAttempt: () => undefined,
    accountGeneration,
    claimAccount,
    accountCurrent,
    accountPhase,
    signedOutCount,
    signOutSerial,
    completedSignOutSerial,
    cliAccountVersion,
    recordCliAccountVersion,
    cliAccountVersionIs,
    signOutEpoch,
    beginSignOut,
    completeSignOut,
    awaitSignOuts: awaitSignOutSettlement,
    accountPhaseSnapshot,
    claimFrom,
    broadcastProfile: (message: unknown) => broadcasts.push(message),
  } as unknown as AuthContext
  return {
    ctx,
    client,
    posted,
    broadcasts,
    authorize,
    callback,
    remove,
    dispose,
    reads,
    authorizeCalls: () => authorizeCalls,
    failAuthorize: (error: Error) => {
      authorizeError = error
    },
    setAuthStatus: (result: unknown) => {
      authStatusResult = result
    },
    // Boxed: an async function returning the login promise itself would adopt it, and awaiting enroll()
    // would wait for the very callback the row is about to answer.
    async enroll(attempt = 1, getAttempt: () => number = () => attempt) {
      const flow = handleLogin(ctx, attempt, getAttempt)
      authorize.resolve({
        data: { url: "http://localhost:8800/device", instructions: "code: ABCD-1234", attemptID: "attempt" },
      })
      await tick()
      return { flow }
    },
  }
}

type Row = [name: string, run: () => Promise<void>]

const rows: Row[] = [
  [
    "sign-in start then callback success publishes the account and completes",
    async () => {
      const site = surface()
      const { flow } = await site.enroll()
      site.callback.resolve({ data: true })
      await tick()
      site.dispose.resolve(undefined)
      await tick()
      site.reads[0].resolve({ data: email("a") })
      await flow

      expect(profiles(site.posted)).toEqual([{ type: "profileData", data: email("a") }])
      expect(has(site.posted, "deviceAuthComplete")).toBe(true)
      expect(accountPhase().kind).toBe("signed-in")
    },
  ],
  [
    "device sign-in releases accountScope before publishing profileData and suppresses premature disposal broadcasts",
    async () => {
      const site = surface()
      const scopes: Array<number | undefined> = []
      const disposePublish: Array<boolean | undefined> = []
      site.ctx.disposeGlobal = async (canPublish) => {
        disposePublish.push(canPublish?.())
        await site.dispose.promise
      }
      const origPost = site.ctx.postMessage
      site.ctx.postMessage = (message) => {
        if (postedType(message) === "profileData" || postedType(message) === "deviceAuthComplete") {
          scopes.push(accountScope())
        }
        origPost(message)
      }
      const { flow } = await site.enroll()
      expect(accountScope()).toBeUndefined()
      site.callback.resolve({ data: true })
      await tick()
      expect(disposePublish).toEqual([false])
      expect(accountScope()).toBeUndefined()
      site.dispose.resolve(undefined)
      await tick()
      site.reads[0].resolve({ data: email("a") })
      await flow

      expect(scopes).toHaveLength(2)
      expect(scopes.every((value) => typeof value === "number")).toBe(true)
      expect(profiles(site.posted)).toEqual([{ type: "profileData", data: email("a") }])
    },
  ],
  [
    "callback failure with no sign-out anywhere is a plain sign-in error and reads no profile",
    async () => {
      const site = surface()
      const { flow } = await site.enroll()
      site.callback.reject(new Error("denied"))
      await flow

      expect(has(site.posted, "deviceAuthFailed")).toBe(true)
      expect(has(site.posted, "deviceAuthCancelled")).toBe(false)
      expect(site.reads).toHaveLength(0) // bounded recovery: an ordinary refusal never reads the profile
      expect(accountPhase().kind).toBe("signed-in")
    },
  ],
  [
    "authorize refusal reads no profile; already-signed-in refusal recovers the existing account",
    async () => {
      const refused = surface()
      refused.failAuthorize(new Error("rate limited"))
      await handleLogin(refused.ctx, 1, () => 1)
      expect(has(refused.posted, "deviceAuthFailed")).toBe(true)
      expect(refused.reads).toHaveLength(0)

      const held = surface()
      held.failAuthorize(new Error("A Kilo grant already exists; run account logout before signing in again"))
      const flow = handleLogin(held.ctx, 1, () => 1)
      await tick()
      expect(held.reads).toHaveLength(1)
      held.reads[0].resolve({ data: email("held") })
      await flow
      expect(profiles(held.posted)).toEqual([{ type: "profileData", data: email("held") }])
      expect(has(held.posted, "deviceAuthComplete")).toBe(true)
    },
  ],
  [
    "finding 1: an older sign-out's late host cleanup does not cancel a newer accepted sign-in",
    async () => {
      const out = surface()
      const logout = handleLogout(out.ctx)
      out.remove.resolve(true) // the CLI confirms the removal; host cleanup (disposal) stays held
      await tick(8)
      expect(accountPhase().kind).toBe("signed-out")
      expect(profiles(out.broadcasts)).toEqual([{ type: "profileData", data: null }])

      // The person signs in as someone else and the CLI accepts, all before the old cleanup finishes.
      const into = surface()
      const { flow } = await into.enroll()
      into.callback.resolve({ data: true })
      await tick()
      into.dispose.resolve(undefined)
      await tick()
      into.reads[0].resolve({ data: email("b") })
      await flow

      out.dispose.resolve(undefined) // the stale cleanup finally lands
      await logout

      expect(profiles(into.posted)).toEqual([{ type: "profileData", data: email("b") }])
      expect(has(into.posted, "deviceAuthComplete")).toBe(true)
      expect(has(into.posted, "deviceAuthCancelled")).toBe(false)
      expect(accountPhase().kind).toBe("signed-in")
    },
  ],
  [
    "finding 2: a successful sign-out is never followed by the stale signed-in profile it removed",
    async () => {
      const into = surface()
      const { flow } = await into.enroll() // callback answer held

      const out = surface()
      const logout = handleLogout(out.ctx) // removal held before the CLI confirms it
      into.callback.resolve({ data: true }) // the commit lands while the sign-out is still in flight
      await tick()
      out.remove.resolve(true) // the CLI removes the account the commit was about to publish
      await tick(8)
      into.reads[0].resolve({ data: null }) // CLI current account confirms the grant is gone
      out.dispose.resolve(undefined)
      await logout
      await flow

      expect(profiles(into.posted)).toEqual([])
      expect(has(into.posted, "deviceAuthComplete")).toBe(false)
      expect(has(into.posted, "deviceAuthCancelled")).toBe(true)
      expect(profiles(out.broadcasts)).toEqual([{ type: "profileData", data: null }])
      expect(accountPhase().kind).toBe("signed-out")
    },
  ],
  [
    "finding 2b: a profile read held across a completed sign-out publishes nothing when it lands",
    async () => {
      const into = surface()
      const { flow } = await into.enroll()
      into.callback.resolve({ data: true })
      await tick()
      into.dispose.resolve(undefined)
      await tick() // claimed; the profile read is now held

      const out = surface()
      const logout = handleLogout(out.ctx)
      out.remove.resolve(true)
      await tick()
      out.dispose.resolve(undefined)
      await logout

      into.reads[0].resolve({ data: email("a") }) // the stale answer lands after the sign-out broadcast
      await flow

      expect(profiles(into.posted)).toEqual([])
      expect(accountPhase().kind).toBe("signed-out")
    },
  ],
  [
    "finding 3: a failed sign-out does not discard the sign-in that claimed the account while it was pending",
    async () => {
      const into = surface()
      const { flow } = await into.enroll()

      const out = surface()
      const logout = handleLogout(out.ctx)
      into.callback.resolve({ data: true }) // the CLI committed while the removal was still in flight
      await tick()
      out.remove.reject(new Error("offline")) // the removal never happened
      await logout
      await tick()
      into.dispose.resolve(undefined)
      await tick()
      into.reads[0].resolve({ data: email("a") })
      await flow

      expect(profiles(into.posted)).toEqual([{ type: "profileData", data: email("a") }])
      expect(has(into.posted, "deviceAuthComplete")).toBe(true)
      expect(has(into.posted, "deviceAuthCancelled")).toBe(false)
      expect(accountPhase().kind).toBe("signed-in")
      expect(signedOutCount()).toBe(0)
    },
  ],
  [
    "finding 4: a callback the CLI aborts for a sign-out still in flight settles as cancelled, not an error",
    async () => {
      const into = surface()
      const { flow } = await into.enroll()

      const out = surface()
      const logout = handleLogout(out.ctx)
      // The CLI aborts the enrollment while processing the removal, before the removal answer returns.
      into.callback.reject(new Error("The Kilo account operation was cancelled."))
      await tick()
      out.remove.resolve(true)
      await tick()
      out.dispose.resolve(undefined)
      await logout
      await flow

      expect(has(into.posted, "deviceAuthFailed")).toBe(false)
      expect(has(into.posted, "deviceAuthCancelled")).toBe(true)
      expect(accountPhase().kind).toBe("signed-out")
    },
  ],
  [
    "r10 finding 1 (older CLI, no account version): identity reconcile keeps a sign-in accepted after the removal",
    async () => {
      const out = surface()
      const logout = handleLogout(out.ctx) // CLI has removed A, but this response is held

      const into = surface()
      const { flow } = await into.enroll()
      into.callback.resolve({ data: true })
      await tick()

      out.remove.resolve(true)
      await tick(10)
      expect(into.reads).toHaveLength(1) // the commit verifies the surviving grant instead of trusting response order
      into.reads[0].resolve({ data: email("b") })
      await tick()
      into.dispose.resolve(undefined)
      await tick(6)
      into.reads[1].resolve({ data: email("b") })
      await flow

      out.dispose.resolve(undefined)
      await logout
      expect(profiles(into.posted)).toEqual([{ type: "profileData", data: email("b") }])
      expect(has(into.posted, "deviceAuthComplete")).toBe(true)
      expect(has(into.posted, "deviceAuthCancelled")).toBe(false)
      expect(accountPhase().kind).toBe("signed-in")
      expect(cliAccountVersion()).toBeUndefined() // missing stays unknown and is never treated as a matching version
    },
  ],
  [
    "r10 finding 1 (versioned CLI): a delayed sign-out response changes nothing when a newer grant is current",
    async () => {
      const out = surface()
      const logout = handleLogout(out.ctx) // CLI has removed A, but this response is held

      const into = surface()
      const { flow } = await into.enroll()
      into.callback.resolve({ data: true })
      await tick()
      out.setAuthStatus({
        data: {
          authenticated: true,
          type: "oauth",
          uts: { state: "signed_in", displayName: "B", version: "grant-b" },
        },
      })
      out.remove.resolve(true)
      await tick(6)
      expect(out.broadcasts).toEqual([]) // the late response does not broadcast signed out over grant B
      expect(cliAccountVersionIs("grant-b")).toBe(true)
      expect(cliAccountVersionIs(undefined)).toBe(false)

      into.dispose.resolve(undefined)
      await tick(6)
      expect(into.reads).toHaveLength(1)
      into.reads[0].resolve({ data: versioned("b", "grant-b") })
      await flow

      out.dispose.resolve(undefined)
      expect(await logout).toBe(true)
      expect(profiles(into.posted)).toEqual([{ type: "profileData", data: versioned("b", "grant-b") }])
      expect(has(into.posted, "deviceAuthComplete")).toBe(true)
      expect(has(into.posted, "deviceAuthCancelled")).toBe(false)
      expect(accountPhase().kind).toBe("signed-in")
    },
  ],
  [
    "r10 finding 2: a failed sign-out after the claim repairs the held profile when its failure lands first",
    async () => {
      const into = surface()
      const { flow } = await into.enroll()
      into.callback.resolve({ data: true })
      await tick()
      into.dispose.resolve(undefined)
      await tick() // claimed; the final profile read is held

      const out = surface()
      const logout = handleLogout(out.ctx)
      out.remove.reject(new Error("offline"))
      expect(await logout).toBe(false)

      into.reads[0].resolve({ data: email("a") })
      await tick(6)
      expect(into.reads).toHaveLength(2) // the stale-claim snapshot is replaced by a fresh guarded read
      into.reads[1].resolve({ data: email("a") })
      await flow

      expect(profiles(into.posted)).toEqual([{ type: "profileData", data: email("a") }])
      expect(has(into.posted, "deviceAuthComplete")).toBe(true)
      expect(has(into.posted, "deviceAuthCancelled")).toBe(false)
      expect(accountPhase().kind).toBe("signed-in")
    },
  ],
  [
    "r10 finding 2b: a failed sign-out after the claim repairs the profile when the held read lands first",
    async () => {
      const into = surface()
      const { flow } = await into.enroll()
      into.callback.resolve({ data: true })
      await tick()
      into.dispose.resolve(undefined)
      await tick() // claimed; the final profile read is held

      const out = surface()
      const logout = handleLogout(out.ctx)
      into.reads[0].resolve({ data: email("a") })
      await tick(6)
      expect(has(into.posted, "deviceAuthComplete")).toBe(false)
      expect(has(into.posted, "deviceAuthCancelled")).toBe(false)

      out.remove.reject(new Error("offline"))
      expect(await logout).toBe(false)
      await tick(6)
      expect(into.reads).toHaveLength(2)
      into.reads[1].resolve({ data: email("a") })
      await flow

      expect(profiles(into.posted)).toEqual([{ type: "profileData", data: email("a") }])
      expect(has(into.posted, "deviceAuthComplete")).toBe(true)
      expect(has(into.posted, "deviceAuthCancelled")).toBe(false)
      expect(accountPhase().kind).toBe("signed-in")
    },
  ],
  [
    "r10 finding 3: already-signed-in recovery reconciles a stale signed-out phase from a lost callback",
    async () => {
      completeSignOut(beginSignOut(), true)
      expect(accountPhase().kind).toBe("signed-out")

      const held = surface()
      held.failAuthorize(new Error("A Kilo grant already exists; run account logout before signing in again"))
      const flow = handleLogin(held.ctx, 1, () => 1)
      await tick(6)
      expect(held.reads).toHaveLength(1)
      held.reads[0].resolve({ data: email("recovered") })
      await flow

      expect(profiles(held.posted)).toEqual([{ type: "profileData", data: email("recovered") }])
      expect(has(held.posted, "deviceAuthComplete")).toBe(true)
      expect(has(held.posted, "deviceAuthCancelled")).toBe(false)
      expect(accountPhase().kind).toBe("signed-in")
    },
  ],
  [
    "r11: a stale versioned recovery snapshot settles as cancelled after sign out, not success",
    async () => {
      const held = surface()
      held.failAuthorize(new Error("A Kilo grant already exists; run account logout before signing in again"))
      const flow = handleLogin(held.ctx, 1, () => 1)
      await tick(6)
      expect(held.reads).toHaveLength(1)
      completeSignOut(beginSignOut(), true) // sign out completes while the recovery read is held
      held.reads[0].resolve({ data: versioned("removed", "grant-a") })
      await flow

      expect(profiles(held.posted)).toEqual([])
      expect(has(held.posted, "deviceAuthComplete")).toBe(false)
      expect(has(held.posted, "deviceAuthCancelled")).toBe(true)
      expect(cliAccountVersionIs("grant-a")).toBe(false) // the stale version was never recorded
      expect(accountPhase().kind).toBe("signed-out")
    },
  ],
  [
    "r11: a nonterminal managed status after a failed removal is not a confirmed sign-out",
    async () => {
      const out = surface()
      out.setAuthStatus({
        data: {
          authenticated: false,
          uts: { state: "failed", reason: "revocation_pending", version: null },
        },
      })
      const logout = handleLogout(out.ctx)
      out.remove.reject(new Error("revocation pending"))
      expect(await logout).toBe(false)

      expect(profiles(out.broadcasts)).toEqual([]) // no null profile: revocation still needs attention
      expect(has(out.posted, "error")).toBe(true)
      expect(signedOutCount()).toBe(0)
      expect(accountPhase().kind).toBe("signed-in")
    },
  ],
  [
    "sign-out start supersedes earlier reads; its failure restores the account without counting as a sign-out",
    async () => {
      const captured = accountGeneration()
      const out = surface()
      const logout = handleLogout(out.ctx)
      expect(accountPhase()).toMatchObject({ kind: "signing-out" })
      expect(accountCurrent(captured)).toBe(false)
      out.remove.reject(new Error("offline"))
      expect(await logout).toBe(false)
      expect(accountPhase().kind).toBe("signed-in")
      expect(signedOutCount()).toBe(0)
      expect(profiles(out.broadcasts)).toEqual([])
    },
  ],
  [
    "cancel then retry: the retry publishes, and the cancelled flow posts nothing into its card",
    async () => {
      const site = surface()
      let attempt = 1
      const { flow: first } = await site.enroll(1, () => attempt)
      attempt = 2 // Cancel
      site.callback.reject(new Error("The Kilo account operation was cancelled."))
      await first
      expect(profiles(site.posted)).toEqual([])
      expect(has(site.posted, "deviceAuthFailed")).toBe(false)

      const retry = surface()
      const { flow: second } = await retry.enroll()
      retry.callback.resolve({ data: true })
      await tick()
      retry.dispose.resolve(undefined)
      await tick()
      retry.reads[0].resolve({ data: email("retry") })
      await second
      expect(profiles(retry.posted)).toEqual([{ type: "profileData", data: email("retry") }])
      expect(has(retry.posted, "deviceAuthComplete")).toBe(true)
    },
  ],
  [
    "other-surface supersede: a newer commit drops the older flow's held profile but settles its card as complete",
    async () => {
      const first = surface()
      const { flow: firstFlow } = await first.enroll()
      first.callback.resolve({ data: true })
      await tick()
      first.dispose.resolve(undefined)
      await tick() // first claimed; its profile read is held

      const second = surface()
      const { flow: secondFlow } = await second.enroll()
      second.callback.resolve({ data: true })
      await tick()
      second.dispose.resolve(undefined)
      await tick()
      second.reads[0].resolve({ data: email("newer") })
      await secondFlow

      first.reads[0].resolve({ data: email("older") })
      await firstFlow

      expect(profiles(first.posted)).toEqual([])
      expect(has(first.posted, "deviceAuthComplete")).toBe(true)
      expect(profiles(second.posted)).toEqual([{ type: "profileData", data: email("newer") }])
      expect(accountPhase().kind).toBe("signed-in")
    },
  ],
  [
    "ordinary refresh goes through the generation guard: a held refresh cannot republish a superseded account",
    async () => {
      const site = surface()
      const refresh = handleRefreshProfile(site.ctx)
      await tick()
      completeSignOut(beginSignOut(), true) // the account moves while the refresh read is held
      site.reads[0].resolve({ data: email("stale") })
      await refresh
      expect(profiles(site.posted)).toEqual([])

      const fresh = surface()
      const current = handleRefreshProfile(fresh.ctx)
      await tick()
      fresh.reads[0].resolve({ data: email("current") })
      await current
      expect(profiles(fresh.posted)).toEqual([{ type: "profileData", data: email("current") }])
    },
  ],
  [
    "sendProfile under a stale generation publishes neither data nor status",
    async () => {
      const site = surface()
      const posted: unknown[] = []
      const generation = accountGeneration()
      const read = deferred<unknown>()
      const sending = sendProfile(
        site.client as never,
        (message) => posted.push(message),
        () => read.promise as never,
        () => accountCurrent(generation),
      )
      claimAccount()
      read.resolve({ data: email("stale") })
      await sending
      expect(posted).toEqual([])
    },
  ],
  [
    "logout reconciliation: every panel is told on the confirmed mutation, even when no re-read follows",
    async () => {
      const out = surface()
      const logout = handleLogout(out.ctx)
      out.remove.resolve(true)
      await tick(8)
      // The signed-out publication already reached every surface; the cleanup's re-read is still held.
      expect(profiles(out.broadcasts)).toEqual([{ type: "profileData", data: null }])
      out.dispose.resolve(undefined)
      expect(await logout).toBe(true)
      expect(accountPhase().kind).toBe("signed-out")
      expect(signedOutCount()).toBe(1)
    },
  ],
  [
    "confirm after a completed sign-out from another surface starts clean and publishes the new account",
    async () => {
      completeSignOut(beginSignOut(), true)
      const site = surface()
      const { flow } = await site.enroll()
      site.callback.resolve({ data: true })
      await tick()
      site.dispose.resolve(undefined)
      await tick()
      site.reads[0].resolve({ data: email("next") })
      await flow
      expect(profiles(site.posted)).toEqual([{ type: "profileData", data: email("next") }])
      expect(has(site.posted, "deviceAuthCancelled")).toBe(false)
      expect(accountPhase().kind).toBe("signed-in")
    },
  ],
  [
    "reconnect phase: beginning names the phase and its attempt; ending supersedes its token",
    async () => {
      const token = beginReconnect()
      expect(accountPhase()).toEqual({ kind: "reconnecting", generation: token })
      nameReconnectAttempt(token, "attempt-1")
      expect(accountPhase()).toEqual({ kind: "reconnecting", generation: token, attemptID: "attempt-1" })
      endReconnect(token)
      expect(accountCurrent(token)).toBe(false)
      expect(accountPhase().kind).toBe("signed-in")
    },
  ],
  [
    "reconnect publish: a failed sign-out during disposal is repaired through the shared reconcile",
    async () => {
      const site = surface()
      const publish = publishConfirmedAccount(site.ctx, site.ctx.client!, "grant-a")
      await tick() // claimed; disposal held
      const out = surface()
      const logout = handleLogout(out.ctx)
      out.remove.reject(new Error("offline"))
      expect(await logout).toBe(false)
      site.dispose.resolve(undefined)
      await tick(6)
      site.reads[0].resolve({ data: versioned("a", "grant-a") })
      await tick(6)
      expect(site.reads).toHaveLength(2) // the superseded snapshot is replaced by a fresh guarded read
      site.reads[1].resolve({ data: versioned("a", "grant-a") })
      expect(await publish).toBe("published")
      expect(profiles(site.broadcasts)).toEqual([{ type: "profileData", data: versioned("a", "grant-a") }])
      expect(has(site.posted, "deviceAuthComplete")).toBe(false) // the reconnect card owns its terminal message
      expect(cliAccountVersionIs("grant-a")).toBe(true)
      expect(accountPhase().kind).toBe("signed-in")
    },
  ],
  [
    "reconnect publish: a profile whose version is not the one the flow proved publishes nothing",
    async () => {
      const site = surface()
      site.ctx.disposeGlobal = async (canPublish) => {
        await site.dispose.promise
        if (canPublish?.() !== false)
          site.ctx.broadcastProfile?.({ type: "profileData", data: versioned("a", "grant-b") })
      }
      const publish = publishConfirmedAccount(site.ctx, site.ctx.client!, "grant-a")
      await tick() // claimed under an unchanged phase; disposal held
      site.dispose.resolve(undefined)
      await tick()
      site.reads[0].resolve({ data: versioned("a", "grant-b") }) // the CLI's record is a different grant now
      expect(await publish).toBe("cancelled")
      expect(profiles(site.posted)).toEqual([])
      expect(profiles(site.broadcasts)).toEqual([])
      expect(cliAccountVersionIs("grant-b")).toBe(false)
    },
  ],
  [
    "reconnect interleave: a replacement during the repair read is never published",
    async () => {
      const site = surface()
      const publish = publishConfirmedAccount(site.ctx, site.ctx.client!, "grant-a", "a@example.test")
      await tick() // claimed; disposal held
      const out = surface()
      const logout = handleLogout(out.ctx)
      out.remove.reject(new Error("offline")) // a failed sign-out forces the guarded repair read
      expect(await logout).toBe(false)
      site.dispose.resolve(undefined)
      await tick(6)
      site.reads[0].resolve({ data: versioned("a", "grant-a") })
      await tick(6)
      expect(site.reads).toHaveLength(2)
      site.reads[1].resolve({ data: versioned("b", "grant-b") }) // B replaced A before the repair read landed
      expect(await publish).toBe("cancelled")
      expect(profiles(site.posted)).toEqual([])
      expect(profiles(site.broadcasts)).toEqual([])
      expect(cliAccountVersionIs("grant-b")).toBe(false)
      expect(accountPhase().kind).toBe("signed-in")
    },
  ],
  [
    "reconnect repair: the same version cannot publish a different email than the user approved",
    async () => {
      const site = surface()
      const publish = publishConfirmedAccount(site.ctx, site.ctx.client!, "grant-a", "a@example.test")
      await tick()
      const out = surface()
      const logout = handleLogout(out.ctx)
      out.remove.reject(new Error("offline"))
      expect(await logout).toBe(false)
      site.dispose.resolve(undefined)
      await tick(6)
      site.reads[0].resolve({ data: versioned("a", "grant-a") })
      await tick(6)
      expect(site.reads).toHaveLength(2)
      site.reads[1].resolve({ data: versioned("b", "grant-a") })
      expect(await publish).toBe("cancelled")
      expect(profiles(site.broadcasts)).toEqual([])
      expect(cliAccountVersionIs("grant-a")).toBe(false)
    },
  ],
  [
    "reconnect interleave: a mismatched approved identity is not published even under the proven version",
    async () => {
      const site = surface()
      const publish = publishConfirmedAccount(site.ctx, site.ctx.client!, "grant-a", "approved@example.test")
      await tick()
      site.dispose.resolve(undefined)
      await tick()
      site.reads[0].resolve({ data: { ...versioned("other", "grant-a") } })
      expect(await publish).toBe("cancelled")
      expect(profiles(site.posted)).toEqual([])
      expect(profiles(site.broadcasts)).toEqual([])
    },
  ],
  [
    "reconnect publish: a completed sign-out during disposal wins and nothing publishes",
    async () => {
      const site = surface()
      const publish = publishConfirmedAccount(site.ctx, site.ctx.client!, "grant-a")
      await tick() // claimed; disposal held
      const out = surface()
      const logout = handleLogout(out.ctx)
      out.remove.resolve(true)
      await tick(8)
      out.dispose.resolve(undefined)
      expect(await logout).toBe(true)
      site.dispose.resolve(undefined)
      await tick(6)
      site.reads[0].resolve({ data: versioned("a", "grant-a") })
      expect(await publish).toBe("cancelled")
      expect(profiles(site.posted)).toEqual([])
      expect(profiles(site.broadcasts)).toEqual([])
      expect(cliAccountVersionIs("grant-a")).toBe(false)
      expect(accountPhase().kind).toBe("signed-out")
    },
  ],
  [
    "a confirmed sign-out forgets the workspace organization; a failed one keeps it",
    async () => {
      const forgotten: string[] = []
      const failed = surface()
      const kept = handleLogout({
        ...failed.ctx,
        forgetWorkspaceOrganization: async () => void forgotten.push("failed"),
      })
      failed.remove.reject(new Error("offline"))
      expect(await kept).toBe(false)
      expect(forgotten).toEqual([])

      const out = surface()
      const logout = handleLogout({ ...out.ctx, forgetWorkspaceOrganization: async () => void forgotten.push("out") })
      out.remove.resolve(true)
      await tick(8)
      out.dispose.resolve(undefined)
      expect(await logout).toBe(true)
      expect(forgotten).toEqual(["out"])
      expect(accountPhase().kind).toBe("signed-out")
    },
  ],
]

describe("account phase: state by event", () => {
  beforeEach(() => resetAccountForTests())

  for (const [name, run] of rows) test(name, run)
})
