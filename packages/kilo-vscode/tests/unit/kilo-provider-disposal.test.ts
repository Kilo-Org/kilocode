import { describe, expect, it, spyOn } from "bun:test"
import type { SessionStatus } from "@kilocode/sdk/v2/client"
import { ProjectRouteService } from "../../src/agent-manager/project/route"
import { claimAccount, cliAccountVersionIs } from "../../src/kilo-provider/account-generation"
import { handleLogin, type AuthContext } from "../../src/kilo-provider/handlers/auth"

// vscode mock is provided by the shared preload (tests/setup/vscode-mock.ts)
const { KiloProvider } = await import("../../src/KiloProvider")

type EventFilter = (payload: unknown, directory?: string) => boolean
type EventListener = (payload: unknown, directory?: string) => void

type Internals = {
  authCtx: AuthContext
  connectionState: "connecting" | "connected" | "disconnected" | "error"
  isWebviewReady: boolean
  webview: { postMessage: (message: unknown) => Promise<unknown> } | null
  trackedSessionIds: Set<string>
  cancelLogin: (attemptID?: string) => void
  cancelManagedLogin: (attemptID?: string) => Promise<void>
  handleAccountAction: (type: string, attemptID?: string) => Promise<void>
  startReconnect: () => Promise<void>
  sendReconnectAvailability: () => Promise<void>
  managedAttempt: string | undefined
  sessionStatusMap: Map<string, SessionStatus["type"]>
  wakeupSessions: Set<string>
  retryAbortControllers: Map<string, AbortController>
  aborts: {
    observe: (sessionID: string, status: SessionStatus["type"], dir?: string) => void
    has: (sessionID: string) => boolean
  }
  handleEvent: (event: unknown, directory?: string) => void
  initializeConnection: () => Promise<void>
  reloadAfterAuthChange: () => Promise<void>
  withRetry: (
    fn: () => Promise<{ error?: unknown; response?: Response }>,
    sid: string,
    messageID?: string,
  ) => Promise<void>
  seedSessionStatusMap: (reconcile?: boolean) => Promise<void>
  fetchAndSendProviders: () => Promise<void>
  fetchAndSendConfig: () => Promise<void>
  fetchAndSendAgents: () => Promise<void>
  fetchAndSendSkills: () => Promise<void>
  fetchAndSendCommands: () => Promise<void>
  fetchAndSendIndexingStatus: () => Promise<void>
  fetchAndSendNotifications: () => Promise<void>
  promptRecovery: Promise<void> | null
}

/** One pending profile read the fixture owns, so a test can answer the reads in the order it needs. */
type ProfileRead = { promise: Promise<{ data: unknown }>; resolve: (value: { data: unknown }) => void }

/** Wait for a state the fixture's own async flows reach; the rounds let a timer-backed step run. */
async function until(condition: () => boolean) {
  for (let round = 0; round < 200; round++) {
    if (condition()) return
    await Promise.resolve()
    if (round % 20 !== 19) continue
    const { promise, resolve } = Promise.withResolvers<void>()
    setTimeout(resolve, 0)
    await promise
  }
  throw new Error("the fixture did not reach the expected state")
}

/** The scripted CLI's approval answer, unless the test supplied its own. */
const approving = (confirm?: () => Promise<unknown>) => confirm ?? (async () => true)

function createFixture(options?: {
  root?: string
  worktrees?: string[]
  dirs?: string[]
  routeService?: ProjectRouteService
  projectId?: string
  statuses?: (dir: string) => Promise<{ data: Record<string, SessionStatus> | null }>
  wakeups?: (dir: string) => Promise<{ data: Array<{ sessionID: string; pending: number }> }>
  permissions?: (dir: string) => Promise<{ data: Array<Record<string, unknown>> }>
  cancel?: (params: { attemptID: string }) => Promise<unknown>
  questions?: (dir: string) => Promise<{ data: Array<Record<string, unknown>> }>
  suggestions?: (dir: string) => Promise<{ data: Array<Record<string, unknown>> }>
  profile?: () => Promise<{ data: unknown }>
  authorize?: () => Promise<{ data: unknown }>
  callback?: () => Promise<{ data: unknown }>
  confirm?: () => Promise<unknown>
  authStatus?: () => Promise<{ data: unknown }>
}) {
  // The account generation is process-wide, so a sign-out left by another test must not hide this fixture's account.
  claimAccount()
  const root = options?.root ?? "/repo"
  const worktrees = options?.worktrees ?? []
  const known = options?.dirs ?? [root, ...worktrees]
  let filter: EventFilter | undefined
  let listener: EventListener | undefined
  const recordedPermissions: string[] = []
  const recordedQuestions: string[] = []
  const broadcasts: unknown[] = []
  const client = {
    session: {
      status: async (params: { directory: string }) =>
        options?.statuses ? options.statuses(params.directory) : { data: {} },
    },
    kilocode: {
      wakeups: async (params: { directory: string }) =>
        options?.wakeups ? options.wakeups(params.directory) : { data: [] },
    },
    permission: {
      list: async (params: { directory: string }) =>
        options?.permissions ? options.permissions(params.directory) : { data: [] },
    },
    question: {
      list: async (params: { directory: string }) =>
        options?.questions ? options.questions(params.directory) : { data: [] },
    },
    suggestion: {
      list: async (params: { directory: string }) =>
        options?.suggestions ? options.suggestions(params.directory) : { data: [] },
    },
    global: { dispose: async () => {} },
    provider: {
      oauth: {
        authorize:
          options?.authorize ??
          (async () => ({ data: { url: "http://localhost/device", attemptID: "managed-attempt" } })),
        callback: options?.callback ?? (async () => ({ data: true })),
        confirmKilo: approving(options?.confirm),
        cancelKilo: options?.cancel ?? (async () => true),
      },
    },
    kilo: {
      profile: options?.profile ?? (async () => ({ data: null })),
      authStatus: options?.authStatus ?? (async () => ({ data: undefined })),
    },
    config: {
      warnings: async () => ({ data: [] }),
    },
  }
  const noop = () => () => undefined
  let activeClient = client
  const service = {
    connect: async () => {},
    getClient: () => activeClient,
    getServerInfo: () => null,
    getServerConfig: () => ({ baseUrl: "http://127.0.0.1:9999", password: "test" }),
    getConnectionState: () => "connected" as const,
    getConnectionError: () => null,
    getKnownDirectories: () => known,
    resolveEventSessionId: () => undefined,
    onEventFiltered: (nextFilter: EventFilter, nextListener: EventListener) => {
      filter = nextFilter
      listener = nextListener
      return () => {
        filter = undefined
        listener = undefined
      }
    },
    onStateChange: noop,
    onNotificationDismissed: noop,
    onLanguageChanged: noop,
    onProfileChanged: noop,
    notifyProfileChanged: (message: unknown) => broadcasts.push(message),
    onFavoritesChanged: noop,
    onModelSelectorExpandedChanged: noop,
    onClearPendingPrompts: noop,
    registerDirectoryProvider: noop,
    unregisterVisible: () => undefined,
    unregisterAttached: () => undefined,
    getPermissionRevision: () => 0,
    recordPermissionDirectory: (id: string) => recordedPermissions.push(id),
    prunePermissionDirectories: () => undefined,
    isPermissionResponseClaimed: () => false,
    getQuestionRevision: () => 0,
    recordQuestionDirectory: (id: string) => recordedQuestions.push(id),
    pruneQuestionDirectories: () => undefined,
  }
  const provider = new KiloProvider({} as never, service as never, undefined, {
    rootDirectory: () => root,
    worktreeDirectories: () => worktrees,
    routeService: options?.routeService,
    projectQualifier: options?.projectId ? () => ({ projectId: options.projectId! }) : undefined,
  })
  const internal = provider as unknown as Internals
  const messages: Array<Record<string, unknown>> = []
  internal.connectionState = "connected"
  internal.isWebviewReady = true
  internal.webview = { postMessage: async (message) => void messages.push(message as Record<string, unknown>) }
  internal.fetchAndSendProviders = async () => {}
  internal.fetchAndSendConfig = async () => {}
  internal.fetchAndSendAgents = async () => {}
  internal.fetchAndSendSkills = async () => {}
  internal.fetchAndSendCommands = async () => {}
  internal.fetchAndSendIndexingStatus = async () => {}
  internal.fetchAndSendNotifications = async () => {}
  return {
    provider,
    internal,
    client,
    replaceClient: (replacement: typeof client) => {
      activeClient = replacement
    },
    messages,
    broadcasts,
    recordedPermissions,
    recordedQuestions,
    emit: (payload: unknown, directory?: string) => {
      if (filter?.(payload, directory)) listener?.(payload, directory)
    },
  }
}

describe("KiloProvider disposal reconciliation", () => {
  it("broadcasts the committed profile from a cancelled login disposal", async () => {
    const requested = Promise.withResolvers<void>()
    const profile = Promise.withResolvers<{ data: unknown }>()
    const fixture = createFixture({
      profile: () => {
        requested.resolve()
        return profile.promise
      },
    })
    const data = { profile: { email: "committed@example.invalid" } }
    let attempt = 1
    const login = handleLogin(fixture.internal.authCtx, attempt, () => attempt)
    await requested.promise
    attempt++
    profile.resolve({ data })
    await login

    // The callback already committed the grant, so the Cancel cannot undo it: publishing the account is
    // what keeps the panel signed in. The superseded attempt sends no terminal device-auth signal.
    expect(fixture.broadcasts, "a committed login must broadcast its profile").toEqual([{ type: "profileData", data }])
    expect(fixture.messages).toContainEqual({ type: "profileData", data })
    expect(fixture.messages.some((message) => message.type === "deviceAuthComplete")).toBe(false)
  })

  it("a second Cancel does not erase the retry's wait for the first cancellation", async () => {
    const cancellation = Promise.withResolvers<unknown>()
    let calls = 0
    const fixture = createFixture({
      cancel: () => {
        calls++
        return cancellation.promise
      },
    })
    fixture.internal.managedAttempt = "attempt-1"
    fixture.internal.cancelLogin()
    fixture.internal.cancelLogin() // no attempt remains, but the first CLI cancellation is still settling

    let settled = false
    const cleanup = fixture.internal.cancelManagedLogin()
    void cleanup.then(() => {
      settled = true
    })
    await until(() => calls === 1)
    await Promise.resolve()
    expect(settled).toBe(false)
    expect(fixture.messages.filter((message) => message.type === "deviceAuthCancelled")).toHaveLength(2)

    cancellation.resolve(true)
    await cleanup
    expect(settled).toBe(true)
  })

  it.each(["ordinary", "reconnect"])(
    "fences other surfaces' availability during %s DELETE",
    async (flow) => {
      const eligible = { data: { legacyAccount: true, uts: { state: "signed_out" } } }
      const stale = Promise.withResolvers<{ data: unknown }>()
      const deletion = Promise.withResolvers<void>()
      const deleteEntered = Promise.withResolvers<string>()
      const refreshed = Promise.withResolvers<void>()
      const callbackEntered = Promise.withResolvers<void>()
      const callback = Promise.withResolvers<{ data: unknown }>()
      let statusCalls = 0
      const owner = createFixture({
        authStatus: async () => {
          statusCalls++
          if (statusCalls === (flow === "ordinary" ? 1 : 2)) return stale.promise
          if (statusCalls === (flow === "ordinary" ? 3 : 4)) refreshed.resolve()
          return eligible
        },
        cancel: ({ attemptID }) => {
          deleteEntered.resolve(attemptID)
          return deletion.promise
        },
        callback: () => {
          callbackEntered.resolve()
          return callback.promise
        },
      })
      const viewer = createFixture()
      viewer.replaceClient(owner.client)
      const running = flow === "reconnect" ? owner.internal.startReconnect() : undefined
      if (running) await callbackEntered.promise
      else owner.internal.managedAttempt = "managed-attempt"
      const inFlight = viewer.internal.sendReconnectAvailability()
      owner.internal.cancelLogin(flow === "reconnect" ? "managed-attempt" : undefined)
      expect(await deleteEntered.promise).toBe("managed-attempt")

      const reopening = viewer.internal.sendReconnectAvailability()
      stale.resolve({ data: { legacyAccount: true, uts: { state: "failed", reason: "cancelled" } } })
      await inFlight
      expect(viewer.messages.filter((msg) => msg.type === "reconnectAvailability")).toEqual([
        { type: "reconnectAvailability", available: false },
      ])
      expect(statusCalls).toBe(flow === "ordinary" ? 1 : 2)

      deletion.resolve()
      await reopening
      await refreshed.promise
      expect(viewer.messages.at(-1)).toEqual({ type: "reconnectAvailability", available: true })
      expect(owner.messages.at(-1)).toEqual({ type: "reconnectAvailability", available: true })
      callback.resolve({ data: true })
      await running
    },
    3_000,
  )

  it.each(["eligible", "refused"])(
    "ignores a replaced client's %s preflight response",
    async (answer) => {
      const oldStatus = Promise.withResolvers<{ data: unknown }>()
      const eligible = { data: { legacyAccount: true, uts: { state: "signed_out" } } }
      const callbackEntered = Promise.withResolvers<void>()
      const callback = Promise.withResolvers<{ data: unknown }>()
      let oldAuthorizes = 0
      const owner = createFixture({
        authStatus: () => oldStatus.promise,
        authorize: async () => {
          oldAuthorizes++
          throw new Error("retired client must not authorize")
        },
      })
      const replacement = createFixture({
        authStatus: async () => eligible,
        callback: () => {
          callbackEntered.resolve()
          return callback.promise
        },
      })
      const previous = owner.internal.startReconnect()
      owner.replaceClient(replacement.client)
      const current = owner.internal.startReconnect()
      await callbackEntered.promise
      oldStatus.resolve(answer === "eligible" ? eligible : { data: {} })
      await previous
      expect(oldAuthorizes).toBe(0)
      expect(owner.messages.map((msg) => msg.type)).toEqual(["reconnectAvailability", "deviceAuthStarted"])

      owner.internal.cancelLogin("managed-attempt")
      callback.resolve({ data: true })
      await current
    },
    3_000,
  )

  it.each(["current", "superseded"])(
    "reconciles a committed profile after Cancel only while %s",
    async (ownership) => {
      const callbackEntered = Promise.withResolvers<void>()
      const callback = Promise.withResolvers<{ data: unknown }>()
      const cancellation = Promise.withResolvers<void>()
      const profileEntered = Promise.withResolvers<void>()
      const profile = Promise.withResolvers<{ data: unknown }>()
      const committed = { accountVersion: "cancel-race-version", profile: { email: "committed@example.test" } }
      let statusReads = 0
      const site = createFixture({
        authStatus: async () => ({
          data: { legacyAccount: true, uts: { state: statusReads++ === 0 ? "signed_out" : "signed_in" } },
        }),
        callback: () => {
          callbackEntered.resolve()
          return callback.promise
        },
        cancel: () => cancellation.promise,
        profile: () => {
          profileEntered.resolve()
          return profile.promise
        },
      })
      const running = site.internal.startReconnect()
      await callbackEntered.promise
      site.internal.cancelLogin("managed-attempt")
      cancellation.resolve()
      await profileEntered.promise
      expect(site.broadcasts).toEqual([])
      if (ownership === "superseded") claimAccount()
      profile.resolve({ data: committed })
      callback.resolve({ data: { displayName: "Late callback", confirmationRequired: false } })
      await running
      expect(site.broadcasts).toEqual(ownership === "current" ? [{ type: "profileData", data: committed }] : [])
      if (ownership === "current") expect(cliAccountVersionIs(committed.accountVersion)).toBe(true)
      expect(site.messages.filter((msg) => msg.type.startsWith("deviceAuth"))).toEqual([
        expect.objectContaining({ type: "deviceAuthStarted" }),
        { type: "deviceAuthCancelled" },
      ])
    },
    3_000,
  )

  it("drops a late profile from a sign-in a newer commit superseded", async () => {
    const reads: ProfileRead[] = []
    const fixture = createFixture({
      profile: () => {
        const read = Promise.withResolvers<{ data: unknown }>()
        reads.push(read)
        return read.promise
      },
    })
    const first = { profile: { email: "first@example.invalid" } }
    const second = { profile: { email: "second@example.invalid" } }
    let attempt = 1
    const earlier = handleLogin(fixture.internal.authCtx, attempt, () => attempt)
    await until(() => reads.length === 1)
    attempt++
    const later = handleLogin(fixture.internal.authCtx, ++attempt, () => attempt)
    await until(() => reads.length === 2)
    reads[1].resolve({ data: second })
    await until(() => reads.length === 3)
    reads[2].resolve({ data: second })
    await later
    // The older sign-in answers only now: its generation is superseded, so its account must not replace the newer one.
    reads[0].resolve({ data: first })
    await until(() => reads.length === 4)
    reads[3].resolve({ data: first })
    await earlier

    expect(fixture.broadcasts).toEqual([{ type: "profileData", data: second }])
    expect(fixture.messages.filter((message) => message.type === "profileData")).toEqual([
      { type: "profileData", data: second },
    ])
  })

  it("reports a terminal state when the committed profile read fails", async () => {
    const account = { profile: { email: "committed@example.invalid" } }
    let calls = 0
    const fixture = createFixture({
      profile: async () => {
        calls++
        // The disposal read publishes the account; the final read rejects with the same generation still current.
        if (calls === 1) return { data: account }
        throw new Error("profile unavailable")
      },
    })
    await handleLogin(fixture.internal.authCtx, 1, () => 1)

    // The card must leave the device code even though the last read failed.
    expect(
      fixture.messages.some((message) => message.type === "deviceAuthComplete" || message.type === "deviceAuthFailed"),
    ).toBe(true)
  })

  it("drops a held profile that another surface's sign-in superseded", async () => {
    const reads: ProfileRead[] = []
    const sidebarAccount = { profile: { email: "sidebar@example.invalid" } }
    const panelAccount = { profile: { email: "panel@example.invalid" } }
    const sidebar = createFixture({
      profile: () => {
        const read = Promise.withResolvers<{ data: unknown }>()
        reads.push(read)
        return read.promise
      },
    })
    const held = handleLogin(sidebar.internal.authCtx, 1, () => 1)
    await until(() => reads.length === 1)

    // Another VS Code surface signs in while this one still holds its own answer for the shared account.
    const panel = createFixture({ profile: async () => ({ data: panelAccount }) })
    await handleLogin(panel.internal.authCtx, 1, () => 1)

    reads[0].resolve({ data: sidebarAccount })
    await until(() => reads.length === 2)
    reads[1].resolve({ data: sidebarAccount })
    await held

    expect(sidebar.broadcasts).toEqual([])
    expect(sidebar.messages.some((message) => message.type === "profileData")).toBe(false)
    // Its own attempt is still current, so its card must leave the device code even though the account moved.
    expect(sidebar.messages.some((message) => message.type === "deviceAuthComplete")).toBe(true)
    expect(panel.broadcasts).toEqual([{ type: "profileData", data: panelAccount }])
  })

  it("publishes the committed account instead of an already signed in error", async () => {
    const reads: ProfileRead[] = []
    let committed = false
    const account = { profile: { email: "committed@example.invalid" } }
    const fixture = createFixture({
      authorize: async () => {
        if (committed) throw new Error("A Kilo grant already exists; run account logout before signing in again")
        return { data: { url: "http://localhost/device", attemptID: "managed-attempt" } }
      },
      profile: () => {
        const read = Promise.withResolvers<{ data: unknown }>()
        reads.push(read)
        return read.promise
      },
    })
    let attempt = 1
    const first = handleLogin(fixture.internal.authCtx, attempt, () => attempt)
    await until(() => reads.length === 1)
    committed = true
    attempt++ // the Cancel arrives once the grant is committed
    const retry = handleLogin(fixture.internal.authCtx, ++attempt, () => attempt)
    await until(() => reads.length === 2)
    reads[1].resolve({ data: account })
    await retry

    // The retry failed as already signed in, but the account exists: the same panel must show it, not an error card.
    expect(fixture.messages).toContainEqual({ type: "profileData", data: account })
    expect(fixture.messages).toContainEqual({ type: "deviceAuthComplete" })
    expect(fixture.messages.some((message) => message.type === "deviceAuthFailed")).toBe(false)

    reads[0].resolve({ data: account })
    await until(() => reads.length === 3)
    reads[2].resolve({ data: account })
    await first
  })

  it("publishes idle status and cancels host retry loops on server.instance.disposed", async () => {
    const wt1 = "/repo/wt-1"
    const wt2 = "/repo/wt-2"
    const fixture = createFixture({ worktrees: [wt1, wt2] })
    fixture.provider.setSessionDirectory("s-busy", wt1)
    fixture.provider.setSessionDirectory("s-retry", wt1)
    fixture.provider.setSessionDirectory("s-offline", wt1)
    fixture.provider.setSessionDirectory("s-other", wt2)

    fixture.internal.handleEvent(
      { type: "session.status", properties: { sessionID: "s-busy", status: { type: "busy" } } },
      wt1,
    )
    fixture.internal.handleEvent(
      {
        type: "session.status",
        properties: { sessionID: "s-offline", status: { type: "offline", message: "offline" } },
      },
      wt1,
    )
    fixture.internal.handleEvent(
      { type: "session.status", properties: { sessionID: "s-other", status: { type: "busy" } } },
      wt2,
    )

    // Start an actual host retry loop for s-retry that waits in backoff.
    let calls = 0
    const failed = Promise.withResolvers<void>()
    const retryTask = fixture.internal.withRetry(async () => {
      calls += 1
      failed.resolve()
      return { error: new Error("server unavailable"), response: new Response(null, { status: 503 }) }
    }, "s-retry")
    await failed.promise
    await Bun.sleep(0)
    expect(fixture.internal.retryAbortControllers.has("s-retry")).toBe(true)

    fixture.messages.length = 0
    fixture.internal.handleEvent({ type: "server.instance.disposed", properties: { directory: wt1 } }, wt1)

    // The retry loop must exit promptly because its AbortController was aborted.
    await retryTask
    expect(calls).toBe(1)
    expect(fixture.internal.retryAbortControllers.has("s-retry")).toBe(false)

    expect(fixture.internal.sessionStatusMap.get("s-busy")).toBe("idle")
    expect(fixture.internal.sessionStatusMap.get("s-retry")).toBe("idle")
    expect(fixture.internal.sessionStatusMap.get("s-offline")).toBe("idle")
    expect(fixture.internal.sessionStatusMap.get("s-other")).toBe("busy")

    const statuses = fixture.messages.filter((m) => m.type === "sessionStatus")
    expect(statuses).toEqual([
      { type: "sessionStatus", sessionID: "s-busy", status: "idle" },
      { type: "sessionStatus", sessionID: "s-offline", status: "idle" },
      { type: "sessionStatus", sessionID: "s-retry", status: "idle" },
    ])
  })

  it("does not post a new retry status when disposal cancels while the HTTP attempt is still in flight", async () => {
    const wt = "/repo/wt-1"
    const fixture = createFixture({ worktrees: [wt] })
    fixture.provider.setSessionDirectory("s-inflight", wt)

    const request = Promise.withResolvers<{ error?: unknown; response?: Response }>()
    const task = fixture.internal.withRetry(() => request.promise, "s-inflight")
    expect(fixture.internal.retryAbortControllers.has("s-inflight")).toBe(true)

    fixture.internal.handleEvent({ type: "server.instance.disposed", properties: { directory: wt } }, wt)
    request.resolve({ error: new Error("disposed"), response: new Response(null, { status: 503 }) })
    await task

    const statuses = fixture.messages.filter((m) => m.type === "sessionStatus")
    expect(statuses).toEqual([{ type: "sessionStatus", sessionID: "s-inflight", status: "idle" }])
  })

  it("keeps a session non-idle if it is still active in another non-disposed directory", () => {
    const wt1 = "/repo/wt-1"
    const wt2 = "/repo/wt-2"
    const fixture = createFixture({ worktrees: [wt1, wt2] })
    fixture.provider.setSessionDirectory("s-shared", wt1)
    fixture.internal.handleEvent(
      { type: "session.status", properties: { sessionID: "s-shared", status: { type: "busy" } } },
      wt1,
    )
    fixture.internal.handleEvent(
      { type: "session.status", properties: { sessionID: "s-shared", status: { type: "busy" } } },
      wt2,
    )
    fixture.messages.length = 0

    fixture.internal.handleEvent({ type: "server.instance.disposed", properties: { directory: wt1 } }, wt1)

    expect(fixture.internal.sessionStatusMap.get("s-shared")).toBe("busy")
    expect(fixture.internal.aborts.has("s-shared")).toBe(true)
    expect(fixture.messages.filter((m) => m.type === "sessionStatus")).toEqual([])
  })

  it("reconciles non-idle sessions across all directories and cancels retries on global.disposed", async () => {
    const wt1 = "/repo/wt-1"
    const wt2 = "/repo/wt-2"
    const fixture = createFixture({ worktrees: [wt1, wt2] })
    fixture.provider.setSessionDirectory("s-root", "/repo")
    fixture.provider.setSessionDirectory("s-wt1", wt1)
    fixture.provider.setSessionDirectory("s-wt2", wt2)

    fixture.internal.handleEvent(
      { type: "session.status", properties: { sessionID: "s-root", status: { type: "busy" } } },
      "/repo",
    )
    fixture.internal.handleEvent(
      {
        type: "session.status",
        properties: { sessionID: "s-wt1", status: { type: "retry", attempt: 1, message: "err", next: 100 } },
      },
      wt1,
    )
    const controller = new AbortController()
    fixture.internal.retryAbortControllers.set("s-wt2", controller)
    fixture.messages.length = 0

    fixture.internal.handleEvent({ type: "global.disposed", properties: {} }, "global")
    await Bun.sleep(0)

    expect(controller.signal.aborted).toBe(true)
    expect(fixture.internal.aborts.has("s-root")).toBe(false)
    expect(fixture.internal.aborts.has("s-wt1")).toBe(false)
    expect(fixture.internal.sessionStatusMap.get("s-root")).toBe("idle")
    expect(fixture.internal.sessionStatusMap.get("s-wt1")).toBe("idle")
    expect(fixture.internal.sessionStatusMap.get("s-wt2")).toBe("idle")
    expect(fixture.messages.filter((m) => m.type === "sessionStatus")).toEqual([
      { type: "sessionStatus", sessionID: "s-root", status: "idle" },
      { type: "sessionStatus", sessionID: "s-wt1", status: "idle" },
      { type: "sessionStatus", sessionID: "s-wt2", status: "idle" },
    ])
  })

  it("passes server.instance.disposed for an inactive project directory through onEventFiltered", async () => {
    const routes = new ProjectRouteService()
    routes.registerProject("proj-active", "/active", 1)
    routes.registerProject("proj-bg", "/bg", 1)
    routes.registerWorktree({ projectId: "proj-bg", worktreeId: "wt-bg" }, "/bg/wt", 1)
    routes.registerSession({ projectId: "proj-bg", sessionId: "s-bg" }, "/bg/wt", 1)

    const fixture = createFixture({
      root: "/active",
      routeService: routes,
      projectId: "proj-active",
    })
    await fixture.internal.initializeConnection()
    fixture.internal.trackedSessionIds.add("s-bg")
    fixture.internal.handleEvent(
      { type: "session.status", properties: { sessionID: "s-bg", status: { type: "busy" } } },
      "/bg/wt",
    )
    fixture.messages.length = 0

    fixture.emit({ type: "server.instance.disposed", properties: { directory: "/bg/wt" } }, "/bg/wt")

    expect(fixture.internal.sessionStatusMap.get("s-bg")).toBe("idle")
    expect(fixture.messages).toContainEqual({ type: "sessionStatus", sessionID: "s-bg", status: "idle" })
  })

  it("drops an older in-flight session status poll that resolves after server.instance.disposed", async () => {
    const wt = "/repo/wt-1"
    const gate = Promise.withResolvers<{ data: Record<string, SessionStatus> | null }>()
    const fixture = createFixture({
      worktrees: [wt],
      statuses: (dir) => (dir === wt ? gate.promise : Promise.resolve({ data: {} })),
    })
    fixture.provider.setSessionDirectory("s-stale", wt)
    fixture.internal.trackedSessionIds.add("s-stale")
    fixture.internal.handleEvent(
      { type: "session.status", properties: { sessionID: "s-stale", status: { type: "busy" } } },
      wt,
    )

    const poll = fixture.internal.seedSessionStatusMap()
    fixture.messages.length = 0
    fixture.internal.handleEvent({ type: "server.instance.disposed", properties: { directory: wt } }, wt)
    gate.resolve({ data: { "s-stale": { type: "busy" } } })
    await poll

    expect(fixture.internal.sessionStatusMap.get("s-stale")).toBe("idle")
    expect(fixture.messages.filter((m) => m.type === "sessionStatus")).toEqual([
      { type: "sessionStatus", sessionID: "s-stale", status: "idle" },
    ])
  })

  it("reloadAfterAuthChange clears stale prompts and re-seeds statuses, wakeups, and live prompts", async () => {
    const wt = "/repo/wt-1"
    const fixture = createFixture({
      worktrees: [wt],
      statuses: async (dir) => ({
        data: dir === wt ? { "s-live": { type: "busy" } } : {},
      }),
      wakeups: async (dir) => ({
        data: dir === wt ? [{ sessionID: "s-wake-live", pending: 2 }] : [],
      }),
      permissions: async (dir) => ({
        data:
          dir === wt
            ? [{ id: "perm-live", sessionID: "s-live", permission: "bash", patterns: ["ls"], always: [], metadata: {} }]
            : [],
      }),
      questions: async (dir) => ({
        data: dir === wt ? [{ id: "q-live", sessionID: "s-live", questions: [], blocking: true }] : [],
      }),
      suggestions: async (dir) => ({
        data: dir === wt ? [{ id: "sug-live", sessionID: "s-live", text: "Try tests", actions: [] }] : [],
      }),
    })
    fixture.provider.setSessionDirectory("s-stale", wt)
    fixture.provider.setSessionDirectory("s-live", wt)
    fixture.internal.trackedSessionIds.add("s-stale")
    fixture.internal.trackedSessionIds.add("s-live")
    fixture.internal.sessionStatusMap.set("s-stale", "busy")
    fixture.internal.wakeupSessions.add("s-wake-stale")

    await fixture.internal.reloadAfterAuthChange()
    if (fixture.internal.promptRecovery) await fixture.internal.promptRecovery

    const clearIdx = fixture.messages.findIndex((m) => m.type === "clearPendingPrompts")
    const permIdx = fixture.messages.findIndex((m) => m.type === "permissionRequest")
    const qIdx = fixture.messages.findIndex((m) => m.type === "questionRequest")
    const sugIdx = fixture.messages.findIndex((m) => m.type === "suggestionRequest")
    expect(clearIdx).toBeGreaterThanOrEqual(0)
    expect(permIdx).toBeGreaterThan(clearIdx)
    expect(qIdx).toBeGreaterThan(clearIdx)
    expect(sugIdx).toBeGreaterThan(clearIdx)

    expect(fixture.messages).toContainEqual({ type: "sessionStatus", sessionID: "s-stale", status: "idle" })
    expect(fixture.messages).toContainEqual({ type: "sessionStatus", sessionID: "s-live", status: "busy" })
    expect(fixture.messages).toContainEqual({ type: "sessionWakeup", sessionID: "s-wake-stale", pending: 0 })
    expect(fixture.messages).toContainEqual({ type: "sessionWakeup", sessionID: "s-wake-live", pending: 2 })
    expect(fixture.internal.sessionStatusMap.get("s-stale")).toBe("idle")
    expect(fixture.internal.sessionStatusMap.get("s-live")).toBe("busy")
  })

  it("invalidates an in-flight pre-disposal prompt recovery so stale permissions are not reposted", async () => {
    const first = Promise.withResolvers<{ data: Array<Record<string, unknown>> }>()
    let calls = 0
    const fixture = createFixture({
      permissions: () => {
        calls += 1
        if (calls === 1) return first.promise
        return Promise.resolve({ data: [] })
      },
    })
    fixture.internal.trackedSessionIds.add("s-1")

    fixture.provider.recoverPendingPrompts()
    expect(calls).toBe(1)

    const reload = fixture.internal.reloadAfterAuthChange()
    first.resolve({
      data: [{ id: "perm-stale", sessionID: "s-1", permission: "bash", patterns: ["rm"], always: [], metadata: {} }],
    })
    await reload
    if (fixture.internal.promptRecovery) await fixture.internal.promptRecovery

    expect(calls).toBeGreaterThanOrEqual(2)
    expect(fixture.messages).toContainEqual({ type: "clearPendingPrompts" })
    expect(fixture.messages.filter((m) => m.type === "permissionRequest")).toEqual([])
  })

  it("does not treat a lost DELETE as settled until a status read proves the CLI settled", async () => {
    const deletion = Promise.withResolvers<unknown>()
    let status: unknown = { legacyAccount: true, uts: { state: "pending" } }
    const fixture = createFixture({
      cancel: () => deletion.promise,
      authStatus: async () => ({ data: status }),
    })
    fixture.internal.managedAttempt = "managed-attempt"
    const schedule = globalThis.setTimeout
    const deadline = spyOn(globalThis, "setTimeout").mockImplementation((callback) => schedule(callback, 0))
    try {
      fixture.internal.cancelLogin()
      await fixture.internal.sendReconnectAvailability()
    } finally {
      deadline.mockRestore()
    }

    // The DELETE never answered, yet the wait was bounded. The CLI still reports the cancellation in
    // progress, so the transport timeout alone must not reopen enrollment.
    expect(fixture.messages).toContainEqual({ type: "reconnectAvailability", available: false })
    expect(fixture.messages.some((m) => m.type === "reconnectAvailability" && m.available === true)).toBe(false)

    status = { legacyAccount: true, uts: { state: "signed_out" } }
    await fixture.internal.sendReconnectAvailability()
    expect(fixture.messages).toContainEqual({ type: "reconnectAvailability", available: true })
  })

  it("settles the error card a lost settle reply left, without claiming that attempt succeeded", async () => {
    const held = {
      displayName: "Kept",
      account: { email: "kept@example.test", name: "Kept" },
      confirmationRequired: true,
    }
    const committed = { accountVersion: "kept-version", profile: { email: "kept@example.test" } }
    let status: unknown = { legacyAccount: true, uts: { state: "signed_out" } }
    let callbacks = 0
    const fixture = createFixture({
      authStatus: async () => ({ data: status }),
      callback: async () => {
        callbacks++
        if (callbacks === 1) return { data: held }
        throw new Error("proof response lost")
      },
      confirm: async () => true,
      profile: async () => ({ data: committed }),
    })

    await fixture.internal.startReconnect()
    expect(fixture.messages).toContainEqual(expect.objectContaining({ type: "reconnectConfirmRequired" }))
    // The grant committed at the CLI, but the proof replay's reply is lost.
    status = { legacyAccount: true, uts: { state: "signed_in", version: "kept-version" } }
    await fixture.internal.handleAccountAction("confirmReconnect", "managed-attempt")
    await until(() => fixture.messages.some((m) => m.type === "deviceAuthCancelled"))

    expect(fixture.messages.map((m) => m.type)).toEqual([
      "reconnectAvailability",
      "deviceAuthStarted",
      "reconnectConfirmRequired",
      "deviceAuthFailed",
      "deviceAuthCancelled",
    ])
    expect(fixture.broadcasts).toEqual([{ type: "profileData", data: committed }])
    expect(fixture.messages.some((m) => m.type === "deviceAuthComplete")).toBe(false)
  })

  it("settles the preflight card it owns when the client is replaced", async () => {
    const pending = Promise.withResolvers<{ data: unknown }>()
    const owner = createFixture({ authStatus: () => pending.promise })
    const replacement = createFixture()

    const running = owner.internal.startReconnect()
    owner.replaceClient(replacement.client)
    pending.resolve({ data: { legacyAccount: true, uts: { state: "signed_out" } } })
    await running

    // The preflight's answer is fenced, and the card it opened does not stay on the spinner.
    expect(owner.messages).toContainEqual({ type: "deviceAuthCancelled" })
    expect(owner.messages.some((m) => m.type === "deviceAuthStarted")).toBe(false)
  })

  it("refuses a held Confirm against a replaced client and settles its card", async () => {
    let confirms = 0
    const owner = createFixture({
      authStatus: async () => ({ data: { legacyAccount: true, uts: { state: "signed_out" } } }),
      callback: async () => ({
        data: {
          displayName: "Kept",
          account: { email: "kept@example.test", name: "Kept" },
          confirmationRequired: true,
        },
      }),
      confirm: async () => {
        confirms++
        return true
      },
    })

    await owner.internal.startReconnect()
    expect(owner.messages).toContainEqual(expect.objectContaining({ type: "reconnectConfirmRequired" }))
    const replacement = createFixture()
    owner.replaceClient(replacement.client)
    await owner.internal.handleAccountAction("confirmReconnect", "managed-attempt")

    expect(confirms).toBe(0)
    expect(owner.messages.at(-1)).toEqual({ type: "deviceAuthCancelled" })
  })
})
