import { describe, expect, test } from "bun:test"
import { handleLogin, type AuthContext } from "../../src/kilo-provider/handlers/auth"

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void }

function deferred<T>(): Deferred<T> {
  const { promise, resolve } = Promise.withResolvers<T>()
  return { promise, resolve }
}

function context(authorize: Deferred<unknown>, callback?: Deferred<unknown>, profile?: Deferred<unknown>) {
  const posted: unknown[] = []
  const cancelled: string[] = []
  const cleared: (string | undefined)[] = []
  let callbackCalls = 0
  let profileCalls = 0
  const client = {
    provider: {
      oauth: {
        authorize: () => authorize.promise,
        callback: () => {
          callbackCalls++
          return callback?.promise ?? Promise.resolve({ data: true })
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
    disposeGlobal: () => Promise.resolve(),
    invalidateProviderUsage: () => undefined,
    invalidateProviders: () => undefined,
    fetchAndSendProviders: () => Promise.resolve(),
    fetchAndSendAgents: () => Promise.resolve(),
    fetchAndSendSpeechToTextModels: () => Promise.resolve(),
    setManagedAttempt: () => undefined,
    cancelManagedAttempt: async (attemptID: string) => {
      cancelled.push(attemptID)
    },
    clearManagedAttempt: (attemptID: string | undefined) => {
      cleared.push(attemptID)
    },
  } as unknown as AuthContext
  return {
    ctx,
    posted,
    cancelled,
    cleared,
    calls: () => ({ callbackCalls, profileCalls }),
  }
}

describe("managed sign-in cancellation races", () => {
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
    expect(site.posted).toContainEqual(expect.objectContaining({ type: "deviceAuthStarted" }))

    attempt = 2
    callback.resolve(true)
    await flow

    expect(site.cleared).toEqual(["attempt-b"])
    expect(site.posted.some((message) => (message as { type?: string }).type === "profileData")).toBe(false)
    expect(site.posted.some((message) => (message as { type?: string }).type === "deviceAuthComplete")).toBe(false)
  })

  test("a cancel after the callback drops a late managed profile result", async () => {
    const authorize = deferred<unknown>()
    const profile = deferred<unknown>()
    const site = context(authorize, undefined, profile)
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
    await Promise.resolve()

    attempt = 2
    profile.resolve({ data: { profile: { email: "late@example.test" } } })
    await flow

    expect(site.calls().profileCalls).toBe(1)
    expect(site.posted.some((message) => (message as { type?: string }).type === "profileData")).toBe(false)
    expect(site.posted.some((message) => (message as { type?: string }).type === "deviceAuthComplete")).toBe(false)
  })
})
