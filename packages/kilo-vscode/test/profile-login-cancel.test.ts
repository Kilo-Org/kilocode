import { describe, expect, it, mock } from "bun:test"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { createRoot } from "solid-js"
import type { V2 } from "../webview-ui/src/v2/client"
import type { Profile } from "../webview-ui/src/v2/profile"

// The real scope builds the page's data layer, which this store does not need: every test injects its own.
await mock.module("../webview-ui/src/v2/client", () => ({
  useV2: () => {
    throw new Error("The profile store is built with an explicit scope in tests.")
  },
}))
const { createProfile } = await import("../webview-ui/src/v2/profile")

interface Scope {
  v2: V2
  account: { signedIn: boolean; cleanupPending: boolean }
  connects: string[]
  cancels: Array<{ attemptID: string; resolve: () => void }>
  connectCalls(): number
  deferConnect(): () => void
  failConnect(error: unknown): void
  retryCalls(): number
  failRetry(error: unknown): void
}

function scope(): Scope {
  const account = { signedIn: false, cleanupPending: false }
  const connects: string[] = []
  const cancels: Array<{ attemptID: string; resolve: () => void }> = []
  const gates: Array<Promise<void>> = []
  let connectCalls = 0
  let connectError: unknown
  let retryCalls = 0
  let retryError: unknown
  const status = () => ({
    authenticated: account.signedIn,
    method: account.signedIn ? "oauth" : "none",
    organizationID: null,
    ...(account.signedIn && account.cleanupPending
      ? { uts: { state: "signed_in" as const, displayName: "dev@example.test", cleanupPending: true } }
      : {}),
  })
  const gateway = {
    authStatus: async () => status(),
    "auth.retryLegacyCleanup": async () => {
      retryCalls++
      if (retryError !== undefined) throw retryError
      // The real removal makes the next authStatus terminal for the account; never enrolls.
      account.cleanupPending = false
      return status()
    },
    profile: async () => ({
      email: "dev@example.test",
      organizations: [],
      hasPersonalAccount: true,
      organizationID: null,
    }),
    balance: async () => null,
    kiloPass: async () => undefined,
    "auth.logout": async () => ({}),
    "organization.set": async () => ({}),
  }
  const usage = { get: async () => undefined, refresh: async () => undefined }
  const fake = {
    directory: "/project",
    report: () => undefined,
    open: () => undefined,
    api: {
      rpc: (definition: unknown) => (definition === KiloGatewayRpc.Definition ? gateway : usage),
      integration: {
        oauth: {
          connect: async () => {
            connectCalls++
            const gate = gates.shift()
            if (gate) await gate
            if (connectError !== undefined) throw connectError
            const attemptID = `attempt-${connects.length + 1}`
            connects.push(attemptID)
            return {
              data: {
                attemptID,
                url: "https://kilo.ai/device?code=ABCD-1234",
                instructions: "Open URL and enter code: ABCD-1234",
                time: { expires: Date.now() + 600_000 },
              },
            }
          },
          status: async () => ({ data: { status: "pending" as const } }),
          cancel: ({ attemptID }: { attemptID: string }) => {
            const { promise, resolve } = Promise.withResolvers<void>()
            cancels.push({ attemptID, resolve })
            return promise
          },
        },
      },
      credential: { remove: async () => undefined },
    },
    data: {
      on: () => () => undefined,
      location: {
        integration: {
          sync: async () => undefined,
          list: () => [{ id: "kilo", methods: [{ id: "device", type: "oauth" }], connections: [] }],
        },
      },
    },
  }
  // A test double for the window's scope: only the members the profile store reads are real.
  const v2 = fake as unknown as V2
  return {
    v2,
    account,
    connects,
    cancels,
    connectCalls: () => connectCalls,
    retryCalls: () => retryCalls,
    failRetry: (error: unknown) => {
      retryError = error
    },
    deferConnect: () => {
      const { promise, resolve } = Promise.withResolvers<void>()
      gates.push(promise)
      return resolve
    },
    failConnect: (error: unknown) => {
      connectError = error
    },
  }
}

const flush = async () => {
  // The store chains several reads per refresh; drain microtasks and one macrotask round before asserting.
  for (let round = 0; round < 3; round++) {
    for (let micro = 0; micro < 12; micro++) await Promise.resolve()
    const { promise, resolve } = Promise.withResolvers<void>()
    setTimeout(resolve, 0)
    await promise
  }
}

async function run<T>(fn: (profile: Profile, site: Scope) => Promise<T>) {
  const site = scope()
  const session = createRoot((dispose) => ({ profile: createProfile(site.v2), dispose }))
  try {
    return await fn(session.profile, site)
  } finally {
    session.dispose()
  }
}

describe("profile sign-in cancellation", () => {
  it("shows the account once a refresh finds the grant a cancel could not undo", async () => {
    const result = await run(async (profile, site) => {
      await profile.login()
      await flush()
      expect(profile.auth().status).toBe("pending")

      // The server committed the grant before this surface saw its poll complete: Cancel says cancelled,
      // but the account exists, and any later account read must replace that with the signed-in profile.
      site.account.signedIn = true
      profile.cancel()
      expect(profile.auth().status).toBe("cancelled")

      profile.refresh()
      await flush()
      return { shown: profile.data() !== null && profile.data() !== undefined, auth: profile.auth().status }
    })
    expect(result).toEqual({ shown: true, auth: "idle" })
  })

  it("refreshes the account instead of reporting an already committed retry as failed", async () => {
    const result = await run(async (profile, site) => {
      site.account.signedIn = true
      site.failConnect(new Error("Managed integration authorization failed"))

      await profile.login()
      await flush()
      return { shown: profile.data() !== null && profile.data() !== undefined, auth: profile.auth().status }
    })
    expect(result).toEqual({ shown: true, auth: "idle" })
  })

  it("reads the account once a cancel settles so a committed grant replaces the cancelled card", async () => {
    const result = await run(async (profile, site) => {
      await profile.login()
      await flush()
      expect(profile.auth().status).toBe("pending")

      // The server committed the grant before this surface saw its poll complete. A managed settlement emits no
      // `provider.updated`, so the cancel itself must read the account once it is settled.
      site.account.signedIn = true
      profile.cancel()
      expect(profile.auth().status).toBe("cancelled")
      site.cancels[0].resolve()
      await flush()
      return { shown: profile.data() !== null && profile.data() !== undefined, auth: profile.auth().status }
    })
    expect(result).toEqual({ shown: true, auth: "idle" })
  })

  it("keeps the retry's generation when a cancelled flow's reconciliation returns", async () => {
    const result = await run(async (profile, site) => {
      await profile.login()
      await flush()
      profile.cancel() // schedules the reconciliation; its cancel request is still on the wire
      site.account.signedIn = true // the grant committed, so the stale read would find an account
      await profile.login() // Try Again while the cancel is held: the retry queues behind it
      await flush()

      site.cancels[0].resolve()
      await flush()
      return { shown: profile.data() !== null && profile.data() !== undefined, auth: profile.auth().status }
    })
    // The retry enrolled its own attempt; the cancelled flow's answer must not clear it into a signed-in account.
    expect(result).toEqual({ shown: false, auth: "pending" })
  })

  it("keeps the earlier cancel's account read when Cancel is pressed twice", async () => {
    const result = await run(async (profile, site) => {
      await profile.login()
      await flush()
      site.account.signedIn = true

      profile.cancel()
      // Nothing is in flight any more: a second Cancel must not supersede the read the first one scheduled.
      profile.cancel()
      site.cancels[0].resolve()
      await flush()
      return { shown: profile.data() !== null && profile.data() !== undefined, auth: profile.auth().status }
    })
    expect(result).toEqual({ shown: true, auth: "idle" })
  })

  it("queues a retry behind a connect that has not named its attempt yet", async () => {
    const result = await run(async (profile, site) => {
      const open = site.deferConnect()
      await profile.login()
      await flush()
      expect(site.connectCalls()).toBe(1)

      // Try Again before the first connect named an attempt: it must not enroll a second one behind it.
      await profile.login()
      await flush()
      expect(site.connectCalls()).toBe(1)

      open()
      await flush()
      // The superseded connect ends its attempt first; the retry waits for that cancel too.
      expect(site.connectCalls()).toBe(1)
      expect(site.cancels).toHaveLength(1)
      site.cancels[0].resolve()
      await flush()
      return { calls: site.connectCalls(), auth: profile.auth().status }
    })
    expect(result).toEqual({ calls: 2, auth: "pending" })
  })

  it("queues a retry behind the cancel request still on the wire", async () => {
    const result = await run(async (profile, site) => {
      await profile.login()
      await flush()
      expect(site.connects).toHaveLength(1)

      profile.cancel()
      expect(profile.auth().status).toBe("cancelled")
      expect(site.cancels).toHaveLength(1)

      // Try Again while the cancel is unsettled: the server would refuse this as `sign_in_in_progress`.
      await profile.login()
      await flush()
      expect(site.connects).toHaveLength(1)

      site.cancels[0].resolve()
      await flush()
      return { connects: site.connects.length, auth: profile.auth().status }
    })
    expect(result).toEqual({ connects: 2, auth: "pending" })
  })
})

describe("profile managed cleanup", () => {
  it("shows the owed removal and retries it without enrolling", async () => {
    const result = await run(async (profile, site) => {
      site.account.signedIn = true
      site.account.cleanupPending = true
      profile.refresh()
      await flush()
      expect(profile.data()?.cleanupPending).toBe(true)
      // A pending removal is not a sign-in failure: the account is shown with its warning.
      expect(profile.auth().status).toBe("idle")

      profile.retryLegacyCleanup()
      await flush()
      return {
        retries: site.retryCalls(),
        connects: site.connectCalls(),
        pending: profile.data()?.cleanupPending,
        retrying: profile.cleanupRetrying(),
      }
    })
    // The retry is the only request: no second enrollment and no device attempt starts behind it.
    expect(result).toEqual({ retries: 1, connects: 0, pending: undefined, retrying: false })
  })

  it("keeps the warning and releases the retry after a failed removal", async () => {
    const result = await run(async (profile, site) => {
      site.account.signedIn = true
      site.account.cleanupPending = true
      profile.refresh()
      await flush()

      site.failRetry(new Error("the legacy row could not be removed"))
      profile.retryLegacyCleanup()
      await flush()
      const failed = {
        retries: site.retryCalls(),
        connects: site.connectCalls(),
        pending: profile.data()?.cleanupPending,
        retrying: profile.cleanupRetrying(),
      }

      // The same surface retries again once the block clears, still without enrolling.
      site.failRetry(undefined)
      profile.retryLegacyCleanup()
      await flush()
      return {
        failed,
        retries: site.retryCalls(),
        connects: site.connectCalls(),
        pending: profile.data()?.cleanupPending,
      }
    })
    expect(result).toEqual({
      failed: { retries: 1, connects: 0, pending: true, retrying: false },
      retries: 2,
      connects: 0,
      pending: undefined,
    })
  })
})
