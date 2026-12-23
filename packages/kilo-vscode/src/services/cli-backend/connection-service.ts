import * as vscode from "vscode"
import { ServerManager, type ServerInstance } from "./server-manager"
import { createKiloClient, type EventSessionTurnClose, type KiloClient } from "@kilocode/sdk/v2/client"
import { SdkSSEAdapter, type SSEPayload } from "./sdk-sse-adapter"
import type { ServerConfig } from "./types"
import { createDuplicateEventFilter, resolveEventSessionId as resolveEventSessionIdPure } from "./connection-utils"
import { SandboxPreference } from "../sandbox-preference"
import { ExplicitAbortState } from "./explicit-abort"
import { createBoundedCliFetch } from "./bounded-fetch" // bounded CLI request timeout (#16497)
import {
  DEEP_HEALTH_FAILURE_THRESHOLD,
  SHALLOW_FAILURE_THRESHOLD,
  nextDeepHealthFailureCount,
  nextShallowFailureCount,
  shouldRestartForUnresponsiveness,
  shouldRestartForWedge,
} from "./wedge-recovery" // wedged database auto-recovery (#16497)
import type { PermissionResponseResult } from "../../kilo-provider/handlers/permission-handler"

export type ConnectionState = "connecting" | "connected" | "disconnected" | "error"
type SSEEventListener = (event: SSEPayload, directory?: string) => void
type StateListener = (state: ConnectionState, error?: Error) => void
type SSEEventFilter = (event: SSEPayload, directory?: string) => boolean
type NotificationDismissListener = (notificationId: string) => void
type SessionAcknowledgedListener = (sessionID: string, eventID: string) => void
type LanguageChangeListener = (locale: string) => void
type ProfileChangeListener = (msg: unknown) => void
type FavoritesChangeListener = (favorites: Array<{ providerID: string; modelID: string }>) => void
type ModelSelectorExpandedListener = (value: boolean) => void
type ClearPendingPromptsListener = () => void
type DirectoryProvider = () => string[]
const DRAIN_CONCURRENCY = 4

async function parallel(items: string[], fn: (item: string) => Promise<void>): Promise<void> {
  let next = 0
  const errors = new Map<number, unknown>()
  const worker = async () => {
    while (errors.size === 0) {
      const index = next++
      if (index >= items.length) return
      try {
        await fn(items[index]!)
      } catch (error) {
        errors.set(index, error)
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(DRAIN_CONCURRENCY, items.length) }, worker))
  if (errors.size === 0) return
  const failures = [...errors].sort((a, b) => a[0] - b[0])
  for (const [index, error] of failures.slice(1)) {
    console.warn(`[Kilo New] ConnectionService: Additional prompt drain failed for ${items[index]}:`, error)
  }
  throw failures[0]![1]
}

function isNotFound(err: unknown) {
  if (!err || typeof err !== "object") return false
  const obj = err as Record<string, unknown>
  if (obj.name === "NotFoundError") return true
  if (obj._tag === "NotFound") return true
  if (obj.status === 404) return true
  if (obj.data && typeof obj.data === "object") {
    const data = obj.data as Record<string, unknown>
    return data.name === "NotFoundError" || data._tag === "NotFound"
  }
  return false
}

function sameSet(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false
  for (const id of a) if (!b.has(id)) return false
  return true
}

// Poll /global/health every 10 seconds.
// This provides a second detection channel for server death independent of the SSE heartbeat.
const HEALTH_POLL_INTERVAL_MS = 10_000
// Probe budgets for wedged/unresponsive CLI detection (#16497)
const SHALLOW_HEALTH_TIMEOUT_MS = 3_000
const DEEP_HEALTH_TIMEOUT_MS = 5_000
const PERMISSION_RESPONSE_TTL_MS = 60_000
const PERMISSION_RESPONSE_LIMIT = 256

/** Reject all pending network-offline waits for a given directory. */
async function drainNetworkWaits(client: KiloClient, dir: string) {
  const { data: waits, error: err } = await client.network.list({ directory: dir })
  if (err) throw new Error(`Failed to list network waits for ${dir}: ${String(err)}`)
  if (!waits) return
  for (const w of waits) {
    const { error } = await client.network.reject({ requestID: w.id, directory: dir })
    if (error) throw new Error(`Failed to reject network wait ${w.id}: ${String(error)}`)
  }
}

/**
 * Shared connection service that owns the single ServerManager, KiloClient (SDK), and SdkSSEAdapter.
 * Multiple KiloProvider instances subscribe to it for SSE events and state changes.
 */
export class KiloConnectionService {
  readonly sandboxPreference: SandboxPreference
  private readonly serverManager: ServerManager
  private client: KiloClient | null = null
  private sseClient: SdkSSEAdapter | null = null
  private info: { port: number } | null = null
  private config: ServerConfig | null = null
  private state: ConnectionState = "disconnected"
  private error: Error | null = null
  private connectPromise: Promise<void> | null = null
  private healthPollTimer: ReturnType<typeof setTimeout> | null = null
  // Wedged/unresponsive CLI detection and single-flight recovery (#16497).
  // The poll loop is self-scheduled (one round schedules the next), so rounds can never overlap.
  private healthGeneration = 0
  private shallowFailures = 0
  private deepHealthFailures = 0
  private wedgeRecoveryPromise: Promise<void> | null = null
  private restarting = false
  private disposed = false

  private readonly eventListeners: Set<SSEEventListener> = new Set()
  private readonly filteredListeners = new Set<{ filter: SSEEventFilter; listener: SSEEventListener }>()
  private readonly explicitAborts = new ExplicitAbortState()
  private readonly stateListeners: Set<StateListener> = new Set()
  private readonly notificationDismissListeners: Set<NotificationDismissListener> = new Set()
  private readonly sessionAcknowledgedListeners: Set<SessionAcknowledgedListener> = new Set()
  private readonly completions = new Map<string, { id: string; event?: EventSessionTurnClose }>()
  private readonly languageChangeListeners: Set<LanguageChangeListener> = new Set()
  private readonly profileChangeListeners: Set<ProfileChangeListener> = new Set()
  private readonly enrollmentChangeListeners = new Set<() => void>()
  private readonly favoritesChangeListeners: Set<FavoritesChangeListener> = new Set()
  private readonly modelSelectorExpandedListeners: Set<ModelSelectorExpandedListener> = new Set()
  private readonly clearPendingPromptsListeners: Set<ClearPendingPromptsListener> = new Set()
  private readonly directoryProviders: Set<DirectoryProvider> = new Set()
  private rootDirectory: string | undefined = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
  private currentDirectory: string | undefined
  private readonly permissionDirectories: Map<string, string> = new Map()
  private readonly permissionSessions: Map<string, string> = new Map()
  private readonly permissionResponses = new Map<
    string,
    {
      sessionID: string
      promise?: Promise<PermissionResponseResult>
      result?: PermissionResponseResult
      expires: number
      discard?: boolean
    }
  >()
  private permissionRevision = 0
  private readonly questionDirectories: Map<string, string> = new Map()
  private questionRevision = 0

  /**
   * Shared mapping used to resolve session scope for events that don't reliably include a sessionID.
   * Used primarily for message.part.updated where only messageID may be present.
   */
  private readonly messageSessionIdsByMessageId: Map<string, string> = new Map()

  private readonly viewerId = crypto.randomUUID()
  private active = true
  private windowStateDisposable: vscode.Disposable | null = null
  private checkinTimer: ReturnType<typeof setInterval> | null = null
  /** Provider key → attached (retained for remote control) session IDs. */
  private readonly attached: Map<string, Set<string>> = new Map()
  /** Provider key → visibly rendered session IDs. */
  private readonly visible: Map<string, Set<string>> = new Map()
  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  private viewedSending = false
  private viewedDirty = false
  private unsubRemote: (() => void) | null = null

  constructor(
    context: vscode.ExtensionContext,
    env?: () => Promise<Record<string, string>>,
    private readonly prepare?: (directory: string) => Promise<void>,
  ) {
    const state =
      context.workspaceState ??
      ({
        get: <T>(_key: string, fallback?: T) => fallback,
        update: async () => undefined,
      } satisfies Pick<vscode.Memento, "get" | "update">)
    this.sandboxPreference = new SandboxPreference(state)
    this.serverManager = new ServerManager(context, (code, signal) => this.handleServerExit(code, signal), env)
    this.active = vscode.window.state.focused
    this.windowStateDisposable = vscode.window.onDidChangeWindowState((ws) => {
      this.active = ws.focused
      this.flushViewed()
    })
  }

  /**
   * Lazily start server + SSE. Multiple callers share the same promise.
   */
  async connect(workspaceDir: string): Promise<void> {
    this.trackDirectory(workspaceDir)
    if (this.connectPromise) {
      return this.connectPromise
    }
    if (this.state === "connected") {
      return
    }

    // Mark as connecting early so concurrent callers won't start another connection attempt.
    this.setState("connecting")

    this.connectPromise = this.doConnect(workspaceDir)
    try {
      await this.connectPromise
    } catch (error) {
      // If doConnect() fails before SSE can emit a state transition, avoid leaving consumers stuck in "connecting".
      this.setState("error", this.error ?? (error instanceof Error ? error : new Error(String(error))))
      throw error
    } finally {
      this.connectPromise = null
    }
  }

  /**
   * Get the shared SDK client. Throws if not connected.
   */
  getClient(): KiloClient {
    if (!this.client || this.state !== "connected") {
      throw new Error("Not connected — call connect() first")
    }
    return this.client
  }

  async prepareTools(directory: string): Promise<void> {
    await this.prepare?.(directory)
  }

  /**
   * Get the shared SDK client, auto-connecting if not yet started.
   * Accepts an optional directory to use as the workspace root; falls back
   * to the first VS Code workspace folder. Throws if neither is available
   * or if the connection fails.
   */
  async getClientAsync(dir?: string): Promise<KiloClient> {
    if (dir) this.trackDirectory(dir)
    if (this.client && this.state === "connected") return this.client
    const root = dir ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
    if (!root) throw new Error("No workspace folder open")
    this.trackDirectory(root)
    await this.connect(root)
    return this.getClient()
  }

  /** Directories that may own directory-scoped requests on the shared backend. */
  getKnownDirectories(): string[] {
    const dirs = new Set<string>()
    if (this.rootDirectory) dirs.add(this.rootDirectory)
    if (this.currentDirectory) dirs.add(this.currentDirectory)
    for (const provider of this.directoryProviders) {
      for (const dir of provider()) {
        if (dir) dirs.add(dir)
      }
    }
    return [...dirs]
  }

  /**
   * Get server info (port). Returns null if not connected.
   */
  getServerInfo(): { port: number } | null {
    return this.info
  }

  /** The live CLI process identity, so state owned by an enrollment survives an SDK client replacement. */
  getServerInstance(): ServerInstance | null {
    return this.serverManager.getInstance()
  }

  /**
   * Get server config (baseUrl + password). Returns null if not connected.
   * Used by TelemetryProxy to POST events to the CLI server.
   */
  getServerConfig(): ServerConfig | null {
    return this.config
  }

  /**
   * Set the remote status service. When remote is disabled, flushViewed()
   * is a no-op. When remote becomes enabled (startup refresh, user toggle,
   * or SSE event), the accumulated focused/opened state is automatically
   * flushed so the server is never left unaware of already-open sessions.
   */
  setRemoteService(service: import("../RemoteStatusService").RemoteStatusService | null): void {
    this.unsubRemote?.()
    this.unsubRemote = null
    if (service) {
      this.unsubRemote = service.onChange((state) => {
        if (state.enabled) this.flushViewed()
      })
    }
  }

  /**
   * Current connection state.
   */
  getConnectionState(): ConnectionState {
    return this.state
  }

  /**
   * Last connection error. Cleared when a new connection attempt begins.
   */
  getConnectionError(): Error | null {
    return this.error
  }

  /**
   * Subscribe to SSE events. Returns unsubscribe function.
   */
  onEvent(listener: SSEEventListener): () => void {
    this.eventListeners.add(listener)
    return () => {
      this.eventListeners.delete(listener)
    }
  }

  /**
   * Subscribe to SSE events with a filter. The filter runs for every incoming SSE event.
   */
  onEventFiltered(filter: SSEEventFilter, listener: SSEEventListener): () => void {
    const entry = { filter, listener }
    this.filteredListeners.add(entry)
    return () => {
      this.filteredListeners.delete(entry)
    }
  }

  async runExplicitAbort<T>(sessionID: string, directory: string, action: () => Promise<T>): Promise<T> {
    const id = this.explicitAborts.begin(sessionID, directory)
    return action().then(
      (result) => {
        this.explicitAborts.finish(sessionID, directory, id, true)
        return result
      },
      (error) => {
        for (const item of this.explicitAborts.finish(sessionID, directory, id, false)) {
          this.broadcastFiltered(item.event, item.directory)
        }
        throw error
      },
    )
  }

  /**
   * Record a messageID -> sessionID mapping, typically from message.updated or from HTTP message history.
   */
  recordMessageSessionId(messageId: string, sessionId: string): void {
    if (!messageId || !sessionId) {
      return
    }
    this.messageSessionIdsByMessageId.set(messageId, sessionId)
  }

  /**
   * Remove all messageID → sessionID entries for a given session.
   * Called when a session is deleted or otherwise pruned so the map
   * does not grow unbounded over the extension lifetime.
   *
   * Also drops the session from any provider's focused or opened set
   * so the server's `viewed` notification stops advertising a deleted
   * id after external (CLI/TUI/cascade) deletes arrive via SSE.
   */
  pruneSession(sessionId: string): void {
    this.explicitAborts.remove(sessionId)
    for (const [mid, sid] of this.messageSessionIdsByMessageId) {
      if (sid === sessionId) this.messageSessionIdsByMessageId.delete(mid)
    }
    for (const [key, ids] of this.attached) {
      if (!ids.has(sessionId)) continue
      ids.delete(sessionId)
      if (ids.size === 0) this.attached.delete(key)
    }
    for (const [key, ids] of this.visible) {
      if (!ids.has(sessionId)) continue
      ids.delete(sessionId)
      if (ids.size === 0) this.visible.delete(key)
    }
    this.flushViewed()
  }

  /**
   * Remove permission state only after the backend session is deleted. A normal
   * prune can temporarily release a live child, so its route and response claim
   * must remain available to another provider.
   */
  clearPermissionSession(sessionID: string): void {
    for (const [id, sid] of this.permissionSessions) {
      if (sid !== sessionID) continue
      this.permissionSessions.delete(id)
      this.permissionDirectories.delete(id)
      this.permissionRevision += 1
    }
    this.clearPermissionResponsesForSession(sessionID)
  }

  /**
   * Best-effort sessionID extraction for an SSE event.
   * Returns undefined for global events.
   */
  resolveEventSessionId(event: SSEPayload): string | undefined {
    return resolveEventSessionIdPure(
      event,
      (messageId) => this.messageSessionIdsByMessageId.get(messageId),
      (messageId, sessionId) => this.recordMessageSessionId(messageId, sessionId),
    )
  }

  recordPermissionDirectory(requestID: string, directory: string, sessionID?: string): void {
    if (!requestID || !directory) {
      return
    }
    this.permissionDirectories.set(requestID, directory)
    if (sessionID) this.permissionSessions.set(requestID, sessionID)
  }

  getPermissionDirectory(requestID: string): string | undefined {
    return this.permissionDirectories.get(requestID)
  }

  getPermissionSession(requestID: string): string | undefined {
    return this.permissionSessions.get(requestID)
  }

  clearPermissionDirectory(requestID: string): void {
    this.permissionDirectories.delete(requestID)
    this.permissionSessions.delete(requestID)
    this.permissionRevision += 1
  }

  getPermissionRevision(): number {
    return this.permissionRevision
  }

  prunePermissionDirectories(active: Set<string>, dirs?: Set<string>): void {
    const size = this.permissionDirectories.size
    for (const [id, dir] of this.permissionDirectories) {
      if (active.has(id)) {
        continue
      }
      if (dirs && !dirs.has(dir)) {
        continue
      }
      this.permissionDirectories.delete(id)
      this.permissionSessions.delete(id)
    }
    if (this.permissionDirectories.size !== size) this.permissionRevision += 1
  }

  runPermissionResponse(
    requestID: string,
    sessionID: string,
    action: () => Promise<PermissionResponseResult>,
  ): Promise<PermissionResponseResult> {
    this.prunePermissionResponses()
    const current = this.permissionResponses.get(requestID)
    if (current?.promise) return current.promise
    if (current?.result) return Promise.resolve(current.result)

    const promise = Promise.resolve().then(action)
    const record: {
      sessionID: string
      promise?: Promise<PermissionResponseResult>
      result?: PermissionResponseResult
      expires: number
      discard?: boolean
    } = { sessionID, promise, expires: Number.POSITIVE_INFINITY }
    this.permissionResponses.set(requestID, record)
    void promise.then(
      (result) => {
        if (this.permissionResponses.get(requestID) !== record) return
        if (result.kind === "error") {
          this.permissionResponses.delete(requestID)
          return
        }
        if (record.discard) {
          this.permissionResponses.delete(requestID)
          return
        }
        record.promise = undefined
        record.result = result
        record.expires = Date.now() + PERMISSION_RESPONSE_TTL_MS
        this.prunePermissionResponses()
      },
      () => {
        if (this.permissionResponses.get(requestID) === record) this.permissionResponses.delete(requestID)
      },
    )
    return promise
  }

  isPermissionResponseClaimed(requestID: string): boolean {
    this.prunePermissionResponses()
    return this.permissionResponses.has(requestID)
  }

  clearPermissionResponse(requestID: string): void {
    this.permissionResponses.delete(requestID)
  }

  // Preserve in-flight claims until their action settles; dropping one here can
  // let a duplicate caller start a second backend response sequence.
  clearPermissionResponsesForSession(sessionID: string): void {
    for (const [id, record] of this.permissionResponses) {
      if (record.sessionID !== sessionID) continue
      if (record.promise) record.discard = true
      else this.permissionResponses.delete(id)
    }
  }

  private prunePermissionResponses(): void {
    const now = Date.now()
    for (const [id, record] of this.permissionResponses) {
      if (record.expires !== Number.POSITIVE_INFINITY && record.expires <= now) this.permissionResponses.delete(id)
    }
    while (this.permissionResponses.size > PERMISSION_RESPONSE_LIMIT) {
      const id = [...this.permissionResponses].find(([, record]) => record.promise === undefined)?.[0]
      if (!id) return
      this.permissionResponses.delete(id)
    }
  }

  recordQuestionDirectory(requestID: string, directory: string): void {
    if (!requestID || !directory) {
      return
    }
    this.questionDirectories.set(requestID, directory)
  }

  getQuestionDirectory(requestID: string): string | undefined {
    return this.questionDirectories.get(requestID)
  }

  clearQuestionDirectory(requestID: string): void {
    this.questionDirectories.delete(requestID)
    // A resolved request must invalidate an in-flight recovery scan so stale list data cannot repost it.
    this.questionRevision += 1
  }

  getQuestionRevision(): number {
    return this.questionRevision
  }

  pruneQuestionDirectories(active: Set<string>, dirs: Set<string>): void {
    const size = this.questionDirectories.size
    for (const [id, dir] of this.questionDirectories) {
      if (active.has(id) || !dirs.has(dir)) continue
      this.questionDirectories.delete(id)
    }
    if (this.questionDirectories.size !== size) this.questionRevision += 1
  }

  /**
   * Subscribe to notification dismiss events broadcast from any KiloProvider. Returns unsubscribe function.
   */
  onNotificationDismissed(listener: NotificationDismissListener): () => void {
    this.notificationDismissListeners.add(listener)
    return () => {
      this.notificationDismissListeners.delete(listener)
    }
  }

  /**
   * Broadcast a notification dismiss event to all subscribed KiloProvider instances.
   */
  notifyNotificationDismissed(notificationId: string): void {
    for (const listener of this.notificationDismissListeners) {
      listener(notificationId)
    }
  }

  onSessionAcknowledged(listener: SessionAcknowledgedListener): () => void {
    this.sessionAcknowledgedListeners.add(listener)
    return () => {
      this.sessionAcknowledgedListeners.delete(listener)
    }
  }

  notifySessionAcknowledged(sessionID: string, eventID: string): void {
    const state = this.completions.get(sessionID)
    if (state?.event?.id === eventID) state.event = undefined
    for (const listener of this.sessionAcknowledgedListeners) {
      listener(sessionID, eventID)
    }
  }

  getPendingCompletions() {
    return [...this.completions.values()].flatMap((state) => (state.event ? [state.event] : []))
  }

  /**
   * Subscribe to language change events broadcast from any KiloProvider. Returns unsubscribe function.
   */
  onLanguageChanged(listener: LanguageChangeListener): () => void {
    this.languageChangeListeners.add(listener)
    return () => {
      this.languageChangeListeners.delete(listener)
    }
  }

  /**
   * Broadcast a language change event to all subscribed KiloProvider instances.
   */
  notifyLanguageChanged(locale: string): void {
    for (const listener of this.languageChangeListeners) {
      listener(locale)
    }
  }

  /**
   * Subscribe to profile change events broadcast from any KiloProvider. Returns unsubscribe function.
   */
  onProfileChanged(listener: ProfileChangeListener): () => void {
    this.profileChangeListeners.add(listener)
    return () => {
      this.profileChangeListeners.delete(listener)
    }
  }

  /**
   * Broadcast a profile message (`profileData` or `profileStatus`) to all subscribed KiloProvider instances.
   */
  notifyProfileChanged(msg: unknown): void {
    for (const listener of this.profileChangeListeners) {
      listener(msg)
    }
  }

  onEnrollmentChanged(listener: () => void): () => void {
    this.enrollmentChangeListeners.add(listener)
    return () => {
      this.enrollmentChangeListeners.delete(listener)
    }
  }

  notifyEnrollmentChanged(): void {
    for (const listener of this.enrollmentChangeListeners) listener()
  }

  /**
   * Subscribe to favorites change events broadcast from any KiloProvider. Returns unsubscribe function.
   */
  onFavoritesChanged(listener: FavoritesChangeListener): () => void {
    this.favoritesChangeListeners.add(listener)
    return () => {
      this.favoritesChangeListeners.delete(listener)
    }
  }

  /**
   * Broadcast a favorites change event to all subscribed KiloProvider instances.
   */
  notifyFavoritesChanged(favorites: Array<{ providerID: string; modelID: string }>): void {
    for (const listener of this.favoritesChangeListeners) {
      listener(favorites)
    }
  }

  /**
   * Subscribe to model-selector expand/collapse changes broadcast from any KiloProvider. Returns unsubscribe function.
   */
  onModelSelectorExpandedChanged(listener: ModelSelectorExpandedListener): () => void {
    this.modelSelectorExpandedListeners.add(listener)
    return () => {
      this.modelSelectorExpandedListeners.delete(listener)
    }
  }

  /**
   * Broadcast a model-selector expand/collapse change to all subscribed KiloProvider instances.
   */
  notifyModelSelectorExpandedChanged(value: boolean): void {
    for (const listener of this.modelSelectorExpandedListeners) {
      listener(value)
    }
  }

  /**
   * Subscribe to clear-pending-prompts broadcast. Returns unsubscribe function.
   * Fired after a config save drains all pending permissions/questions so each
   * webview can clear stale prompt UI.
   */
  onClearPendingPrompts(listener: ClearPendingPromptsListener): () => void {
    this.clearPendingPromptsListeners.add(listener)
    return () => {
      this.clearPendingPromptsListeners.delete(listener)
    }
  }

  /**
   * Register a callback that returns workspace directories tracked by a
   * KiloProvider (root + worktree dirs). Used by drainPendingPrompts() to
   * cover all active Instance directories across every provider.
   */
  registerDirectoryProvider(provider: DirectoryProvider): () => void {
    this.directoryProviders.add(provider)
    return () => {
      this.directoryProviders.delete(provider)
    }
  }

  private trackDirectory(dir: string): void {
    if (!dir) return
    this.rootDirectory ??= dir
    this.currentDirectory = dir
  }

  /**
   * Reject all pending permission requests and questions across every
   * directory known to any currently-mounted KiloProvider.
   *
   * Must be called before operations that trigger Instance.disposeAll()
   * (e.g. config save) to prevent orphaned Promises from freezing
   * sessions.
   *
   * Throws if any list/reject call fails so callers can abort the
   * destructive operation.
   */
  async drainPendingPrompts(): Promise<void> {
    const client = this.client
    if (!client) return

    // Only drain directories from currently-mounted providers (root + worktree dirs).
    // Previously this also called project.list() to include every historically-opened
    // directory, but each permission/question list call goes through Instance.provide()
    // which bootstraps fresh instances (including indexing) for directories without
    // cached instances. Disposed worktree sessions can't have pending prompts anyway.
    const dirs = new Set<string>()
    for (const provider of this.directoryProviders) {
      for (const dir of provider()) {
        dirs.add(dir)
      }
    }

    const list = [...dirs]
    await parallel(list, async (dir) => {
      const { data: perms, error: permsErr } = await client.permission.list({ directory: dir })
      if (permsErr) throw new Error(`Failed to list permissions for ${dir}: ${String(permsErr)}`)
      if (perms) {
        for (const perm of perms) {
          const { error } = await client.permission.reply({ requestID: perm.id, reply: "reject", directory: dir })
          if (error && !isNotFound(error)) throw new Error(`Failed to reject permission ${perm.id}: ${String(error)}`)
        }
      }
      const { data: qs, error: qsErr } = await client.question.list({ directory: dir })
      if (qsErr) throw new Error(`Failed to list questions for ${dir}: ${String(qsErr)}`)
      if (qs) {
        for (const q of qs) {
          const { error } = await client.question.reject({ requestID: q.id, directory: dir })
          if (error && !isNotFound(error)) throw new Error(`Failed to reject question ${q.id}: ${String(error)}`)
          this.clearQuestionDirectory(q.id)
        }
      }
    })

    // Suggestions are backend-global despite the directory-bearing SDK route.
    if (list[0]) await drainSuggestions(client, list[0])
    await parallel(list, (dir) => drainNetworkWaits(client, dir))
    for (const listener of this.clearPendingPromptsListeners) {
      listener()
    }
  }

  /**
   * Subscribe to connection state changes. Returns unsubscribe function.
   */
  onStateChange(listener: StateListener): () => void {
    this.stateListeners.add(listener)
    return () => {
      this.stateListeners.delete(listener)
    }
  }

  /**
   * Register the sessions a provider retains for remote control (attached).
   * Sent to the server (debounced) regardless of remote-control enablement.
   */
  registerAttached(key: string, ids: string[]): void {
    const next = new Set(ids)
    const prev = this.attached.get(key)
    if (prev && sameSet(prev, next)) return
    this.attached.set(key, next)
    this.flushViewed()
  }

  /**
   * Unregister a provider's attached sessions (e.g. on dispose or clear).
   */
  unregisterAttached(key: string): void {
    if (!this.attached.has(key)) return
    this.attached.delete(key)
    this.flushViewed()
  }

  /**
   * Register the sessions a provider visibly renders (visible).
   * Visible sessions are also reported as attached.
   */
  registerVisible(key: string, ids: string[]): void {
    const next = new Set(ids)
    const prev = this.visible.get(key)
    if (prev && sameSet(prev, next)) return
    this.visible.set(key, next)
    this.flushViewed()
  }

  /**
   * Unregister a provider's visible sessions (e.g. on hide, clear, or dispose).
   */
  /**
   * Whether any surface is currently displaying this session. Registrations are
   * already gated on their panel's visibility, so a retained-but-hidden webview
   * does not count.
   */
  isVisible(sessionID: string): boolean {
    for (const ids of this.visible.values()) if (ids.has(sessionID)) return true
    return false
  }

  unregisterVisible(key: string): void {
    if (!this.visible.has(key)) return
    this.visible.delete(key)
    this.flushViewed()
  }

  /** Debounced: send the aggregated attached + visible snapshot to the server. Works even when remote control is disabled. */
  flushViewed(): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer)
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      this.sendViewed()
    }, 150)
  }

  private sendViewed(): void {
    if (this.viewedSending) {
      this.viewedDirty = true
      return
    }
    if (!this.client) return

    const visible = new Set<string>()
    for (const ids of this.visible.values()) for (const id of ids) visible.add(id)
    const attached = new Set<string>(visible)
    for (const ids of this.attached.values()) for (const id of ids) attached.add(id)

    this.viewedSending = true
    this.viewedDirty = false
    void this.client.session
      .viewed({ viewer: { id: this.viewerId, active: this.active }, attached: [...attached], visible: [...visible] })
      .catch((err) => console.warn("[Kilo New] ConnectionService: viewed flush failed:", err))
      .finally(() => {
        this.viewedSending = false
        if (this.viewedDirty) this.sendViewed()
      })
  }

  /**
   * Clean up everything: kill server, close SSE, clear listeners.
   */
  dispose(): void {
    this.disposed = true // block wedge recovery after deactivation (#16497)
    this.deepHealthFailures = 0
    this.stopHealthPoll()
    this.sseClient?.dispose()
    this.serverManager.dispose()
    this.eventListeners.clear()
    this.filteredListeners.clear()
    this.explicitAborts.clear()
    this.stateListeners.clear()
    this.notificationDismissListeners.clear()
    this.sessionAcknowledgedListeners.clear()
    this.completions.clear()
    this.profileChangeListeners.clear()
    this.favoritesChangeListeners.clear()
    this.clearPendingPromptsListeners.clear()
    this.directoryProviders.clear()
    this.rootDirectory = undefined
    this.currentDirectory = undefined
    this.messageSessionIdsByMessageId.clear()
    this.permissionDirectories.clear()
    this.permissionSessions.clear()
    this.permissionResponses.clear()
    this.permissionRevision += 1
    this.questionDirectories.clear()
    this.questionRevision += 1
    if (this.client?.session?.viewed) {
      void this.client.session
        .viewed({ viewer: { id: this.viewerId, active: false }, attached: [], visible: [] })
        .catch(() => {})
    }
    this.attached.clear()
    this.visible.clear()
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    if (this.checkinTimer) {
      clearInterval(this.checkinTimer)
      this.checkinTimer = null
    }
    this.windowStateDisposable?.dispose()
    this.windowStateDisposable = null
    this.viewedDirty = false
    this.unsubRemote?.()
    this.unsubRemote = null
    this.client = null
    this.sseClient = null
    this.config = null
    this.info = null
    this.state = "disconnected"
    this.error = null
  }

  private setState(state: ConnectionState, error?: Error): void {
    this.state = state
    this.error = state === "error" ? (error ?? this.error) : null
    for (const listener of this.stateListeners) {
      listener(state, this.error ?? undefined)
    }
  }

  /**
   * Start the health poll loop. Each round schedules the next only after it finishes, so rounds
   * can never overlap even when the event loop was stalled. A generation token invalidates any
   * in-flight or scheduled round as soon as the loop is stopped, restarted, or replaced.
   *
   * The loop intentionally keeps running across SSE-driven UI state changes (connecting/error):
   * only the generation token and the disposed flag gate it, so a process that is still alive but
   * failing HTTP keeps accumulating failures until the restart thresholds fire (#16497).
   *
   * Two restart triggers are distinguished (#16497):
   * - repeated shallow failures: the CLI process is not answering HTTP at all (a fully blocked
   *   event loop, e.g. a non-returning native SQLite call). SSE reconnect cannot recover that.
   * - shallow healthy but repeated deep failures: the process is alive with a wedged SQLite
   *   driver. Reconnecting cannot recover that either. Both restart the process single-flight.
   */
  private startHealthPoll(baseUrl: string, password: string): void {
    this.stopHealthPoll()
    const generation = this.healthGeneration
    this.shallowFailures = 0
    this.deepHealthFailures = 0
    const scheduleNext = () => {
      this.healthPollTimer = setTimeout(() => {
        void this.runHealthPoll(generation, baseUrl, password, scheduleNext)
      }, HEALTH_POLL_INTERVAL_MS)
      this.healthPollTimer.unref?.()
    }
    scheduleNext()
  }

  private stopHealthPoll(): void {
    // Bumping the generation invalidates rounds already waiting on a probe or scheduled to run.
    this.healthGeneration += 1
    if (this.healthPollTimer) {
      clearTimeout(this.healthPollTimer)
      this.healthPollTimer = null
    }
  }

  private isHealthRoundCurrent(generation: number): boolean {
    // Deliberately independent of the UI-facing `state`. SSE reconnect/onError transitions it through
    // "connecting"/"error" while the CLI process is still alive; tying the watchdog to that transient
    // state would stop the poll after the first shallow failure, so the restart threshold could never
    // be reached (#16497). The generation token already binds a round to its connection: every
    // stopHealthPoll() (reset/reconnect/restart/dispose) bumps it and invalidates in-flight and
    // scheduled rounds from the previous connection, while `disposed` blocks recovery after deactivation.
    return !this.disposed && generation === this.healthGeneration
  }

  private async runHealthPoll(
    generation: number,
    baseUrl: string,
    password: string,
    scheduleNext: () => void,
  ): Promise<void> {
    try {
      if (!this.isHealthRoundCurrent(generation)) return
      const shallowHealthy = await this.checkHealth(baseUrl, password)
      if (!this.isHealthRoundCurrent(generation)) return

      if (!shallowHealthy) {
        // A process-level outage is unrelated to the DB wedge streak; keep the counters independent.
        this.deepHealthFailures = 0
        this.shallowFailures = nextShallowFailureCount(this.shallowFailures, false)
        this.sseClient?.reconnect()
        if (shouldRestartForUnresponsiveness(this.shallowFailures)) {
          this.shallowFailures = 0
          console.warn(
            `[Kilo New] ConnectionService: 🛑 CLI unresponsive for ${SHALLOW_FAILURE_THRESHOLD} health rounds — restarting process`,
          )
          await this.recoverFromWedge(generation)
        }
        return
      }

      this.shallowFailures = 0
      const deepHealthy = await this.checkDeepHealth(baseUrl, password)
      if (!this.isHealthRoundCurrent(generation)) return
      this.deepHealthFailures = nextDeepHealthFailureCount(this.deepHealthFailures, true, deepHealthy)
      if (!deepHealthy && shouldRestartForWedge(this.deepHealthFailures)) {
        this.deepHealthFailures = 0
        console.warn(
          `[Kilo New] ConnectionService: 🪦 Database wedge detected (${DEEP_HEALTH_FAILURE_THRESHOLD} deep failures) — restarting process`,
        )
        await this.recoverFromWedge(generation)
      }
    } catch (error) {
      console.warn("[Kilo New] ConnectionService: health poll round failed", error)
    } finally {
      // A restart or dispose bumps the generation; only the live loop may reschedule itself.
      if (this.isHealthRoundCurrent(generation)) scheduleNext()
    }
  }

  private async checkHealth(baseUrl: string, password: string): Promise<boolean> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), SHALLOW_HEALTH_TIMEOUT_MS)
    timer.unref?.()
    try {
      const res = await fetch(`${baseUrl}/global/health`, {
        headers: { Authorization: `Basic ${Buffer.from(`kilo:${password}`).toString("base64")}` },
        signal: controller.signal,
      })
      return res.ok
    } catch {
      return false
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * DB-backed liveness probe (#16497). Unlike the shallow health endpoint, this runs `SELECT 1`
   * through the single-permit SQLite driver, so it fails (abort/503) precisely when
   * database-backed IPC is wedged.
   */
  private async checkDeepHealth(baseUrl: string, password: string): Promise<boolean> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), DEEP_HEALTH_TIMEOUT_MS)
    timer.unref?.()
    try {
      const res = await fetch(`${baseUrl}/global/health/deep`, {
        headers: { Authorization: `Basic ${Buffer.from(`kilo:${password}`).toString("base64")}` },
        signal: controller.signal,
      })
      return res.ok
    } catch {
      return false
    } finally {
      clearTimeout(timer)
    }
  }

  /** Single-flight wrapper so overlapping poll failures trigger at most one restart. */
  private recoverFromWedge(generation: number): Promise<void> {
    if (this.wedgeRecoveryPromise) return this.wedgeRecoveryPromise
    this.wedgeRecoveryPromise = this.doRecoverFromWedge(generation).finally(() => {
      this.wedgeRecoveryPromise = null
    })
    return this.wedgeRecoveryPromise
  }

  private async doRecoverFromWedge(generation: number): Promise<void> {
    if (this.disposed || generation !== this.healthGeneration) return
    const workspaceDir = this.rootDirectory ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
    if (!workspaceDir) {
      console.warn("[Kilo New] ConnectionService: cannot restart wedged CLI without a workspace directory")
      this.setState("error", new Error("Database is unresponsive. Reload the VS Code window to recover."))
      return
    }
    console.warn("[Kilo New] ConnectionService: 🔁 Restarting CLI process to recover wedged backend")
    this.restarting = true
    this.stopHealthPoll()
    this.stopCheckin()
    this.resetConnection()
    // Stay in "connecting" so consumers await the shared connect() promise instead of spinning up
    // their own reconnect against the process that is being replaced.
    this.setState("connecting")
    try {
      await this.serverManager.restart()
      if (this.disposed) return
      await this.connect(workspaceDir)
      if (this.disposed) return
      console.warn("[Kilo New] ConnectionService: ✅ CLI restarted and reconnected after backend wedge")
    } catch (error) {
      if (this.disposed) return
      console.error("[Kilo New] ConnectionService: ❌ CLI restart after backend wedge failed", error)
      this.setState("error", error instanceof Error ? error : new Error(String(error)))
    } finally {
      this.restarting = false
    }
  }

  private resetConnection(): void {
    this.stopHealthPoll()
    this.stopCheckin()
    const sse = this.sseClient
    this.explicitAborts.clear()
    this.sseClient = null
    sse?.disconnect()
    this.client = null
    this.config = null
    this.info = null
    this.permissionDirectories.clear()
    this.permissionSessions.clear()
    this.permissionResponses.clear()
    this.permissionRevision += 1
    this.questionDirectories.clear()
    this.questionRevision += 1
  }

  private handleServerExit(code: number | null, signal: NodeJS.Signals | null): void {
    const reason = signal ? `signal ${signal}` : `code ${code ?? "unknown"}`
    console.warn(`[Kilo New] ConnectionService: CLI background process exited with ${reason}`)
    this.resetConnection()
    // A planned wedge recovery restart expects the exit; do not surface an error state that would
    // flash while the replacement connection comes up (#16497).
    if (this.restarting) {
      console.warn("[Kilo New] ConnectionService: CLI exited during a planned restart")
      return
    }
    this.setState("error", new Error(`CLI background process exited with ${reason}. Retry to reconnect.`))
  }

  private async doConnect(workspaceDir: string): Promise<void> {
    // Never expose a stale SDK client while its replacement server is starting.
    this.resetConnection()

    const server = await this.serverManager.getServer()
    this.info = { port: server.port }

    const config: ServerConfig = {
      baseUrl: `http://127.0.0.1:${server.port}`,
      password: server.password,
    }

    this.config = config

    // Create SDK client with Basic Auth header. The bounded fetch turns a wedged CLI into a
    // finite request failure instead of a forever-pending IPC handler (#16497); long-running
    // endpoints opt out via the x-kilo-cli-timeout header.
    const authHeader = `Basic ${Buffer.from(`kilo:${server.password}`).toString("base64")}`
    const client = createKiloClient({
      baseUrl: config.baseUrl,
      headers: {
        Authorization: authHeader,
      },
      fetch: createBoundedCliFetch(),
    })
    const sse = new SdkSSEAdapter(client)
    const duplicateEvent = createDuplicateEventFilter()
    this.client = client
    this.sseClient = sse

    // Wait until SSE yields its first server event before resolving connect().
    // Initial stream failures are handled by the adapter reconnect loop.
    let resolveConnected: (() => void) | null = null
    let rejectConnected: ((error: Error) => void) | null = null
    const connectedPromise = new Promise<void>((resolve, reject) => {
      resolveConnected = resolve
      rejectConnected = reject
    })

    let didConnect = false

    // Wire SSE events → broadcast to all registered listeners
    sse.onEvent((event, directory) => {
      if (this.sseClient !== sse) return
      // EventV2Bridge also emits these durable compatibility envelopes after their normal live events.
      if (duplicateEvent(event)) return
      this.broadcast(event, directory)
    })

    sse.onError((error) => {
      if (this.sseClient !== sse) return
      this.setState("error", error)
    })

    // Wire SSE state → broadcast to all registered state listeners
    sse.onStateChange((sseState) => {
      if (this.sseClient !== sse) {
        if (!didConnect && sseState === "disconnected") {
          rejectConnected?.(new Error(`SSE connection ended in state: ${sseState}`))
          resolveConnected = null
          rejectConnected = null
        }
        return
      }

      this.setState(sseState)

      if (sseState === "connected") {
        didConnect = true
        resolveConnected?.()
        resolveConnected = null
        rejectConnected = null
        this.flushViewed()
        return
      }

      if (!didConnect && sseState === "disconnected") {
        rejectConnected?.(new Error(`SSE connection ended in state: ${sseState}`))
        resolveConnected = null
        rejectConnected = null
      }
    })

    sse.connect()

    await connectedPromise

    this.startCheckin()
    // Start the independent health poll once we are confirmed connected.
    this.startHealthPoll(config.baseUrl, config.password)
  }

  private broadcast(event: SSEPayload, directory?: string): void {
    if (event.type === "session.turn.close") {
      const sid = event.properties.sessionID
      const state = this.completions.get(sid)
      if (!state || event.id > state.id) {
        this.completions.set(sid, {
          id: event.id,
          event: event.properties.reason === "completed" ? event : undefined,
        })
      }
    }
    if (
      event.type === "session.turn.open" ||
      (event.type === "session.status" && event.properties.status.type !== "idle") ||
      event.type === "session.error" ||
      event.type === "session.deleted" ||
      (event.type === "sync" && event.name === "session.deleted.1")
    ) {
      const sid = event.type === "sync" ? event.data.sessionID : event.properties.sessionID
      const state = sid ? this.completions.get(sid) : undefined
      if (sid && state && event.id > state.id) this.completions.set(sid, { id: event.id })
    }
    this.handlePermissionEvent(event, directory)
    this.handleQuestionEvent(event, directory)
    for (const listener of this.eventListeners) listener(event, directory)
    if (!this.explicitAborts.event(event, directory)) return
    this.broadcastFiltered(event, directory)
  }

  private broadcastFiltered(event: SSEPayload, directory?: string): void {
    for (const entry of this.filteredListeners) {
      if (entry.filter(event, directory)) entry.listener(event, directory)
    }
  }

  private startCheckin(): void {
    this.stopCheckin()
    this.checkinTimer = setInterval(() => this.flushViewed(), 60_000)
    this.checkinTimer.unref?.()
  }

  private stopCheckin(): void {
    if (this.checkinTimer) {
      clearInterval(this.checkinTimer)
      this.checkinTimer = null
    }
  }

  private handlePermissionEvent(event: SSEPayload, directory?: string): void {
    if (event.type === "permission.asked" && directory) {
      this.permissionRevision += 1
      this.recordPermissionDirectory(event.properties.id, directory, event.properties.sessionID)
      return
    }
    if (event.type === "permission.replied") {
      this.clearPermissionDirectory(event.properties.requestID)
    }
  }

  private handleQuestionEvent(event: SSEPayload, directory?: string): void {
    if (event.type === "question.asked" && directory) {
      this.questionRevision += 1
      this.recordQuestionDirectory(event.properties.id, directory)
      return
    }
    if (event.type === "question.replied" || event.type === "question.rejected") {
      this.clearQuestionDirectory(event.properties.requestID)
    }
  }
}

async function drainSuggestions(client: KiloClient, directory: string): Promise<void> {
  const { data, error: err } = await client.suggestion.list({ directory })
  if (err) throw new Error(`Failed to list suggestions for ${directory}: ${String(err)}`)
  if (data) {
    for (const s of data) {
      const { error } = await client.suggestion.dismiss({ requestID: s.id, directory })
      if (error) throw new Error(`Failed to dismiss suggestion ${s.id}: ${String(error)}`)
    }
  }
}
