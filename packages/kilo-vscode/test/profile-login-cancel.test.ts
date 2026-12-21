import { describe, expect, it, mock, spyOn } from "bun:test"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import type { Integration } from "@opencode/schema"
import { createRoot } from "solid-js"
import type { V2 } from "../webview-ui/src/v2/client"
import { confirmationCode } from "../webview-ui/src/v2/oauth"
import type { Profile } from "../webview-ui/src/v2/profile"

// The real scope builds the page's data layer, which this store does not need: every test injects its own.
await mock.module("../webview-ui/src/v2/client", () => ({
  useV2: () => {
    throw new Error("The profile store is built with an explicit scope in tests.")
  },
}))
const { createProfile, selectKiloOAuthMethod } = await import("../webview-ui/src/v2/profile")

type Scope = {
  v2: V2
  account: {
    signedIn: boolean
    cleanupPending: boolean
    legacy?: boolean
    version?: string
    unavailable?: boolean
    managed?: KiloGatewayRpc.ManagedAuthStatus
    balance?: number
    organizations?: Array<{ id: string; name: string }>
    organizationID?: string | null
    pendingOrganizationID?: string
  }
  orgStarts: Array<string | null>
  connects: string[]
  cancels: Array<{ attemptID: string; resolve: () => void; reject: (error: Error) => void }>
  selectors: Array<boolean | undefined>
  confirms: string[]
  statuses: Map<string, Integration.AttemptStatus | Error>
  event(): void
  authReads(): number
  statusReads(): number
  deferAuthRead(index: number): () => void
  deferLazyAuthRead(index: number): () => void
  failAuthRead(index: number): () => void
  deferExactStatus(): () => void
  setConfirm(fn: () => Promise<{ confirmationRequired: false } | void>): void
  connectCalls(): number
  deferConnect(): () => void
  failConnect(error: unknown): void
  retryCalls(): number
  failRetry(error: unknown): void
}

function scope(): Scope {
  const account: Scope["account"] = { signedIn: false, cleanupPending: false }
  const selectors: Scope["selectors"] = []
  const confirms: string[] = []
  const statuses: Scope["statuses"] = new Map()
  let event: () => void = () => undefined
  let confirm: () => Promise<{ confirmationRequired: false } | void> = async () => {}
  const connects: string[] = []
  const orgStarts: Array<string | null> = []
  const cancels: Scope["cancels"] = []
  const gates: Array<Promise<void>> = []
  let connectCalls = 0
  let connectError: unknown
  let authReads = 0
  let statusReads = 0
  let retryCalls = 0
  let retryError: unknown
  const authGates = new Map<number, Promise<void>>()
  const lazyReads = new Set<number>()
  const exactGates: Promise<void>[] = []
  const gateway = {
    authStatus: async (_input?: unknown, options?: { signal?: AbortSignal }) => {
      const read = ++authReads
      const snapshot = () => ({
        authenticated: account.signedIn,
        method: account.signedIn ? "oauth" : "none",
        organizationID: account.organizationID ?? null,
        ...(account.legacy && {
          legacyAccount: true,
          uts:
            account.managed ??
            (account.signedIn
              ? {
                  state: "signed_in" as const,
                  displayName: "Dev",
                  version: account.version,
                  ...(account.pendingOrganizationID ? { pendingOrganizationID: account.pendingOrganizationID } : {}),
                }
              : { state: "signed_out" as const, version: null }),
        }),
        ...(!account.legacy && account.managed ? { uts: account.managed } : {}),
        ...(!account.legacy &&
        !account.managed &&
        account.signedIn &&
        (account.cleanupPending || account.pendingOrganizationID || account.version !== undefined)
          ? {
              uts: {
                state: "signed_in" as const,
                displayName: "dev@example.test",
                ...(account.version !== undefined ? { version: account.version } : {}),
                ...(account.cleanupPending ? { cleanupPending: true } : {}),
                ...(account.pendingOrganizationID ? { pendingOrganizationID: account.pendingOrganizationID } : {}),
              },
            }
          : {}),
      })
      if (options?.signal?.aborted) throw options.signal.reason
      if (lazyReads.has(read)) {
        await authGates.get(read)
        return snapshot()
      }
      const value = snapshot()
      await authGates.get(read)
      return value
    },
    "auth.retryLegacyCleanup": async () => {
      retryCalls++
      if (retryError !== undefined) throw retryError
      // The real removal makes the next authStatus terminal for the account; never enrolls.
      account.cleanupPending = false
      return { authenticated: account.signedIn, organizationID: null }
    },
    profile: async () => {
      if (account.unavailable) throw new Error("profile unavailable")
      return {
        email: "dev@example.test",
        organizations: account.organizations ?? [],
        hasPersonalAccount: true,
        organizationID: account.organizationID ?? null,
        ...(account.version !== undefined && { accountVersion: account.version }),
      }
    },
    balance: async () =>
      account.version === undefined ? null : { balance: account.balance ?? 17, accountVersion: account.version },
    kiloPass: async () => undefined,
    "auth.logout": async () => ({}),
    "organization.set": async () => ({}),
    "organization.start": async (input: { organizationID: string | null }) => {
      orgStarts.push(input.organizationID)
      account.organizationID = input.organizationID
      account.pendingOrganizationID = undefined
      account.version = `v-${input.organizationID ?? "personal"}`
      return { status: "completed" as const }
    },
    "organization.complete": async () => ({}),
    "organization.cancel": async () => ({}),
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
            statusReads++
            const data = statuses.get(attemptID) ?? { status: "pending" as const }
            await exactGates.shift()
            if (data instanceof Error) throw data
            return { data }
          },
          confirm: async ({ attemptID }: { attemptID: string }) => {
            confirms.push(attemptID)
            return confirm()
          },
          cancel: ({ attemptID }: { attemptID: string }, options?: { signal?: AbortSignal }) => {
            const { promise, resolve, reject } = Promise.withResolvers<void>()
            options?.signal?.addEventListener("abort", () => reject(options.signal?.reason), { once: true })
            cancels.push({
              attemptID,
              resolve() {
                const status = statuses.get(attemptID)
                if (!(status instanceof Error) && status?.status !== "complete" && status?.status !== "failed") {
                  statuses.set(attemptID, missingAttempt(attemptID))
                }
                resolve()
              },
              reject,
            })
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
    orgStarts,
    cancels,
    selectors,
    confirms,
    statuses,
    event: () => event(),
    authReads: () => authReads,
    statusReads: () => statusReads,
    deferAuthRead(index) {
      const { promise, resolve } = Promise.withResolvers<void>()
      authGates.set(index, promise)
      return resolve
    },
    deferLazyAuthRead(index) {
      const { promise, resolve } = Promise.withResolvers<void>()
      lazyReads.add(index)
      authGates.set(index, promise)
      return resolve
    },
    failAuthRead(index) {
      const { promise, reject } = Promise.withResolvers<void>()
      // The rejection is observed when the store awaits this gate; mark it handled before that.
      void promise.catch(() => undefined)
      authGates.set(index, promise)
      return () => reject(new TypeError("account read failed"))
    },
    deferExactStatus() {
      const { promise, resolve } = Promise.withResolvers<void>()
      exactGates.push(promise)
      return resolve
    },
    setConfirm: (fn) => {
      confirm = fn
    },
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

async function run<T>(fn: (profile: Profile, site: Scope, close: () => void) => Promise<T>) {
  const site = scope()
  const session = createRoot((dispose) => ({ profile: createProfile(site.v2), dispose }))
  try {
    return await fn(session.profile, site, session.dispose)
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

  it("starts a legacy Connect when the account read fails on a connection already known to be legacy", () =>
    run(async (profile, site) => {
      profile.refresh()
      await flush()
      const fail = site.failAuthRead(site.authReads() + 1)
      profile.login()
      fail()
      await flush()
      expect(site.connectCalls()).toBe(1)
      expect(profile.auth()).toMatchObject({ status: "pending", attemptID: "attempt-1" })
    }))

  it("does not guess the legacy mode when the connection was never read", () =>
    run(async (profile, site) => {
      const fail = site.failAuthRead(1)
      profile.login()
      fail()
      await flush()
      expect(site.connectCalls()).toBe(0)
      expect(profile.auth()).toMatchObject({ status: "error", mode: "login" })
    }))

  it("starts a legacy Connect without waiting for an unanswered account read", () =>
    run(async (profile, site) => {
      profile.refresh()
      await flush()
      const unanswered = site.deferAuthRead(site.authReads() + 1)
      profile.login()
      await flush()
      expect(site.connectCalls()).toBe(1)
      expect(profile.auth()).toMatchObject({ status: "pending", attemptID: "attempt-1" })
      unanswered()
    }))
})

function missingAttempt(attemptID: string) {
  return Object.assign(new Error(), {
    _tag: "IntegrationAttemptNotFoundError",
    integrationID: "kilo",
    attemptID,
  })
}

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
  for (const signedIn of [true, false]) {
    it(`orders the first ${signedIn ? "signed-in snapshot" : "signed-out offer"} behind a newer account observation`, () =>
      run(async (profile, site) => {
        Object.assign(site.account, { legacy: true, signedIn, version: "old" })
        const delayedRead = signedIn ? 2 : 1
        const release = site.deferAuthRead(delayedRead)
        profile.refresh()
        await flush()
        expect(site.authReads()).toBe(delayedRead)
        Object.assign(site.account, { signedIn: true, version: "replacement" })
        site.event()
        await flush()
        expect(site.authReads()).toBeGreaterThan(delayedRead)
        release()
        await flush()
        expect(profile.data()?.profile.accountVersion).toBe("replacement")
        expect(profile.data()?.balance?.accountVersion).toBe("replacement")
        expect(profile.offer()).toBeUndefined()
      }))
  }

  it("does not publish an in-flight account after a newer signed-out observation while already showing no account", () =>
    run(async (profile, site) => {
      site.account.legacy = true
      profile.refresh()
      await flush()
      expect(profile.data()).toBeNull()
      // A stored legacy row with no managed account is the guided Reconnect, not a plain sign-out.
      expect(profile.status()).toBe("reconnect")
      const delayed = site.authReads() + 3
      const release = site.deferAuthRead(delayed)
      Object.assign(site.account, { signedIn: true, version: "candidate" })
      site.event()
      await flush()
      expect(site.authReads()).toBe(delayed)
      expect(profile.data()).toBeNull()
      site.account.signedIn = false
      site.event()
      await flush()
      expect(site.authReads()).toBeGreaterThan(delayed)
      expect(profile.offer()).toBeDefined()
      release()
      await flush()
      expect(profile.data()).toBeNull()
      expect(profile.offer()).toBeDefined()
    }))

  for (const managed of [
    { state: "pending" },
    { state: "failed", reason: "revocation_pending" },
    { state: "failed", reason: "inactive" },
  ] as const) {
    for (const painted of [false, true]) {
      const transition = managed.state === "pending" ? managed.state : managed.reason
      it(`fences an in-flight account on ${transition} with ${painted ? "a painted account" : "no painted account"}`, () =>
        run(async (profile, site) => {
          Object.assign(site.account, { legacy: true, signedIn: painted, version: "same", balance: 17 })
          profile.refresh()
          await flush()
          const shown = profile.data()
          if (painted) expect(shown?.balance?.balance).toBe(17)
          else expect(shown).toBeNull()
          const delayed = site.authReads() + (painted ? 2 : 3)
          const release = site.deferAuthRead(delayed)
          Object.assign(site.account, { signedIn: true, balance: 23 })
          if (painted) profile.refresh()
          else site.event()
          await flush()
          expect(site.authReads()).toBe(delayed)
          site.account.managed = managed
          site.event()
          await flush()
          expect(site.authReads()).toBeGreaterThan(delayed)
          release()
          await flush()
          expect(profile.data()).toBe(shown)
          expect(profile.offer()).toBeUndefined()
        }))
    }
  }

  it("keeps the refresh fenced at the snapshot publication microtask boundary", () =>
    run(async (profile, site) => {
      site.account.legacy = true
      profile.refresh()
      await flush()
      expect(profile.data()).toBeNull()
      Object.assign(site.account, { signedIn: true, version: "candidate" })
      const lastCandidateRead = site.authReads() + 3
      const candidate = site.deferAuthRead(lastCandidateRead)
      site.event()
      await flush()
      expect(site.authReads()).toBe(lastCandidateRead)

      site.account.managed = { state: "failed", reason: "revocation_pending" }
      const newer = site.deferAuthRead(lastCandidateRead + 1)
      site.event()
      expect(site.authReads()).toBe(lastCandidateRead + 1)
      candidate()
      // Land the event probe as the completed snapshot crosses from the read helper to the publisher.
      for (let turn = 0; turn < 4; turn++) await Promise.resolve()
      newer()
      await flush()
      expect(profile.data()).toBeNull()
      expect(profile.offer()).toBeUndefined()
    }))

  it("keeps a signed-in snapshot fenced when an inactive observation lands at its publication boundary", () =>
    run(async (profile, site) => {
      site.account.legacy = true
      profile.refresh()
      await flush()
      expect(profile.data()).toBeNull()
      Object.assign(site.account, { signedIn: true, version: "candidate" })
      const lastCandidateRead = site.authReads() + 3
      const candidate = site.deferAuthRead(lastCandidateRead)
      site.event()
      await flush()
      expect(site.authReads()).toBe(lastCandidateRead)

      // The candidate read already captured the signed-in account; this newer observation says it is inactive.
      site.account.managed = { state: "failed", reason: "inactive" }
      const newer = site.deferAuthRead(lastCandidateRead + 1)
      site.event()
      expect(site.authReads()).toBe(lastCandidateRead + 1)
      candidate()
      // Land the observation as the completed snapshot crosses from the read helper to the publisher.
      for (let turn = 0; turn < 4; turn++) await Promise.resolve()
      newer()
      await flush()
      expect(profile.data()).toBeNull()
      expect(profile.offer()).toBeUndefined()
    }))

  it("fences a signed-in snapshot when an older inactive probe answers before a later probe", () =>
    run(async (profile, site) => {
      site.account.legacy = true
      profile.refresh()
      await flush()
      expect(profile.data()).toBeNull()
      Object.assign(site.account, { signedIn: true, version: "candidate" })
      const lastCandidateRead = site.authReads() + 3
      const candidate = site.deferAuthRead(lastCandidateRead)
      site.event()
      await flush()
      expect(site.authReads()).toBe(lastCandidateRead)

      // Probe A observes the inactive account while probe B is already started but still unanswered.
      site.account.managed = { state: "failed", reason: "inactive" }
      const firstProbe = lastCandidateRead + 1
      const inactive = site.deferAuthRead(firstProbe)
      site.event()
      site.account.managed = undefined
      Object.assign(site.account, { signedIn: true, version: "external" })
      const secondProbe = firstProbe + 1
      const external = site.deferAuthRead(secondProbe)
      site.event()
      expect(site.authReads()).toBe(secondProbe)

      inactive()
      await flush()
      expect(profile.data()).toBeNull()
      candidate()
      await flush()
      expect(profile.data()).toBeNull()
      external()
      await flush()
      expect(profile.data()?.profile.accountVersion).toBe("external")
      expect(profile.offer()).toBeUndefined()
    }))

  it("keeps a later inactive probe able to fence the refresh an earlier probe started", () =>
    run(async (profile, site) => {
      profile.refresh()
      await flush()
      expect(profile.data()).toBeNull()
      // An ordinary legacy account: the refresh this probe starts can complete its whole snapshot.
      Object.assign(site.account, { signedIn: true })
      const firstProbe = site.authReads() + 1
      const replacement = site.deferAuthRead(firstProbe)
      site.event()
      const secondProbe = firstProbe + 1
      const inactive = site.deferLazyAuthRead(secondProbe)
      site.event()
      expect(site.authReads()).toBe(secondProbe)
      // The refresh starts only after the first probe applies, and stops on its last status read.
      const lastRefreshRead = secondProbe + 2
      const publish = site.deferAuthRead(lastRefreshRead)

      replacement()
      await flush()
      expect(site.authReads()).toBe(lastRefreshRead)

      site.account.legacy = true
      site.account.managed = { state: "failed", reason: "inactive" }
      inactive()
      await flush()
      publish()
      await flush()
      expect(profile.data()).toBeNull()
    }))

  it("keeps an explicit refresh authoritative over a probe dispatched before it", () =>
    run(async (profile, site) => {
      profile.refresh()
      await flush()
      expect(profile.data()).toBeNull()
      Object.assign(site.account, { signedIn: true })
      const probeRead = site.authReads() + 1
      const inactive = site.deferLazyAuthRead(probeRead)
      site.event()
      expect(site.authReads()).toBe(probeRead)
      // The explicit refresh reads the signed-in account and stops on its last status read.
      const lastRefreshRead = probeRead + 2
      const publish = site.deferAuthRead(lastRefreshRead)
      profile.refresh()
      await flush()
      expect(site.authReads()).toBe(lastRefreshRead)

      site.account.legacy = true
      site.account.managed = { state: "failed", reason: "inactive" }
      inactive()
      await flush()
      publish()
      await flush()
      expect(profile.data()?.profile.email).toBe("dev@example.test")
    }))

  for (const failure of ["rejected", "timed out"] as const) {
    it(`recovers an exact late attempt after its first release ${failure}`, () =>
      run(async (profile, site) => {
        site.account.legacy = true
        const reveal = site.deferConnect()
        profile.refresh()
        await flush()
        profile.reconnect(profile.offer()!)
        await flush()
        const flow = profile.auth()
        if (flow.status !== "initiating") throw new Error("Expected the connect in flight")
        profile.cancel(flow.flow)
        expect(profile.auth().status).toBe("stopping-connect")
        profile.retry(flow.flow)
        expect(site.connectCalls()).toBe(1)

        const deadline = new AbortController()
        const timeout = spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal)
        try {
          site.statuses.set("attempt-1", held)
          reveal()
          await flush()
          expect(site.cancels.map((request) => request.attemptID)).toEqual(["attempt-1"])
          if (failure === "timed out") deadline.abort(new Error("Timed out"))
          else site.cancels[0]!.reject(new Error("Connection lost"))
          await flush()
          const settlement = profile.auth()
          if (settlement.status !== "settling") throw new Error("Expected recoverable exact settlement")
          expect(settlement).toMatchObject({ step: "ready", attemptID: "attempt-1" })
          profile.releaseSettlement(settlement)
          await flush()
          expect(site.cancels.map((request) => request.attemptID)).toEqual(["attempt-1", "attempt-1"])
          site.cancels[1]!.resolve()
          await flush()
          expect(profile.auth()).toMatchObject({ status: "cancelled", attemptID: "attempt-1" })
          expect(site.connectCalls()).toBe(1)
          // The bounded release settled, so Try Again is not left waiting on it.
          profile.retry(flow.flow)
          await flush()
          expect(site.connectCalls()).toBe(2)
          expect(profile.auth()).toMatchObject({ status: "pending", attemptID: "attempt-2" })
        } finally {
          timeout.mockRestore()
        }
      }))
  }

  it("keeps a reconnect's exact attempt when its status poll fails in transport", () =>
    run(async (profile, site) => {
      site.account.legacy = true
      site.statuses.set("attempt-1", new TypeError("connection lost"))
      profile.refresh()
      await flush()
      profile.reconnect(profile.offer()!)
      await flush()
      const settlement = profile.auth()
      if (settlement.status !== "settling")
        throw new Error(`Expected a recoverable settlement, got ${settlement.status}`)
      expect(settlement).toMatchObject({ attemptID: "attempt-1", reason: "recover", step: "ready" })
      // A transport failure releases nothing: the exact ID stays actionable.
      expect(site.cancels).toHaveLength(0)

      profile.releaseSettlement(settlement)
      await flush()
      expect(site.cancels.map(({ attemptID }) => attemptID)).toEqual(["attempt-1"])
      site.statuses.set("attempt-1", missingAttempt("attempt-1"))
      site.cancels[0]!.resolve()
      await flush()
      expect(profile.auth()).toMatchObject({ status: "cancelled", attemptID: "attempt-1" })
    }))

  it("restores a reconnect's Confirm card after a transient poll error", () =>
    run(async (profile, site) => {
      site.account.legacy = true
      site.statuses.set("attempt-1", new TypeError("connection lost"))
      profile.refresh()
      await flush()
      profile.reconnect(profile.offer()!)
      await flush()
      const recovered = profile.auth()
      if (recovered.status !== "settling") throw new Error(`Expected a recoverable settlement, got ${recovered.status}`)
      expect(recovered).toMatchObject({ reason: "recover", attemptID: "attempt-1", step: "ready" })

      site.statuses.set("attempt-1", held)
      profile.checkSettlement(recovered)
      await flush()
      expect(profile.auth()).toMatchObject({
        status: "held",
        attemptID: "attempt-1",
        confirmation: { email: "dev@example.test" },
      })
    }))

  it("restores the pending card and its poll after a transient poll error", () =>
    run(async (profile, site) => {
      site.account.legacy = true
      site.statuses.set("attempt-1", new TypeError("connection lost"))
      profile.refresh()
      await flush()
      profile.reconnect(profile.offer()!)
      await flush()
      const recovered = profile.auth()
      if (recovered.status !== "settling") throw new Error(`Expected a recoverable settlement, got ${recovered.status}`)
      expect(recovered).toMatchObject({ reason: "recover", attemptID: "attempt-1" })
      expect(recovered.challenge).toMatchObject({ code: "ABCD-1234" })

      site.statuses.set("attempt-1", { status: "pending", time })
      const reads = site.statusReads()
      const pollTimers: Array<() => void> = []
      const originalTimeout = globalThis.setTimeout
      // Replace only the store's one-second poll, so the resumed attempt can be advanced deterministically.
      globalThis.setTimeout = ((fn: () => void, delay?: number) => {
        if (delay !== 1_000) return originalTimeout(fn, delay)
        pollTimers.push(fn)
        return originalTimeout(() => undefined, 0)
      }) as typeof setTimeout
      try {
        profile.checkSettlement(recovered)
        await flush()
        expect(profile.auth()).toMatchObject({
          status: "pending",
          attemptID: "attempt-1",
          challenge: { code: "ABCD-1234" },
        })
        // The exact read that recovered the attempt, then a normal poll one second later.
        expect(site.statusReads()).toBe(reads + 1)
        expect(pollTimers).toHaveLength(1)
        for (const fire of pollTimers.splice(0)) fire()
        await flush()
        expect(site.statusReads()).toBe(reads + 2)
      } finally {
        globalThis.setTimeout = originalTimeout
      }
    }))

  it("keeps an attempt's absolute deadline through a transient recovery", () =>
    run(async (profile, site) => {
      const opened = Date.now()
      let elapsed = 0
      const now = spyOn(Date, "now").mockImplementation(() => opened + elapsed)
      try {
        site.account.legacy = true
        site.statuses.set("attempt-1", new TypeError("connection lost"))
        profile.refresh()
        await flush()
        profile.reconnect(profile.offer()!)
        await flush()
        const recovered = profile.auth()
        if (recovered.status !== "settling")
          throw new Error(`Expected a recoverable settlement, got ${recovered.status}`)
        const deadline = recovered.challenge?.expires
        expect(deadline).toBe(opened + 600_000)

        elapsed = 300_000
        site.statuses.set("attempt-1", { status: "pending", time })
        profile.checkSettlement(recovered)
        await flush()
        const resumed = profile.auth()
        if (resumed.status !== "pending") throw new Error(`Expected the pending card, got ${resumed.status}`)
        // The card derives the remaining time from this absolute deadline, not a fresh full interval.
        expect(resumed.challenge.expires).toBe(deadline)
      } finally {
        now.mockRestore()
      }
    }))

  for (const outcome of ["failed", "missing"] as const) {
    it(`reports a recovered ${outcome} attempt as a refusal, not a cancellation`, () =>
      run(async (profile, site) => {
        site.account.legacy = true
        site.statuses.set("attempt-1", new TypeError("connection lost"))
        profile.refresh()
        await flush()
        profile.reconnect(profile.offer()!)
        await flush()
        const recovered = profile.auth()
        if (recovered.status !== "settling")
          throw new Error(`Expected a recoverable settlement, got ${recovered.status}`)

        site.statuses.set(
          "attempt-1",
          outcome === "failed" ? { status: "failed", message: "denied", time } : missingAttempt("attempt-1"),
        )
        profile.checkSettlement(recovered)
        await flush()
        expect(profile.auth()).toMatchObject({ status: "error", mode: "reconnect" })
      }))
  }

  it("lets the user leave a cancelled connect that never names its attempt, then releases the late ID", () =>
    run(async (profile, site) => {
      site.account.legacy = true
      const reveal = site.deferConnect()
      profile.refresh()
      await flush()
      profile.reconnect(profile.offer()!)
      await flush()
      const flow = profile.auth()
      if (flow.status !== "initiating") throw new Error("Expected the connect in flight")
      profile.cancel(flow.flow)
      expect(profile.auth().status).toBe("stopping-connect")
      profile.dismissReconnect(flow.flow)
      expect(profile.auth().status).toBe("idle")
      await flush()

      site.statuses.set("attempt-1", held)
      reveal()
      await flush()
      // The late ID is released exactly, and the UI never claims the stop was confirmed.
      expect(site.cancels.map(({ attemptID }) => attemptID)).toEqual(["attempt-1"])
      expect(profile.auth().status).toBe("idle")
    }))

  it("keeps a manual balance refresh valid across same-version catalog activity", () =>
    run(async (profile, site) => {
      Object.assign(site.account, { legacy: true, signedIn: true, version: "same", balance: 17 })
      profile.refresh()
      await flush()
      expect(profile.data()?.balance?.balance).toBe(17)
      const delayed = site.authReads() + 2
      const release = site.deferAuthRead(delayed)
      site.account.balance = 23
      profile.refresh()
      await flush()
      expect(site.authReads()).toBe(delayed)
      site.event()
      await flush()
      expect(site.authReads()).toBeGreaterThan(delayed)
      release()
      await flush()
      expect(profile.data()?.profile.accountVersion).toBe("same")
      expect(profile.data()?.balance?.balance).toBe(23)
    }))

  it("observes a retained offer only while visible, without a provider event", () =>
    run(async (profile, site) => {
      const offerTimers: Array<() => void> = []
      const originalTimeout = globalThis.setTimeout
      // Replace only the store's offer poll, so unrelated process timers cannot perturb the test.
      globalThis.setTimeout = ((fn: () => void, delay?: number) => {
        if (delay !== 2_000) return originalTimeout(fn, delay)
        offerTimers.push(fn)
        return originalTimeout(() => undefined, 0)
      }) as typeof setTimeout
      try {
        site.account.legacy = true
        profile.refresh()
        await flush()
        const offer = profile.offer()
        expect(offer).toBeDefined()
        const reads = site.authReads()
        expect(offerTimers).toHaveLength(0)
        profile.setVisible(true)
        await flush()
        expect(site.authReads()).toBe(reads + 1)
        expect(offerTimers).toHaveLength(1)
        expect(profile.offer()).toBe(offer)
        profile.setVisible(false)
        await flush()
        // Time passing while hidden must not read the account again.
        const hidden = site.authReads()
        for (const fire of offerTimers.splice(0)) fire()
        await flush()
        expect(site.authReads()).toBe(hidden)
        profile.setVisible(true)
        await flush()
        expect(site.authReads()).toBe(reads + 2)
        expect(offerTimers).toHaveLength(1)
        site.account.managed = { state: "pending" }
        for (const fire of offerTimers.splice(0)) fire()
        await flush()
        expect(profile.offer()).toBeUndefined()
        expect(profile.data()).toBeNull()
        expect(offerTimers).toHaveLength(1)
        profile.setVisible(false)
        site.account.managed = undefined
        Object.assign(site.account, { signedIn: true, version: "external" })
        // A callback left over from the hidden window must not read the account.
        const beforeShow = site.authReads()
        for (const fire of offerTimers.splice(0)) fire()
        await flush()
        expect(site.authReads()).toBe(beforeShow)
        profile.setVisible(true)
        await flush()
        expect(profile.offer()).toBeUndefined()
        expect(profile.data()?.profile.accountVersion).toBe("external")
        expect(site.connectCalls()).toBe(0)
        expect(offerTimers).toHaveLength(0)
      } finally {
        globalThis.setTimeout = originalTimeout
      }
    }))

  it("withdraws a shown reconnect status together with its offer", () =>
    run(async (profile, site) => {
      site.account.legacy = true
      profile.refresh()
      await flush()
      expect(profile.status()).toBe("reconnect")
      expect(profile.offer()).toBeDefined()
      // The account moved to a managed transition the offer cannot follow: both the offer and the notice go.
      site.account.managed = { state: "pending" }
      site.event()
      await flush()
      expect(profile.offer()).toBeUndefined()
      expect(profile.status()).toBeUndefined()
    }))

  it("starts the reconnect preflight without an offer", () =>
    run(async (profile, site) => {
      site.account.legacy = true
      profile.refresh()
      await flush()
      expect(profile.status()).toBe("reconnect")
      profile.reconnect()
      await flush()
      expect(site.selectors).toEqual([true])
      expect(profile.auth()).toMatchObject({ status: "pending", mode: "reconnect" })
    }))

  it("never turns the reconnect fallback into a plain login", () =>
    run(async (profile, site) => {
      profile.refresh()
      await flush()
      expect(profile.status()).toBeUndefined()
      profile.reconnect()
      await flush()
      expect(site.connectCalls()).toBe(0)
      expect(profile.auth()).toMatchObject({ status: "error", mode: "reconnect" })
    }))

  for (const managed of [
    { state: "signed_out" },
    { state: "failed", reason: "revocation_pending" },
    { state: "failed", reason: "inactive" },
  ] as const) {
    it(`does not offer or start reconnect for ${managed.state === "failed" ? managed.reason : "uncertified absence"}`, () =>
      run(async (profile, site) => {
        site.account.legacy = true
        profile.refresh()
        await flush()
        const prior = profile.offer()
        if (prior === undefined) throw new Error("Missing initial offer")
        site.account.managed = managed
        profile.reconnect(prior)
        await flush()
        expect(site.selectors).toEqual([])
        const phase = profile.auth()
        if (phase.status === "error") profile.dismissReconnect(phase.flow)
        await flush()
        expect(profile.offer()).toBeUndefined()
        profile.login()
        await flush()
        expect(site.selectors).toEqual([])
      }))
  }

  it("leaves a held guided attempt intact on a sidebar Sign In", () =>
    run(async (profile, site) => {
      const phase = await enroll(profile, site)
      profile.login()
      await flush()
      expect(profile.auth()).toBe(phase)
      expect(site.cancels).toEqual([])
      expect(site.selectors).toEqual([true])
    }))

  it("reconciles successful exact Confirm when Cancel races its response", () =>
    run(async (profile, site) => {
      const phase = await enroll(profile, site)
      const approval = Promise.withResolvers<{ confirmationRequired: false }>()
      site.setConfirm(() => approval.promise)
      profile.confirm(phase)
      profile.cancel(phase.flow, phase.attemptID)
      expect(profile.auth().status).not.toBe("cancelled")
      site.statuses.set(phase.attemptID, { status: "pending", time })
      const deletion = site.cancels[0]
      if (!deletion) throw new Error("Expected exact Cancel")
      deletion.reject(new TypeError("lost cancel response"))
      await flush()
      expect(profile.auth()).toMatchObject({ status: "settling", attemptID: phase.attemptID })
      site.account.signedIn = true
      site.account.version = "committed"
      approval.resolve({ confirmationRequired: false })
      await flush()
      expect(profile.auth().status).toBe("idle")
      expect(profile.data()?.profile.accountVersion).toBe("committed")
      expect(site.cancels.map(({ attemptID }) => attemptID)).toEqual([phase.attemptID])
    }))

  it("uses only exact GET to check an unresolved Cancel, then learns that Confirm committed", () =>
    run(async (profile, site) => {
      const phase = await enroll(profile, site)
      const approval = Promise.withResolvers<void>()
      site.setConfirm(() => approval.promise)
      profile.confirm(phase)
      profile.cancel(phase.flow, phase.attemptID)
      site.statuses.set(phase.attemptID, { status: "pending", time })
      const deletion = site.cancels[0]
      if (!deletion) throw new Error("Expected exact Cancel")
      deletion.reject(new TypeError("drop DELETE"))
      await flush()
      const check = profile.auth()
      if (check.status !== "settling" || check.step !== "ready") throw new Error("Expected exact status recovery")
      Object.assign(site.account, { signedIn: true, version: "independent-account" })
      profile.checkSettlement(check)
      await flush()
      expect(profile.data()).toBeNull()
      const again = profile.auth()
      if (again.status !== "settling" || again.step !== "ready") throw new Error("Expected unresolved exact status")
      expect(again.attemptID).toBe(phase.attemptID)
      site.statuses.set(phase.attemptID, { status: "complete", time })
      profile.checkSettlement(again)
      await flush()
      expect(profile.auth().status).toBe("idle")
      expect(profile.data()?.profile.accountVersion).toBe("independent-account")
      expect(site.confirms).toEqual([phase.attemptID])
      expect(site.cancels.map(({ attemptID }) => attemptID)).toEqual([phase.attemptID])
      approval.reject(new TypeError("drop Confirm"))
    }))

  it("releases an exact hold on close while its recovery GET is still in flight", () =>
    run(async (profile, site, close) => {
      const phase = await enroll(profile, site)
      profile.cancel(phase.flow, phase.attemptID)
      site.cancels[0]?.reject(new TypeError("drop DELETE before dispatch"))
      await flush()
      const check = profile.auth()
      if (check.status !== "settling") throw new Error("Expected exact recovery")
      const releaseGet = site.deferExactStatus()
      profile.checkSettlement(check)
      await flush()
      expect(site.cancels.map(({ attemptID }) => attemptID)).toEqual([phase.attemptID])
      close()
      expect(site.cancels.map(({ attemptID }) => attemptID)).toEqual([phase.attemptID, phase.attemptID])
      site.cancels[1]?.resolve()
      releaseGet()
    }))

  it("leaves checking-cleanup and offers the way back when the readiness read cannot answer", () =>
    run(async (profile, site) => {
      const phase = await enroll(profile, site)
      site.statuses.set(phase.attemptID, missingAttempt(phase.attemptID))
      const unresolved = site.deferAuthRead(site.authReads() + 1)
      const expiry = new AbortController()
      expiry.abort()
      const timeout = spyOn(AbortSignal, "timeout").mockReturnValue(expiry.signal)
      try {
        profile.cancel(phase.flow, phase.attemptID)
        await flush()
        site.cancels[0]!.resolve()
        await flush()
        expect(profile.auth()).toMatchObject({ status: "settling", step: "cleanup" })
        // The panel keeps an exit instead of staying in the bounded readiness read.
        profile.dismissReconnect(phase.flow)
        expect(profile.auth().status).toBe("idle")
      } finally {
        timeout.mockRestore()
        unresolved()
      }
    }))

  it("keeps Cancel fenced after the exact DELETE and missing GET until managed cleanup settles", () =>
    run(async (profile, site) => {
      const phase = await enroll(profile, site)
      profile.cancel(phase.flow, phase.attemptID)
      site.account.managed = { state: "failed", reason: "revocation_pending" }
      site.cancels[0]?.resolve()
      await flush()
      const cleaning = profile.auth()
      if (cleaning.status !== "settling") throw new Error("Exact cancellation did not finish managed cleanup")
      profile.retry(phase.flow)
      await flush()
      expect(site.selectors).toEqual([true])
      site.account.managed = { state: "signed_out", version: null }
      profile.checkSettlement(cleaning)
      await flush()
      expect(profile.auth().status).toBe("cancelled")
      expect(site.cancels.map(({ attemptID }) => attemptID)).toEqual([phase.attemptID])
    }))

  it("waits for exact expired hold release before enabling Try Again", () =>
    run(async (profile, site) => {
      const phase = await enroll(profile, site)
      site.setConfirm(async () => {
        site.statuses.set(phase.attemptID, new Error("transport unavailable"))
        throw new TypeError("lost confirm response")
      })
      profile.confirm(phase)
      await flush()
      const check = profile.auth()
      if (check.status !== "held" || check.retry !== "status") throw new Error("Expected Check status")
      site.statuses.set(phase.attemptID, { status: "expired", time })
      profile.confirm(check)
      await flush()
      expect(site.cancels.map(({ attemptID }) => attemptID)).toEqual([phase.attemptID])
      expect(profile.auth()).toMatchObject({ status: "settling", attemptID: phase.attemptID })
      profile.retry(phase.flow)
      expect(site.selectors).toEqual([true])
      site.account.managed = { state: "failed", reason: "revocation_pending" }
      site.cancels[0]?.resolve()
      await flush()
      const cleaning = profile.auth()
      if (cleaning.status !== "settling") throw new Error("Exact expiry did not finish managed cleanup")
      profile.retry(phase.flow)
      await flush()
      expect(site.selectors).toEqual([true])
      site.account.managed = { state: "signed_out", version: null }
      profile.checkSettlement(cleaning)
      await flush()
      expect(profile.auth().status).toBe("error")
      profile.retry(phase.flow)
      await flush()
      expect(site.selectors).toEqual([true, true])
    }))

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
      profile.confirm(original)
      await flush()
      const check = profile.auth()
      if (check.status !== "held" || check.retry !== "status") throw new Error("Expected Check status")
      site.statuses.set(original.attemptID, held)
      profile.confirm(check)
      await flush()
      expect(profile.auth()).toMatchObject({ status: "held", attemptID: original.attemptID, retry: "confirm" })
      expect(site.confirms).toEqual([original.attemptID])
      profile.confirm(check)
      await flush()
      expect(site.confirms).toEqual([original.attemptID])
      const retry = profile.auth()
      if (retry.status !== "held") throw new Error("Expected exact hold")
      profile.confirm(retry)
      expect(site.confirms).toEqual([original.attemptID, original.attemptID])
    }))

  it("keeps the original held ID for Retry and Cancel when the confirm response is lost", () =>
    run(async (profile, site) => {
      const original = await enroll(profile, site)
      site.setConfirm(async () => {
        throw new TypeError("lost confirm response")
      })
      profile.confirm(original)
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
        site.statuses.set(original.attemptID, missingAttempt(original.attemptID))
        throw new TypeError("lost confirm response")
      })
      profile.confirm(original)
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
      profile.confirm(original)
      profile.confirm(original)
      profile.cancel(original.flow, original.attemptID)
      expect(profile.auth().status).toBe("settling")
      site.statuses.set("attempt-2", held)
      profile.retry(original.flow)
      await flush()
      expect(site.selectors).toEqual([true])
      site.cancels[0].resolve()
      await flush()
      expect(profile.auth().status).toBe("cancelled")
      profile.retry(original.flow)
      await flush()
      const next = profile.auth()
      if (next.status !== "held") throw new Error("Replacement did not reach its own hold")
      profile.confirm(original)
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
        profile.confirm(original)
        await flush()
        expect(profile.auth()).toEqual({ status: "idle" })
        expect(profile.offer()).toBeUndefined()
        expect(profile.status()).toBe(unavailable ? "unavailable" : undefined)
        expect(profile.data()?.profile.accountVersion).toBe(unavailable ? undefined : "replacement-same-email")
      }))
  }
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
  it("chains into organization.start once when login completes with a pending SSO organization", () =>
    run(async (profile, site) => {
      const ssoOrg = "11111111-aaaa-3333-bbbb-555555555555"
      site.account.organizations = [{ id: ssoOrg, name: "Acme Corp" }]
      // Opening the panel while already signed in (even with pendingOrganizationID) never auto-chains an SSO switch.
      site.account.signedIn = true
      site.account.version = "v-existing"
      site.account.pendingOrganizationID = ssoOrg
      profile.refresh()
      await flush()
      expect(profile.data()?.profile.organizationID).toBeNull()
      expect(site.orgStarts).toEqual([])

      // Sign out, then complete device login where the server reports a remembered SSO org still needing approval.
      site.account.signedIn = false
      site.account.version = undefined
      site.account.pendingOrganizationID = undefined
      site.account.managed = { state: "signed_out", version: null }
      profile.refresh()
      await flush()

      site.statuses.set("attempt-1", { status: "complete", time })
      site.account.signedIn = true
      site.account.managed = undefined
      site.account.version = "v-login"
      site.account.pendingOrganizationID = ssoOrg
      profile.login()
      await flush()
      expect(site.orgStarts).toEqual([ssoOrg])
      expect(profile.data()?.profile.organizationID).toBe(ssoOrg)

      // Subsequent manual refreshes never re-trigger the post-login chain even if pendingOrganizationID reappears.
      site.account.organizationID = null
      site.account.pendingOrganizationID = ssoOrg
      profile.refresh()
      await flush()
      expect(site.orgStarts).toEqual([ssoOrg])
    }))
})

describe("selectKiloOAuthMethod", () => {
  const kilo = (methods: Array<{ id: string; type: "oauth"; label: string }>) => [{ id: "kilo", methods }]

  it("prefers device even when loopback is listed first", () => {
    const list = kilo([
      { id: "loopback", type: "oauth", label: "Kilo Gateway (Browser Sign-In)" },
      { id: "device", type: "oauth", label: "Kilo Gateway (Device Authorization)" },
    ])
    expect(selectKiloOAuthMethod(list, "login")?.id).toBe("device")
    expect(selectKiloOAuthMethod(list, "reconnect")?.id).toBe("device")
  })

  it("falls back to the first OAuth method on login only, and fails closed on reconnect when device is absent", () => {
    const list = kilo([{ id: "custom-oauth", type: "oauth", label: "Custom" }])
    expect(selectKiloOAuthMethod(list, "login")?.id).toBe("custom-oauth")
    expect(selectKiloOAuthMethod(list, "reconnect")).toBeUndefined()
  })
})

describe("confirmationCode", () => {
  it("extracts device codes from standard and legacy instructions and hides browser sign-in prose", () => {
    expect(confirmationCode("Enter code: BCDF-GHJK")).toBe("BCDF-GHJK")
    expect(confirmationCode("Confirm code matches: NZYC-4FHF")).toBe("NZYC-4FHF")
    expect(confirmationCode("Open https://auth.kilo.ai/device and enter code: BCDF-GHJK")).toBe("BCDF-GHJK")
    expect(confirmationCode("ABCD-1234")).toBe("ABCD-1234")
    expect(confirmationCode("Complete sign-in in your browser.")).toBe("")
    expect(confirmationCode("Open the link in your browser to authorize.")).toBe("")
    expect(confirmationCode("   ")).toBe("")
    expect(confirmationCode(undefined)).toBe("")
  })
})
