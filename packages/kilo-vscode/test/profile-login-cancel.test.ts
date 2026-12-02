import { describe, expect, it, mock } from "bun:test"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import type { Integration } from "@opencode/schema"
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

type Scope = {
  v2: V2
  account: { signedIn: boolean; legacy?: boolean; version?: string; unavailable?: boolean }
  connects: string[]
  cancels: Array<{ attemptID: string; resolve: () => void }>
  selectors: Array<boolean | undefined>
  confirms: string[]
  statuses: Map<string, Integration.AttemptStatus | Error>
  event(): void
  setConfirm(fn: () => Promise<void>): void
  connectCalls(): number
  deferConnect(): () => void
  failConnect(error: unknown): void
}

function scope(): Scope {
  const account: Scope["account"] = { signedIn: false }
  const selectors: Scope["selectors"] = []
  const confirms: string[] = []
  const statuses: Scope["statuses"] = new Map()
  let event: () => void = () => undefined
  let confirm = async () => {}
  const connects: string[] = []
  const cancels: Array<{ attemptID: string; resolve: () => void }> = []
  const gates: Array<Promise<void>> = []
  let connectCalls = 0
  let connectError: unknown
  const gateway = {
    authStatus: async () => ({
      authenticated: account.signedIn,
      method: account.signedIn ? "oauth" : "none",
      organizationID: null,
      ...(account.legacy && {
        legacyAccount: true,
        uts: account.signedIn
          ? { state: "signed_in", displayName: "Dev", version: account.version }
          : { state: "signed_out", version: null },
      }),
    }),
    profile: async () => {
      if (account.unavailable) throw new Error("profile unavailable")
      return {
        email: "dev@example.test",
        organizations: [],
        hasPersonalAccount: true,
        organizationID: null,
        ...(account.version !== undefined && { accountVersion: account.version }),
      }
    },
    balance: async () => (account.version === undefined ? null : { balance: 17, accountVersion: account.version }),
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
          connect: async ({ reconnect }: { reconnect?: boolean }) => {
            selectors.push(reconnect)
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
          status: async ({ attemptID }: { attemptID: string }) => {
            const data = statuses.get(attemptID) ?? { status: "pending" as const }
            if (data instanceof Error) throw data
            return { data }
          },
          confirm: async ({ attemptID }: { attemptID: string }) => {
            confirms.push(attemptID)
            await confirm()
          },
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
      on: (_name: string, handler: (event: unknown) => void) => {
        event = () => handler({ location: { directory: "/project" } })
        return () => undefined
      },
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
    selectors,
    confirms,
    statuses,
    event: () => event(),
    setConfirm: (fn) => {
      confirm = fn
    },
    connectCalls: () => connectCalls,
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

function cancelCurrent(profile: Profile) {
  const phase = profile.auth()
  if (phase.status !== "idle") profile.cancel(phase.flow, "attemptID" in phase ? phase.attemptID : undefined)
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
      cancelCurrent(profile)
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
      cancelCurrent(profile)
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
      cancelCurrent(profile) // schedules reconciliation; the cancel request is still on the wire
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

      const phase = profile.auth()
      if (phase.status !== "pending") throw new Error("Expected pending login")
      profile.cancel(phase.flow, phase.attemptID)
      // Nothing is in flight any more: a second Cancel must not supersede the read the first one scheduled.
      profile.cancel(phase.flow, phase.attemptID)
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

      cancelCurrent(profile)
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

const time = { created: 0, expires: 600_000 }
const held = { status: "confirm", time, confirmation: { email: "dev@example.test", displayName: "Dev" } } as const

async function enroll(profile: Profile, site: Scope) {
  site.account.legacy = true
  site.statuses.set("attempt-1", held)
  profile.refresh()
  await flush()
  const offer = profile.offer()
  if (offer === undefined) throw new Error("Expected the signed-out legacy reconnect offer")
  profile.reconnect(offer)
  await flush()
  const phase = profile.auth()
  if (phase.status !== "held") throw new Error(`Expected the hold, got ${phase.status}`)
  return phase
}

describe("guided v2 reconnect", () => {
  it("invalidates the stale offer when a managed account becomes active", () =>
    run(async (profile, site) => {
      site.account.legacy = true
      profile.refresh()
      await flush()
      const offer = profile.offer()
      if (offer === undefined) throw new Error("Missing eligible offer")
      site.account.signedIn = true
      site.account.version = "replacement"
      site.event()
      await flush()
      expect(profile.offer()).toBeUndefined()
      profile.reconnect(offer)
      await flush()
      expect(site.selectors).toEqual([])
      expect(profile.data()?.profile.accountVersion).toBe("replacement")
    }))

  it("rechecks eligibility before a stale click that preceded the update event", () =>
    run(async (profile, site) => {
      site.account.legacy = true
      profile.refresh()
      await flush()
      const offer = profile.offer()
      if (offer === undefined) throw new Error("Missing eligible offer")
      site.account.signedIn = true
      site.account.version = "replacement"
      profile.reconnect(offer)
      await flush()
      expect(profile.auth()).toMatchObject({ status: "error", mode: "reconnect" })
      expect(site.selectors).toEqual([])
    }))

  it("checks status without resending Confirm and keeps the exact hold retryable", () =>
    run(async (profile, site) => {
      const original = await enroll(profile, site)
      site.setConfirm(async () => {
        site.statuses.set(original.attemptID, new Error("transport unavailable"))
        throw new TypeError("lost confirm response")
      })
      profile.confirm(original.flow, original.attemptID)
      await flush()
      expect(profile.auth()).toMatchObject({ status: "held", retry: "status" })
      site.statuses.set(original.attemptID, held)
      profile.confirm(original.flow, original.attemptID)
      await flush()
      expect(profile.auth()).toMatchObject({ status: "held", attemptID: original.attemptID, retry: "confirm" })
      expect(site.confirms).toEqual([original.attemptID])
    }))

  it("keeps the original held ID for Retry and Cancel when the confirm response is lost", () =>
    run(async (profile, site) => {
      const original = await enroll(profile, site)
      site.setConfirm(async () => {
        throw new TypeError("lost confirm response")
      })
      profile.confirm(original.flow, original.attemptID)
      await flush()
      expect(profile.auth()).toMatchObject({ status: "held", attemptID: original.attemptID, retry: "confirm" })
      expect(profile.data()).toBeNull()
      profile.cancel(original.flow, original.attemptID)
      expect(site.confirms).toEqual(["attempt-1"])
      expect(site.cancels.map(({ attemptID }) => attemptID)).toEqual(["attempt-1"])
      expect(site.selectors).toEqual([true])
    }))

  it("a missing exact attempt is a reconnect refusal, not a matching-profile success", () =>
    run(async (profile, site) => {
      const original = await enroll(profile, site)
      site.setConfirm(async () => {
        site.account.signedIn = true
        site.account.version = "replacement"
        site.statuses.set(
          original.attemptID,
          Object.assign(new Error(), {
            _tag: "IntegrationAttemptNotFoundError",
            integrationID: "kilo",
            attemptID: original.attemptID,
          }),
        )
        throw new TypeError("lost confirm response")
      })
      profile.confirm(original.flow, original.attemptID)
      await flush()
      expect(profile.auth()).toMatchObject({ status: "error", mode: "reconnect" })
      expect(profile.data()).toBeNull()
      profile.retry(original.flow)
      await flush()
      expect(site.selectors).toEqual([true])
    }))

  it("ignores stale chooser actions and late confirm without losing the new Cancel handle", () =>
    run(async (profile, site) => {
      const original = await enroll(profile, site)
      const late = Promise.withResolvers<void>()
      site.setConfirm(() => late.promise)
      profile.confirm(original.flow, original.attemptID)
      profile.confirm(original.flow, original.attemptID)
      profile.cancel(original.flow, original.attemptID)
      expect(profile.auth().status).toBe("cancelled")
      site.statuses.set("attempt-2", held)
      profile.retry(original.flow)
      site.cancels[0].resolve()
      await flush()
      const next = profile.auth()
      if (next.status !== "held") throw new Error("Replacement did not reach its own hold")
      profile.confirm(original.flow, original.attemptID)
      profile.cancel(original.flow, original.attemptID)
      late.reject(new Error("late transport refusal"))
      await flush()
      expect(profile.auth()).toBe(next)
      profile.cancel(next.flow, next.attemptID)
      expect(site.confirms).toEqual(["attempt-1"])
      expect(site.cancels.map(({ attemptID }) => attemptID)).toEqual(["attempt-1", "attempt-2"])
      expect(site.selectors).toEqual([true, true])
    }))

  for (const unavailable of [false, true]) {
    it(`settles exact completion neutrally when the current profile is ${unavailable ? "unavailable" : "a replacement"}`, () =>
      run(async (profile, site) => {
        const original = await enroll(profile, site)
        site.setConfirm(async () => {
          site.statuses.set(original.attemptID, { status: "complete", time })
          site.account.signedIn = true
          site.account.version = "replacement-same-email"
          site.account.unavailable = unavailable
          throw new Error("response lost after the CLI committed")
        })
        profile.confirm(original.flow, original.attemptID)
        await flush()
        expect(profile.auth()).toEqual({ status: "idle" })
        expect(profile.offer()).toBeUndefined()
        expect(profile.status()).toBe(unavailable ? "unavailable" : undefined)
        expect(profile.data()?.profile.accountVersion).toBe(unavailable ? undefined : "replacement-same-email")
      }))
  }
})
