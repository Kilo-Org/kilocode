import { describe, it, expect, spyOn } from "bun:test"
import { createKiloClient, type SessionStatus } from "@kilocode/sdk/v2/client"
import * as vscode from "vscode"
import type { PartUpdate } from "../../src/shared/stream-messages"
import type { AbortRequest, ClearSessionRequest } from "../../webview-ui/src/types/messages/webview-messages"
import { REVERT_ERROR_CODE } from "../../src/shared/revert-error"
import { withAccountTransition } from "../../src/kilo-provider/account-generation"
import type { SessionDollarTarget } from "../../webview-ui/src/types/messages"

// vscode mock is provided by the shared preload (tests/setup/vscode-mock.ts)
const { KiloProvider, unwrapSyncEvent } = await import("../../src/KiloProvider")
const { ProjectRouteService } = await import("../../src/agent-manager/project/route")

type State = "connecting" | "connected" | "disconnected" | "error"

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

function defer<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function mkMessage(id: string, role: "user" | "assistant", time = 0, parentID?: string) {
  return {
    info: {
      id,
      sessionID: "s1",
      role,
      parentID,
      time: { created: time },
    },
    parts: [],
  }
}

function mkSession(revert?: { messageID: string }) {
  return {
    id: "s1",
    slug: "session",
    version: "1",
    projectID: "project",
    directory: "/repo",
    title: "Session",
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 1, updated: 1 },
    revert,
  }
}

function mkResult(items: unknown[]) {
  return { data: items, response: { headers: new Headers() } }
}

async function waitFor(assertion: () => boolean, timeout = 1000) {
  const deadline = Date.now() + timeout
  while (!assertion()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for test condition")
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function mkCreatedSession(id = "created") {
  return { id, title: "Created", time: { created: 0, updated: 0 } }
}

function createClient(options?: {
  messagesDeferred?: Deferred<{ data: unknown[]; response: { headers: Headers } }>
  messagesData?: unknown[]
  deleteDeferred?: Deferred<unknown>
  revertDeferred?: Deferred<{ data?: unknown; error?: unknown }>
  unrevertResult?: { data?: unknown; error?: unknown }
  sessionData?: unknown
  sessionGet?: (params: { sessionID: string; directory?: string }) => Promise<{ data: unknown }>
  status?: (params: { directory?: string }) => Promise<{ data: Record<string, SessionStatus> | null }>
  createDeferred?: Deferred<{ data: ReturnType<typeof mkCreatedSession> }>
  abortFailures?: string[]
  abortDeferred?: Deferred<void>
  deleteResult?: unknown
  deleteError?: boolean
  supportDeferred?: Deferred<{ data: { available: boolean; reason?: string } }>
  sandboxDeferred?: Deferred<{ data: unknown }>
  sandboxStarted?: Deferred<void>
  createSession?: (params: Record<string, unknown>, index: number) => Promise<{ data: unknown }>
  messagesBySession?: Record<string, unknown[]>
}) {
  const calls: { before?: string; limit?: number }[] = []
  const messageRequests: { sessionID?: string; before?: string; limit?: number }[] = []
  const stopped: { sessionID: string; directory?: string }[] = []
  const aborted: { sessionID: string; directory?: string; scope?: "session" | "tree" }[] = []
  const deleted: { sessionID: string; directory?: string }[] = []
  const deletedMessages: Array<{
    sessionID: string
    messageID: string
    directory?: string
    queued?: boolean
  }> = []
  const prompted: Array<Record<string, unknown>> = []
  const reverted: Array<Record<string, unknown>> = []
  const created: Array<Record<string, unknown>> = []
  const sandboxed: Array<Record<string, unknown>> = []
  const sandboxSupport: Array<Record<string, unknown>> = []
  const configReads: Array<Record<string, unknown>> = []
  const switched: Array<Record<string, unknown>> = []
  return {
    calls,
    messageRequests,
    stopped,
    aborted,
    deleted,
    deletedMessages,
    prompted,
    reverted,
    created,
    sandboxed,
    sandboxSupport,
    configReads,
    switched,
    session: {
      list: async () => ({ data: [] }),
      create: async (params: Record<string, unknown>) => {
        created.push(params)
        if (options?.createSession) return options.createSession(params, created.length - 1)
        return options?.createDeferred?.promise ?? { data: mkCreatedSession() }
      },
      get: async (params: { sessionID: string; directory?: string }) => {
        if (options?.sessionGet) return options.sessionGet(params)
        return { data: options?.sessionData ?? null }
      },
      status: async (params: { directory?: string }) => options?.status?.(params) ?? { data: {} },
      revert: async (params: Record<string, unknown>) => {
        reverted.push(params)
        if (options?.revertDeferred) return options.revertDeferred.promise
        return { data: mkSession({ messageID: String(params.messageID) }) }
      },
      unrevert: async () => options?.unrevertResult ?? { data: mkSession() },
      promptAsync: async (params: Record<string, unknown>) => {
        prompted.push(params)
        return { data: undefined }
      },
      abort: async (params: { sessionID: string; directory?: string; scope?: "session" | "tree" }) => {
        aborted.push(params)
        if (params.directory && options?.abortFailures?.includes(params.directory)) throw new Error("abort failed")
        await options?.abortDeferred?.promise
        return { data: true }
      },
      messages: async (params: { sessionID?: string; before?: string; limit?: number }) => {
        calls.push({ before: params.before, limit: params.limit })
        messageRequests.push({ sessionID: params.sessionID, before: params.before, limit: params.limit })
        if (options?.messagesBySession && params.sessionID) {
          return mkResult(options.messagesBySession[params.sessionID] ?? [])
        }
        if (options?.messagesDeferred) return options.messagesDeferred.promise
        return mkResult(options?.messagesData ?? [])
      },
      delete: async (params: { sessionID: string; directory?: string }) => {
        deleted.push(params)
        if (options?.deleteDeferred) return options.deleteDeferred.promise
        return { data: {} }
      },
      deleteMessage: async (params: { sessionID: string; messageID: string; directory?: string; queued?: boolean }) => {
        deletedMessages.push(params)
        if (options?.deleteError) throw new Error("delete failed")
        return { data: options?.deleteResult }
      },
    },
    sandbox: {
      support: async (params: Record<string, unknown>) => {
        sandboxSupport.push(params)
        return options?.supportDeferred?.promise ?? { data: { available: true } }
      },
      toggle: async (params: Record<string, unknown>) => {
        sandboxed.push(params)
        options?.sandboxStarted?.resolve(undefined)
        return (
          options?.sandboxDeferred?.promise ?? {
            data: { directory: "/repo", enabled: true, available: true, version: 1 },
          }
        )
      },
    },
    backgroundProcess: {
      stopSession: async (params: { sessionID: string; directory?: string }) => {
        stopped.push(params)
        return { data: {} }
      },
    },
    provider: { list: async () => ({ data: { all: [], connected: {}, default: {} } }) },
    app: { agents: async () => ({ data: [] }) },
    config: {
      get: async (params: Record<string, unknown>) => {
        configReads.push(params)
        return { data: {} }
      },
    },
    kilo: {
      notifications: async () => ({ data: [] }),
      profile: async () => ({ data: {} }),
      organization: {
        set: async (params: Record<string, unknown>) => {
          switched.push(params)
          return { data: {} }
        },
      },
    },
    command: { list: async () => ({ data: [] }) },
  }
}

function createConnection(client: ReturnType<typeof createClient> | null) {
  const state = { value: undefined as boolean | undefined, revision: 0, pending: Promise.resolve() }
  return {
    sandboxPreference: {
      explicit: () => state.value,
      resolve: (fallback: boolean) => state.value ?? fallback,
      wait: () => state.pending,
      set: (enabled: boolean, validate?: () => Promise<void>) => {
        const update = state.pending
          .catch(() => undefined)
          .then(async () => {
            await validate?.()
            state.value = enabled
            state.revision += 1
          })
        state.pending = update
        return update
      },
      onChange: () => () => undefined,
    },
    connect: async () => {},
    getClient: () => client,
    runExplicitAbort: async (_sid: string, _dir: string, action: () => Promise<void>) => action(),
    onEventFiltered: () => () => undefined,
    onStateChange: (_l: (s: State) => void) => () => undefined,
    onNotificationDismissed: () => () => undefined,
    onSessionAcknowledged: () => () => undefined,
    onLanguageChanged: () => () => undefined,
    onProfileChanged: () => () => undefined,
    onFavoritesChanged: () => () => undefined,
    onModelSelectorExpandedChanged: () => () => undefined,
    onClearPendingPrompts: () => () => undefined,
    registerDirectoryProvider: () => () => undefined,
    getServerInfo: () => ({ port: 12345 }),
    getConnectionState: () => "connected" as const,
    getConnectionError: () => null,
    resolveEventSessionId: () => undefined,
    recordMessageSessionId: () => undefined,
    clearPermissionSession: () => undefined,
    prepareTools: async (_dir: string) => {},
    notifyNotificationDismissed: () => undefined,
    pruneSession: () => undefined,
    registerVisible: () => undefined,
    unregisterVisible: () => undefined,
    registerAttached: () => undefined,
    unregisterAttached: () => undefined,
  }
}

type ProviderInternals = {
  connectionState: State
  isWebviewReady: boolean
  loadMessagesAbort: AbortController | null
  webview: { postMessage: (message: unknown) => Promise<unknown> } | null
  currentSession: { id: string; directory?: string; cost?: number; revert?: { messageID: string } } | null
  contextSessionID: string | undefined
  sessionDirectories: Map<string, string>
  sessionGitDirectories: Map<string, string>
  sessionStatusMap: Map<string, string>
  owners: Map<string, { dir: string; project: string }>
  trackedSessionIds: Set<string>
  syncedChildSessions: Set<string>
  adoptedChildSessions: Set<string>
  adoptions: Map<string, Promise<void>>
  adoptionRequests: Map<string, number>
  taskToolSessions: Map<string, number>
  taskToolRequests: Map<string, number>
  taskToolPending: Map<string, unknown[]>
  explicitSessionIds: Set<string>
  syncTaskTools: (sid: string, parent?: string) => Promise<void>
  adoptChildSession: (sid: string, parent?: string) => Promise<void>
  handleChildSyncMessage: (message: Record<string, unknown>) => boolean
  removedSessionIds: Set<string>
  openSessionIds: Set<string>
  draftSessions: Map<string, { sid: string; dir: string; expires: number }>
  checkpoints: Map<string, Promise<void>>
  revisions: Map<string, { id: string; seq: number }>
  streams: { push: (msg: PartUpdate) => void }
  checkpoint: (sid: string, run: () => Promise<void>) => void
  gatherEditorContext: () => Promise<Record<string, never>>
  refreshSessionDetails: (sid: string, dir: string) => void
  seedSessionStatusMap: (reconcile?: boolean) => Promise<void>
  stopCurrentSessionProcesses: (next?: string) => void
  handleEvent: (event: unknown, directory?: string) => void
  setupWebviewMessageHandler: (webview: unknown) => void
  handleAbort: (sid?: string, scope?: "session" | "tree") => Promise<void>
  resolveSession: (sid?: string, draft?: string, context?: string, dir?: string) => Promise<unknown>
  handleCostAlertResponse: (sid: string, id: string, response: "continue" | "stop") => Promise<void>
  fetchAndSendDollars: (target: SessionDollarTarget, id: string) => Promise<void>
  setMaxCost: (value: unknown) => void
  handleRevertSession: (sid: string, messageID: string) => Promise<void>
  handleUnrevertSession: (sid: string) => Promise<void>
  handleSendMessage: (text: string, messageID?: string, sessionID?: string, draftID?: string) => Promise<void>
  trackOpenSessions: (ids: string[]) => void
  fetchAndSendSandboxDefault: (directory?: string, requestID?: string) => Promise<void>
  handleSetSandboxDefault: (enabled: boolean, requestID: string, directory?: string) => Promise<void>
  handleToggleSandbox: (input: { sessionID: string; requestID: string }) => Promise<void>
  refreshGitStatus: (directory?: string, sessionID?: string) => Promise<void>
  handleLoadMessages: (
    sid: string,
    opts?: { mode?: string; before?: string; limit?: number; focus?: boolean },
  ) => Promise<void>
  handleSyncSession: (sid: string, parent?: string) => Promise<void>
  releaseChildSession: (sid: string) => void
  pruneDeletedSession: (sid: string) => void
  handleDeleteSession: (sid: string) => Promise<void>
  handleDeleteMessage: (sid: string, mid: string, rid?: string) => Promise<void>
}

function makeProvider(
  client: ReturnType<typeof createClient> | null,
  opts?: ConstructorParameters<typeof KiloProvider>[3],
) {
  const connection = createConnection(client)
  const provider = new KiloProvider({} as never, connection as never, undefined, opts)
  const internal = provider as unknown as ProviderInternals
  internal.connectionState = client ? "connected" : "disconnected"
  const sent: unknown[] = []
  internal.webview = {
    postMessage: async (message: unknown) => {
      sent.push(message)
    },
  }
  return { provider, internal, sent, connection }
}

function status(internal: ProviderInternals, type: "busy" | "idle", directory = "/repo", sessionID = "s1") {
  internal.handleEvent({ type: "session.status", properties: { sessionID, status: { type } } }, directory)
}

function mockMaxCost(internal: ProviderInternals, value: number) {
  internal.setMaxCost(value)
}

function costAlert(sent: unknown[]) {
  return sent.find(
    (value): value is { type: "sessionCostAlert"; alertID: string } =>
      typeof value === "object" && value !== null && "type" in value && value.type === "sessionCostAlert",
  )!
}

describe("KiloProvider.handleAbort", () => {
  it.each([undefined, "session", "tree"] as const)(
    "forwards %s abort scope without extra child or process stops",
    async (scope) => {
      const client = createClient()
      const { provider, internal } = makeProvider(client)
      const listener = Promise.withResolvers<(message: AbortRequest) => Promise<void>>()
      internal.setupWebviewMessageHandler({
        onDidReceiveMessage: (handler: (message: AbortRequest) => Promise<void>) => {
          listener.resolve(handler)
          return { dispose: () => {} }
        },
      })
      const receive = await listener.promise
      status(internal, "busy")
      status(internal, "busy", "/repo", "child")

      await receive({ type: "abort", sessionID: "s1", scope })

      expect(client.aborted).toEqual([{ sessionID: "s1", directory: "/repo", scope }])
      expect(client.stopped).toEqual([])
      expect(internal.sessionStatusMap.get("s1")).toBe("idle")
      expect(internal.sessionStatusMap.get("child")).toBe("busy")
      provider.dispose()
    },
  )

  it("aborts a session whose busy status was seeded without an SSE event", async () => {
    const client = createClient()
    const { internal, sent } = makeProvider(client)
    internal.sessionStatusMap.set("s1", "busy")

    await internal.handleAbort("s1")

    expect(client.aborted).toEqual([{ sessionID: "s1", directory: "/repo" }])
    expect(sent.at(-1)).toMatchObject({ type: "sessionStatus", sessionID: "s1", status: "idle" })
    expect(sent).not.toContainEqual({ type: "sessionTurnClosed", sessionID: "s1", reason: "interrupted" })
  })

  it("aborts the original owner after a running session moves to a worktree", async () => {
    const client = createClient()
    const { provider, internal, sent } = makeProvider(client)
    internal.handleEvent(
      {
        type: "session.status",
        properties: { sessionID: "s1", status: { type: "busy" } },
      },
      "/repo",
    )
    provider.setSessionDirectory("s1", "/repo/worktree")

    await internal.handleAbort("s1")

    expect(client.aborted).toEqual([
      { sessionID: "s1", directory: "/repo" },
      { sessionID: "s1", directory: "/repo/worktree" },
    ])
    expect(sent.at(-1)).toMatchObject({ type: "sessionStatus", sessionID: "s1", status: "idle" })
    expect(sent).not.toContainEqual({ type: "sessionTurnClosed", sessionID: "s1", reason: "interrupted" })
  })

  it("preserves the original owner when the status event lacks a directory", async () => {
    const client = createClient()
    const { provider, internal } = makeProvider(client)
    internal.handleEvent({
      type: "session.status",
      properties: { sessionID: "s1", status: { type: "busy" } },
    })
    provider.setSessionDirectory("s1", "/repo/worktree")

    await internal.handleAbort("s1")

    expect(client.aborted).toEqual([
      { sessionID: "s1", directory: "/repo" },
      { sessionID: "s1", directory: "/repo/worktree" },
    ])
  })

  it("attempts every owner and stays busy when one abort fails", async () => {
    const error = spyOn(console, "error").mockImplementation(() => {})
    const client = createClient({ abortFailures: ["/repo"] })
    const { provider, internal, sent } = makeProvider(client)
    internal.handleEvent(
      {
        type: "session.status",
        properties: { sessionID: "s1", status: { type: "busy" } },
      },
      "/repo",
    )
    provider.setSessionDirectory("s1", "/repo/worktree")

    await internal.handleAbort("s1")

    expect(client.aborted).toEqual([
      { sessionID: "s1", directory: "/repo" },
      { sessionID: "s1", directory: "/repo/worktree" },
    ])
    expect(sent.at(-1)).toMatchObject({ type: "sessionStatus", sessionID: "s1", status: "busy" })
    expect(error).toHaveBeenCalledTimes(1)
    error.mockRestore()
  })

  it("snapshots every session owner before provider disposal", async () => {
    const pending = defer<void>()
    const client = createClient({ abortDeferred: pending })
    const { provider, internal } = makeProvider(client)
    internal.handleEvent(
      {
        type: "session.status",
        properties: { sessionID: "s1", status: { type: "busy" } },
      },
      "/repo",
    )
    provider.setSessionDirectory("s1", "/repo/worktree")
    provider.setSessionDirectory("s2", "/repo/other")

    const stopped = provider.abortSessions(["s1", "s2", "s2"])
    provider.dispose()

    expect(client.aborted).toEqual([
      { sessionID: "s1", directory: "/repo" },
      { sessionID: "s1", directory: "/repo/worktree" },
      { sessionID: "s2", directory: "/repo/other" },
    ])
    pending.resolve(undefined)
    await stopped
  })

  it("discards a session created after its pending tab closes", async () => {
    const created = defer<{ data: ReturnType<typeof mkCreatedSession> }>()
    const client = createClient({ createDeferred: created })
    const { provider, internal, sent } = makeProvider(client)

    const resolving = internal.resolveSession(undefined, "pending:1", "local")
    await provider.abortSessions(["pending:1"])
    created.resolve({ data: mkCreatedSession() })

    expect(await resolving).toBeUndefined()
    expect(client.deleted).toEqual([{ sessionID: "created", directory: "/repo" }])
    expect(sent).not.toContainEqual(expect.objectContaining({ type: "sessionCreated" }))
  })

  it("does not tombstone a pending tab that never started creating", async () => {
    const client = createClient()
    const { provider, internal } = makeProvider(client)

    await provider.abortSessions(["pending:1"])
    expect(await internal.resolveSession(undefined, "pending:1", "local")).toBeDefined()
    expect(client.deleted).toEqual([])
  })

  it("does not submit a prompt when its pending tab closes after creation", async () => {
    const context = defer<Record<string, never>>()
    const client = createClient()
    const { provider, internal, sent } = makeProvider(client)
    internal.gatherEditorContext = () => context.promise

    const sending = internal.handleSendMessage("hello", "msg-1", undefined, "pending:1")
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(sent).toContainEqual(expect.objectContaining({ type: "sessionCreated" }))

    await provider.abortSessions(["pending:1"])
    context.resolve({})
    await sending

    expect(client.aborted).toEqual([{ sessionID: "created", directory: "/repo" }])
    expect(client.prompted).toEqual([])

    await provider.abortSessions(["pending:1"])
    expect(client.aborted).toHaveLength(1)
  })

  it("releases draft routing after the webview adopts the created session", async () => {
    const client = createClient()
    const { provider, internal } = makeProvider(client)

    expect(await internal.resolveSession(undefined, "pending:1", "local")).toBeDefined()
    provider.acknowledgeDraft("pending:1", "created")
    await provider.abortSessions(["pending:1"])

    expect(client.aborted).toEqual([])
  })
})

describe("KiloProvider session status reconciliation", () => {
  it("rejects a stale busy snapshot after a newer idle event", async () => {
    const pending = defer<{ data: Record<string, SessionStatus> }>()
    const client = createClient({ status: async () => pending.promise })
    const { internal } = makeProvider(client)
    internal.trackedSessionIds.add("s1")
    status(internal, "busy")

    internal.refreshSessionDetails("s1", "/repo")
    status(internal, "idle")
    pending.resolve({ data: { s1: { type: "busy" } } })
    await Bun.sleep(0)

    expect(internal.sessionStatusMap.get("s1")).toBe("idle")
  })

  it("preserves newer busy status when a stale snapshot omits the session", async () => {
    const pending = defer<{ data: Record<string, SessionStatus> }>()
    const client = createClient({ status: async () => pending.promise })
    const { internal } = makeProvider(client)
    internal.trackedSessionIds.add("s1")
    internal.refreshSessionDetails("s1", "/repo")
    status(internal, "busy")
    pending.resolve({ data: {} })
    await Bun.sleep(0)

    expect(internal.sessionStatusMap.get("s1")).toBe("busy")
  })

  it("recovers missing idle after a completed assistant response", async () => {
    const client = createClient()
    const { internal, sent } = makeProvider(client)
    internal.trackedSessionIds.add("s1")
    status(internal, "busy")

    internal.handleEvent(
      {
        type: "message.updated",
        properties: {
          sessionID: "s1",
          info: { id: "m1", sessionID: "s1", role: "assistant", finish: "stop", time: { created: 1, completed: 2 } },
        },
      },
      "/repo",
    )
    await Bun.sleep(0)

    expect(internal.sessionStatusMap.get("s1")).toBe("idle")
    expect(sent).toContainEqual({ type: "sessionStatus", sessionID: "s1", status: "idle" })
  })

  it("accepts the latest overlapping directory snapshot", async () => {
    const first = defer<{ data: Record<string, SessionStatus> }>()
    const second = defer<{ data: Record<string, SessionStatus> }>()
    const pending = [first, second]
    const client = createClient({ status: async () => pending.shift()!.promise })
    const { internal } = makeProvider(client)
    internal.trackedSessionIds.add("s1")
    internal.trackedSessionIds.add("s2")
    status(internal, "busy", "/repo", "s1")
    status(internal, "busy", "/repo", "s2")

    internal.refreshSessionDetails("s1", "/repo")
    internal.refreshSessionDetails("s2", "/repo")
    second.resolve({ data: { s2: { type: "busy" } } })
    await Bun.sleep(0)
    first.resolve({ data: { s1: { type: "busy" }, s2: { type: "busy" } } })
    await Bun.sleep(0)

    expect(internal.sessionStatusMap.get("s1")).toBe("idle")
    expect(internal.sessionStatusMap.get("s2")).toBe("busy")
  })

  it("accepts the latest overlapping seeded snapshot", async () => {
    const first = defer<{ data: Record<string, SessionStatus> }>()
    const second = defer<{ data: Record<string, SessionStatus> }>()
    const pending = [first, second]
    const client = createClient({ status: async () => pending.shift()!.promise })
    const { internal } = makeProvider(client)
    status(internal, "busy")

    const older = internal.seedSessionStatusMap()
    const newer = internal.seedSessionStatusMap()
    first.resolve({ data: { s1: { type: "busy" } } })
    await older
    second.resolve({ data: {} })
    await newer

    expect(internal.sessionStatusMap.get("s1")).toBe("idle")
  })

  it("does not idle a worktree session from a root snapshot", async () => {
    const client = createClient({
      status: async ({ directory }) => ({ data: directory === "/repo/worktree" ? { s1: { type: "busy" } } : {} }),
    })
    const { provider, internal } = makeProvider(client)
    provider.setSessionDirectory("s1", "/repo/worktree")
    internal.trackedSessionIds.add("s1")
    status(internal, "busy", "/repo/worktree")

    await internal.seedSessionStatusMap()

    expect(internal.sessionStatusMap.get("s1")).toBe("busy")
  })

  it("reconciles retained sessions from each owning directory after a project switch", async () => {
    const calls: string[] = []
    const pending = Promise.withResolvers<{ data: Record<string, SessionStatus> }>()
    const client = createClient({
      status: async ({ directory }) => {
        calls.push(directory!)
        if (directory === "/repo/project-a") return pending.promise
        return { data: {} }
      },
    })
    const routes = new ProjectRouteService()
    routes.registerProject("a", "/repo/project-a", 1)
    routes.registerSession({ projectId: "a", sessionId: "routed" }, "/repo/project-a", 1)
    const { internal, sent } = makeProvider(client, {
      rootDirectory: () => "/repo/project-b",
      projectQualifier: () => ({ projectId: "b" }),
      routeService: routes,
    })
    internal.trackedSessionIds.add("routed")
    internal.trackedSessionIds.add("worktree")
    internal.sessionDirectories.set("worktree", "/repo/project-a/worktree")
    internal.owners.set("released", { dir: "/repo/project-a/worktree", project: "a" })
    for (const id of ["routed", "worktree", "released"]) internal.sessionStatusMap.set(id, "busy")

    const recovering = internal.seedSessionStatusMap()
    await Bun.sleep(0)
    expect(internal.sessionStatusMap.get("routed")).toBe("busy")
    expect(internal.sessionStatusMap.get("worktree")).toBe("idle")
    expect(internal.sessionStatusMap.get("released")).toBe("idle")

    pending.resolve({ data: {} })
    await recovering

    expect(calls.sort()).toEqual(["/repo/project-a", "/repo/project-a/worktree", "/repo/project-b"])
    for (const id of ["routed", "worktree", "released"]) {
      expect(internal.sessionStatusMap.get(id)).toBe("idle")
      expect(sent).toContainEqual({ type: "sessionStatus", sessionID: id, status: "idle" })
    }
  })

  it.each(["missing", "error"])("preserves status in a directory with a %s snapshot", async (failure) => {
    const log = spyOn(console, "error").mockImplementation(() => {})
    const client = createClient({
      status: async ({ directory }) => {
        if (directory === "/repo/project-a") return { data: {} }
        if (failure === "error") throw new Error("status unavailable")
        return { data: null }
      },
    })
    const { internal } = makeProvider(client, {
      rootDirectory: () => "/repo/project-b",
      projectQualifier: () => ({ projectId: "b" }),
    })
    for (const id of ["a", "b"]) {
      internal.trackedSessionIds.add(id)
      internal.sessionDirectories.set(id, `/repo/project-${id}`)
      internal.sessionStatusMap.set(id, "busy")
    }

    try {
      await internal.seedSessionStatusMap()
      expect(internal.sessionStatusMap.get("a")).toBe("idle")
      expect(internal.sessionStatusMap.get("b")).toBe("busy")
    } finally {
      log.mockRestore()
    }
  })

  it("reconciles a released child from its owning directory snapshot", async () => {
    const client = createClient({ sessionData: { ...mkSession(), id: "child" } })
    const routes = new ProjectRouteService()
    const { internal, sent } = makeProvider(client, {
      rootDirectory: () => "/repo",
      projectQualifier: () => ({ projectId: "project" }),
      routeService: routes,
    })
    internal.sessionDirectories.set("parent", "/repo/worktree")
    await internal.handleSyncSession("child", "parent")
    internal.sessionStatusMap.set("child", "busy")
    internal.releaseChildSession("child")

    internal.refreshSessionDetails("parent", "/repo")
    await Bun.sleep(0)
    expect(internal.sessionStatusMap.get("child")).toBe("busy")

    internal.refreshSessionDetails("parent", "/repo/worktree")
    await Bun.sleep(0)

    expect(internal.sessionStatusMap.get("child")).toBe("idle")
    expect(["busy", "retry", "waiting"].includes(internal.sessionStatusMap.get("child") ?? "idle")).toBe(false)
    expect(internal.owners.has("child")).toBe(false)
    expect(sent).toContainEqual({ type: "sessionStatus", sessionID: "child", status: "idle" })
  })

  it("does not retain child ownership outside multi-project providers", async () => {
    const client = createClient({ sessionData: { ...mkSession(), id: "child" } })
    const { internal } = makeProvider(client)
    internal.sessionDirectories.set("parent", "/repo/worktree")
    await internal.handleSyncSession("child", "parent")
    internal.sessionStatusMap.set("child", "busy")

    internal.releaseChildSession("child")

    expect(internal.owners.has("child")).toBe(false)
  })
})

describe("KiloProvider sandbox status", () => {
  it("ignores events from another directory for the same session", () => {
    const client = createClient()
    const { internal, sent } = makeProvider(client)
    internal.sessionDirectories.set("s1", "/repo")
    internal.trackedSessionIds.add("s1")

    internal.handleEvent({
      type: "sandbox.status.changed",
      properties: { sessionID: "s1", directory: "/other", enabled: true, available: true, version: 1 },
    })
    expect(sent.some((message) => (message as { type?: string }).type === "sandboxStatus")).toBe(false)

    internal.handleEvent({
      type: "sandbox.status.changed",
      properties: { sessionID: "s1", directory: "/repo", enabled: true, available: true, version: 1 },
    })
    expect(sent).toContainEqual(expect.objectContaining({ type: "sandboxStatus", sessionID: "s1", directory: "/repo" }))
  })
})

describe("KiloProvider sandbox toggle", () => {
  it("remembers a blank composer toggle without creating a session", async () => {
    const notice = spyOn(vscode.window, "showInformationMessage").mockResolvedValue(undefined)
    const client = createClient()
    const { internal, sent } = makeProvider(client)

    await internal.handleSetSandboxDefault(true, "sandbox-1")

    expect(client.created).toHaveLength(0)
    expect(client.sandboxed).toHaveLength(0)
    expect(sent).toContainEqual(
      expect.objectContaining({
        type: "sandboxDefaultStatus",
        requestID: "sandbox-1",
        desired: true,
        enabled: true,
      }),
    )
    expect(notice).toHaveBeenCalledWith("Sandbox enabled for new sessions")
    notice.mockRestore()
  })

  it("resolves a blank worktree default against the routed directory", async () => {
    const client = createClient()
    const { internal } = makeProvider(client)

    await internal.fetchAndSendSandboxDefault("/repo/.kilo/worktrees/wt-1")

    expect(client.configReads).toEqual([{ directory: "/repo/.kilo/worktrees/wt-1" }])
    expect(client.sandboxSupport).toEqual([{ directory: "/repo/.kilo/worktrees/wt-1" }])
  })

  it("waits for a blank toggle before creating the first prompt session", async () => {
    const support = defer<{ data: { available: boolean } }>()
    const client = createClient({ supportDeferred: support })
    const { internal } = makeProvider(client)
    internal.gatherEditorContext = async () => ({})

    const toggle = internal.handleSetSandboxDefault(true, "sandbox-1")
    const send = internal.handleSendMessage("hello", "message-1", undefined, "draft-1")
    await Promise.resolve()
    expect(client.created).toHaveLength(0)

    support.resolve({ data: { available: true } })
    await Promise.all([toggle, send])
    expect(client.created).toEqual([
      expect.objectContaining({ metadata: { "kilocode.sandbox": { enabled: true, version: 0 } } }),
    ])
    expect(client.prompted).toHaveLength(1)
  })

  it("does not create a first prompt session when the blank toggle fails", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {})
    const support = defer<{ data: { available: boolean; reason?: string } }>()
    const client = createClient({ supportDeferred: support })
    const { internal, sent } = makeProvider(client)
    internal.gatherEditorContext = async () => ({})

    const toggle = internal.handleSetSandboxDefault(true, "sandbox-1")
    const send = internal.handleSendMessage("hello", "message-1", undefined, "draft-1")
    await Promise.resolve()
    expect(client.created).toHaveLength(0)
    support.resolve({ data: { available: false, reason: "unsupported" } })
    await Promise.all([toggle, send])

    expect(client.created).toHaveLength(0)
    expect(client.prompted).toHaveLength(0)
    expect(sent).toContainEqual(expect.objectContaining({ type: "sendMessageFailed", messageID: "message-1" }))
    log.mockRestore()
  })

  it("reports the disabled state in a native notification", async () => {
    const notice = spyOn(vscode.window, "showInformationMessage").mockResolvedValue(undefined)
    const sandbox = defer<{ data: unknown }>()
    const client = createClient({ sandboxDeferred: sandbox })
    const { internal } = makeProvider(client)
    internal.currentSession = mkSession()

    const toggle = internal.handleToggleSandbox({ sessionID: "s1", requestID: "sandbox-1" })
    sandbox.resolve({ data: { directory: "/repo", enabled: false, available: true, version: 2 } })
    await toggle

    expect(notice).toHaveBeenCalledTimes(1)
    expect(notice).toHaveBeenCalledWith("Sandbox disabled")
    notice.mockRestore()
  })

  it("snapshots the remembered default before sending the first prompt", async () => {
    const client = createClient()
    const { internal } = makeProvider(client)
    internal.gatherEditorContext = async () => ({})

    await internal.handleSetSandboxDefault(true, "sandbox-1")
    await internal.handleSendMessage("hello", "message-1", undefined, "draft-1")

    expect(client.created).toEqual([
      expect.objectContaining({
        directory: "/repo",
        metadata: { "kilocode.sandbox": { enabled: true, version: 0 } },
      }),
    ])
    expect(client.sandboxed).toHaveLength(0)
    expect(client.prompted).toHaveLength(1)
  })
})

describe("KiloProvider sidebar tabs", () => {
  it("creates distinct sessions for explicit drafts even when another session is current", async () => {
    const client = createClient({
      createSession: async (_params, index) => ({ data: { ...mkSession(), id: `s${index + 1}` } }),
    })
    const { internal } = makeProvider(client)
    internal.gatherEditorContext = async () => ({})

    await internal.handleSendMessage("first", "m1", undefined, "draft-1")
    await internal.handleSendMessage("second", "m2", undefined, "draft-2")
    await internal.handleSendMessage("second follow-up", "m3", undefined, "draft-2")

    expect(client.created).toHaveLength(2)
    expect(client.prompted.map((call) => call.sessionID)).toEqual(["s1", "s2", "s2"])

    internal.trackOpenSessions(["s1", "s2"])
    expect(internal.draftSessions.size).toBe(0)
  })

  it("untracks sessions removed from the sidebar working set", () => {
    const client = createClient()
    const { internal } = makeProvider(client)

    internal.trackOpenSessions(["s1", "s2"])
    internal.trackOpenSessions(["s2"])

    expect(internal.openSessionIds).toEqual(new Set(["s2"]))
    expect(internal.trackedSessionIds).toEqual(new Set(["s2"]))
  })
})

describe("KiloProvider revert ordering", () => {
  it("unwraps the nested sync payload emitted by the live SSE endpoint", () => {
    const event = unwrapSyncEvent({
      type: "sync",
      id: "evt_clear",
      syncEvent: {
        type: "session.updated.1",
        id: "evt_clear",
        seq: 0,
        aggregateID: "sessionID",
        data: { sessionID: "s1", info: mkSession() },
      },
    })

    expect(event).toEqual({
      source: "sync",
      id: "evt_clear",
      seq: 0,
      type: "session.updated",
      properties: { sessionID: "s1", info: mkSession() },
    })
  })

  it("waits for an in-flight revert before submitting the replacement prompt", async () => {
    const revert = defer<{ data?: unknown; error?: unknown }>()
    const client = createClient({ revertDeferred: revert })
    const { internal } = makeProvider(client)
    internal.currentSession = mkSession()
    internal.gatherEditorContext = async () => ({})

    internal.checkpoint("s1", () => internal.handleRevertSession("s1", "m1"))
    const send = internal.handleSendMessage("replacement", "m2", "s1")
    await Promise.resolve()
    await Promise.resolve()

    expect(client.reverted).toHaveLength(1)
    expect(client.prompted).toHaveLength(0)

    revert.resolve({ data: mkSession({ messageID: "m1" }) })
    await send

    expect(client.prompted).toHaveLength(1)
    expect(client.prompted[0]?.sessionID).toBe("s1")
  })

  it("waits for a revert queued while the replacement prompt gathers context", async () => {
    const context = defer<Record<string, never>>()
    const revert = defer<{ data?: unknown; error?: unknown }>()
    const client = createClient({ revertDeferred: revert })
    const { internal } = makeProvider(client)
    internal.currentSession = mkSession()
    internal.gatherEditorContext = () => context.promise

    const send = internal.handleSendMessage("replacement", "m2", "s1")
    await Promise.resolve()
    internal.checkpoint("s1", () => internal.handleRevertSession("s1", "m1"))
    context.resolve({})
    await Promise.resolve()
    await Promise.resolve()

    expect(client.prompted).toHaveLength(0)

    revert.resolve({ data: mkSession({ messageID: "m1" }) })
    await send

    expect(client.prompted).toHaveLength(1)
  })

  it("does not submit the replacement prompt when the revert fails", async () => {
    const error = spyOn(console, "error").mockImplementation(() => {})
    const revert = defer<{ data?: unknown; error?: unknown }>()
    const client = createClient({ revertDeferred: revert })
    const { internal, sent } = makeProvider(client)
    internal.currentSession = mkSession()
    internal.gatherEditorContext = async () => ({})

    internal.checkpoint("s1", () => internal.handleRevertSession("s1", "m1"))
    const send = internal.handleSendMessage("replacement", "m2", "s1")
    await Promise.resolve()
    revert.resolve({ error: new Error("revert failed") })
    await send

    expect(client.prompted).toHaveLength(0)
    expect(sent).toContainEqual(expect.objectContaining({ type: "sendMessageFailed", messageID: "m2" }))
    error.mockRestore()
  })

  it("clears a stale revert boundary from a full snapshot that omits revert", () => {
    const client = createClient()
    const { internal, sent } = makeProvider(client)
    internal.currentSession = mkSession({ messageID: "m1" })
    internal.trackedSessionIds.add("s1")

    internal.handleEvent({
      source: "sync",
      id: "evt_000000000002",
      seq: 0,
      type: "session.updated",
      properties: { sessionID: "s1", info: mkSession() },
    })
    internal.handleEvent({
      id: "evt_000000000003",
      type: "message.updated",
      properties: { sessionID: "s1", info: mkMessage("m2", "user", 2).info },
    })
    const count = sent.length

    internal.handleEvent({
      source: "sync",
      id: "evt_000000000001",
      seq: 0,
      type: "session.updated",
      properties: { sessionID: "s1", info: mkSession({ messageID: "m1" }) },
    })
    internal.handleEvent({
      id: "evt_000000000001",
      type: "session.updated",
      properties: { sessionID: "s1", info: mkSession({ messageID: "m1" }) },
    })

    expect(internal.currentSession?.revert).toBeUndefined()
    expect(internal.revisions.get("s1")).toEqual({ id: "evt_000000000002", seq: 0 })
    expect(sent).toHaveLength(count)
    expect(sent.slice(-2)).toEqual([
      expect.objectContaining({ type: "sessionUpdated", session: expect.objectContaining({ id: "s1", revert: null }) }),
      expect.objectContaining({ type: "messageCreated", message: expect.objectContaining({ id: "m2" }) }),
    ])
  })

  it("uses sequence ordering for workspace-replayed session updates", () => {
    const client = createClient()
    const { internal } = makeProvider(client)
    internal.currentSession = mkSession({ messageID: "m1" })
    internal.trackedSessionIds.add("s1")

    internal.handleEvent({
      source: "sync",
      id: "evt_ffffffffffff",
      seq: 1,
      type: "session.updated",
      properties: { sessionID: "s1", info: mkSession({ messageID: "m1" }) },
    })
    internal.handleEvent({
      source: "sync",
      id: "evt_000000000001",
      seq: 2,
      type: "session.updated",
      properties: { sessionID: "s1", info: mkSession() },
    })

    expect(internal.currentSession?.revert).toBeUndefined()
    expect(internal.revisions.get("s1")).toEqual({ id: "evt_000000000001", seq: 2 })
  })

  it("publishes authoritative session state after a missed clear event", async () => {
    const client = createClient({ sessionData: mkSession() })
    const { internal, sent } = makeProvider(client)
    internal.currentSession = mkSession({ messageID: "m1" })
    internal.contextSessionID = "s1"

    internal.refreshSessionDetails("s1", "/repo")
    await Promise.resolve()
    await Promise.resolve()

    expect(internal.currentSession?.revert).toBeUndefined()
    expect(sent.at(-1)).toMatchObject({ type: "sessionUpdated", session: { id: "s1", revert: null } })
  })

  it("retries a focused session refresh after a concurrent session update", async () => {
    const first = defer<{ data: unknown }>()
    const second = defer<{ data: unknown }>()
    let calls = 0
    const client = createClient({
      sessionGet: async () => {
        calls += 1
        return calls === 1 ? first.promise : second.promise
      },
    })
    const { internal } = makeProvider(client)
    internal.currentSession = mkSession({ messageID: "m1" })
    internal.contextSessionID = "s1"
    internal.trackedSessionIds.add("s1")

    internal.refreshSessionDetails("s1", "/repo")
    internal.handleEvent({
      source: "sync",
      id: "evt_000000000001",
      seq: 0,
      type: "session.updated",
      properties: { sessionID: "s1", info: { ...mkSession(), title: "updated" } },
    })
    first.resolve({ data: mkSession() })
    await Bun.sleep(0)
    expect(calls).toBe(2)

    second.resolve({ data: { ...mkSession(), title: "updated" } })
    await Bun.sleep(0)

    expect(internal.currentSession?.id).toBe("s1")
    expect(internal.currentSession?.revert).toBeUndefined()
  })

  it("ignores an older session refresh that resolves last", async () => {
    const first = defer<{ data: unknown }>()
    const second = defer<{ data: unknown }>()
    let calls = 0
    const client = createClient({
      sessionGet: async () => {
        calls += 1
        return calls === 1 ? first.promise : second.promise
      },
    })
    const { internal, sent } = makeProvider(client)
    internal.currentSession = mkSession({ messageID: "m1" })
    internal.contextSessionID = "s1"

    internal.refreshSessionDetails("s1", "/repo")
    internal.refreshSessionDetails("s1", "/repo")
    second.resolve({ data: mkSession() })
    await Bun.sleep(0)
    first.resolve({ data: mkSession({ messageID: "m1" }) })
    await Bun.sleep(0)

    expect(internal.currentSession?.revert).toBeUndefined()
    expect(sent.filter((msg) => (msg as { type?: string }).type === "sessionUpdated")).toHaveLength(1)
  })

  it("ignores a session refresh superseded by a revert response", async () => {
    const session = defer<{ data: unknown }>()
    const client = createClient({ sessionGet: async () => session.promise })
    const { internal } = makeProvider(client)
    internal.currentSession = mkSession()
    internal.contextSessionID = "s1"

    internal.refreshSessionDetails("s1", "/repo")
    await internal.handleRevertSession("s1", "m1")
    session.resolve({ data: mkSession() })
    await Bun.sleep(0)

    expect(internal.currentSession?.revert).toEqual({ messageID: "m1" })
  })
})

describe("KiloProvider revert failure reporting", () => {
  it("tags a failed revert with the code the webview translates", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => {})
    const revert = defer<{ data?: unknown; error?: unknown }>()
    revert.resolve({ error: new Error("revert failed") })
    const client = createClient({ revertDeferred: revert })
    const { internal, sent } = makeProvider(client)

    await expect(internal.handleRevertSession("s1", "m1")).rejects.toThrow("revert failed")

    expect(sent).toContainEqual({
      type: "error",
      message: "revert failed",
      code: REVERT_ERROR_CODE,
      sessionID: "s1",
    })
    logged.mockRestore()
  })

  it("tags a failed redo the same way", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => {})
    const client = createClient({ unrevertResult: { error: new Error("redo failed") } })
    const { internal, sent } = makeProvider(client)

    await expect(internal.handleUnrevertSession("s1")).rejects.toThrow("redo failed")

    expect(sent).toContainEqual({
      type: "error",
      message: "redo failed",
      code: REVERT_ERROR_CODE,
      sessionID: "s1",
    })
    logged.mockRestore()
  })
})

describe("KiloProvider.handleLoadMessages / focus mode freshness", () => {
  it.each(["focus", "clear"])(
    "cancels an old worktree transcript when %s changes the local selection",
    async (action) => {
      const pending = Promise.withResolvers<ReturnType<typeof mkResult>>()
      const requested = Promise.withResolvers<void>()
      const client = createClient()
      client.session.messages = async (params: { sessionID?: string; before?: string; limit?: number }) => {
        if (params.sessionID !== "s1") return mkResult([])
        requested.resolve()
        return pending.promise
      }
      const { provider, internal, sent } = makeProvider(client)
      provider.setSessionDirectory("s1", "/project-a/worktree")
      provider.setSessionDirectory("s2", "/project-b")
      const load = internal.handleLoadMessages("s1")
      await requested.promise
      const abort = internal.loadMessagesAbort

      if (action === "focus") await internal.handleLoadMessages("s2", { mode: "focus" })
      if (action === "clear") {
        const listener = Promise.withResolvers<(message: ClearSessionRequest) => Promise<void>>()
        internal.setupWebviewMessageHandler({
          onDidReceiveMessage: (handler: (message: ClearSessionRequest) => Promise<void>) => {
            listener.resolve(handler)
            return { dispose: () => {} }
          },
        })
        const receive = await listener.promise
        await receive({ type: "clearSession" })
      }
      pending.resolve(mkResult([mkMessage("m1", "user", 1)]))
      await load

      expect(abort?.signal.aborted).toBe(true)
      expect(sent).not.toContainEqual(expect.objectContaining({ type: "messagesLoaded", sessionID: "s1" }))
      expect(internal.contextSessionID).toBe(action === "focus" ? "s2" : undefined)
      provider.dispose()
    },
  )

  it("recovers the session Git directory from loaded tool history", async () => {
    const client = createClient({
      messagesData: [
        {
          ...mkMessage("m1", "assistant", 1),
          parts: [
            {
              type: "tool",
              tool: "edit",
              state: {
                status: "completed",
                input: { filePath: "/repo/frontend/src/app.ts" },
                metadata: { filediff: { file: "/repo/frontend/src/app.ts" } },
              },
            },
          ],
        },
      ],
    })
    const { internal } = makeProvider(client)
    const calls: Array<{ directory?: string; sessionID?: string }> = []
    const recovered = defer<void>()
    internal.refreshGitStatus = async (directory, sessionID) => {
      calls.push({ directory, sessionID })
      if (directory === "/repo/frontend/src") recovered.resolve()
    }

    await internal.handleLoadMessages("s1")
    await recovered.promise

    expect(calls).toContainEqual({ directory: "/repo/frontend/src", sessionID: "s1" })
  })

  it("stops background processes for the previous session when switching sessions", async () => {
    const client = createClient({
      sessionData: { id: "s2", directory: "/repo/worktree", time: { created: 1, updated: 1 } },
    })
    const { internal } = makeProvider(client)
    internal.currentSession = { id: "s1", directory: "/repo/old" }

    await internal.handleLoadMessages("s2")

    expect(client.stopped).toEqual([{ sessionID: "s1", directory: "/repo/old" }])
  })

  it("does not stop background processes twice for focus-mode reconcile", async () => {
    const client = createClient({ messagesData: [mkMessage("m1", "user", 1)] })
    const { internal } = makeProvider(client)
    internal.currentSession = { id: "s1", directory: "/repo/old" }

    await internal.handleLoadMessages("s2", { mode: "focus" })

    expect(client.stopped).toEqual([{ sessionID: "s1", directory: "/repo/old" }])
  })

  it("ignores stale focus refreshes after switching sessions", async () => {
    const s1 = defer<{ data: unknown }>()
    const s2 = defer<{ data: unknown }>()
    const client = createClient({
      sessionGet: async (params) => {
        if (params.sessionID === "s1") return s1.promise
        if (params.sessionID === "s2") return s2.promise
        return { data: null }
      },
    })
    const { internal } = makeProvider(client)
    internal.currentSession = { id: "s1", directory: "/repo/old" }
    internal.trackedSessionIds.add("s1")

    await internal.handleLoadMessages("s1", { mode: "focus" })
    const load = internal.handleLoadMessages("s2")
    s2.resolve({ data: { id: "s2", directory: "/repo/new", time: { created: 2, updated: 2 } } })
    await load
    await Promise.resolve()
    expect(internal.currentSession?.id).toBe("s2")

    s1.resolve({ data: { id: "s1", directory: "/repo/old", time: { created: 1, updated: 1 } } })
    await Promise.resolve()

    expect(internal.currentSession?.id).toBe("s2")
    expect(client.stopped).toEqual([{ sessionID: "s1", directory: "/repo/old" }])
  })

  it("stops each synchronously selected session during rapid switches", async () => {
    const messages = defer<{ data: unknown[]; response: { headers: Headers } }>()
    const client = createClient({ messagesDeferred: messages })
    const { internal } = makeProvider(client)
    internal.currentSession = { id: "s1", directory: "/repo/s1" }
    internal.contextSessionID = "s1"
    internal.sessionDirectories.set("s2", "/repo/s2")

    const s2 = internal.handleLoadMessages("s2")
    const s3 = internal.handleLoadMessages("s3")

    expect(client.stopped).toEqual([
      { sessionID: "s1", directory: "/repo/s1" },
      { sessionID: "s2", directory: "/repo/s2" },
    ])

    messages.resolve(mkResult([]))
    await Promise.all([s2, s3])
  })

  it("stops the selected visible session when clearSession runs with stale currentSession", async () => {
    const client = createClient()
    const { internal } = makeProvider(client)
    internal.currentSession = { id: "s1", directory: "/repo/s1" }
    internal.contextSessionID = "s2"
    internal.sessionDirectories.set("s2", "/repo/s2")

    internal.stopCurrentSessionProcesses()
    internal.contextSessionID = undefined
    internal.currentSession = null

    expect(client.stopped).toEqual([{ sessionID: "s2", directory: "/repo/s2" }])
  })

  it("posts the workspace root once clearSession stops the session overriding it", async () => {
    // The prompt's mention search resolves against the directory the webview
    // was last told about. A worktree session overrides the workspace root, so
    // clearing the session must announce the root that is effective again —
    // otherwise a mention picked after the clear still resolves in the worktree.
    const client = createClient()
    const { provider, internal, sent } = makeProvider(client, { rootDirectory: () => "/repo/project-b" })
    internal.currentSession = { id: "s1", directory: "/repo/worktree" }
    internal.contextSessionID = "s1"
    internal.sessionDirectories.set("s1", "/repo/worktree")

    const listener = Promise.withResolvers<(message: ClearSessionRequest) => Promise<void>>()
    internal.setupWebviewMessageHandler({
      onDidReceiveMessage: (handler: (message: ClearSessionRequest) => Promise<void>) => {
        listener.resolve(handler)
        return { dispose: () => {} }
      },
    })
    const receive = await listener.promise
    await receive({ type: "clearSession" })

    expect(internal.contextSessionID).toBeUndefined()
    expect(sent).toContainEqual({ type: "workspaceDirectoryChanged", directory: "/repo/project-b" })
    provider.dispose()
  })

  it("refetches the tail page on focus-mode reselection and posts a reconcile snapshot", async () => {
    // Regression: switching to an already-loaded session sent mode: "focus"
    // which only refreshed session metadata and status — not messages. If
    // SSE dropped events during the gap (reconnect, missed child-task
    // messages, backend crash-restart) the webview showed stale content with
    // no way to recover short of reloading the extension. Focus mode must
    // still reconcile the tail against the server snapshot so silent drift
    // self-heals on the next session switch.
    const messages = [
      mkMessage("m1", "user", 1),
      mkMessage("m2", "assistant", 2),
      mkMessage("m3", "user", 3), // delivered after SSE reconnect, missed by webview
    ]
    const client = createClient({ messagesData: messages })
    const { internal, sent } = makeProvider(client)
    internal.trackedSessionIds.add("s1")

    await internal.handleLoadMessages("s1", { mode: "focus" })

    // Server must be hit to reconcile the current state.
    expect(client.calls.length).toBeGreaterThanOrEqual(1)

    // Must post a messagesLoaded snapshot tagged reconcile — not replace —
    // so the webview merges without tearing down existing reactive proxies.
    const loaded = sent.find(
      (msg) => typeof msg === "object" && msg && (msg as { type?: unknown }).type === "messagesLoaded",
    ) as { mode?: string; since?: number; messages: { id: string }[] } | undefined
    expect(loaded).toBeDefined()
    expect(loaded!.mode).toBe("reconcile")
    expect(typeof loaded!.since).toBe("number")
    expect(loaded!.messages.map((m) => m.id)).toContain("m3")
  })

  it("throttles repeat focus-mode reconciles within 1s", async () => {
    // Regression: rapid session tab switching (A→B→A) used to stack up one
    // reconcile fetch per click, each doing a full-page fetch + 80-message
    // reactive-store reconcile. A 1s throttle kills the redundant work while
    // still catching SSE drops on normal use patterns.
    const client = createClient({ messagesData: [mkMessage("m1", "user", 1)] })
    const { internal } = makeProvider(client)
    internal.trackedSessionIds.add("s1")

    await internal.handleLoadMessages("s1", { mode: "focus" })
    const callsAfterFirst = client.calls.length

    // Second focus within the throttle window — no fetch should happen.
    await internal.handleLoadMessages("s1", { mode: "focus" })
    expect(client.calls.length).toBe(callsAfterFirst)
  })

  it("does not post messagesLoaded on focus when the session is no longer tracked", async () => {
    // Defensive: if the user deletes the session while the background focus
    // refetch is in flight, drop the response (same invariant as prepend).
    const messages = defer<{ data: unknown[]; response: { headers: Headers } }>()
    const client = createClient({ messagesDeferred: messages })
    const { internal, sent } = makeProvider(client)
    internal.trackedSessionIds.add("s1")

    const load = internal.handleLoadMessages("s1", { mode: "focus" })
    await internal.handleDeleteSession("s1")
    messages.resolve(mkResult([mkMessage("m1", "user", 10)]))
    await load

    const loaded = sent.filter(
      (msg) => typeof msg === "object" && msg && (msg as { type?: unknown }).type === "messagesLoaded",
    )
    expect(loaded).toEqual([])
    expect(client.stopped).toEqual([{ sessionID: "s1", directory: "/repo" }])
  })
})

describe("KiloProvider.handleDeleteSession / background processes", () => {
  it("stops session background processes in the session directory before deletion", async () => {
    const client = createClient()
    const { internal } = makeProvider(client)
    internal.sessionDirectories.set("s1", "/repo/worktree")

    await internal.handleDeleteSession("s1")

    expect(client.stopped).toEqual([{ sessionID: "s1", directory: "/repo/worktree" }])
  })

  it("ignores late activity updates after a session is deleted", async () => {
    const client = createClient()
    const { internal, sent } = makeProvider(client)
    const event = {
      type: "session.status",
      properties: { sessionID: "s1", status: { type: "busy" } },
    }

    internal.handleEvent(event, "/repo")
    expect(internal.sessionStatusMap.get("s1")).toBe("busy")
    await internal.handleDeleteSession("s1")
    const count = sent.length

    internal.handleEvent(event, "/repo")

    expect(internal.removedSessionIds.has("s1")).toBe(true)
    expect(internal.sessionStatusMap.has("s1")).toBe(false)
    expect(sent).toHaveLength(count)
  })
})

describe("KiloProvider.handleDeleteMessage", () => {
  const ids = { sessionID: "s1", messageID: "m1", requestID: "r1" }

  it.each([true, false, undefined, "true"])("confirms only a true queued deletion result: %p", async (result) => {
    const client = createClient({ deleteResult: result })
    const { internal, sent } = makeProvider(client)
    await internal.handleDeleteMessage(ids.sessionID, ids.messageID, ids.requestID)
    expect(client.deletedMessages).toEqual([{ sessionID: "s1", messageID: "m1", directory: "/repo", queued: true }])
    expect(sent).toContainEqual({ type: "deleteMessageResult", ...ids, success: result === true })
  })

  it.each([true, false])("confirms removal failures when connected=%p", async (connected) => {
    const error = spyOn(console, "error").mockImplementation(() => {})
    const { internal, sent } = makeProvider(connected ? createClient({ deleteError: true }) : null)
    await internal.handleDeleteMessage(ids.sessionID, ids.messageID, ids.requestID)
    expect(sent).toContainEqual({
      type: "error",
      message: connected ? "delete failed" : "Not connected to CLI backend",
      sessionID: ids.sessionID,
    })
    expect(sent).toContainEqual({ type: "deleteMessageResult", ...ids, success: false })
    error.mockRestore()
  })
})

describe("KiloProvider.handleLoadMessages / cold tail", () => {
  const items = [
    mkMessage("m2", "assistant", 20, "m1"),
    mkMessage("m3", "user", 30),
    mkMessage("m4", "assistant", 40, "m3"),
  ]

  it.each([false, true, "error"] as const)(
    "waits for authoritative metadata (%s) without delaying messages",
    async (revert) => {
      const details = Promise.withResolvers<{ data: unknown }>()
      const requested = Promise.withResolvers<void>()
      let gets = 0
      const client = createClient({
        sessionGet: () => {
          gets++
          return details.promise
        },
      })
      client.session.messages = async (params) => {
        client.calls.push(params)
        requested.resolve()
        return params.before
          ? mkResult([mkMessage("m1", "user", 10)])
          : { ...mkResult(items), response: { headers: new Headers({ "X-Next-Cursor": "older" }) } }
      }
      const { provider, internal, sent } = makeProvider(client)
      internal.currentSession = mkSession()
      const load = internal.handleLoadMessages("s1")
      await requested.promise
      expect(gets).toBe(1)
      expect(client.calls).toHaveLength(1)
      expect(sent.some((msg) => (msg as { type: string }).type === "messagesLoaded")).toBe(false)
      if (revert === "error") details.reject(new Error("metadata unavailable"))
      else details.resolve({ data: mkSession(revert ? { messageID: "m3" } : undefined) })
      await load
      const loaded = sent.find((msg) => (msg as { type: string }).type === "messagesLoaded") as {
        messages: { id: string }[]
      }
      expect(loaded.messages.map((msg) => msg.id)).toEqual(revert ? ["m1", "m2", "m3", "m4"] : ["m3", "m4"])
      expect(client.calls).toHaveLength(revert ? 2 : 1)
      expect(gets).toBe(1)
      expect(sent.some((msg) => (msg as { type: string }).type === "error")).toBe(false)
      provider.dispose()
    },
  )

  it("disables trimming for non-focused loads without fetching metadata", async () => {
    let gets = 0
    const client = createClient({
      sessionGet: async () => {
        gets++
        return { data: mkSession() }
      },
    })
    client.session.messages = async (params) =>
      params.before
        ? mkResult([mkMessage("m1", "user", 10)])
        : { ...mkResult(items), response: { headers: new Headers({ "X-Next-Cursor": "older" }) } }
    const { provider, internal, sent } = makeProvider(client)
    await internal.handleLoadMessages("s1", { focus: false })
    const loaded = sent.find((msg) => (msg as { type: string }).type === "messagesLoaded") as {
      messages: { id: string }[]
    }
    expect(loaded.messages.map((msg) => msg.id)).toEqual(["m1", "m2", "m3", "m4"])
    expect(gets).toBe(0)
    provider.dispose()
  })

  it("only marks focus:false loads for sync rollback protection", async () => {
    const client = createClient({ sessionData: mkSession() })
    const { internal } = makeProvider(client)

    await internal.handleLoadMessages("s1")
    expect(internal.explicitSessionIds.has("s1")).toBe(false)
    await internal.handleLoadMessages("s1", { mode: "reconcile" })
    expect(internal.explicitSessionIds.has("s1")).toBe(false)

    await internal.handleLoadMessages("s1", { mode: "replace", focus: false })
    expect(internal.explicitSessionIds.has("s1")).toBe(true)

    internal.pruneDeletedSession("s1")
    expect(internal.explicitSessionIds.has("s1")).toBe(false)
  })

  it("does not trim after metadata is superseded while messages are pending", async () => {
    const pending = Promise.withResolvers<ReturnType<typeof mkResult>>()
    const client = createClient({ sessionData: mkSession() })
    client.session.messages = async (params) =>
      params.before ? mkResult([mkMessage("m1", "user", 10)]) : pending.promise
    const { provider, internal, sent } = makeProvider(client)
    const load = internal.handleLoadMessages("s1")
    await Promise.resolve()
    await Promise.resolve()
    internal.revisions.set("s1", { id: "newer", seq: 1 })
    pending.resolve({ ...mkResult(items), response: { headers: new Headers({ "X-Next-Cursor": "older" }) } })
    await load
    const loaded = sent.find((msg) => (msg as { type: string }).type === "messagesLoaded") as {
      messages: { id: string }[]
    }
    expect(loaded.messages.map((msg) => msg.id)).toEqual(["m1", "m2", "m3", "m4"])
    provider.dispose()
  })

  it("drops a cancelled load waiting for metadata without backfilling", async () => {
    const details = Promise.withResolvers<{ data: unknown }>()
    const requested = Promise.withResolvers<void>()
    const client = createClient({ sessionGet: () => details.promise })
    client.session.messages = async (params) => {
      client.calls.push(params)
      requested.resolve()
      return { ...mkResult(items), response: { headers: new Headers({ "X-Next-Cursor": "older" }) } }
    }
    const { provider, internal, sent } = makeProvider(client)
    const load = internal.handleLoadMessages("s1")
    await requested.promise
    internal.loadMessagesAbort?.abort()
    details.resolve({ data: mkSession() })
    await load
    expect(client.calls).toHaveLength(1)
    expect(sent.some((msg) => (msg as { type: string }).type === "messagesLoaded")).toBe(false)
    provider.dispose()
  })
})

describe("KiloProvider.handleLoadMessages / slim payload", () => {
  it("routes visibility through the existing SDK and drops in-flight data after an org or worktree change", async () => {
    const pending = new Map<string, ReturnType<typeof Promise.withResolvers<Response>>>()
    const requests: Array<{ path: string; dir: string | null }> = []
    const sdk = createKiloClient({
      baseUrl: "http://127.0.0.1:4096",
      fetch: (request) => {
        const url = new URL(request.url)
        requests.push({ path: url.pathname, dir: url.searchParams.get("directory") })
        const result = pending.get(url.pathname)
        if (result) return result.promise
        return Promise.resolve(Response.json({ status: "restricted" }))
      },
    })
    const client = createClient()
    Object.assign(client.session, {
      visibility: sdk.session.visibility.bind(sdk.session),
      cloudVisibility: sdk.session.cloudVisibility.bind(sdk.session),
    })
    const { provider, internal, sent } = makeProvider(client)
    const target = { source: "local", sessionID: "s1" } as const
    const route = "/session/s1/visibility"
    try {
      internal.isWebviewReady = true
      provider.setSessionDirectory("s1", "/repo/old")
      const old = Promise.withResolvers<Response>()
      pending.set(route, old)
      const run = internal.fetchAndSendDollars(target, "stale-route")
      await Promise.resolve()
      provider.setSessionDirectory("s1", "/repo/new")
      old.resolve(Response.json({ status: "visible" }))
      await run
      expect(sent).not.toContainEqual(expect.objectContaining({ requestID: "stale-route" }))

      const changed = Promise.withResolvers<Response>()
      pending.set(route, changed)
      const raced = internal.fetchAndSendDollars(target, "stale-org")
      const finish = Promise.withResolvers<void>()
      const switching = withAccountTransition(() => finish.promise)
      await internal.fetchAndSendDollars(target, "during-org")
      changed.resolve(Response.json({ status: "visible" }))
      await raced
      internal.isWebviewReady = false
      finish.resolve()
      await switching
      expect(sent).toContainEqual(expect.objectContaining({ type: "sessionDollarsInvalidated", blocked: true }))
      expect(sent).not.toContainEqual(expect.objectContaining({ requestID: "stale-org" }))
      expect(sent).not.toContainEqual(expect.objectContaining({ requestID: "during-org", data: { status: "visible" } }))
      expect(requests.filter((item) => item.path === route)).toEqual([
        { path: route, dir: "/repo/old" },
        { path: route, dir: "/repo/new" },
      ])

      await internal.fetchAndSendDollars({ source: "cloud", sessionID: "s1" }, "cloud")
      expect(requests.at(-1)).toEqual({ path: "/kilocode/session-visibility/cloud/s1", dir: "/repo" })
      expect(sent.at(-1)).toMatchObject({ source: "cloud", requestID: "cloud", data: { status: "restricted" } })
    } finally {
      provider.dispose()
    }
  })

  it("shows a cost alert even when cost arrives after the session is idle", () => {
    const client = createClient()
    const { internal, sent } = makeProvider(client)
    mockMaxCost(internal, 1)
    internal.trackedSessionIds.add("s1")
    internal.handleEvent({
      type: "session.status",
      properties: { sessionID: "s1", status: { type: "idle" } },
    })

    internal.handleEvent({
      type: "session.updated",
      properties: {
        sessionID: "s1",
        info: {
          id: "s1",
          cost: 1.46,
        },
      },
    })

    expect(costAlert(sent)).toMatchObject({
      type: "sessionCostAlert",
      sessionID: "s1",
      alertID: expect.any(String),
      route: expect.any(String),
      limit: 1,
      cost: "$1.46",
    })
  })

  it("shares the in-memory limit across provider instances", () => {
    const settings = makeProvider(createClient())
    const chat = makeProvider(createClient())
    mockMaxCost(settings.internal, 1)
    chat.internal.trackedSessionIds.add("s1")

    chat.internal.handleEvent({
      type: "message.updated",
      properties: {
        sessionID: "s1",
        info: { id: "m1", sessionID: "s1", role: "assistant", time: { created: 1 }, cost: 1.5 },
      },
    })

    expect(costAlert(chat.sent)).toMatchObject({
      type: "sessionCostAlert",
      sessionID: "s1",
      limit: 1,
      cost: "$1.50",
    })
  })

  it("remembers continue for that session and limit", async () => {
    const client = createClient()
    const { internal, sent } = makeProvider(client)
    mockMaxCost(internal, 1)
    internal.trackedSessionIds.add("s1")

    internal.handleEvent({
      type: "session.updated",
      properties: { sessionID: "s1", info: { id: "s1", cost: 1.46 } },
    })
    await internal.handleCostAlertResponse("s1", costAlert(sent).alertID, "continue")
    status(internal, "busy")
    sent.length = 0
    internal.handleEvent({
      type: "session.updated",
      properties: {
        sessionID: "s1",
        info: {
          id: "s1",
          cost: 1.46,
        },
      },
    })

    expect(
      sent.some((msg) => typeof msg === "object" && msg && (msg as { type?: unknown }).type === "sessionCostAlert"),
    ).toBe(false)
  })

  it("re-alerts after stop when the session reruns above the limit", async () => {
    const client = createClient()
    const { internal, sent } = makeProvider(client)
    mockMaxCost(internal, 1)
    internal.trackedSessionIds.add("s1")
    internal.handleEvent(
      {
        type: "session.status",
        properties: { sessionID: "s1", status: { type: "busy" } },
      },
      "/repo",
    )

    internal.handleEvent({
      type: "session.updated",
      properties: {
        sessionID: "s1",
        info: {
          id: "s1",
          cost: 1.46,
        },
      },
    })
    const old = costAlert(sent).alertID
    await internal.handleCostAlertResponse("s1", old, "stop")

    // Same run: alert already shown, no duplicate within same run
    sent.length = 0
    internal.handleEvent({
      type: "session.updated",
      properties: {
        sessionID: "s1",
        info: {
          id: "s1",
          cost: 1.46,
        },
      },
    })
    expect(
      sent.some((msg) => typeof msg === "object" && msg && (msg as { type?: unknown }).type === "sessionCostAlert"),
    ).toBe(false)

    // New run (busy rearms): alert fires again since stop does not ack the limit
    sent.length = 0
    internal.handleEvent(
      {
        type: "session.status",
        properties: { sessionID: "s1", status: { type: "busy" } },
      },
      "/repo",
    )
    internal.handleEvent({
      type: "session.updated",
      properties: {
        sessionID: "s1",
        info: {
          id: "s1",
          cost: 1.46,
        },
      },
    })

    expect(costAlert(sent)).toMatchObject({
      type: "sessionCostAlert",
      sessionID: "s1",
      limit: 1,
      cost: "$1.46",
    })
    expect(costAlert(sent).alertID).not.toBe(old)
    const count = client.aborted.length
    await internal.handleCostAlertResponse("s1", old, "stop")
    expect(client.aborted).toHaveLength(count)
  })

  it("alerts from message.updated assistant cost — the reliable cost signal", () => {
    const client = createClient()
    const { internal, sent } = makeProvider(client)
    mockMaxCost(internal, 1)
    internal.trackedSessionIds.add("s1")

    internal.handleEvent({
      type: "message.updated",
      properties: {
        sessionID: "s1",
        info: { id: "m1", sessionID: "s1", role: "assistant", time: { created: 1 }, cost: 1.5 },
      },
    })

    expect(costAlert(sent)).toMatchObject({
      type: "sessionCostAlert",
      sessionID: "s1",
      limit: 1,
      cost: "$1.50",
    })
  })

  it("does not re-alert on repeated busy status while already active", () => {
    const client = createClient()
    const { internal, sent } = makeProvider(client)
    mockMaxCost(internal, 1)
    internal.trackedSessionIds.add("s1")
    internal.handleEvent({ type: "session.status", properties: { sessionID: "s1", status: { type: "busy" } } }, "/repo")
    internal.handleEvent({
      type: "message.updated",
      properties: {
        sessionID: "s1",
        info: { id: "m1", sessionID: "s1", role: "assistant", time: { created: 1 }, cost: 1.5 },
      },
    })
    sent.length = 0

    internal.handleEvent({ type: "session.status", properties: { sessionID: "s1", status: { type: "busy" } } }, "/repo")
    internal.handleEvent({
      type: "message.updated",
      properties: {
        sessionID: "s1",
        info: { id: "m1", sessionID: "s1", role: "assistant", time: { created: 1 }, cost: 1.5 },
      },
    })

    expect(
      sent.some((msg) => typeof msg === "object" && msg && (msg as { type?: unknown }).type === "sessionCostAlert"),
    ).toBe(false)
  })

  it("does not block sends above the limit", async () => {
    const client = createClient()
    const { internal } = makeProvider(client)
    mockMaxCost(internal, 1)
    internal.currentSession = { ...mkSession(), cost: 2 }
    internal.gatherEditorContext = async () => ({})

    await internal.handleSendMessage("hello", "m1", "s1")

    expect(client.prompted).toHaveLength(1)
  })

  it("waits for browser tool readiness before submitting the prompt", async () => {
    const client = createClient()
    const { internal, connection } = makeProvider(client)
    internal.currentSession = mkSession()
    internal.gatherEditorContext = async () => ({})
    const started = Promise.withResolvers<void>()
    const ready = Promise.withResolvers<void>()
    connection.prepareTools = async (dir) => {
      expect(dir).toBe("/repo")
      started.resolve()
      await ready.promise
    }
    const send = internal.handleSendMessage("browser test", "m1", "s1")
    await started.promise
    expect(client.prompted).toHaveLength(0)
    ready.resolve()
    await send
    expect(client.prompted).toHaveLength(1)
  })

  it("waits for browser tool readiness for Agent Manager worktree prompts too", async () => {
    const client = createClient()
    const { internal, connection } = makeProvider(client)
    internal.gatherEditorContext = async () => ({})
    const order: string[] = []
    connection.prepareTools = async (dir) => {
      order.push(`prepare:${dir}`)
    }
    client.session.promptAsync = async (params: Record<string, unknown>) => {
      order.push(`prompt:${String(params.directory)}`)
      return { data: undefined }
    }
    await internal.handleSendMessage(
      "browser test",
      "m1",
      undefined,
      "draft-1",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      "worktree-ctx",
      "/worktree",
    )
    expect(client.created).toEqual([expect.objectContaining({ directory: "/worktree" })])
    expect(order).toEqual(["prepare:/worktree", "prompt:/worktree"])
  })

  it("reports a browser readiness failure instead of submitting without tools", async () => {
    const client = createClient()
    const { internal, connection, sent } = makeProvider(client)
    internal.currentSession = mkSession()
    internal.gatherEditorContext = async () => ({})
    connection.prepareTools = async () => {
      throw new Error("Playwright browser automation could not connect")
    }
    await internal.handleSendMessage("browser test", "m1", "s1")
    expect(client.prompted).toHaveLength(0)
    expect(sent).toContainEqual(
      expect.objectContaining({
        type: "sendMessageFailed",
        error: "Playwright browser automation could not connect",
      }),
    )
  })

  it("aborts when the cost alert is stopped", async () => {
    const client = createClient()
    const { internal, sent } = makeProvider(client)
    mockMaxCost(internal, 1)
    internal.trackedSessionIds.add("s1")
    internal.handleEvent({ type: "session.status", properties: { sessionID: "s1", status: { type: "busy" } } }, "/repo")
    internal.handleEvent({
      type: "message.updated",
      properties: {
        sessionID: "s1",
        info: { id: "m1", sessionID: "s1", role: "assistant", time: { created: 1 }, cost: 2 },
      },
    })

    const id = costAlert(sent).alertID
    await internal.handleCostAlertResponse("s1", id, "stop")

    expect(client.aborted).toContainEqual({ sessionID: "s1", directory: "/repo" })
    expect(sent).toContainEqual({ type: "sessionCostAlertResolved", sessionID: "s1", alertID: id })
    expect(sent).not.toContainEqual({ type: "sessionTurnClosed", sessionID: "s1", reason: "interrupted" })
  })

  it("strips transcript-only metadata before posting messages to the webview", async () => {
    const user = mkMessage("m1", "user", 1)
    const assistant = mkMessage("m2", "assistant", 2)
    const client = createClient({
      messagesData: [
        {
          ...user,
          info: {
            ...user.info,
            summary: { diffs: [{ file: "a.ts", patch: "full patch", additions: 2, deletions: 1 }] },
          },
        },
        {
          ...assistant,
          parts: [
            {
              type: "reasoning",
              id: "r1",
              text: "Considering options",
              metadata: { openai: { reasoningEncryptedContent: "encrypted", itemId: "item-1" } },
            },
          ],
        },
      ],
    })
    const { provider, sent } = makeProvider(client)

    await provider.loadMessages("s1")

    const loaded = sent.find(
      (msg) => typeof msg === "object" && msg && (msg as { type?: unknown }).type === "messagesLoaded",
    ) as
      | {
          messages: Array<{
            summary?: { diffs?: Array<Record<string, unknown>> }
            parts: Array<{ metadata?: { openai?: Record<string, unknown> } }>
          }>
        }
      | undefined
    expect(loaded?.messages[0]?.summary?.diffs?.[0]).toEqual({ file: "a.ts", additions: 2, deletions: 1 })
    expect(loaded?.messages[1]?.parts[0]?.metadata?.openai).toEqual({ itemId: "item-1" })
  })

  it("strips summary patches from live message updates", () => {
    const client = createClient()
    const { internal, sent } = makeProvider(client)

    internal.handleEvent({
      type: "message.updated",
      properties: {
        info: {
          id: "m1",
          sessionID: "s1",
          role: "user",
          time: { created: 1 },
          summary: { diffs: [{ file: "a.ts", patch: "full patch", additions: 2, deletions: 1 }] },
        },
      },
    })

    const created = sent.find(
      (msg) => typeof msg === "object" && msg && (msg as { type?: unknown }).type === "messageCreated",
    ) as { message?: { summary?: { diffs?: Array<Record<string, unknown>> } } } | undefined
    expect(created?.message?.summary?.diffs?.[0]).toEqual({ file: "a.ts", additions: 2, deletions: 1 })
  })
})

describe("KiloProvider.loadMessages / sub-agent viewer", () => {
  it("uses the same paginated initial load as normal sessions", async () => {
    const page = Array.from({ length: 80 }, (_, i) => mkMessage(`m${i}`, i % 2 === 0 ? "user" : "assistant", i))
    const client = createClient({ messagesData: page })
    const { provider, sent } = makeProvider(client)

    await provider.loadMessages("s1")

    const loaded = sent.find(
      (msg) => typeof msg === "object" && msg && (msg as { type?: unknown }).type === "messagesLoaded",
    ) as { messages: unknown[]; hasMore: boolean } | undefined
    expect(loaded?.messages).toHaveLength(80)
    expect(loaded?.hasMore).toBe(true)
    expect(client.calls).toEqual([{ before: undefined, limit: 80 }])
  })

  it("delivers reasoning updates received during the initial snapshot after messagesLoaded", async () => {
    const pending = defer<{ data: unknown[]; response: { headers: Headers } }>()
    const client = createClient({ messagesDeferred: pending })
    const { provider, internal, sent } = makeProvider(client)
    const load = provider.loadMessages("s1")

    internal.streams.push({
      type: "partUpdated",
      sessionID: "s1",
      messageID: "m2",
      part: {
        id: "r1",
        sessionID: "s1",
        messageID: "m2",
        type: "reasoning",
        text: "Complete reasoning",
      },
    })
    pending.resolve(
      mkResult([
        mkMessage("m1", "user", 1),
        {
          ...mkMessage("m2", "assistant", 2),
          parts: [
            {
              id: "r1",
              sessionID: "s1",
              messageID: "m2",
              type: "reasoning",
              text: "",
            },
          ],
        },
      ]),
    )
    await load

    const types = sent.map((msg) => (typeof msg === "object" && msg ? (msg as { type?: string }).type : undefined))
    const snapshot = types.indexOf("messagesLoaded")
    const update = types.findIndex((type) => type === "partUpdated" || type === "partsUpdated")
    expect(snapshot).toBeGreaterThanOrEqual(0)
    expect(update).toBeGreaterThan(snapshot)
  })
})

describe("KiloProvider.handleLoadMessages / prepend into deleted session", () => {
  it("does not post messagesLoaded for a session deleted mid-prepend", async () => {
    // Regression: handleLoadMessages fires fire-and-forget from the webview
    // message dispatcher. If the user deletes the session while a prepend
    // fetch is in flight, the response still arrives and posts messagesLoaded
    // for a now-dead session ID, resurrecting a ghost entry in the webview
    // store until something else clears it.
    const messages = defer<{ data: unknown[]; response: { headers: Headers } }>()
    const client = createClient({ messagesDeferred: messages })
    const { internal, sent } = makeProvider(client)

    // Simulate the session being tracked (as it would after the initial load).
    internal.trackedSessionIds.add("s1")

    const load = internal.handleLoadMessages("s1", { mode: "prepend", before: "cursor-1", limit: 80 })

    // User deletes the session while the fetch is still pending.
    await internal.handleDeleteSession("s1")

    // Fetch finally resolves after deletion.
    messages.resolve(mkResult([mkMessage("m1", "user", 10)]))
    await load

    const loaded = sent.filter(
      (msg) => typeof msg === "object" && msg && (msg as { type?: unknown }).type === "messagesLoaded",
    )
    expect(loaded).toEqual([])
  })
})

describe("KiloProvider subagent task tool summaries", () => {
  it("adopts task children without transcripts and streams only compact tool summaries", async () => {
    const child = { ...mkSession(), id: "child", parentID: "s1", directory: "/repo", title: "Child" }
    const client = createClient({
      sessionGet: async () => ({ data: child }),
      messagesBySession: {
        child: [
          {
            info: { id: "m1", sessionID: "child", role: "assistant", time: { created: 1 } },
            parts: [
              {
                id: "p1",
                sessionID: "child",
                messageID: "m1",
                type: "tool",
                tool: "read",
                callID: "call-1",
                metadata: { sessionId: "nested", huge: "x".repeat(5000) },
                state: {
                  status: "completed",
                  input: { filePath: "/repo/big.ts", offset: 10, huge: "x".repeat(50000) },
                  output: "huge output ".repeat(1000),
                  title: "Read big.ts",
                  metadata: { diff: "x".repeat(5000) },
                },
              },
              {
                id: "p2",
                sessionID: "child",
                messageID: "m2",
                type: "tool",
                tool: "task",
                metadata: { sessionId: "grand", background: false },
                state: {
                  status: "running",
                  input: { description: "nested task", subagent_type: "general", prompt: "x".repeat(5000) },
                  metadata: { sessionId: "grand" },
                },
              },
            ],
          },
        ],
      },
    })
    const { internal, sent } = makeProvider(client)
    internal.trackedSessionIds.add("s1")

    internal.handleEvent(
      {
        type: "message.part.updated",
        properties: {
          sessionID: "s1",
          part: {
            id: "parent-task",
            sessionID: "s1",
            messageID: "parent-m1",
            type: "tool",
            tool: "task",
            metadata: { sessionId: "child" },
            state: { status: "running", input: { description: "work", subagent_type: "general" } },
          },
        },
      },
      "/repo",
    )
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(internal.adoptedChildSessions.has("child")).toBe(true)
    expect(internal.trackedSessionIds.has("child")).toBe(true)
    expect(client.messageRequests).toEqual([])
    expect(sent.some((msg) => (msg as { type?: string }).type === "messagesLoaded")).toBe(false)
    expect(sent).toContainEqual(
      expect.objectContaining({ type: "sessionUpdated", session: expect.objectContaining({ id: "child" }) }),
    )

    expect(
      internal.handleChildSyncMessage({
        type: "syncSession",
        sessionID: "child",
        parentSessionID: "s1",
        scope: "task",
      }),
    ).toBe(true)
    await waitFor(() => client.messageRequests.filter((item) => item.sessionID === "child").length === 1)
    await waitFor(() =>
      sent.some(
        (msg) =>
          (msg as { type?: string; sessionID?: string }).type === "sessionToolPartsLoaded" &&
          (msg as { sessionID?: string }).sessionID === "child",
      ),
    )
    expect(client.messageRequests.filter((item) => item.sessionID === "child")).toHaveLength(1)
    expect(sent.some((msg) => (msg as { type?: string }).type === "messagesLoaded")).toBe(false)
    const loaded = sent.find(
      (msg): msg is { type: string; sessionID: string; parts: Array<Record<string, any>> } =>
        (msg as { type?: string }).type === "sessionToolPartsLoaded" &&
        (msg as { sessionID?: string }).sessionID === "child",
    )
    expect(loaded).toBeTruthy()
    expect(loaded!.parts.map((part) => part.id)).toEqual(["p1", "p2"])
    expect(loaded!.parts[0]!.state.input).toEqual({ filePath: "/repo/big.ts" })
    expect(loaded!.parts[0]!.state.output).toBe("")
    expect(loaded!.parts[0]!.metadata).toBeUndefined()
    expect(loaded!.parts[1]!.metadata).toEqual({ sessionId: "grand", background: false })
    expect(loaded!.parts[1]!.state.input).toEqual({ description: "nested task", subagent_type: "general" })
    expect(JSON.stringify(loaded)).not.toContain("huge output")
    expect(JSON.stringify(loaded)).not.toContain("x".repeat(1000))

    internal.handleEvent(
      {
        type: "message.part.updated",
        properties: {
          sessionID: "child",
          part: {
            id: "p3",
            sessionID: "child",
            messageID: "m3",
            type: "tool",
            tool: "bash",
            state: {
              status: "running",
              input: { command: "secret-command", description: "run tests" },
              output: "big output",
            },
          },
        },
      },
      "/repo",
    )
    expect(sent.some((msg) => (msg as { type?: string }).type === "partUpdated")).toBe(false)
    expect(sent).toContainEqual({
      type: "sessionToolPartUpdated",
      sessionID: "child",
      messageID: "m3",
      part: expect.objectContaining({
        id: "p3",
        tool: "bash",
        state: expect.objectContaining({
          status: "running",
          input: { description: "run tests" },
        }),
      }),
    })

    internal.handleEvent(
      {
        type: "message.part.removed",
        properties: { sessionID: "child", messageID: "m3", partID: "p3" },
      },
      "/repo",
    )
    expect(sent).toContainEqual({
      type: "sessionToolPartRemoved",
      sessionID: "child",
      messageID: "m3",
      partID: "p3",
    })

    expect(internal.handleChildSyncMessage({ type: "unsyncSession", sessionID: "child", scope: "task" })).toBe(true)
    expect(internal.adoptedChildSessions.has("child")).toBe(false)
    expect(internal.trackedSessionIds.has("child")).toBe(false)
    expect(internal.taskToolSessions.has("child")).toBe(false)
  })

  it("keeps a shared task-tool subscription until every card unsubscribes", async () => {
    const child = { ...mkSession(), id: "child", parentID: "s1", directory: "/repo", title: "Child" }
    const client = createClient({ sessionGet: async () => ({ data: child }) })
    const { internal, sent } = makeProvider(client)
    internal.trackedSessionIds.add("s1")

    for (let index = 0; index < 2; index++) {
      internal.handleChildSyncMessage({ type: "syncSession", sessionID: "child", parentSessionID: "s1", scope: "task" })
    }
    await waitFor(() => sent.some((msg) => (msg as { type?: string }).type === "sessionToolPartsLoaded"))
    expect(internal.taskToolSessions.get("child")).toBe(2)
    expect(client.messageRequests.filter((item) => item.sessionID === "child")).toHaveLength(1)

    internal.handleChildSyncMessage({ type: "unsyncSession", sessionID: "child", scope: "task" })
    expect(internal.taskToolSessions.get("child")).toBe(1)
    expect(internal.adoptedChildSessions.has("child")).toBe(true)
    expect(internal.trackedSessionIds.has("child")).toBe(true)

    internal.handleChildSyncMessage({ type: "unsyncSession", sessionID: "child", scope: "task" })
    expect(internal.taskToolSessions.has("child")).toBe(false)
    expect(internal.adoptedChildSessions.has("child")).toBe(false)
    expect(internal.trackedSessionIds.has("child")).toBe(false)
  })

  it("ignores a stale task summary request after unsubscribe and resubscribe", async () => {
    const child = { ...mkSession(), id: "child", parentID: "s1", directory: "/repo", title: "Child" }
    const first = Promise.withResolvers<{ data: unknown[] }>()
    const second = Promise.withResolvers<{ data: unknown[] }>()
    const requests: string[] = []
    const client = createClient({ sessionGet: async () => ({ data: child }) })
    client.session.messages = async (params: { sessionID?: string }) => {
      requests.push(String(params.sessionID))
      return (requests.length === 1 ? first.promise : second.promise) as never
    }
    const { internal, sent } = makeProvider(client)
    internal.trackedSessionIds.add("s1")

    const history = (partID: string) => ({
      data: [
        {
          info: { id: "m1", sessionID: "child", role: "assistant", time: { created: 1 } },
          parts: [
            {
              id: partID,
              sessionID: "child",
              messageID: "m1",
              type: "tool",
              tool: "read",
              state: { status: "completed", input: { filePath: `/${partID}.ts` }, output: "old", title: partID },
            },
          ],
        },
      ],
    })

    internal.handleChildSyncMessage({ type: "syncSession", sessionID: "child", parentSessionID: "s1", scope: "task" })
    await waitFor(() => requests.length === 1)
    internal.handleChildSyncMessage({ type: "unsyncSession", sessionID: "child", scope: "task" })
    internal.handleChildSyncMessage({ type: "syncSession", sessionID: "child", parentSessionID: "s1", scope: "task" })
    await waitFor(() => requests.length === 2)
    await waitFor(() => internal.trackedSessionIds.has("child") && internal.adoptedChildSessions.has("child"))

    internal.handleEvent(
      {
        type: "message.part.updated",
        properties: {
          sessionID: "child",
          part: {
            id: "live",
            sessionID: "child",
            messageID: "m2",
            type: "tool",
            tool: "bash",
            state: { status: "running", input: { description: "live command", command: "secret" } },
          },
        },
      },
      "/repo",
    )

    first.resolve(history("stale"))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(
      sent.some(
        (msg) =>
          (msg as { type?: string }).type === "sessionToolPartsLoaded" &&
          (msg as { sessionID?: string }).sessionID === "child",
      ),
    ).toBe(false)

    second.resolve(history("fresh"))
    await waitFor(() => sent.some((msg) => (msg as { type?: string }).type === "sessionToolPartsLoaded"))
    const loaded = sent.find((msg) => (msg as { type?: string }).type === "sessionToolPartsLoaded") as {
      parts: Array<{ id: string }>
    }
    expect(loaded.parts.map((part) => part.id)).toEqual(["fresh"])
    expect(sent).toContainEqual(
      expect.objectContaining({
        type: "sessionToolPartUpdated",
        sessionID: "child",
        part: expect.objectContaining({ id: "live" }),
      }),
    )
  })

  it("cleans partial adoption state on failure and retries", async () => {
    const child = { ...mkSession(), id: "child", parentID: "s1", directory: "/repo", title: "Child" }
    let attempts = 0
    const client = createClient({
      sessionGet: async () => {
        attempts++
        if (attempts === 1) throw new Error("temporary failure")
        return { data: child }
      },
    })
    const { internal, sent } = makeProvider(client)
    internal.trackedSessionIds.add("s1")
    internal.sessionDirectories.set("s1", "/repo")
    internal.sessionGitDirectories.set("s1", "/repo/.git")

    const part = {
      sessionID: "s1",
      part: {
        id: "parent-task",
        sessionID: "s1",
        messageID: "parent-m1",
        type: "tool",
        tool: "task",
        metadata: { sessionId: "child" },
        state: { status: "running", input: { description: "work", subagent_type: "general" } },
      },
    }
    internal.handleEvent({ type: "message.part.updated", properties: part }, "/repo")
    await waitFor(() => attempts === 1)
    await waitFor(() => !internal.adoptedChildSessions.has("child"))
    expect(internal.trackedSessionIds.has("child")).toBe(false)
    expect(internal.sessionDirectories.has("child")).toBe(false)
    expect(internal.sessionGitDirectories.has("child")).toBe(false)

    internal.handleEvent({ type: "message.part.updated", properties: part }, "/repo")
    await waitFor(() => attempts === 2)
    await waitFor(() =>
      sent.some(
        (msg) =>
          (msg as { type?: string; session?: { id?: string } }).type === "sessionUpdated" &&
          (msg as { session?: { id?: string } }).session?.id === "child",
      ),
    )
    expect(internal.adoptedChildSessions.has("child")).toBe(true)
    expect(internal.trackedSessionIds.has("child")).toBe(true)
    expect(internal.sessionDirectories.get("child")).toBe("/repo")
  })

  it("shares one in-flight adoption and rolls back every caller on failure", async () => {
    const details = Promise.withResolvers<{ data: unknown }>()
    let getCalls = 0
    const client = createClient({
      sessionGet: () => {
        getCalls++
        return details.promise
      },
    })
    const { internal } = makeProvider(client)
    internal.trackedSessionIds.add("s1")
    internal.sessionDirectories.set("s1", "/repo")
    internal.sessionGitDirectories.set("s1", "/repo/.git")

    const first = internal.adoptChildSession("child", "s1")
    const second = internal.adoptChildSession("child", "s1")
    expect(second).toBe(first)
    expect(getCalls).toBe(1)
    details.reject(new Error("adoption failed"))
    const [a, b] = await Promise.allSettled([first, second])
    expect(a.status).toBe("rejected")
    expect(b.status).toBe("rejected")
    expect(internal.adoptedChildSessions.has("child")).toBe(false)
    expect(internal.trackedSessionIds.has("child")).toBe(false)
    expect(internal.sessionDirectories.has("child")).toBe(false)
    expect(internal.sessionGitDirectories.has("child")).toBe(false)
    expect(internal.adoptions.has("child")).toBe(false)
  })

  it("keeps explicit-open tracking when a concurrent adoption fails", async () => {
    const child = { ...mkSession(), id: "child", parentID: "s1", directory: "/repo", title: "Child" }
    const details = Promise.withResolvers<{ data: unknown }>()
    let gets = 0
    const client = createClient({
      sessionGet: () => {
        gets++
        return gets === 1 ? details.promise : Promise.resolve({ data: child })
      },
      messagesBySession: { child: [] },
    })
    const routes = new ProjectRouteService()
    const { internal } = makeProvider(client, {
      rootDirectory: () => "/repo",
      projectQualifier: () => ({ projectId: "project" }),
      routeService: routes,
    })
    internal.trackedSessionIds.add("s1")
    internal.sessionDirectories.set("s1", "/repo/worktree")
    internal.sessionGitDirectories.set("s1", "/repo/.git")

    const adoption = internal.adoptChildSession("child", "s1")
    await waitFor(() => gets === 1)
    expect(internal.adoptedChildSessions.has("child")).toBe(true)

    await internal.handleLoadMessages("child", { mode: "replace" })
    expect(internal.adoptedChildSessions.has("child")).toBe(false)
    expect(internal.trackedSessionIds.has("child")).toBe(true)

    details.reject(new Error("adoption failed"))
    const [result] = await Promise.allSettled([adoption])
    expect(result.status).toBe("rejected")
    expect(internal.trackedSessionIds.has("child")).toBe(true)
    expect(internal.sessionDirectories.get("child")).toBe("/repo/worktree")
    expect(internal.sessionGitDirectories.get("child")).toBe("/repo/.git")
    expect(internal.owners.has("child")).toBe(true)
  })

  it("drops a late adopt snapshot after the child is released", async () => {
    const child = { ...mkSession(), id: "child", parentID: "s1", directory: "/repo", title: "Child" }
    const details = Promise.withResolvers<{ data: unknown }>()
    const client = createClient({ sessionGet: () => details.promise })
    const { internal, sent } = makeProvider(client)
    internal.trackedSessionIds.add("s1")

    internal.handleEvent(
      {
        type: "message.part.updated",
        properties: {
          sessionID: "s1",
          part: {
            id: "parent-task",
            sessionID: "s1",
            messageID: "parent-m1",
            type: "tool",
            tool: "task",
            metadata: { sessionId: "child" },
            state: { status: "running", input: { description: "work", subagent_type: "general" } },
          },
        },
      },
      "/repo",
    )
    await Promise.resolve()
    internal.releaseChildSession("child")
    details.resolve({ data: child })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(sent.some((msg) => (msg as { type?: string }).type === "sessionUpdated")).toBe(false)
    expect(internal.adoptedChildSessions.has("child")).toBe(false)
    expect(internal.trackedSessionIds.has("child")).toBe(false)
  })

  it("stops forwarding hidden child transcript events once explicitly opened", async () => {
    const child = { ...mkSession(), id: "child", parentID: "s1", directory: "/repo", title: "Child" }
    const client = createClient({ sessionGet: async () => ({ data: child }) })
    const { internal, sent } = makeProvider(client)
    internal.trackedSessionIds.add("child")
    internal.adoptedChildSessions.add("child")

    await internal.handleLoadMessages("child", { mode: "replace" })
    expect(internal.adoptedChildSessions.has("child")).toBe(false)

    sent.length = 0
    internal.handleEvent(
      {
        type: "message.part.updated",
        properties: {
          sessionID: "child",
          part: { id: "text", sessionID: "child", messageID: "m1", type: "text", text: "hello" },
        },
      },
      "/repo",
    )
    await waitFor(() => sent.some((msg) => (msg as { type?: string }).type === "partUpdated"))
    expect(sent).toContainEqual(expect.objectContaining({ type: "partUpdated", sessionID: "child" }))
  })

  it("releases inspector-only children after their sync completes", async () => {
    const child = { ...mkSession(), id: "child", parentID: "s1", directory: "/repo", title: "Child" }
    const client = createClient({ sessionGet: async () => ({ data: child }), messagesBySession: { child: [] } })
    const routes = new ProjectRouteService()
    const { internal, sent } = makeProvider(client, {
      rootDirectory: () => "/repo",
      projectQualifier: () => ({ projectId: "project" }),
      routeService: routes,
    })
    internal.trackedSessionIds.add("s1")
    internal.sessionDirectories.set("s1", "/repo/worktree")
    internal.sessionGitDirectories.set("s1", "/repo/.git")

    internal.handleChildSyncMessage({
      type: "syncSession",
      sessionID: "child",
      parentSessionID: "s1",
      scope: "inspector",
    })
    await waitFor(() =>
      sent.some(
        (msg) =>
          (msg as { type?: string; sessionID?: string }).type === "messagesLoaded" &&
          (msg as { sessionID?: string }).sessionID === "child",
      ),
    )
    expect(internal.trackedSessionIds.has("child")).toBe(true)
    expect(internal.sessionDirectories.get("child")).toBe("/repo/worktree")
    expect(internal.sessionGitDirectories.get("child")).toBe("/repo/.git")
    expect(internal.owners.has("child")).toBe(true)

    internal.handleChildSyncMessage({ type: "unsyncSession", sessionID: "child", scope: "inspector" })
    expect(internal.inspectorSessionIds.has("child")).toBe(false)
    expect(internal.syncedChildSessions.has("child")).toBe(false)
    expect(internal.trackedSessionIds.has("child")).toBe(false)
    expect(internal.sessionDirectories.has("child")).toBe(false)
    expect(internal.sessionGitDirectories.has("child")).toBe(false)
    expect(internal.owners.has("child")).toBe(false)
  })

  it("rolls back inspector-only sync state when the transcript fetch fails", async () => {
    const client = createClient({
      sessionGet: async () => {
        throw new Error("sync failed")
      },
    })
    const routes = new ProjectRouteService()
    const { internal, sent } = makeProvider(client, {
      rootDirectory: () => "/repo",
      projectQualifier: () => ({ projectId: "project" }),
      routeService: routes,
    })
    internal.trackedSessionIds.add("s1")
    internal.sessionDirectories.set("s1", "/repo/worktree")
    internal.sessionGitDirectories.set("s1", "/repo/.git")

    internal.handleChildSyncMessage({
      type: "syncSession",
      sessionID: "child",
      parentSessionID: "s1",
      scope: "inspector",
    })
    await waitFor(() => !internal.trackedSessionIds.has("child") && !internal.syncedChildSessions.has("child"))

    expect(internal.inspectorSessionIds.has("child")).toBe(true)
    expect(internal.sessionDirectories.has("child")).toBe(false)
    expect(internal.sessionGitDirectories.has("child")).toBe(false)
    expect(internal.owners.has("child")).toBe(false)
    expect(sent.some((msg) => (msg as { type?: string }).type === "messagesLoaded")).toBe(false)

    internal.handleChildSyncMessage({ type: "unsyncSession", sessionID: "child", scope: "inspector" })
    expect(internal.inspectorSessionIds.has("child")).toBe(false)
    expect(internal.trackedSessionIds.has("child")).toBe(false)
    expect(internal.sessionDirectories.has("child")).toBe(false)
    expect(internal.owners.has("child")).toBe(false)
  })

  it("keeps an explicitly loaded inspector transcript when the sync fetch fails", async () => {
    const child = { ...mkSession(), id: "child", parentID: "s1", directory: "/repo", title: "Child" }
    const details = Promise.withResolvers<{ data: unknown }>()
    let getCalls = 0
    const client = createClient({
      sessionGet: () => {
        getCalls++
        return details.promise
      },
      messagesBySession: { child: [] },
    })
    const routes = new ProjectRouteService()
    const { internal, sent } = makeProvider(client, {
      rootDirectory: () => "/repo",
      projectQualifier: () => ({ projectId: "project" }),
      routeService: routes,
    })
    internal.trackedSessionIds.add("s1")
    internal.sessionDirectories.set("s1", "/repo/worktree")
    internal.sessionGitDirectories.set("s1", "/repo/.git")

    internal.handleChildSyncMessage({
      type: "syncSession",
      sessionID: "child",
      parentSessionID: "s1",
      scope: "inspector",
    })
    await waitFor(() => getCalls === 1)
    await internal.handleLoadMessages("child", { mode: "replace", focus: false })
    details.reject(new Error("sync failed"))
    await waitFor(() => !internal.syncedChildSessions.has("child"))

    expect(internal.inspectorSessionIds.has("child")).toBe(true)
    expect(internal.trackedSessionIds.has("child")).toBe(true)
    expect(internal.sessionDirectories.get("child")).toBe("/repo/worktree")
    expect(internal.sessionGitDirectories.get("child")).toBe("/repo/.git")
    expect(internal.owners.has("child")).toBe(true)

    sent.length = 0
    internal.handleEvent(
      {
        type: "message.part.updated",
        properties: {
          sessionID: "child",
          part: { id: "text", sessionID: "child", messageID: "m1", type: "text", text: "hello" },
        },
      },
      "/repo",
    )
    await waitFor(() =>
      sent.some(
        (msg) =>
          (msg as { type?: string; sessionID?: string }).type === "partUpdated" &&
          (msg as { sessionID?: string }).sessionID === "child",
      ),
    )

    internal.handleChildSyncMessage({ type: "unsyncSession", sessionID: "child", scope: "inspector" })
    expect(internal.trackedSessionIds.has("child")).toBe(false)
    expect(internal.sessionDirectories.has("child")).toBe(false)
    expect(internal.sessionGitDirectories.has("child")).toBe(false)
    expect(internal.owners.has("child")).toBe(false)
  })

  it("keeps inspector sync state when another consumer owns the child", async () => {
    const client = createClient({
      sessionGet: async () => {
        throw new Error("sync failed")
      },
    })
    const routes = new ProjectRouteService()
    const { internal } = makeProvider(client, {
      rootDirectory: () => "/repo",
      projectQualifier: () => ({ projectId: "project" }),
      routeService: routes,
    })
    internal.trackedSessionIds.add("s1")
    internal.trackedSessionIds.add("child")
    internal.openSessionIds.add("child")
    internal.sessionDirectories.set("s1", "/repo/worktree")
    internal.sessionGitDirectories.set("s1", "/repo/.git")

    internal.handleChildSyncMessage({
      type: "syncSession",
      sessionID: "child",
      parentSessionID: "s1",
      scope: "inspector",
    })
    await waitFor(() => !internal.syncedChildSessions.has("child"))

    expect(internal.trackedSessionIds.has("child")).toBe(true)
    expect(internal.sessionDirectories.get("child")).toBe("/repo/worktree")
    expect(internal.sessionGitDirectories.get("child")).toBe("/repo/.git")
    expect(internal.owners.has("child")).toBe(true)

    internal.handleChildSyncMessage({ type: "unsyncSession", sessionID: "child", scope: "inspector" })
    expect(internal.trackedSessionIds.has("child")).toBe(true)
    expect(internal.sessionDirectories.get("child")).toBe("/repo/worktree")
    expect(internal.sessionGitDirectories.get("child")).toBe("/repo/.git")
    expect(internal.owners.has("child")).toBe(true)
  })

  it("ignores a stale inspector sync after unsync and resync", async () => {
    const child = { ...mkSession(), id: "child", parentID: "s1", directory: "/repo", title: "Child" }
    const gets = [Promise.withResolvers<{ data: unknown }>(), Promise.withResolvers<{ data: unknown }>()]
    const histories = [Promise.withResolvers<{ data: unknown[] }>(), Promise.withResolvers<{ data: unknown[] }>()]
    let getCalls = 0
    let historyCalls = 0
    const client = createClient({ sessionGet: () => gets[getCalls++]!.promise })
    client.session.messages = async () => histories[historyCalls++]!.promise as never
    const { internal, sent } = makeProvider(client)
    internal.trackedSessionIds.add("s1")

    const sync = () =>
      internal.handleChildSyncMessage({
        type: "syncSession",
        sessionID: "child",
        parentSessionID: "s1",
        scope: "inspector",
      })
    const unsync = () =>
      internal.handleChildSyncMessage({ type: "unsyncSession", sessionID: "child", scope: "inspector" })

    sync()
    await waitFor(() => getCalls === 1 && historyCalls === 1)
    unsync()
    sync()
    await waitFor(() => getCalls === 2 && historyCalls === 2)

    const message = (id: string) => ({
      info: { ...mkMessage(id, "assistant", 1).info, sessionID: "child" },
      parts: [],
    })
    gets[0]!.resolve({ data: child })
    histories[0]!.resolve({ data: [message("stale")] })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(
      sent.filter(
        (msg) =>
          (msg as { type?: string; sessionID?: string }).type === "messagesLoaded" &&
          (msg as { sessionID?: string }).sessionID === "child",
      ),
    ).toEqual([])

    gets[1]!.resolve({ data: child })
    histories[1]!.resolve({ data: [message("fresh")] })
    await waitFor(() =>
      sent.some(
        (msg) =>
          (msg as { type?: string; sessionID?: string }).type === "messagesLoaded" &&
          (msg as { sessionID?: string }).sessionID === "child",
      ),
    )
    const loaded = sent.find(
      (msg): msg is { messages: { id: string }[] } =>
        (msg as { type?: string; sessionID?: string }).type === "messagesLoaded" &&
        (msg as { sessionID?: string }).sessionID === "child",
    )
    expect(loaded!.messages.map((item) => item.id)).toEqual(["fresh"])
  })

  it("drops an in-flight inspector sync after the child is deleted", async () => {
    const child = { ...mkSession(), id: "child", parentID: "s1", directory: "/repo", title: "Child" }
    const details = Promise.withResolvers<{ data: unknown }>()
    const history = Promise.withResolvers<{ data: unknown[] }>()
    let getCalls = 0
    let historyCalls = 0
    const client = createClient({
      sessionGet: () => {
        getCalls++
        return details.promise
      },
    })
    client.session.messages = async () => {
      historyCalls++
      return history.promise as never
    }
    const { internal, sent } = makeProvider(client)
    internal.trackedSessionIds.add("s1")

    const sync = internal.handleSyncSession("child", "s1")
    await waitFor(() => getCalls === 1 && historyCalls === 1)
    internal.pruneDeletedSession("child")
    details.resolve({ data: child })
    history.resolve({ data: [] })
    await sync

    expect(sent.some((msg) => (msg as { type?: string }).type === "sessionUpdated")).toBe(false)
    expect(sent.some((msg) => (msg as { type?: string }).type === "messagesLoaded")).toBe(false)
    expect(internal.trackedSessionIds.has("child")).toBe(false)
  })

  it("clears inspector transcript forwarding even when release is guarded by an open session", async () => {
    const child = { ...mkSession(), id: "child", parentID: "s1", directory: "/repo", title: "Child" }
    const client = createClient({ sessionGet: async () => ({ data: child }) })
    const { internal, sent } = makeProvider(client)
    internal.trackedSessionIds.add("child")
    internal.openSessionIds.add("child")
    expect(
      internal.handleChildSyncMessage({
        type: "syncSession",
        sessionID: "child",
        parentSessionID: "s1",
        scope: "inspector",
      }),
    ).toBe(true)
    await waitFor(() =>
      sent.some(
        (msg) =>
          (msg as { type?: string; sessionID?: string }).type === "messagesLoaded" &&
          (msg as { sessionID?: string }).sessionID === "child",
      ),
    )
    expect(internal.syncedChildSessions.has("child")).toBe(true)

    internal.handleChildSyncMessage({ type: "unsyncSession", sessionID: "child", scope: "inspector" })
    expect(internal.inspectorSessionIds.has("child")).toBe(false)
    expect(internal.syncedChildSessions.has("child")).toBe(false)
    expect(internal.openSessionIds.has("child")).toBe(true)
  })

  it("discards streamed tool input for hidden adopted children", () => {
    const child = { ...mkSession(), id: "child", parentID: "s1", directory: "/repo", title: "Child" }
    const client = createClient({ sessionGet: async () => ({ data: child }) })
    const { internal, sent, connection } = makeProvider(client)
    ;(
      connection as unknown as { resolveEventSessionId: (event: Record<string, any>) => string | undefined }
    ).resolveEventSessionId = (event) =>
      event.type === "session.next.tool.input.delta" ? event.properties?.sessionID : undefined
    internal.trackedSessionIds.add("child")
    internal.adoptedChildSessions.add("child")
    const inputs = (
      internal as unknown as {
        inputs: { track: (part: unknown) => unknown; discard: (callID: string) => void; calls: Map<string, unknown> }
      }
    ).inputs
    inputs.track({
      id: "p1",
      sessionID: "child",
      messageID: "m1",
      callID: "call-1",
      type: "tool",
      tool: "write",
      state: { status: "pending", input: {} },
    })
    expect(inputs.calls.size).toBe(1)
    internal.handleEvent(
      {
        type: "session.next.tool.input.delta",
        properties: { sessionID: "child", callID: "call-1", delta: '{"filePath":"/a.ts","content":"x' },
      },
      "/repo",
    )
    expect(inputs.calls.size).toBe(0)
    expect(sent).toEqual([])
  })

  it("drops transcript events for hidden adopted children until a task card subscribes", async () => {
    const child = { ...mkSession(), id: "child", parentID: "s1", directory: "/repo", title: "Child" }
    const client = createClient({ sessionGet: async () => ({ data: child }) })
    const { internal, sent } = makeProvider(client)
    internal.trackedSessionIds.add("s1")
    internal.trackedSessionIds.add("child")
    internal.adoptedChildSessions.add("child")

    internal.handleEvent(
      {
        type: "message.part.updated",
        properties: {
          sessionID: "child",
          part: {
            id: "p1",
            sessionID: "child",
            messageID: "m1",
            type: "tool",
            tool: "read",
            state: { status: "running", input: { filePath: "/a" }, output: "hidden" },
          },
        },
      },
      "/repo",
    )
    expect(sent).toEqual([])
  })
})

describe("KiloProvider setOrganization dispatch", () => {
  it("answers a request whose organization id cannot be dispatched", async () => {
    const client = createClient()
    const { internal, sent } = makeProvider(client)
    const listener =
      Promise.withResolvers<
        (message: { type: string; organizationId?: unknown; requestID?: string }) => Promise<void>
      >()
    internal.setupWebviewMessageHandler({
      onDidReceiveMessage: (handler: (message: never) => Promise<void>) => {
        listener.resolve(handler)
        return { dispose: () => {} }
      },
    })
    const receive = await listener.promise

    // Every dispatched switch must be answered, so a value the host cannot
    // dispatch still reports a correlated failure instead of staying pending.
    await receive({ type: "setOrganization", organizationId: 42, requestID: "request-bad" })

    const results = sent.filter(
      (msg) =>
        typeof msg === "object" && msg !== null && (msg as { type?: unknown }).type === "organizationSwitchResult",
    )
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({ requestID: "request-bad", ok: false, data: null })
    // The reply carries no message of its own, so the webview stays localized.
    expect("error" in (results[0] as object)).toBe(false)
    expect(client.switched).toEqual([])
  })
})
