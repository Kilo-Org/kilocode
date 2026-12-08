import { describe, expect, it, spyOn } from "bun:test"
import type { SessionStatus } from "@kilocode/sdk/v2/client"
import * as vscode from "vscode"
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
  handleAccountAction: (type: string, attemptID?: string) => Promise<void>
  handleProfileDataMessage: (message: { type: "refreshProfile" }) => Promise<boolean>
  refreshLegacyLogin: () => Promise<void>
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

function enrollmentTypes(messages: readonly Record<string, unknown>[]) {
  return messages
    .filter((msg) => msg.type !== "sessionDollarsInvalidated" && msg.type !== "providersReset")
    .map((msg) => msg.type)
}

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

function createFixture(options?: {
  root?: string
  worktrees?: string[]
  dirs?: string[]
  routeService?: ProjectRouteService
  projectId?: string
  service?: ConstructorParameters<typeof KiloProvider>[1]
  statuses?: (dir: string) => Promise<{ data: Record<string, SessionStatus> | null }>
  wakeups?: (dir: string) => Promise<{ data: Array<{ sessionID: string; pending: number }> }>
  permissions?: (dir: string) => Promise<{ data: Array<Record<string, unknown>> }>
  cancel?: (params: { attemptID: string }) => Promise<unknown>
  questions?: (dir: string) => Promise<{ data: Array<Record<string, unknown>> }>
  suggestions?: (dir: string) => Promise<{ data: Array<Record<string, unknown>> }>
  profile?: () => Promise<{ data: unknown }>
  authorize?: () => Promise<{ data: unknown }>
  callback?: () => Promise<{ data: unknown }>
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
        confirmKilo: async () => true,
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
  let activeClient: typeof client | null = client
  const enrollmentListeners = new Set<() => void>()
  const service = {
    connect: async () => {},
    getClient: () => activeClient,
    getServerInfo: () => null,
    getServerInstance: () => null,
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
    onEnrollmentChanged: (listener: () => void) => {
      enrollmentListeners.add(listener)
      return () => enrollmentListeners.delete(listener)
    },
    notifyEnrollmentChanged: () => enrollmentListeners.forEach((listener) => listener()),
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
  const sharedService = options?.service ?? (service as never)
  const provider = new KiloProvider({} as never, sharedService, undefined, {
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
    service: sharedService,
    client,
    replaceClient: (replacement: typeof client | null) => {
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
  it("prompts for a fresh sign-in once across panels only when a legacy login remains", async () => {
    const notice = spyOn(vscode.window, "showInformationMessage").mockResolvedValue(undefined)
    const action = spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    const reply = Promise.withResolvers<string | undefined>()
    let status: unknown = { authenticated: false, legacyAccount: false, uts: { state: "signed_out" } }
    const owner = createFixture({
      authStatus: async () => ({ data: status }),
      profile: async () => ({ data: undefined, response: new Response(null, { status: 401 }) }),
    })
    const viewer = createFixture({ service: owner.service })
    const refresh = { type: "refreshProfile" } as const
    try {
      await owner.internal.handleProfileDataMessage(refresh)
      expect(notice).not.toHaveBeenCalled()
      status = { authenticated: true, type: "oauth", legacyAccount: true, uts: { state: "signed_in" } }
      await owner.internal.handleProfileDataMessage(refresh)
      expect(notice).not.toHaveBeenCalled()
      status = { authenticated: false, legacyAccount: true, uts: { state: "signed_out" } }
      notice.mockImplementation(() => reply.promise as ReturnType<typeof vscode.window.showInformationMessage>)
      await Promise.all([
        owner.internal.handleProfileDataMessage(refresh),
        viewer.internal.handleProfileDataMessage(refresh),
      ])
      expect(notice).toHaveBeenCalledTimes(1)
      expect(notice).toHaveBeenCalledWith(
        "Your previous Kilo sign-in is no longer used. Sign in again to continue.",
        "Open Kilo Profile",
      )
      reply.resolve("Open Kilo Profile")
      await until(() => action.mock.calls.length > 0)
      expect(action).toHaveBeenCalledWith("kilo-code.new.profileButtonClicked")
    } finally {
      reply.resolve(undefined)
      notice.mockRestore()
      action.mockRestore()
    }
  })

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
    const deletion = Promise.withResolvers<void>()
    const callback = Promise.withResolvers<{ data: unknown }>()
    const callbackEntered = Promise.withResolvers<void>()
    let authorizations = 0
    let deletes = 0
    const fixture = createFixture({
      authorize: async () => ({ data: { attemptID: `attempt-${++authorizations}`, url: "http://localhost/device" } }),
      callback: () => {
        callbackEntered.resolve()
        return callback.promise
      },
      cancel: () => {
        deletes++
        return deletion.promise
      },
    })
    const first = fixture.internal.handleAccountAction("login")
    await callbackEntered.promise
    fixture.internal.cancelLogin()
    fixture.internal.cancelLogin()
    const retry = fixture.internal.handleAccountAction("login")

    await until(() => deletes === 1)
    expect(authorizations).toBe(1)
    deletion.resolve()
    await until(() => authorizations === 2)
    callback.resolve({ data: true })
    await Promise.all([first, retry])
    expect(deletes).toBe(1)
  })

  it.each(["ordinary", "reconnect"])(
    "waits for %s DELETE before suggesting sign-in on another surface",
    async (flow) => {
      const eligible = { data: { legacyAccount: true, uts: { state: "signed_out" } } }
      const stale = Promise.withResolvers<{ data: unknown }>()
      const deletion = Promise.withResolvers<void>()
      const deleteEntered = Promise.withResolvers<string>()
      const callbackEntered = Promise.withResolvers<void>()
      const callback = Promise.withResolvers<{ data: unknown }>()
      let statusCalls = 0
      const owner = createFixture({
        authStatus: async () => {
          statusCalls++
          if (statusCalls === (flow === "ordinary" ? 1 : 2)) return stale.promise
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
      const viewer = createFixture({ service: owner.service })
      await owner.internal.initializeConnection()
      await viewer.internal.initializeConnection()
      const running = owner.internal.handleAccountAction(flow === "ordinary" ? "login" : "reconnectKilo")
      await callbackEntered.promise
      const notice = spyOn(vscode.window, "showInformationMessage").mockResolvedValue(undefined)
      try {
        const inFlight = viewer.internal.refreshLegacyLogin()
        owner.internal.cancelLogin(flow === "reconnect" ? "managed-attempt" : undefined)
        expect(await deleteEntered.promise).toBe("managed-attempt")

        const reopening = viewer.internal.refreshLegacyLogin()
        stale.resolve({ data: { legacyAccount: true, uts: { state: "failed", reason: "cancelled", version: null } } })
        await inFlight
        expect(notice).not.toHaveBeenCalled()
        expect(statusCalls).toBe(flow === "ordinary" ? 1 : 2)

        deletion.resolve()
        await reopening
        expect(notice).toHaveBeenCalledTimes(1)
      } finally {
        stale.resolve(eligible)
        deletion.resolve()
        callback.resolve({ data: true })
        await running
        notice.mockRestore()
      }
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
      const previous = owner.internal.handleAccountAction("reconnectKilo")
      owner.replaceClient(replacement.client)
      const current = owner.internal.handleAccountAction("reconnectKilo")
      await callbackEntered.promise
      const published = owner.messages.slice()
      oldStatus.resolve(answer === "eligible" ? eligible : { data: {} })
      try {
        await previous
        expect(oldAuthorizes).toBe(0)
        expect(enrollmentTypes(owner.messages)).toEqual(["deviceAuthStarted"])
        expect(owner.messages).toEqual(published)
      } finally {
        owner.internal.cancelLogin("managed-attempt")
        callback.resolve({ data: true })
        await current
      }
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
      const running = site.internal.handleAccountAction("reconnectKilo")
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

  it.each(["login", "reconnectKilo"])("blocks %s when timed-out cancellation has not settled", async (action) => {
    const deletion = Promise.withResolvers<void>()
    const callback = Promise.withResolvers<{ data: unknown }>()
    const callbackEntered = Promise.withResolvers<void>()
    let authorizations = 0
    // The CLI can answer with an unavailable fallback even while its legacy marker is still present.
    const unsettled = action === "login" ? { state: "pending" } : { state: "failed", reason: "unavailable" }
    let status = unsettled
    const fixture = createFixture({
      authorize: async () => ({ data: { attemptID: `attempt-${++authorizations}`, url: "http://localhost/device" } }),
      callback: () => {
        callbackEntered.resolve()
        return callback.promise
      },
      cancel: () => deletion.promise,
      authStatus: async () => ({ data: { legacyAccount: true, uts: status } }),
    })
    const first = fixture.internal.handleAccountAction("login")
    await callbackEntered.promise
    const schedule = globalThis.setTimeout
    const deadline = spyOn(globalThis, "setTimeout").mockImplementation((callback, delay) =>
      schedule(callback, delay === 10_000 ? 0 : delay),
    )
    try {
      fixture.internal.cancelLogin()
      const retry = fixture.internal.handleAccountAction(action)
      await until(() => authorizations > 1 || fixture.messages.some((message) => message.type === "deviceAuthFailed"))
      expect(authorizations).toBe(1)
      expect(fixture.messages).toContainEqual(expect.objectContaining({ type: "deviceAuthFailed" }))
      await retry

      // A fresh positive status can reopen the gate even without a reply to DELETE.
      status = { state: "signed_out" }
      const settled = fixture.internal.handleAccountAction(action)
      await until(() => authorizations === 2)
      callback.resolve({ data: true })
      await settled
    } finally {
      deadline.mockRestore()
      deletion.resolve()
      callback.resolve({ data: true })
      await first
    }
  })

  it("suggests signing in after a late DELETE ACK without notifying twice", async () => {
    const deletion = Promise.withResolvers<void>()
    const callback = Promise.withResolvers<{ data: unknown }>()
    const callbackEntered = Promise.withResolvers<void>()
    let statusReads = 0
    let acknowledged = false
    const fixture = createFixture({
      callback: () => {
        callbackEntered.resolve()
        return callback.promise
      },
      cancel: () => deletion.promise,
      authStatus: async () => {
        statusReads++
        return { data: { legacyAccount: true, uts: { state: acknowledged ? "signed_out" : "pending" } } }
      },
    })
    const viewer = createFixture({ service: fixture.service })
    await fixture.internal.initializeConnection()
    await viewer.internal.initializeConnection()
    const first = fixture.internal.handleAccountAction("login")
    await callbackEntered.promise
    const schedule = globalThis.setTimeout
    const deadline = spyOn(globalThis, "setTimeout").mockImplementation((callback, delay) =>
      schedule(callback, delay === 10_000 ? 0 : delay),
    )
    const notice = spyOn(vscode.window, "showInformationMessage").mockResolvedValue(undefined)
    try {
      fixture.internal.cancelLogin()
      await until(() => statusReads >= 2)
      expect(notice).not.toHaveBeenCalled()

      acknowledged = true
      deletion.resolve()
      await until(() => statusReads >= 4 && notice.mock.calls.length > 0)
      expect(notice).toHaveBeenCalledTimes(1)
    } finally {
      deadline.mockRestore()
      deletion.resolve()
      callback.resolve({ data: true })
      await first
      notice.mockRestore()
    }
  })

  it.each(["acknowledged", "grace expired"])("bounds a stalled Sign In status read when %s", async (outcome) => {
    const deletion = Promise.withResolvers<void>()
    const originalCallback = Promise.withResolvers<{ data: unknown }>()
    const retryCallback = Promise.withResolvers<{ data: unknown }>()
    const firstCallback = Promise.withResolvers<void>()
    const statusRead = Promise.withResolvers<void>()
    const heldStatus = Promise.withResolvers<{ data: unknown }>()
    let authorizations = 0
    const fixture = createFixture({
      cancel: () => deletion.promise,
      authStatus: () => {
        statusRead.resolve()
        return heldStatus.promise
      },
      authorize: async () => ({ data: { attemptID: `attempt-${++authorizations}`, url: "http://localhost/device" } }),
      callback: () => {
        if (authorizations !== 1) return retryCallback.promise
        firstCallback.resolve()
        return originalCallback.promise
      },
    })
    const first = fixture.internal.handleAccountAction("login")
    await firstCallback.promise
    const schedule = globalThis.setTimeout
    const deadline = spyOn(globalThis, "setTimeout").mockImplementation((callback, delay) =>
      schedule(callback, delay === 10_000 || (delay === 20_000 && outcome === "grace expired") ? 0 : delay),
    )
    fixture.internal.cancelLogin()
    const retry = fixture.internal.handleAccountAction("login")
    try {
      await statusRead.promise
      expect(authorizations).toBe(1)
      if (outcome === "acknowledged") {
        deletion.resolve()
        await until(() => authorizations === 2)
      } else {
        await until(() => fixture.messages.some((message) => message.type === "deviceAuthFailed"))
        expect(authorizations).toBe(1)
      }
    } finally {
      deadline.mockRestore()
      deletion.resolve()
      originalCallback.resolve({ data: true })
      retryCallback.resolve({ data: true })
      heldStatus.resolve({ data: { legacyAccount: true, uts: { state: "pending" } } })
      await Promise.all([first, retry])
    }
  })

  it("starts a second reconnect after the idle CLI retains an issuer outage", async () => {
    let authorizations = 0
    const fixture = createFixture({
      authStatus: async () => ({
        data: {
          legacyAccount: true,
          uts: authorizations ? { state: "failed", reason: "unavailable", version: null } : { state: "signed_out" },
        },
      }),
      authorize: async () => {
        if (++authorizations === 1) throw new Error("Issuer HTTP 503")
        return { data: { attemptID: "after-outage", url: "http://localhost/device" } }
      },
      callback: async () => ({
        data: { displayName: "Recovered", account: { email: "fixture@example.test" }, confirmationRequired: true },
      }),
    })
    await fixture.internal.handleAccountAction("reconnectKilo")
    expect(fixture.messages).toContainEqual(expect.objectContaining({ type: "deviceAuthFailed" }))
    await fixture.internal.handleAccountAction("reconnectKilo")
    expect(fixture.messages).toContainEqual(
      expect.objectContaining({ type: "reconnectConfirmRequired", attemptID: "after-outage" }),
    )
  })

  it("recovers an automatic commit when the initial callback reply misses the device deadline", async () => {
    const committed = { accountVersion: "automatic-version", profile: { email: "committed@example.test" } }
    const lostReply = Promise.withResolvers<{ data: unknown }>()
    const deleted: string[] = []
    let profile: typeof committed | undefined
    const fixture = createFixture({
      authorize: async () => ({
        data: { attemptID: "automatic", url: "http://localhost/device", expiresAt: Date.now() + 120_000 },
      }),
      authStatus: async () => ({ data: { legacyAccount: true, uts: { state: profile ? "signed_in" : "signed_out" } } }),
      callback: () => {
        profile = committed
        return lostReply.promise
      },
      profile: async () => ({ data: profile }),
      cancel: async ({ attemptID }) => deleted.push(attemptID),
    })
    const schedule = globalThis.setTimeout
    const deadline = spyOn(globalThis, "setTimeout").mockImplementation((callback, delay) =>
      schedule(callback, typeof delay === "number" && delay > 110_000 ? 0 : delay),
    )
    try {
      await fixture.internal.handleAccountAction("reconnectKilo")
      await until(() => fixture.broadcasts.length !== 0)
      expect(deleted).toEqual(["automatic"])
      expect(fixture.broadcasts).toEqual([{ type: "profileData", data: committed }])
      expect(fixture.messages.filter((message) => message.type.startsWith("deviceAuth")).map((m) => m.type)).toEqual([
        "deviceAuthStarted",
        "deviceAuthFailed",
        "deviceAuthCancelled",
      ])
    } finally {
      deadline.mockRestore()
      lostReply.resolve({ data: { displayName: "Committed", confirmationRequired: false } })
    }
  })

  it.each(["eligible", "refused"])("ignores a cancelled preflight's late %s status on retry", async (answer) => {
    const first = Promise.withResolvers<{ data: unknown }>()
    const second = Promise.withResolvers<{ data: unknown }>()
    const callback = Promise.withResolvers<{ data: unknown }>()
    const eligible = { data: { legacyAccount: true, uts: { state: "signed_out" } } }
    let reads = 0
    let authorizations = 0
    const fixture = createFixture({
      authStatus: () => (++reads === 1 ? first.promise : second.promise),
      authorize: async () => ({ data: { attemptID: `attempt-${++authorizations}`, url: "http://localhost/device" } }),
      callback: () => callback.promise,
    })
    const cancelled = fixture.internal.handleAccountAction("reconnectKilo")
    let finished = false
    void cancelled.then(() => {
      finished = true
    })
    await until(() => reads === 1)
    fixture.internal.cancelLogin()
    const retry = fixture.internal.handleAccountAction("reconnectKilo")
    await until(() => reads === 2)
    first.resolve(answer === "eligible" ? eligible : { data: {} })
    try {
      // The retired preflight must neither advance the old enrollment nor post an error on the retry's card.
      await until(() => finished || authorizations !== 0)
      expect(authorizations).toBe(0)
      expect(fixture.messages).toEqual([{ type: "deviceAuthCancelled" }])
      await cancelled
      second.resolve(eligible)
      await until(() => fixture.messages.some((message) => message.type === "deviceAuthStarted"))
      expect(fixture.messages).toContainEqual(
        expect.objectContaining({ type: "deviceAuthStarted", attemptID: "attempt-1" }),
      )
    } finally {
      fixture.internal.cancelLogin()
      second.resolve(eligible)
      callback.resolve({ data: true })
      await Promise.all([cancelled, retry])
    }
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
      profile: async () => ({ data: committed }),
    })

    await fixture.internal.handleAccountAction("reconnectKilo")
    expect(fixture.messages).toContainEqual(expect.objectContaining({ type: "reconnectConfirmRequired" }))
    // The grant committed at the CLI, but the proof replay's reply is lost.
    status = { legacyAccount: true, uts: { state: "signed_in", version: "kept-version" } }
    await fixture.internal.handleAccountAction("confirmReconnect", "managed-attempt")
    await until(() => fixture.messages.some((m) => m.type === "deviceAuthCancelled"))

    expect(enrollmentTypes(fixture.messages)).toEqual([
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

    const running = owner.internal.handleAccountAction("reconnectKilo")
    owner.replaceClient(replacement.client)
    pending.resolve({ data: { legacyAccount: true, uts: { state: "signed_out" } } })
    await running

    // The preflight's answer is fenced, and the card it opened does not stay on the spinner.
    expect(owner.messages).toContainEqual({ type: "deviceAuthCancelled" })
    expect(owner.messages.some((m) => m.type === "deviceAuthStarted")).toBe(false)
  })

  it("refuses Confirm on a replaced client and releases the exact hold through the original transport", async () => {
    let confirms = 0
    const released: string[] = []
    const owner = createFixture({
      authStatus: async () => ({ data: { legacyAccount: true, uts: { state: "signed_out" } } }),
      cancel: async ({ attemptID }) => released.push(attemptID),
      callback: async () => ({
        data: {
          displayName: "Kept",
          account: { email: "kept@example.test", name: "Kept" },
          confirmationRequired: true,
        },
      }),
    })
    owner.client.provider.oauth.confirmKilo = async () => {
      confirms++
      return true
    }

    await owner.internal.handleAccountAction("reconnectKilo")
    expect(owner.messages).toContainEqual(expect.objectContaining({ type: "reconnectConfirmRequired" }))
    const replacement = createFixture()
    owner.replaceClient(replacement.client)
    await owner.internal.handleAccountAction("confirmReconnect", "managed-attempt")

    expect(confirms).toBe(0)
    expect(owner.messages).toContainEqual({ type: "deviceAuthCancelled" })
    expect(released).toEqual(["managed-attempt"])
  })
})

describe("enrollment gate ownership", () => {
  it("a second panel cannot replace the CLI's in-flight start", async () => {
    const callback = Promise.withResolvers<{ data: unknown }>()
    const callbackEntered = Promise.withResolvers<void>()
    let authorizations = 0
    const owner = createFixture({
      authorize: async () => ({ data: { attemptID: `attempt-${++authorizations}`, url: "http://localhost/device" } }),
      callback: () => {
        callbackEntered.resolve()
        return callback.promise
      },
    })
    await owner.internal.initializeConnection()
    const first = owner.internal.handleAccountAction("login")
    await callbackEntered.promise
    const other = createFixture({ service: owner.service })
    await other.internal.initializeConnection()
    void other.internal.handleAccountAction("login")
    await until(() => other.messages.some((message) => message.type === "deviceAuthFailed"))
    // The pending start stays owned by the first panel, so the CLI sees one authorization and one owner.
    expect(authorizations).toBe(1)
    callback.resolve({ data: true })
    await first
  })

  it("a replaced SDK client keeps the live CLI's pending start", async () => {
    const callback = Promise.withResolvers<{ data: unknown }>()
    const callbackEntered = Promise.withResolvers<void>()
    let authorizations = 0
    const owner = createFixture({
      authorize: async () => ({ data: { attemptID: `attempt-${++authorizations}`, url: "http://localhost/device" } }),
      callback: () => {
        callbackEntered.resolve()
        return callback.promise
      },
    })
    await owner.internal.initializeConnection()
    const first = owner.internal.handleAccountAction("login")
    await callbackEntered.promise
    // The service replaces its SDK object without restarting the CLI that still owns the enrollment.
    owner.replaceClient({ ...owner.client })
    const other = createFixture({ service: owner.service })
    await other.internal.initializeConnection()
    void other.internal.handleAccountAction("login")
    await until(() => other.messages.some((message) => message.type === "deviceAuthFailed"))
    expect(authorizations).toBe(1)
    callback.resolve({ data: true })
    await first
  })
})

/** Let queued microtasks and zero-delay timers run so an async flow reaches its next decision. */
async function drain(rounds = 6) {
  for (let round = 0; round < rounds; round++) {
    const { promise, resolve } = Promise.withResolvers<void>()
    setTimeout(resolve, 0)
    await promise
  }
}

describe("enrollment gate across a transport reconnect", () => {
  it("keeps the settlement gate while the same CLI's transport reconnects", async () => {
    const authorize = Promise.withResolvers<{ data: unknown }>()
    let authorizations = 0
    let statusReads = 0
    let settled = false
    const owner = createFixture({
      authorize: () => {
        authorizations++
        return authorize.promise
      },
      callback: async () => ({ data: true }),
      authStatus: async () => {
        statusReads++
        return { data: { uts: { state: settled ? "signed_out" : "pending" } } }
      },
    })
    await owner.internal.initializeConnection()
    // The poll that gates a replacement runs on the process's own short delay; keep the test off the wall clock.
    const schedule = globalThis.setTimeout
    const poll = spyOn(globalThis, "setTimeout").mockImplementation((handle, delay) =>
      schedule(handle, delay === 250 ? 0 : delay),
    )
    try {
      const first = owner.internal.handleAccountAction("login")
      await until(() => authorizations === 1)
      // Cancel before the CLI names the attempt: only the settlement poll can prove the CLI is idle again.
      owner.internal.cancelLogin()
      authorize.resolve({ data: { attemptID: "attempt-1", url: "http://localhost/device" } })
      await first
      await until(() => statusReads >= 1)
      // The SDK transport drops out while ServerManager keeps the same live CLI process.
      owner.replaceClient(null)
      await drain()
      // The transport returns, but the CLI still reports the enrollment unsettled: the gate must keep holding.
      owner.replaceClient(owner.client)
      const next = createFixture({ service: owner.service })
      await next.internal.initializeConnection()
      const retry = next.internal.handleAccountAction("login")
      await drain()
      expect(authorizations).toBe(1)
      // Only authoritative settlement releases the replacement.
      settled = true
      await until(() => authorizations === 2)
      await retry
    } finally {
      poll.mockRestore()
      owner.replaceClient(owner.client)
      authorize.resolve({ data: { attemptID: "attempt-1", url: "http://localhost/device" } })
    }
  })

  it("refuses a stale preflight when a cancellation now owns the CLI", async () => {
    const status = Promise.withResolvers<{ data: unknown }>()
    const authorize = Promise.withResolvers<{ data: unknown }>()
    let authorizations = 0
    let statusReads = 0
    const owner = createFixture({
      authorize: () => {
        authorizations++
        return authorize.promise
      },
      authStatus: () => {
        statusReads++
        return status.promise
      },
      callback: async () => ({ data: true }),
    })
    await owner.internal.initializeConnection()
    // Reconnect reads status during preflight, so this panel stalls before it can claim the server.
    const first = owner.internal.handleAccountAction("reconnectKilo")
    await until(() => statusReads === 1)
    // Another panel takes the pending slot, then cancels before the CLI names its attempt, claiming settlement.
    const other = createFixture({ service: owner.service })
    await other.internal.initializeConnection()
    const otherRun = other.internal.handleAccountAction("login")
    await until(() => authorizations === 1)
    other.internal.cancelLogin()
    // The stalled preflight wakes after the cancellation and must not start on the server it no longer owns.
    status.resolve({ data: { legacyAccount: true, uts: { state: "signed_out" } } })
    await drain()
    expect(authorizations).toBe(1)
    expect(owner.messages).toContainEqual(expect.objectContaining({ type: "deviceAuthFailed" }))
    authorize.resolve({ data: { attemptID: "late-attempt", url: "http://localhost/device" } })
    await Promise.all([first, otherRun])
  })
})
