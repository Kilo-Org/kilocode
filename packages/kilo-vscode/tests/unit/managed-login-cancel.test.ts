import { beforeEach, describe, expect, test } from "bun:test"
import {
  accountCurrent,
  accountGeneration,
  accountPhase,
  awaitSignOutSettlement,
  beginSignOut,
  claimAccount,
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
import { handleLogin, handleLogout, type AuthContext } from "../../src/kilo-provider/handlers/auth"

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void }

function deferred<T>(): Deferred<T> {
  const { promise, resolve } = Promise.withResolvers<T>()
  return { promise, resolve }
}

/** The account store's refusal of a second enrollment, as the real managed account reports it. */
function alreadySignedIn() {
  return new Error("A Kilo grant already exists; run account logout before signing in again")
}

/** The shared account phase every surface reads, wired the way KiloProvider wires it. */
const account = {
  accountGeneration,
  claimAccount,
  accountCurrent,
  accountPhase,
  signedOutCount,
  signOutSerial,
  completedSignOutSerial,
  signOutEpoch,
  cliAccountVersion,
  recordCliAccountVersion,
  cliAccountVersionIs,
  beginSignOut,
  completeSignOut,
  awaitSignOuts: awaitSignOutSettlement,
}

function context(
  authorize: Deferred<unknown>,
  callback?: Deferred<unknown>,
  profile?: Deferred<unknown>,
  dispose?: Deferred<unknown>,
) {
  const posted: unknown[] = []
  const cancelled: string[] = []
  const cleared: (string | undefined)[] = []
  let callbackCalls = 0
  let profileCalls = 0
  // The grant the fake server keeps: once the callback completes, Sign In refuses to enroll again.
  const store = { committed: false }
  const client = {
    provider: {
      oauth: {
        authorize: () => (store.committed ? Promise.reject(alreadySignedIn()) : authorize.promise),
        callback: () => {
          callbackCalls++
          return (callback?.promise ?? Promise.resolve({ data: true })).then((result) => {
            store.committed = true
            return result
          })
        },
      },
    },
    kilo: {
      profile: () => {
        profileCalls++
        return profile?.promise ?? Promise.resolve({ data: null })
      },
    },
    global: { dispose: () => Promise.resolve() },
  }
  const ctx = {
    client,
    postMessage: (message: unknown) => posted.push(message),
    getWorkspaceDirectory: () => "/workspace",
    disposeGlobal: () => dispose?.promise ?? Promise.resolve(),
    invalidateProviderUsage: () => undefined,
    invalidateProviders: () => undefined,
    fetchAndSendProviders: () => Promise.resolve(),
    fetchAndSendAgents: () => Promise.resolve(),
    fetchAndSendSpeechToTextModels: () => Promise.resolve(),
    setManagedAttempt: () => undefined,
    // A cancel ends the enrollment the server is still polling, so the blocked callback fails.
    cancelManagedAttempt: async (attemptID: string) => {
      cancelled.push(attemptID)
      callback?.resolve(Promise.reject(new Error("The Kilo account operation was cancelled.")))
    },
    clearManagedAttempt: (attemptID: string | undefined) => {
      cleared.push(attemptID)
    },
    ...account,
  } as unknown as AuthContext
  return {
    ctx,
    posted,
    cancelled,
    cleared,
    store,
    calls: () => ({ callbackCalls, profileCalls }),
  }
}

function postedType(message: unknown): string | undefined {
  if (typeof message !== "object" || message === null || !("type" in message)) return undefined
  return typeof message.type === "string" ? message.type : undefined
}

const stopped = (posted: unknown[], type: string) => posted.some((message) => postedType(message) === type)

/** A login context over a scripted client, with the real shared account phase. */
function loginContext(client: unknown, posted: unknown[]) {
  return {
    client,
    postMessage: (message: unknown) => posted.push(message),
    getWorkspaceDirectory: () => "/workspace",
    disposeGlobal: () => Promise.resolve(),
    invalidateProviderUsage: () => undefined,
    invalidateProviders: () => undefined,
    fetchAndSendProviders: () => Promise.resolve(),
    fetchAndSendAgents: () => Promise.resolve(),
    fetchAndSendSpeechToTextModels: () => Promise.resolve(),
    setManagedAttempt: () => undefined,
    cancelManagedAttempt: async () => undefined,
    clearManagedAttempt: () => undefined,
    ...account,
  } as unknown as AuthContext
}

describe("managed sign-in cancellation races", () => {
  beforeEach(() => resetAccountForTests())

  test("a cancel while authorize is in flight cancels the returned attempt and publishes nothing", async () => {
    const authorize = deferred<unknown>()
    const site = context(authorize)
    let attempt = 1
    const flow = handleLogin(site.ctx, 1, () => attempt)
    attempt = 2 // the user cancelled before the CLI answered authorize

    authorize.resolve({
      data: {
        url: "http://localhost:8800/device",
        instructions: "Open URL and enter code: ABCD-1234",
        attemptID: "attempt-a",
      },
    })
    await flow

    expect(site.cancelled).toEqual(["attempt-a"])
    expect(site.posted).toEqual([])
    expect(site.calls()).toEqual({ callbackCalls: 0, profileCalls: 0 })
  })

  test("a cancel while the callback waits ends the same attempt and never publishes the profile", async () => {
    const authorize = deferred<unknown>()
    const callback = deferred<unknown>()
    const site = context(authorize, callback)
    let attempt = 1
    const flow = handleLogin(site.ctx, 1, () => attempt)

    authorize.resolve({
      data: {
        url: "http://localhost:8800/device",
        instructions: "Open URL and enter code: ABCD-1234",
        attemptID: "attempt-b",
      },
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(stopped(site.posted, "deviceAuthStarted")).toBe(true)

    attempt = 2
    await site.ctx.cancelManagedAttempt!("attempt-b")
    await flow

    expect(site.cleared).toEqual(["attempt-b"])
    expect(site.store.committed).toBe(false)
    expect(stopped(site.posted, "profileData")).toBe(false)
    expect(stopped(site.posted, "deviceAuthComplete")).toBe(false)
  })

  test("a failed sign-out keeps the committed account publishable", async () => {
    const posted: unknown[] = []
    const client = {
      provider: {
        oauth: {
          authorize: async () => {
            throw alreadySignedIn()
          },
          callback: () => Promise.resolve({ data: true }),
        },
      },
      kilo: { profile: () => Promise.resolve({ data: { profile: { email: "held@example.test" } } }) },
      global: { dispose: () => Promise.resolve() },
    }
    const ctx = loginContext(client, posted)

    // The sign-out was recorded, then failed: the grant is still there and must not be hidden as signed out.
    completeSignOut(beginSignOut(), false)
    await handleLogin(ctx, 1, () => 1)

    expect(stopped(posted, "profileData")).toBe(true)
    expect(stopped(posted, "deviceAuthComplete")).toBe(true)
    expect(stopped(posted, "deviceAuthCancelled")).toBe(false)
  })

  test("a sign-out before a new enrollment does not block it", async () => {
    const posted: unknown[] = []
    const client = {
      provider: {
        oauth: {
          authorize: async () => ({
            data: { url: "http://localhost:8800/device", instructions: "code: ABCD-1234", attemptID: "again" },
          }),
          callback: () => Promise.resolve({ data: true }),
        },
      },
      kilo: { profile: () => Promise.resolve({ data: { profile: { email: "again@example.test" } } }) },
      global: { dispose: () => Promise.resolve() },
    }
    const ctx = loginContext(client, posted)

    // The user signed out, then signs in again and approves: the completed sign-out must not cancel this enrollment.
    completeSignOut(beginSignOut(), true)
    await handleLogin(ctx, 1, () => 1)

    expect(stopped(posted, "profileData")).toBe(true)
    expect(stopped(posted, "deviceAuthComplete")).toBe(true)
    expect(stopped(posted, "deviceAuthCancelled")).toBe(false)
  })

  test("a sign-out that rejects the callback reports cancellation, not a sign-in error", async () => {
    const posted: unknown[] = []
    const callback = deferred<unknown>()
    const client = {
      provider: {
        oauth: {
          authorize: async () => ({
            data: { url: "http://localhost:8800/device", instructions: "code: ABCD-1234", attemptID: "lost" },
          }),
          callback: () => callback.promise,
        },
      },
      kilo: { profile: () => Promise.resolve({ data: null }) },
      global: { dispose: () => Promise.resolve() },
    }
    const ctx = loginContext(client, posted)

    const flow = handleLogin(ctx, 1, () => 1)
    await Promise.resolve()
    await Promise.resolve()
    // The sign-out that ended this enrollment succeeded while the callback was in flight.
    completeSignOut(beginSignOut(), true)
    callback.resolve(Promise.reject(new Error("The Kilo account operation was cancelled.")))
    await flow

    expect(stopped(posted, "deviceAuthFailed")).toBe(false)
    expect(stopped(posted, "deviceAuthCancelled")).toBe(true)
  })

  test("a failed sign-out reports its outcome so the host can reconcile it", async () => {
    const posted: unknown[] = []
    const ctx = loginContext(
      {
        auth: { remove: () => Promise.reject(new Error("offline")) },
        kilo: { profile: () => Promise.resolve({ data: null }) },
        global: { dispose: () => Promise.resolve() },
      },
      posted,
    )

    expect(await handleLogout(ctx)).toBe(false)
    expect(stopped(posted, "profileData")).toBe(false)
    expect(accountPhase().kind).toBe("signed-in")
    expect(signedOutCount()).toBe(0)
  })

  test("a sign-out during the enrollment drops the late commit", async () => {
    const posted: unknown[] = []
    const callback = deferred<unknown>()
    const client = {
      provider: {
        oauth: {
          authorize: async () => ({
            data: { url: "http://localhost:8800/device", instructions: "code: ABCD-1234", attemptID: "slow" },
          }),
          callback: () => callback.promise,
        },
      },
      kilo: { profile: () => Promise.resolve({ data: { profile: { email: "late@example.test" } } }) },
      global: { dispose: () => Promise.resolve() },
    }
    const ctx = loginContext(client, posted)
    const flow = handleLogin(ctx, 1, () => 1)
    await Promise.resolve()
    await Promise.resolve()
    // Another surface signs out while the callback answer is still in flight.
    completeSignOut(beginSignOut(), true)
    callback.resolve({ data: true })
    await flow

    expect(stopped(posted, "profileData")).toBe(false)
    expect(stopped(posted, "deviceAuthComplete")).toBe(false)
    expect(stopped(posted, "deviceAuthCancelled")).toBe(true)
  })

  test("a completed sign-out supersedes reads captured under a newer failed one", async () => {
    const older = beginSignOut()
    const newer = beginSignOut()
    completeSignOut(newer, false) // the newer request failed: the account is still there
    const captured = accountGeneration()
    expect(accountCurrent(captured)).toBe(true)
    completeSignOut(older, true) // an older request then completes: the account really is signed out
    expect(accountCurrent(captured)).toBe(false)
    expect(accountPhase().kind).toBe("signed-out")
  })

  test("a failed sign-out is not counted as one", async () => {
    const before = signedOutCount()
    const serial = beginSignOut()
    completeSignOut(serial, false)
    expect(signedOutCount()).toBe(before)
    expect(accountPhase().kind).toBe("signed-in")
  })

  test("an older completed sign-out drops a retry's held recovery read", async () => {
    const posted: unknown[] = []
    const read = deferred<unknown>()
    const client = {
      provider: {
        oauth: {
          authorize: async () => {
            throw alreadySignedIn()
          },
          callback: () => Promise.resolve({ data: true }),
        },
      },
      kilo: { profile: () => read.promise },
      global: { dispose: () => Promise.resolve() },
    }
    const ctx = loginContext(client, posted)

    const flow = handleLogin(ctx, 1, () => 1)
    await Promise.resolve()
    await Promise.resolve()
    // An older Sign Out completes while the retry's recovery read is held: its answer is now stale.
    completeSignOut(beginSignOut(), true)
    read.resolve({ data: { profile: { email: "removed@example.test" } } })
    await flow

    expect(stopped(posted, "profileData")).toBe(false)
    expect(stopped(posted, "deviceAuthCancelled")).toBe(true)
  })

  test("an older failed sign-out cannot undo a newer sign-out's protection", async () => {
    const captured = accountGeneration()
    const older = beginSignOut()
    const newer = beginSignOut()
    // The older request fails while the newer one is still in flight: its failure must not end the sign-out.
    completeSignOut(older, false)
    expect(accountPhase().kind).toBe("signing-out")
    expect(accountCurrent(captured)).toBe(false)
    completeSignOut(newer, true)
    expect(accountPhase().kind).toBe("signed-out")
  })

  test("a failed sign-out does not cancel the enrollment it spans", async () => {
    const posted: unknown[] = []
    const callback = deferred<unknown>()
    const client = {
      provider: {
        oauth: {
          authorize: async () => ({
            data: { url: "http://localhost:8800/device", instructions: "code: ABCD-1234", attemptID: "slow" },
          }),
          callback: () => callback.promise,
        },
      },
      kilo: { profile: () => Promise.resolve({ data: { profile: { email: "late@example.test" } } }) },
      global: { dispose: () => Promise.resolve() },
    }
    const ctx = loginContext(client, posted)

    const flow = handleLogin(ctx, 1, () => 1)
    await Promise.resolve()
    await Promise.resolve()
    // A Sign Out spans the enrollment but fails without removing anything: the approved grant stands.
    completeSignOut(beginSignOut(), false)
    callback.resolve({ data: true })
    await flow

    expect(stopped(posted, "profileData")).toBe(true)
    expect(stopped(posted, "deviceAuthComplete")).toBe(true)
    expect(stopped(posted, "deviceAuthCancelled")).toBe(false)
  })

  test("a sign-out after the commit settles the card without reporting success", async () => {
    const posted: unknown[] = []
    const read = deferred<unknown>()
    const client = {
      provider: {
        oauth: {
          authorize: async () => ({
            data: { url: "http://localhost:8800/device", instructions: "code: ABCD-1234", attemptID: "held" },
          }),
          callback: () => Promise.resolve({ data: true }),
        },
      },
      kilo: { profile: () => read.promise },
      global: { dispose: () => Promise.resolve() },
    }
    const ctx = loginContext(client, posted)
    const flow = handleLogin(ctx, 1, () => 1)
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    // The commit is claimed; another surface signs out before the held profile read answers.
    completeSignOut(beginSignOut(), true)
    read.resolve({ data: { profile: { email: "stale@example.test" } } })
    await flow

    expect(stopped(posted, "profileData")).toBe(false)
    expect(stopped(posted, "deviceAuthComplete")).toBe(false)
    expect(stopped(posted, "deviceAuthCancelled")).toBe(true)
  })

  test("a late commit leaves the retry's device card terminal even when its answer is superseded", async () => {
    const posted: unknown[] = []
    const callback = deferred<unknown>()
    const retryReadStarted = deferred<Deferred<unknown>>()
    const lateReadStarted = deferred<Deferred<unknown>>()
    let reads = 0
    let committed = false
    const client = {
      provider: {
        oauth: {
          authorize: async () => {
            if (committed) throw alreadySignedIn()
            return { data: { url: "http://localhost:8800/device", instructions: "code: ABCD-1234", attemptID: "late" } }
          },
          callback: (payload: { attemptID?: string }) =>
            payload.attemptID === "late" ? callback.promise : Promise.resolve({ data: true }),
        },
      },
      kilo: {
        profile: () => {
          const read = deferred<unknown>()
          const started = [retryReadStarted, lateReadStarted][reads++]
          if (!started) throw new Error("Unexpected third profile read")
          started.resolve(read)
          return read.promise
        },
      },
      global: { dispose: () => Promise.resolve() },
    }
    const ctx = loginContext(client, posted)
    const accountData = { profile: { email: "committed@example.test" } }
    let attempt = 1
    const late = handleLogin(ctx, attempt, () => attempt)
    await Promise.resolve()
    await Promise.resolve()
    attempt++ // the Cancel lands while the server has committed, before its callback answer arrives
    committed = true
    const retry = handleLogin(ctx, ++attempt, () => attempt)
    const retryRead = await retryReadStarted.promise
    expect(reads).toBe(1)

    callback.resolve({ data: true })
    const lateRead = await lateReadStarted.promise
    lateRead.resolve({ data: accountData })
    await late
    retryRead.resolve({ data: accountData })
    await retry

    expect(stopped(posted, "deviceAuthComplete")).toBe(true)
  }, 3_000)

  test("a cancel during disposal after the commit still shows the signed-in account", async () => {
    const authorize = deferred<unknown>()
    const dispose = deferred<unknown>()
    const site = context(authorize, undefined, undefined, dispose)
    let attempt = 1
    const flow = handleLogin(site.ctx, 1, () => attempt)

    authorize.resolve({
      data: {
        url: "http://localhost:8800/device",
        instructions: "Open URL and enter code: ABCD-1234",
        attemptID: "attempt-c",
      },
    })
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    // The server committed the grant; the profile refresh now runs through global disposal.
    expect(site.store.committed).toBe(true)
    expect(site.calls().profileCalls).toBe(0)

    attempt = 2 // the user cancels while disposal is still running: the commitment stands
    dispose.resolve(undefined)
    await flow

    expect(site.cleared).toEqual(["attempt-c"])
    expect(stopped(site.posted, "profileData")).toBe(true)
    // The stale flow must not report its own success into a newer device card; the published account is what shows.
    expect(stopped(site.posted, "deviceAuthComplete")).toBe(false)
    // The fake rejects a retry exactly as the real store does, so a suppressed profile would have stranded the panel.
    await handleLogin(site.ctx, 1, () => 1)
    expect(site.posted.at(-1)).toEqual(
      expect.objectContaining({ type: "deviceAuthFailed", error: alreadySignedIn().message }),
    )
  })

  test("surfaces structured BadRequest reasons instead of bare BadRequest", async () => {
    const cases: Array<{ reason: string; expected: RegExp }> = [
      { reason: "store_unavailable", expected: /credential store.*KILO_ACCOUNT_BACKEND=file/ },
      { reason: "account_busy", expected: /Another Kilo account operation is running/ },
      { reason: "already_signed_in", expected: /Already signed in to Kilo/ },
      { reason: "store_inconsistent", expected: /kilo account logout/ },
      { reason: "reconnect_required", expected: /Reconnect Kilo/ },
    ]
    for (const { reason, expected } of cases) {
      resetAccountForTests()
      const authorize = deferred<unknown>()
      const site = context(authorize)
      const err = new Error("BadRequest", {
        cause: { status: 400, body: { name: "BadRequest", data: { reason } } },
      })
      authorize.promise = Promise.reject(err)
      await handleLogin(site.ctx, 1, () => 1)
      const msg = site.posted.at(-1) as { type: string; error?: string }
      expect(msg.type).toBe("deviceAuthFailed")
      expect(msg.error).not.toBe("BadRequest")
      expect(msg.error).toMatch(expected)
    }
  })

  test("clears an inactive managed grant before authorizing a new login", async () => {
    resetAccountForTests()
    const authorize = deferred<unknown>()
    const site = context(authorize)
    let removed = 0
    const raw = site.ctx.client as unknown as {
      kilo: { authStatus?: () => Promise<{ data: unknown }> }
      auth?: { remove: (input: { providerID: string }) => Promise<void> }
    }
    raw.kilo.authStatus = async () => ({
      data: { authenticated: false, uts: { state: "failed", reason: "inactive", version: null } },
    })
    raw.auth = {
      remove: async ({ providerID }) => {
        expect(providerID).toBe("kilo")
        removed++
        site.store.committed = false
      },
    }
    // Simulate the dead local grant still occupying the store before logout runs.
    site.store.committed = true
    authorize.resolve({
      data: {
        attemptID: "attempt-after-inactive",
        url: "https://kilo.ai/device?code=WXYZ-5678",
        instructions: "Open URL and enter code: WXYZ-5678",
      },
    })
    await handleLogin(site.ctx, 1, () => 1)
    expect(removed).toBe(1)
    expect(site.posted.some((msg) => postedType(msg) === "deviceAuthStarted")).toBe(true)
    expect(site.posted.some((msg) => postedType(msg) === "deviceAuthFailed")).toBe(false)
  })

  test("never revokes an active grant when profile read fails during already_signed_in recovery", async () => {
    resetAccountForTests()
    const authorize = deferred<unknown>()
    const site = context(authorize)
    let removed = 0
    const raw = site.ctx.client as unknown as {
      kilo: { authStatus?: () => Promise<{ data: unknown }> }
      auth?: { remove: (input: { providerID: string }) => Promise<void> }
    }
    raw.kilo.authStatus = async () => ({
      data: { authenticated: true, type: "oauth", uts: { state: "signed_in", version: "grant-live" } },
    })
    raw.auth = {
      remove: async () => {
        removed++
      },
    }
    site.store.committed = true
    await handleLogin(site.ctx, 1, () => 1)
    expect(removed).toBe(0)
    expect(site.posted.at(-1)).toEqual(
      expect.objectContaining({ type: "deviceAuthFailed", error: alreadySignedIn().message }),
    )
  })

  test("does not revoke a grant when the attempt is cancelled or superseded during authStatus", async () => {
    resetAccountForTests()
    const authorize = deferred<unknown>()
    const statusRead = deferred<{ data: unknown }>()
    const site = context(authorize)
    let removed = 0
    let current = 1
    const raw = site.ctx.client as unknown as {
      kilo: { authStatus?: () => Promise<{ data: unknown }> }
      auth?: { remove: (input: { providerID: string }) => Promise<void> }
    }
    raw.kilo.authStatus = () => statusRead.promise
    raw.auth = {
      remove: async () => {
        removed++
      },
    }
    site.store.committed = true
    const flow = handleLogin(site.ctx, 1, () => current)
    await Promise.resolve()
    await Promise.resolve()
    // Attempt is cancelled while authStatus is still in flight.
    current = 2
    statusRead.resolve({
      data: { authenticated: false, uts: { state: "failed", reason: "inactive", version: null } },
    })
    await flow
    expect(removed).toBe(0)
    expect(site.posted).toEqual([])
  })
})
