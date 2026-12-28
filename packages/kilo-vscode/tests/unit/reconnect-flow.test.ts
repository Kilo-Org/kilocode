import { describe, expect, spyOn, test } from "bun:test"
import {
  createReconnect,
  failureReason,
  readCompletion,
  reconnectRefusal,
  type ReconnectChallenge,
  type ReconnectFlow,
  type ReconnectTransport,
} from "../../src/kilo-provider/handlers/reconnect"
import {
  beginReconnect,
  accountCurrent,
  nameReconnectAttempt,
  endReconnect,
  claimAccount,
} from "../../src/kilo-provider/account-generation"

function failure(name: string, data: Record<string, unknown>) {
  return new Error(name, { cause: { status: 409, body: { name: "BadRequest", data } } })
}

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
}

function deferred<T>(): Deferred<T> {
  const { promise, resolve } = Promise.withResolvers<T>()
  return { promise, resolve }
}

interface Standin {
  flow: ReconnectFlow
  started: number[]
  completed: (string | undefined)[]
  confirmed: string[]
  cancelled: (string | undefined)[]
  posted: unknown[]
  committed: number[]
  versions: string[]
  emails: string[]
  reconciled: string[]
  callbackEntered: Promise<void>
  statusEntered: Promise<void>
  availabilityRefreshed: Promise<void>
}

function standin(options: {
  refuseCommit?: boolean
  completion?: unknown
  completeError?: unknown
  confirmError?: unknown
  loseInitialResponse?: boolean
  loseProof?: boolean
  lifetimeMs?: number
  sharedPhase?: boolean
  hold?: {
    start?: Deferred<ReconnectChallenge>
    complete?: Deferred<unknown>
    confirm?: Deferred<void>
    cancel?: Deferred<void>
    status?: Deferred<unknown>
  }
}): Standin {
  const started: number[] = []
  const completed: (string | undefined)[] = []
  const confirmed: string[] = []
  const cancelled: (string | undefined)[] = []
  const callbackEntered = deferred<void>()
  const statusEntered = deferred<void>()
  const availabilityRefreshed = deferred<void>()
  const transport: ReconnectTransport = {
    start: async () => {
      started.push(started.length + 1)
      if (options.hold?.start) return options.hold.start.promise
      return {
        attemptID: "attempt-1",
        verificationUrl: "https://example.test",
        expiresAt: Date.now() + (options.lifetimeMs ?? 600_000),
      }
    },
    complete: async (attemptID) => {
      completed.push(attemptID)
      callbackEntered.resolve()
      if (options.completeError) throw options.completeError
      if (options.loseProof && completed.length > 1) throw new Error("proof response lost")
      if (options.loseInitialResponse && completed.length === 1) throw new Error("initial response lost")
      if (options.hold?.complete) return options.hold.complete.promise
      // The CLI's replay answers for the state it is in now: once confirm committed, the terminal projection.
      if (confirmedYet) return PROJECTION
      return options.completion ?? true
    },
    confirm: async (attemptID) => {
      confirmed.push(attemptID)
      if (options.confirmError) throw options.confirmError
      if (options.hold?.confirm) await options.hold.confirm.promise
      confirmedYet = true
    },
    cancel: async (attemptID) => {
      cancelled.push(attemptID)
      if (options.hold?.cancel) await options.hold.cancel.promise
    },
    status: async () => {
      statusEntered.resolve()
      return options.hold?.status?.promise ?? { state: "signed_in", uts: { state: "signed_in", version: "v-1" } }
    },
  }
  const posted: unknown[] = []
  const committed: number[] = []
  const versions: string[] = []
  const emails: string[] = []
  const reconciled: string[] = []
  let confirmedYet = false
  const flow = createReconnect(
    transport,
    {
      post: (message) => posted.push(message),
      refreshAvailability: () => availabilityRefreshed.resolve(),
      reconcile: () => {
        reconciled.push("failure")
      },
      commit: async (_attemptID, version, email) => {
        versions.push(version)
        emails.push(email ?? "")
        if (options.refuseCommit) return "cancelled"
        committed.push(committed.length + 1)
        return "published"
      },
    },
    options.sharedPhase
      ? {
          begin: beginReconnect,
          current: accountCurrent,
          named: nameReconnectAttempt,
          end: endReconnect,
        }
      : undefined,
  )
  return {
    flow,
    started,
    completed,
    confirmed,
    cancelled,
    posted,
    committed,
    versions,
    emails,
    reconciled,
    callbackEntered: callbackEntered.promise,
    statusEntered: statusEntered.promise,
    availabilityRefreshed: availabilityRefreshed.promise,
  }
}

function types(posted: unknown[]) {
  return posted.map((message) =>
    typeof message === "object" && message !== null && "type" in message ? message.type : "",
  )
}

const PROJECTION = {
  displayName: "Igor",
  account: { id: "sub-1", email: "igor@example.test", name: "Igor" },
  confirmationRequired: false,
}

const HELD = {
  displayName: "Igor",
  account: { id: "sub-1", email: "igor@example.test", name: "Igor" },
  confirmationRequired: true,
}

describe("Reconnect Kilo keeps the same account", () => {
  test("a verified prior account reconnects and publishes once", async () => {
    const site = standin({ completion: PROJECTION })
    await site.flow.start()

    expect(site.started).toHaveLength(1)
    expect(site.completed[0]).toBe("attempt-1") // later entries are the proof replay
    expect(site.committed).toHaveLength(1)
    expect(types(site.posted)).toEqual(["deviceAuthStarted", "deviceAuthComplete"])
    expect(site.posted[0]).toMatchObject({ kind: "reconnect", verificationUrl: "https://example.test" })
  })

  test("a legacy boolean answer is refused, never published as ordinary sign-in", async () => {
    const site = standin({ completion: true })
    await site.flow.start()
    expect(site.committed).toHaveLength(0)
    expect(site.cancelled).toEqual(["attempt-1"])
    expect(types(site.posted)).toEqual(["deviceAuthStarted", "deviceAuthFailed"])
    expect(site.posted[1]).toMatchObject({ reason: "not_available_in_this_mode" })
  })

  test("an unknown prior account shows the verified identity and publishes only after approval", async () => {
    const site = standin({ completion: HELD })
    await site.flow.start()

    expect(site.committed).toHaveLength(0)
    expect(types(site.posted)).toEqual(["deviceAuthStarted", "reconnectConfirmRequired"])
    expect(site.posted[1]).toMatchObject({
      account: { email: "igor@example.test", name: "Igor" },
      displayName: "Igor",
    })

    await site.flow.confirm("attempt-1")

    expect(site.confirmed).toEqual(["attempt-1"])
    expect(site.committed).toHaveLength(1)
    expect(types(site.posted)).toEqual(["deviceAuthStarted", "reconnectConfirmRequired", "deviceAuthComplete"])
  })

  test("a known mismatch stays failed and publishes nothing", async () => {
    const site = standin({ completeError: failure("AccountError", { reason: "account_mismatch" }) })
    await site.flow.start()

    expect(site.committed).toHaveLength(0)
    expect(types(site.posted)).toEqual(["deviceAuthStarted", "deviceAuthFailed"])
    expect(site.posted[1]).toMatchObject({ reason: "account_mismatch" })
    const failed = site.posted[1]
    expect(typeof failed === "object" && failed !== null && "error" in failed ? failed.error : "").toContain(
      "does not match",
    )
  })

  test("cancel while the CLI holds the grant revokes it and publishes nothing", async () => {
    const site = standin({ completion: HELD })
    await site.flow.start()

    site.flow.cancel()
    await site.flow.confirm("attempt-1")

    expect(site.cancelled).toEqual(["attempt-1"])
    expect(site.confirmed).toEqual([])
    expect(site.committed).toHaveLength(0)
    expect(types(site.posted)).toEqual(["deviceAuthStarted", "reconnectConfirmRequired", "deviceAuthCancelled"])
  })

  test("cancel ends the exact attempt and a callback that lands later publishes nothing", async () => {
    const complete = deferred<unknown>()
    const site = standin({ hold: { complete } })
    const running = site.flow.start()
    await site.callbackEntered

    site.flow.cancel()
    complete.resolve(PROJECTION)
    await running

    expect(site.cancelled).toEqual(["attempt-1"])
    expect(site.committed).toHaveLength(0)
    expect(types(site.posted)).toEqual(["deviceAuthStarted", "deviceAuthCancelled"])
  })

  test("a cancel during the start request cancels the attempt it later names", async () => {
    const hold = deferred<ReconnectChallenge>()
    const site = standin({ hold: { start: hold } })
    const running = site.flow.start()

    site.flow.cancel()
    hold.resolve({
      attemptID: "attempt-late",
      verificationUrl: "https://example.test",
      expiresAt: Date.now() + 600_000,
    })
    await running

    expect(site.cancelled).toEqual(["attempt-late"])
    expect(types(site.posted)).toEqual(["deviceAuthCancelled"])
    expect(site.committed).toHaveLength(0)
  })

  test("an authorize timed out by the host still cancels the exact ID when its response arrives", async () => {
    const start = deferred<ReconnectChallenge>()
    const site = standin({ hold: { start } })
    const schedule = globalThis.setTimeout
    const deadline = spyOn(globalThis, "setTimeout").mockImplementation((callback) => schedule(callback, 0))
    let running: Promise<void>
    try {
      running = site.flow.start()
    } finally {
      deadline.mockRestore()
    }
    await running
    expect(types(site.posted)).toEqual(["deviceAuthFailed"])
    start.resolve({
      attemptID: "attempt-late",
      verificationUrl: "https://example.test",
      expiresAt: Date.now() + 600_000,
    })
    await site.availabilityRefreshed
    expect(site.cancelled).toEqual(["attempt-late"])
    expect(site.completed).toEqual([])
    expect(types(site.posted)).toEqual(["deviceAuthFailed"])
  })

  test("a confirm response delivered after exact cancel cannot claim or reopen the chooser", async () => {
    const confirm = deferred<void>()
    const site = standin({ completion: HELD, hold: { confirm } })
    await site.flow.start()
    const confirming = site.flow.confirm("attempt-1")
    expect(site.confirmed).toEqual(["attempt-1"])
    expect(site.flow.cancel("attempt-1")).toBe(true)
    confirm.resolve()
    await confirming
    expect(site.completed).toEqual(["attempt-1"])
    expect(site.committed).toEqual([])
    expect(types(site.posted)).toEqual(["deviceAuthStarted", "reconnectConfirmRequired", "deviceAuthCancelled"])
  })

  test("exact cancel refreshes eligibility only when the held DELETE settles", async () => {
    const cancel = deferred<void>()
    const site = standin({ completion: HELD, hold: { cancel } })
    let refreshed = false
    void site.availabilityRefreshed.then(() => {
      refreshed = true
    })
    await site.flow.start()
    expect(site.flow.cancel("stale")).toBe(false)
    expect(site.flow.cancel("attempt-1")).toBe(true)
    await Promise.resolve()
    expect(site.cancelled).toEqual(["attempt-1"])
    expect(refreshed).toBe(false)
    cancel.resolve()
    await site.availabilityRefreshed
    expect(refreshed).toBe(true)
  })

  test("an expired authorization never exposes a code or starts a callback", async () => {
    const site = standin({ lifetimeMs: 0 })
    await site.flow.start()
    expect(site.cancelled).toEqual(["attempt-1"])
    expect(site.completed).toEqual([])
    expect(site.committed).toEqual([])
    expect(types(site.posted)).toEqual(["deviceAuthFailed"])
  })

  test("recovers the held chooser after losing the first callback answer", async () => {
    const site = standin({ completion: HELD, loseInitialResponse: true })
    await site.flow.start()
    expect(site.completed).toEqual(["attempt-1", "attempt-1"])
    expect(site.cancelled).toEqual([])
    expect(site.committed).toEqual([])
    expect(site.posted[1]).toMatchObject({ type: "reconnectConfirmRequired", attemptID: "attempt-1" })
    await site.flow.confirm("attempt-1")
    expect(site.committed).toHaveLength(1)
  })

  test("a shared phase change retires the still-owned chooser without approving it", async () => {
    const site = standin({ completion: HELD, sharedPhase: true })
    await site.flow.start()
    claimAccount()
    await site.flow.confirm("attempt-1")
    expect(site.confirmed).toEqual([])
    expect(site.cancelled).toEqual(["attempt-1"])
    expect(site.committed).toEqual([])
    expect(types(site.posted)).toEqual(["deviceAuthStarted", "reconnectConfirmRequired", "deviceAuthCancelled"])
  })

  test.each(["cancel", "supersede"])("%s during the proof status read prevents exact replay", async (transition) => {
    const status = deferred<unknown>()
    const site = standin({ completion: PROJECTION, hold: { status }, sharedPhase: true })
    const running = site.flow.start()
    await site.statusEntered
    if (transition === "cancel") expect(site.flow.cancel("attempt-1")).toBe(true)
    else claimAccount()
    status.resolve({ uts: { state: "signed_in", version: "v-1" } })
    await running
    expect(site.completed).toEqual(["attempt-1"])
    expect(site.committed).toEqual([])
    expect(types(site.posted)).toEqual(["deviceAuthStarted", "deviceAuthCancelled"])
  })

  test("a publication superseded by sign-out settles the card as cancelled, not complete", async () => {
    const posted: unknown[] = []
    let commits = 0
    const flow = createReconnect(
      {
        start: async () => ({
          attemptID: "attempt-1",
          verificationUrl: "https://example.test",
          expiresAt: Date.now() + 600_000,
        }),
        complete: async () => PROJECTION,
        confirm: async () => undefined,
        cancel: async () => undefined,
        status: async () => ({ state: "signed_in", uts: { state: "signed_in", displayName: "Igor", version: "v-1" } }),
      },
      {
        post: (message) => posted.push(message),
        commit: async () => {
          commits++
          return "cancelled"
        },
      },
    )
    await flow.start()

    expect(commits).toBe(1)
    expect(types(posted)).toEqual(["deviceAuthStarted", "deviceAuthCancelled"])
  })

  test("a stale chooser confirms nothing; only the exact held attempt approves", async () => {
    const site = standin({ completion: HELD })
    await site.flow.start()

    await site.flow.confirm("attempt-other")
    expect(site.confirmed).toEqual([])
    expect(types(site.posted)).toEqual(["deviceAuthStarted", "reconnectConfirmRequired"])
    expect(site.posted[1]).toMatchObject({ attemptID: "attempt-1" })

    await site.flow.confirm("attempt-1")
    expect(site.confirmed).toEqual(["attempt-1"])
    expect(site.committed).toHaveLength(1)
  })

  test("an ambiguous confirm failure keeps the exact attempt for Retry and Cancel", async () => {
    const site = standin({ completion: HELD, confirmError: new Error("connection reset") })
    await site.flow.start()

    await site.flow.confirm("attempt-1")

    // The chooser returns for the same attempt, carrying the failure; the handle is not dropped.
    expect(types(site.posted)).toEqual(["deviceAuthStarted", "reconnectConfirmRequired", "reconnectConfirmRequired"])
    expect(site.posted[2]).toMatchObject({ attemptID: "attempt-1", error: "connection reset" })
    expect(site.committed).toHaveLength(0)

    site.flow.cancel("attempt-1")
    expect(site.cancelled).toEqual(["attempt-1"])
  })

  test("the proof token and approved identity are handed to the gate; its refusal settles cancelled", async () => {
    const site = standin({ completion: HELD, refuseCommit: true })
    await site.flow.start()
    await site.flow.confirm("attempt-1")

    expect(site.versions).toEqual(["v-1"])
    expect(site.emails).toEqual(["igor@example.test"])
    expect(site.committed).toHaveLength(0)
    expect(types(site.posted)).toEqual(["deviceAuthStarted", "reconnectConfirmRequired", "deviceAuthCancelled"])
  })

  test("a publication failure after the flow's own claim still ends its card", async () => {
    const posted: unknown[] = []
    const flow = createReconnect(
      {
        start: async () => ({
          attemptID: "attempt-1",
          verificationUrl: "https://example.test",
          expiresAt: Date.now() + 600_000,
        }),
        complete: async () => PROJECTION,
        confirm: async () => undefined,
        cancel: async () => undefined,
        status: async () => ({ state: "signed_in", uts: { state: "signed_in", displayName: "Igor", version: "v-1" } }),
      },
      {
        post: (message) => posted.push(message),
        commit: async () => {
          throw new Error("profile unavailable")
        },
      },
    )
    await flow.start()

    expect(types(posted)).toEqual(["deviceAuthStarted", "deviceAuthFailed"])
    expect(posted[1]).toMatchObject({ error: "profile unavailable" })
  })

  test("a lost proof reply asks the host to reconcile the account it may have committed", async () => {
    const site = standin({ completion: PROJECTION, loseProof: true })
    await site.flow.start()

    expect(types(site.posted)).toEqual(["deviceAuthStarted", "deviceAuthFailed"])
    expect(site.committed).toHaveLength(0)
    expect(site.reconciled).toEqual(["failure"])
  })

  test("a terminal confirm failure drops the attempt instead of stranding its chooser", async () => {
    const site = standin({ completion: HELD, confirmError: failure("AccountError", { reason: "expired" }) })
    await site.flow.start()

    await site.flow.confirm("attempt-1")
    expect(types(site.posted)).toEqual(["deviceAuthStarted", "reconnectConfirmRequired", "deviceAuthFailed"])

    await site.flow.confirm("attempt-1")
    expect(site.confirmed).toEqual(["attempt-1"]) // no second confirm reaches the CLI
  })

  test("a superseded settle does not wipe the replacing flow's attempt handle", async () => {
    const posted: unknown[] = []
    const confirmed: string[] = []
    const commitGate = deferred<boolean>()
    const commitEntered = deferred<void>()
    let starts = 0
    let commits = 0
    const approved = new Set<string>()
    const flow = createReconnect(
      {
        start: async () => ({
          attemptID: `attempt-${++starts}`,
          verificationUrl: "https://example.test",
          expiresAt: Date.now() + 600_000,
        }),
        complete: async (id) => (approved.has(id) ? PROJECTION : HELD),
        confirm: async (attemptID) => {
          confirmed.push(attemptID)
          approved.add(attemptID)
        },
        cancel: async () => undefined,
        status: async () => ({ state: "signed_in", uts: { state: "signed_in", displayName: "Igor", version: "v-1" } }),
      },
      {
        post: (message) => posted.push(message),
        commit: async () => {
          commits++
          commitEntered.resolve()
          return (await (commits === 1 ? commitGate.promise : true)) ? "published" : "cancelled"
        },
      },
    )
    await flow.start()
    const settling = flow.confirm("attempt-1")
    await commitEntered.promise
    await flow.start() // B supersedes A and names its own held attempt
    commitGate.resolve(true)
    await settling

    await flow.confirm("attempt-2")
    expect(confirmed).toEqual(["attempt-1", "attempt-2"])
    expect(commits).toBe(2)
  }, 3_000)
  test("a malformed confirmation is refused, never read as the legacy answer", async () => {
    const held = standin({ completion: { confirmationRequired: true, displayName: "Igor" } })
    await held.flow.start()
    expect(types(held.posted)).toEqual(["deviceAuthStarted", "deviceAuthFailed"])
    expect(held.committed).toHaveLength(0)

    const arbitrary = standin({ completion: { confirmationRequired: "yes", something: 1 } })
    await arbitrary.flow.start()
    expect(types(arbitrary.posted)).toEqual(["deviceAuthStarted", "deviceAuthFailed"])
    expect(arbitrary.committed).toHaveLength(0)
  })

  test("a rate-limited start reports the bounded retry instead of raw text", async () => {
    const site = standin({
      completeError: new Error("rate limited", {
        cause: { status: 429, body: { name: "BadRequest", data: { reason: "rate_limited", retryAfterSeconds: 42 } } },
      }),
    })
    await site.flow.start()

    expect(site.posted[1]).toEqual({ type: "deviceAuthFailed", retryAfterSeconds: 42, reason: "rate_limited" })
  })
})

describe("a reconnect is refused where the CLI cannot honour it", () => {
  test("a legacy CLI without the managed surface is refused instead of falling back to sign-in", () => {
    expect(reconnectRefusal({ authenticated: true, type: "oauth" })).toContain("Update Kilo")
  })

  test("a healthy managed account is refused as already migrated", () => {
    expect(
      reconnectRefusal({ authenticated: true, legacyAccount: true, uts: { state: "signed_in", displayName: "Igor" } }),
    ).toContain("already on the new Kilo sign-in")
  })

  test("a managed account without a legacy credential can reauthorize", () => {
    expect(reconnectRefusal({ authenticated: false, uts: { state: "signed_out" } })).toBeUndefined()
    expect(
      reconnectRefusal({ authenticated: false, legacyAccount: true, uts: { state: "signed_out" } }),
    ).toBeUndefined()
    expect(
      reconnectRefusal({ authenticated: false, legacyAccount: true, uts: { state: "failed", reason: "cancelled" } }),
    ).toBeUndefined()
    expect(
      reconnectRefusal({
        authenticated: false,
        legacyAccount: true,
        uts: { state: "failed", reason: "organization_access_blocked" },
      }),
    ).toBeUndefined()
    for (const reason of ["account_busy", "sign_in_in_progress", "unavailable"]) {
      expect(
        reconnectRefusal({ authenticated: false, legacyAccount: true, uts: { state: "failed", reason } }),
      ).toContain("operation is in progress")
    }
    expect(reconnectRefusal({ authenticated: false, legacyAccount: true, uts: { state: "pending" } })).toContain(
      "operation is in progress",
    )
  })
})

describe("the reconnect projection and failure reasons are read from the wire", () => {
  test("a projection exposes only the display name and account, never credential fields", () => {
    const read = readCompletion({ ...PROJECTION, access_token: "secret-value" })
    expect(read.kind).toBe("projection")
    const completion = read.kind === "projection" ? read.completion : undefined
    expect(completion).toEqual({
      displayName: "Igor",
      account: { email: "igor@example.test", name: "Igor" },
      confirmationRequired: false,
    })
    expect(JSON.stringify(completion)).not.toContain("secret-value")
  })

  test("a reason under cause.body.data and a direct reason both resolve", () => {
    expect(failureReason(failure("AccountError", { reason: "account_mismatch" }))).toBe("account_mismatch")
    expect(failureReason(failure("AccountError", { reason: "organization_access_blocked" }))).toBe(
      "organization_access_blocked",
    )
    expect(failureReason({ reason: "sign_in_in_progress" })).toBe("sign_in_in_progress")
    expect(failureReason(new Error("plain"))).toBeUndefined()
  })
})
