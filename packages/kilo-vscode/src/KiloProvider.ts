import * as path from "path"
import { homedir } from "node:os"
import { existsSync, readFileSync } from "fs"
import * as vscode from "vscode"
import { isWebLink } from "./browser-links"
import { TRANSIENT as MEMORY_TRANSIENT } from "@kilocode/kilo-memory/schema"
import type {
  KiloClient,
  ProviderUsage,
  Session,
  SessionStatus,
  Event,
  TextPartInput,
  FilePartInput,
  Config,
} from "@kilocode/sdk/v2/client"
import { MaxCostNudge, type MaxCostChoice } from "@opencode-ai/core/kilocode/cost/max-cost-nudge"
import {
  accountCurrent,
  accountGeneration,
  accountPhase,
  accountPhaseSnapshot,
  accountScope,
  onAccountScopeChanged,
  claimFrom,
  awaitSignOutSettlement,
  beginSignOut,
  beginReconnect,
  endReconnect,
  nameReconnectAttempt,
  claimAccount,
  completeSignOut,
  cliAccountVersion,
  cliAccountVersionIs,
  recordCliAccountVersion,
  completedSignOutSerial,
  signOutEpoch,
  signOutSerial,
  signedOutCount,
  withAccountTransition,
} from "./kilo-provider/account-generation"
import { type KiloConnectionService, ServerStartupError } from "./services/cli-backend"
import { previewSound, testOSNotification } from "./services/attention"
import type { EditorContext, IndexingStatus } from "./services/cli-backend/types"
import { FileIgnoreController } from "./services/ignore/FileIgnoreController"
import { notebookUri } from "./services/notebook/uri"
import { buildWebviewHtml, getWebviewFontSize, isCursorHost } from "./utils"
import { saveImage } from "./kilo-provider/save-image"
import { handleEditorAction } from "./kilo-provider/editor-actions"
import { exportTranscript } from "./kilo-provider/export-transcript"
import { TelemetryProxy, type TelemetryPropertiesProvider, pushTelemetryState } from "./services/telemetry"
import {
  sessionToWebview,
  indexProvidersById,
  filterVisibleAgents,
  mapSSEEventToWebviewMessage,
  getErrorMessage,
  getConfigErrorDetails,
  isEventFromForeignProject,
  MessageConfirmation,
  runWithMessageConfirmation,
  loadSessions as loadSessionsUtil,
  loadMoreSessions as loadMoreSessionsUtil,
  flushPendingSessionRefresh as flushPendingSessionRefreshUtil,
  resolveContextDirectory,
  resolveNewSessionDirectory,
  resolveWorkspaceDirectory,
  sameDirectory,
  SessionStreamScheduler,
  buildSettingPath,
  type SessionRefreshContext,
} from "./kilo-provider-utils"
import { GitOps } from "./agent-manager/GitOps"
import { GitStatsPoller, type LocalStats } from "./agent-manager/GitStatsPoller"
import { removeMcp } from "./kilo-provider/remove-config-item"
import { MarketplaceService } from "./services/marketplace"
import type { RemoteStatusService } from "./services/RemoteStatusService"
import { resolveProjectDirectory } from "./project-directory"
import { seedSessionStatuses, seedSessionWakeups, clientSessionStatus } from "./session-status"
import { normalizeEnhancePromptErrorMessage } from "./enhance-prompt-error"
import { retry } from "./services/cli-backend/retry"
import { WORKSPACE_ORGANIZATION_KEY } from "./services/cli-backend/workspace-organization"
import {
  integratedBrowserLinkDestination,
  integratedBrowserUseSystemChrome,
} from "./services/browser-automation/chrome-setting"
import { removeAgent } from "./services/agent-removal"
import { normalize, type SSEPayload, type SyncPayload, type WirePayload } from "./services/cli-backend/sdk-sse-adapter"
import { compactToolPart, slimInfo, slimPart, slimParts } from "./kilo-provider/slim-metadata"
import { ToolInputStream } from "./kilo-provider/tool-input-stream"
import { handleSidebarWorktreeMessage } from "./kilo-provider/sidebar-worktree"
import { parseMessageFiles, type MessageFile } from "./kilo-provider/message-files"
import { renameSession } from "./kilo-provider/rename-session"
import { handleFileSearch, type SearchRoot } from "./kilo-provider/file-search"
import { handleSessionSearch } from "./kilo-provider/session-search"
import { handleFilePicker } from "./kilo-provider/file-picker"
import { watchFontSizeConfig } from "./kilo-provider/font-size"
import { getTerminalContents } from "./services/terminal/context"
import { disposeGitChangesTarget } from "./kilo-provider/git-changes-target"
import { interceptMessage } from "./kilo-provider/git-changes-request"
import { matchFollowup, recordFollowup, type Followup } from "./kilo-provider/followup-session"
import { clearCommandsCache, loadCommands } from "./kilo-provider/commands"
import { fetchMessagePage, MESSAGE_PAGE_LIMIT } from "./kilo-provider/message-page"
import { createSessionPageState, fetchSessionPage } from "./kilo-provider/session-page"
import { editPaths } from "./kilo-provider/session-edits"
import {
  dismissNotification,
  fetchAndSendNotifications as fetchNotifications,
  resetReadNotifications,
  type NotificationsContext,
  type NotificationsMessage,
} from "./kilo-provider/notifications"
import { childID } from "./kilo-provider/task-session"
import { VisibleTaskStreams } from "./kilo-provider/visible-task-streams"
import { handleNetworkEvent, clearNetworkWaits } from "./kilo-provider/network"
import { SessionAbort } from "./kilo-provider/abort"
import { routeEarlyMessage } from "./kilo-provider/early-message"
import * as Board from "./kilo-provider/session-board"
import { handleModelUsageMessage } from "./kilo-provider/model-usage"
import { readDollars } from "./kilo-provider/session-dollars"
import type { SessionDollarTarget } from "../webview-ui/src/types/messages/sessions"
import { handleForkSession } from "./kilo-provider/fork-session"
import { openConfig } from "./kilo-provider/open-config"
import {
  getWorkStylePayload,
  handleWorkStyleMessage,
  isWorkStyleSetting,
  watchWorkStyleConfig,
} from "./kilo-provider/work-style"
import * as McpOAuth from "./kilo-provider/mcp-oauth"
import { mcpAuth } from "./services/mcp-auth"
import { mcpRemoval } from "./services/mcp-removal"
import { marketplaceBundles } from "./services/marketplace/bundles"
import { accountReason, retryableRequest, backoff, MAX_RETRIES } from "./util/retry"
import { hasGit } from "./kilo-provider/git-status"
import {
  handleRequestMigrationData,
  handleStartMigration,
  type MigrationContext,
  type MigrationSource,
} from "./kilo-provider/handlers/migration"
import type { MigrationSelections } from "./legacy-migration/legacy-types"
import {
  cliReconnect,
  createReconnect,
  managedEnrollmentSettled,
  reconnectRefusal,
  type ReconnectFlow,
  type ReconnectHost,
} from "./kilo-provider/handlers/reconnect"
import {
  BACKEND_STARTING_ERROR,
  handleLogin,
  handleLogoutResult,
  type LogoutResult,
  handleSetOrganization,
  handleRefreshProfile,
  legacyLogin,
  publishConfirmedAccount,
  sendProfile,
  type AuthContext,
} from "./kilo-provider/handlers/auth"
import { showSignInWhenReady } from "./ide-enrollment"
import {
  handleRequestCloudSessions,
  handleRequestCloudSessionData,
  handleImportAndSend,
  type CloudSessionContext,
} from "./kilo-provider/handlers/cloud-session"
import {
  handlePermissionResponse,
  fetchAndSendPendingPermissions,
  type PermissionContext,
} from "./kilo-provider/handlers/permission-handler"
import {
  handleQuestionReply,
  handleQuestionReject,
  fetchAndSendPendingQuestions,
} from "./kilo-provider/handlers/question"
import { fetchAndSendPendingSuggestions } from "./kilo-provider/handlers/suggestion"
import { nativeTitle } from "./kilo-provider/native-tab-title"
import { isActivity, type Activity } from "../webview-ui/src/utils/session-activity"
import type { PRReviewCommentData, ReviewMessageData } from "./shared/review-comments"
import { feedbackMetadata, parseFeedback, type BrowserFeedbackData } from "./shared/browser-feedback"
import { mergeInjected } from "./shared/injected-prompt"
import { completesWithoutStatus, goalControl } from "./kilo-provider/command-completion"
import { KiloProviderMemory } from "./kilo-provider/memory"

import {
  buildActionContext,
  computeDefaultSelection,
  fetchProviderData,
  validateRecents,
  validateFavorites,
  connectProvider as connectProviderAction,
  authorizeProviderOAuth as authorizeOAuthAction,
  completeProviderOAuth as completeOAuthAction,
  disconnectProvider as disconnectProviderAction,
  saveCustomProvider as saveCustomProviderAction,
  fetchCustomModels,
} from "./provider-actions"
import type { StoredProviderKey } from "./provider-actions"
import { createCatalogRetry } from "./kilo-provider/catalog-retry"
import { AnacondaDesktopBridge } from "./anaconda-desktop/bridge"
import { FetchModelsError } from "./shared/fetch-models"
import type { Agent } from "@kilocode/sdk/v2/client"
import { configFeatures, serverFeatures } from "./features"
import { fetchSnapshot } from "./kilo-provider/config-snapshot"
import { createAutoApproveBridge } from "./kilo-provider/auto-approve"
import type { KiloProviderOptions } from "./kilo-provider/options"
import { watchRestore } from "./kilo-provider/prompt-focus"
import type { ProjectRef, SessionRef, WorktreeRef } from "./agent-manager/project/route"
import { indexingConsentStore, registeredProjects } from "./indexing-consent"
import { fetchKiloEmbeddingModelCatalog } from "@kilocode/kilo-gateway"
import { fetchImageModels } from "./image-generation/models"
import { fetchSpeechToTextModels } from "./speech-to-text/catalog"
import { SPEECH_TO_TEXT_MODELS } from "./speech-to-text/models"
import {
  hasCustomSource,
  resolveSpeechToTextSource,
  withGlobalSpeechToText,
  type SpeechToTextConfig,
  type SpeechToTextSource,
} from "./speech-to-text/source"
import { stopSessionProcesses } from "./kilo-provider/background-process"
import { sandboxDefault, sandboxSessionMetadata } from "./shared/sandbox-session"
import { REVERT_ERROR_CODE } from "./shared/revert-error"
import { SESSION_ROUTE_UNRESOLVED } from "./shared/session-route-error"
import {
  buildIndexingSettingsMessage,
  validIndexingSetting,
  watchIndexingConfig,
} from "./kilo-provider/indexing-settings"
import {
  ConfigBindings,
  type ConfigBinding,
  type ConfigProject,
  type ConfigTarget,
} from "./kilo-provider/config-bindings"
import { canonicalizePath, projectIdFor, samePath } from "./agent-manager/project/paths"
import { buildTimelineSettingMessage, validChatSetting, watchChatConfig } from "./kilo-provider/chat-settings"
import { retention } from "./services/task-cleanup/retention"
import { failure } from "./services/task-cleanup/failure"
import { buildThroughputSettingMessage, watchThroughputConfig } from "./kilo-provider/throughput-settings"
import {
  buildAutoApprovalReasonSettingMessage,
  watchAutoApprovalReasonConfig,
} from "./kilo-provider/auto-approval-reason-settings"
import { buildPushFixesSettingMessage, pushFixes, watchPushFixesConfig } from "./kilo-provider/push-fixes-settings"
import {
  buildShortcutHintsSettingMessage,
  shortcutHints,
  watchShortcutHintsConfig,
} from "./kilo-provider/shortcut-hints-settings"
import { buildShortcutContextMessage, watchShortcutContext } from "./kilo-provider/shortcut-context"

type ReviewCommentsHandler = (comments: unknown[], autoSend: boolean, sessionID?: string, directory?: string) => void

let maxCost = 0

type MessageLoadMode = "replace" | "prepend" | "focus" | "reconcile"
type ContextMessage = { contextDirectory?: unknown }
type TypedWebviewMessage = {
  type: string
  value?: unknown
}

type WebviewMessage = Parameters<Parameters<vscode.Webview["onDidReceiveMessage"]>[0]>[0]

/** Webview messages handled by `KiloProvider.handleMcpMessage`, routed ahead of the main message switch. */
const MCP_MESSAGE_TYPES = new Set([
  "removeMcp",
  "requestMcpStatus",
  "connectMcp",
  "disconnectMcp",
  "requestMcpAuthState",
  "signInMcp",
  "cancelMcpSignIn",
  "resetMcpAuth",
  "requestMcpBundles",
])

/** Account actions handled ahead of the message switch, so its dispatch stays within the lint complexity budget. */
const ACCOUNT_ACTION_TYPES = new Set(["login", "cancelLogin", "reconnectKilo", "confirmReconnect"])

function feedbackMessage(message: { text: string; review?: unknown; browserFeedback?: unknown }) {
  return parseFeedback({ review: message.review, browserFeedback: message.browserFeedback }, message.text)
}

type SendWebviewMessage = {
  type: "sendMessage"
  text: string
  messageID?: unknown
  sessionID?: string
  draftID?: unknown
  providerID?: string
  modelID?: string
  agent?: string
  variant?: string
  files?: unknown
  review?: unknown
  browserFeedback?: unknown
  agentManagerContext?: unknown
  contextDirectory?: unknown
  injectedTitle?: unknown
}
type SandboxSupportClient = {
  support: (
    parameters: { directory?: string },
    options: { throwOnError: true },
  ) => Promise<{ data: { available: boolean; reason?: string } }>
}
type ConfigSnapshot = {
  effective: Config
  targets: { global: ConfigTarget; project: ConfigTarget }
  /** Merged global scope: every global config file combined. */
  mergedGlobal?: Config
  /** Merged workspace scope: every project config file combined. */
  project?: Config
  /** Home directory of the machine that runs the rules. */
  homeDir?: string
}

/**
 * The overlay write response names the merged global scope `global` and the merged
 * workspace scope `project`. Read both, so a settings save publishes the same view a
 * refresh does.
 */
function fromOverlay(data: {
  effective: Config
  global: Config
  project: Config
  targets: { global: ConfigTarget; project: ConfigTarget }
}): ConfigSnapshot {
  return {
    effective: data.effective,
    targets: data.targets,
    mergedGlobal: data.global,
    project: data.project,
    homeDir: homedir(),
  }
}

function sandboxClient(client: KiloClient | null) {
  const sandbox = client?.sandbox
  return sandbox as (typeof sandbox & SandboxSupportClient) | undefined
}

// Helper to map agent data to the subset of fields sent to the webview
const mapAgent = (a: Agent) => ({
  name: a.name,
  displayName: a.displayName,
  source: a.source,
  description: a.description,
  mode: a.mode,
  native: a.native,
  hidden: a.hidden,
  color: a.color,
  deprecated: a.deprecated,
  permission: a.permission,
  model: a.model,
})

// message.part.* events are always session-scoped; drop them when the session is unknown.
const SESSION_SCOPED_PART_EVENTS = new Set(["message.part.updated", "message.part.delta", "message.part.removed"])
const isSessionScopedPartEvent = (type: string) => SESSION_SCOPED_PART_EVENTS.has(type)
// Events that change the activity state of a sidebar row: status, outcome, input requests, and wakeups.
const ACTIVITY_EVENTS = new Set<string>([
  "session.status",
  "session.deleted",
  "session.wakeup",
  "session.turn.close",
  "session.error",
  "permission.asked",
  "permission.replied",
  "question.asked",
  "question.replied",
  "question.rejected",
  "suggestion.shown",
  "suggestion.accepted",
  "suggestion.dismissed",
])

type RawSyncPayload = Extract<WirePayload, { type: "sync" }>
type LegacySyncEvent =
  | {
      id: string
      type: "message.updated"
      properties: Extract<SyncPayload, { name: "message.updated.1" }>["data"]
    }
  | {
      id: string
      type: "message.removed"
      properties: Extract<SyncPayload, { name: "message.removed.1" }>["data"]
    }
  | {
      id: string
      type: "message.part.updated"
      properties: Extract<SyncPayload, { name: "message.part.updated.1" }>["data"]
    }
  | {
      id: string
      type: "message.part.removed"
      properties: Extract<SyncPayload, { name: "message.part.removed.1" }>["data"]
    }
  | {
      id: string
      type: "session.created"
      properties: Extract<SyncPayload, { name: "session.created.1" }>["data"]
    }
  | {
      source: "sync"
      id: string
      seq: number
      type: "session.updated"
      properties: Extract<SyncPayload, { name: "session.updated.1" }>["data"]
    }
  | {
      id: string
      type: "session.deleted"
      properties: Extract<SyncPayload, { name: "session.deleted.1" }>["data"]
    }

type ProviderEvent = Event | LegacySyncEvent

function isLegacySyncEvent(event: ProviderEvent): event is LegacySyncEvent {
  if (event.type === "session.updated") return "source" in event && event.source === "sync"
  return (
    event.type === "message.updated" ||
    event.type === "message.removed" ||
    event.type === "message.part.updated" ||
    event.type === "message.part.removed" ||
    event.type === "session.created" ||
    event.type === "session.deleted"
  )
}

export function unwrapSyncEvent(event: SSEPayload | RawSyncPayload): ProviderEvent | undefined {
  if (event.type !== "sync") return event
  const payload = "syncEvent" in event ? normalize(event) : event

  switch (payload.name) {
    case "message.updated.1":
      return { id: payload.id, type: "message.updated", properties: payload.data }
    case "message.removed.1":
      return { id: payload.id, type: "message.removed", properties: payload.data }
    case "message.part.updated.1":
      return { id: payload.id, type: "message.part.updated", properties: payload.data }
    case "message.part.removed.1":
      return { id: payload.id, type: "message.part.removed", properties: payload.data }
    case "session.created.1":
      return { id: payload.id, type: "session.created", properties: payload.data }
    case "session.updated.1":
      return { source: "sync", id: payload.id, seq: payload.seq, type: "session.updated", properties: payload.data }
    case "session.deleted.1":
      return { id: payload.id, type: "session.deleted", properties: payload.data }
    default:
      return undefined
  }
}

type ContextRequestMessage =
  | { type: "requestFileSearch"; query: string; requestId: string; sessionID?: string }
  | { type: "requestSessionSearch"; requestId: string; sessionID?: string }
  | { type: "requestFilePicker"; requestId: string }
  | { type: "requestTerminalContext"; requestId: string; sessionID?: string; agentManagerContext?: string }

const SPEECH_CONFIG_MESSAGES = new Set(["configLoaded", "configUpdated", "configUpdateFailed"])

/**
 * A project overlay must not enable or redirect custom voice input. The webview
 * only sees the global speech-to-text values, matching what the host resolves.
 */
function withGlobalSpeechToTextMessage(message: unknown): unknown {
  if (!message || typeof message !== "object") return message
  const msg = message as { type?: unknown; config?: unknown; globalConfig?: unknown }
  if (typeof msg.type !== "string" || !SPEECH_CONFIG_MESSAGES.has(msg.type)) return message
  if (!msg.config || typeof msg.config !== "object") return message
  const global =
    msg.globalConfig && typeof msg.globalConfig === "object" ? (msg.globalConfig as SpeechToTextConfig) : undefined
  return { ...msg, config: withGlobalSpeechToText(msg.config as SpeechToTextConfig, global) }
}

const MANAGED_CANCEL_ACK_MS = 10_000
const ENROLLMENT_STATUS_MS = 20_000
const ENROLLMENT_IN_PROGRESS = "A Kilo account operation is in progress. Try again when it settles."

// Shared by every surface, even when the service replaces its SDK client without restarting the CLI.
type ManagedCancellation = {
  gate: Promise<void>
  settled: AbortController
  phase: "waiting" | "unconfirmed" | "settled"
}
const managedCancellations = new WeakMap<KiloConnectionService, ManagedCancellation>()
const legacyNotices = new WeakSet<KiloConnectionService>()
/**
 * One pending start and one settlement gate per live CLI process, shared by every panel. The SDK client can be
 * replaced while the same CLI keeps running, so a client object cannot own an in-flight enrollment. Both slots are
 * claimed rather than overwritten, and stay until authoritative settlement or the process itself is replaced.
 */
type ServerEnrollmentGate = { pending?: Promise<void>; pendingOwner?: object; settlement?: Promise<void> }
const serverGates = new WeakMap<object, ServerEnrollmentGate>()

function serverGate(server: object): ServerEnrollmentGate {
  let gate = serverGates.get(server)
  if (!gate) {
    gate = {}
    serverGates.set(server, gate)
  }
  return gate
}

function claimPending(gate: ServerEnrollmentGate, promise: Promise<void>, owner: object): boolean {
  // A preflight that outlived a cancellation must not claim the server the settlement gate now owns.
  if (gate.pending || gate.settlement) return false
  gate.pending = promise
  gate.pendingOwner = owner
  const release = () => {
    if (gate.pending !== promise) return
    gate.pending = undefined
    gate.pendingOwner = undefined
  }
  void promise.then(release, release)
  return true
}

function claimSettlement(gate: ServerEnrollmentGate, promise: Promise<void>): boolean {
  if (gate.settlement) return false
  gate.settlement = promise
  const release = () => {
    if (gate.settlement === promise) gate.settlement = undefined
  }
  void promise.then(release, release)
  return true
}

type EnrollmentOwner = { token: number; client: KiloClient; directory: string }
type Enrollment =
  | { kind: "idle" }
  | { kind: "preflight" | "failed"; owner: EnrollmentOwner }
  | { kind: "login"; owner: EnrollmentOwner; attemptID?: string }
  | { kind: "reconnect"; owner: EnrollmentOwner; flow: ReconnectFlow }

type EnrollmentStatus = { kind: "stale" } | { kind: "blocked" } | { kind: "ready"; status: unknown }

export class KiloProvider implements vscode.WebviewViewProvider, TelemetryPropertiesProvider {
  public static readonly viewType = "kilo-code.SidebarProvider"
  private readonly instanceId = crypto.randomUUID()

  private webview: vscode.Webview | null = null
  private currentSession: Session | null = null
  /** Remembers the last selected session so /new can stay in the same worktree after clearSession. */
  private contextSessionID: string | undefined
  private connectionState: "connecting" | "connected" | "disconnected" | "error" = "connecting"
  private connectionGeneration = 0
  private enrollment: Enrollment = { kind: "idle" }
  private enrollmentSerial = 0
  private isWebviewReady = false
  private readonly extensionVersion =
    vscode.extensions.getExtension("kilocode.kilo-code")?.packageJSON?.version ?? "unknown"
  private cachedProvidersMessage: unknown = null
  /** Directory the cached provider payload was loaded for, so recovery is keyed to the active project. */
  private cachedProvidersDirectory: string | null = null
  /**
   * Provider API keys retained extension-side for authenticated model
   * fetches (#10139). Keys are stripped before provider data reaches the
   * webview, so fetch requests for an existing provider carry a providerID
   * and the key is resolved here. Refreshed on every provider fetch.
   */
  private storedProviderKeys: Record<string, StoredProviderKey> = {}
  /** Coalesce provider refreshes — at most one follow-up rerun when a request lands mid-flight. */
  private providersRefresh: Promise<void> | null = null
  private providersQueued = false
  private providersRetry = false
  private providersGeneration = 0
  /** Re-fetch providers while an organization's Kilo catalog is unavailable. */
  private readonly catalogRetry = createCatalogRetry({ refresh: () => void this.fetchAndSendProviders() })
  private sandboxRevision = 0
  private cachedAgentsMessage: unknown = null
  /** Cached skillsLoaded payload so requestSkills can be served before client is ready */
  private cachedSkillsMessage: unknown = null
  /** Cached commandsLoaded payload so requestCommands can be served before client is ready */
  private cachedCommandsMessage: unknown = null
  /** Cached configLoaded payload so requestConfig can be served before client is ready */
  private cachedConfigMessage: unknown = null
  /** Directory the cached config payload was loaded for, so recovery is keyed to the active project. */
  private cachedConfigDirectory: string | null = null
  private readonly configBindings = new ConfigBindings()
  private cachedGlobalConfig: Config | null = null
  /** Cached indexingStatusLoaded payload so requestIndexingStatus can be served before client is ready */
  private cachedIndexingStatusMessage: unknown = null
  /** Cached kiloEmbeddingModelsLoaded payload so requestKiloEmbeddingModels is resilient offline. */
  private cachedKiloEmbeddingModelsMessage: unknown = null
  /** Cached imageModelsLoaded payload so requestImageModels is resilient offline. */
  private cachedImageModelsMessage: unknown = null
  /** Cached mcpStatusLoaded payload so requestMcpStatus can be served before client is ready */
  private cachedMcpStatusMessage: unknown = null
  /** Cached mcpBundles payload so requestMcpBundles can be served before client is ready */
  private cachedMcpBundlesMessage: unknown = null
  /** Ref-count of in-flight handleUpdateConfig calls; prevents fetchAndSendConfig from sending stale data */
  private pending = 0
  private configWarningsShown = false
  /** Cached notificationsLoaded payload */
  private cachedNotificationsMessage: NotificationsMessage | null = null
  /** Cached provider usage payload for profile view remounts and temporary disconnects. */
  private cachedProviderUsageMessage: { type: "providerUsageLoaded"; data: ProviderUsage } | null = null
  private providerUsageGeneration = 0
  private pendingKiloModel: { modelID?: string; agent?: string } | null = null
  private pendingReviewComments: { comments: unknown[]; autoSend: boolean; sessionID?: string }[] = []
  private reviewCommentsHandler: ReviewCommentsHandler | undefined
  private readyResolvers: (() => void)[] = []
  private promptRecoveryQueued = false
  private promptRecovery: Promise<void> | null = null
  private promptRevision = 0
  private trackedSessionIds: Set<string> = new Set()
  private readonly removedSessionIds = new Set<string>()
  private readonly openSessionIds = new Set<string>()
  private modelUsageSessionIds: Set<string> = new Set()
  private syncedChildSessions: Set<string> = new Set()
  private adoptedChildSessions: Set<string> = new Set()
  private readonly adoptions = new Map<string, Promise<void>>()
  private readonly adoptionRequests = new Map<string, number>()
  private readonly taskToolSessions = new Map<string, number>()
  private readonly taskToolRequests = new Map<string, number>()
  private readonly taskToolPending = new Map<string, unknown[]>()
  private readonly syncRequests = new Map<string, number>()
  private readonly explicitSessionIds = new Set<string>()
  private readonly inspectorSessionIds = new Set<string>()
  private readonly checkpoints = new Map<string, Promise<void>>()
  private readonly sessionCreations = new Map<string, Promise<{ sid: string; dir: string } | undefined>>()
  private readonly draftSessions = new Map<string, { sid: string; dir: string; expires: number }>()
  private readonly sandboxTransitions = new Map<string, Promise<void>>()
  private readonly revisions = new Map<string, { id: string; seq: number }>()
  private readonly refreshes = new Map<string, number>()
  private readonly anacondaDesktop = new AnacondaDesktopBridge()
  private sessionStatusMap = new Map<string, SessionStatus["type"]>() // Latest status used for destructive config warnings.
  private wakeupSessions = new Set<string>() // Sessions with a pending wakeup at the last seed.
  private wakeupSeeding = false // In-flight guard so concurrent transitions share one seed.
  private wakeupLive = new Map<string, number>() // Live pending counts seen during an in-flight seed.
  private activity: Activity = "idle"
  private active = false
  private caption: string | undefined
  private readonly epochs = new Map<string, Map<string, number>>()
  private readonly requests = new Map<string, number>()
  private epoch = 0
  private sessionDirectories = new Map<string, string>() // Per-session directory overrides, such as Agent Manager worktrees.
  private readonly owners = new Map<string, { dir: string; project: string }>()
  private sessionGitDirectories = new Map<string, string>() // Stable Git root resolved for each session.
  private sessionGitRecoveries = new Set<string>() // Sessions whose older history was scanned for a Git root.
  private readonly aborts = new SessionAbort()
  private projectID: string | undefined // Current workspace project ID used to filter sessions.
  private loadMessagesAbort: AbortController | null = null // Current load request cancellation.
  private lastReconciledAt = new Map<string, number>() // Per-session focus-mode reconcile timestamp.
  private pendingSessionRefresh = false // Refresh requested before the client is ready.
  private readonly streams = new SessionStreamScheduler((msg) => this.postMessage(msg))
  private readonly inputs = new ToolInputStream((msg) => this.streams.push(msg))
  private readonly visibleTaskStreams = new VisibleTaskStreams((id, visible) => this.streams.setVisible(id, visible))
  private readonly confirmations = new MessageConfirmation()
  private costs = new MaxCostNudge()
  private readonly activeAlerts = new Map<string, { id: string; limit: number; route?: string }>()
  /** In-flight organization switches by `setOrganization` request ID, so the webview can cancel its own. */
  private readonly organizationSwitches = new Map<string, AbortController>()
  private dollarsRevision = 0
  private localDollarsRevision = 0
  private costRouteRevision = 0
  private readonly memory = new KiloProviderMemory({
    client: () => this.client ?? undefined,
    session: () => this.currentSession ?? undefined,
    // Honor disabled project scope (null in a multi-root panel): no workspace fallback,
    // so memory operations never silently target an arbitrary folder.
    dir: (sessionID) => this.getProjectDirectory(sessionID),
    post: (message) => this.postMessage(message),
  })
  private unsubscribeEvent: (() => void) | null = null
  private unsubscribeState: (() => void) | null = null
  private unsubscribeMcpAuth: (() => void) | null = null
  private mcpAuthRefresh: Promise<void> | undefined
  private unsubscribeMcpRemoval: (() => void) | null = null
  private migrationCache: MigrationContext["migrationCache"] = new Map()
  private unsubscribeNotificationDismiss: (() => void) | null = null
  private unsubscribeAcknowledged: (() => void) | null = null
  private unsubscribeLanguageChange: (() => void) | null = null
  private unsubscribeProfileChange: (() => void) | null = null
  private unsubscribeEnrollmentChange: (() => void) | null = null
  private unsubscribeFavoritesChange: (() => void) | null = null
  private unsubscribeModelSelectorExpanded: (() => void) | null = null
  private unsubscribeClearPendingPrompts: (() => void) | null = null
  private unsubscribeDirectoryProvider: (() => void) | null = null
  private unsubscribeSandboxPreference: (() => void) | null = null
  private initConnectionPromise: Promise<void> | null = null
  private webviewMessageDisposable: vscode.Disposable | null = null
  private indexingConfigDisposable: vscode.Disposable | null = null
  private chatConfigDisposable: vscode.Disposable | null = null
  private throughputConfigDisposable: vscode.Disposable | null = null
  private autoApprovalReasonConfigDisposable: vscode.Disposable | null = null
  private pushFixesConfigDisposable: vscode.Disposable | null = null
  private shortcutHintsConfigDisposable: vscode.Disposable | null = null
  private readonly telemetryDisposable: vscode.Disposable
  private workspaceFoldersDisposable: vscode.Disposable | null = null
  private shortcutContextDisposable: vscode.Disposable | null = null
  private viewStateDisposable: vscode.Disposable | null = null
  private visibilityDisposable: vscode.Disposable | null = null
  private view: vscode.WebviewView | undefined
  private panel: vscode.WebviewPanel | undefined
  private latch: ReturnType<typeof watchRestore> | undefined
  private autoApproveBridge: ReturnType<typeof createAutoApproveBridge> | null = null
  private readonly marketplace = new MarketplaceService()

  /** Workspace folders plus any session directories recently asked about. */
  private static readonly IGNORE_CONTROLLER_LIMIT = 16
  private readonly ignoreControllers = new Map<string, Promise<FileIgnoreController>>()
  private projectDirectory: string | null | undefined
  private settingsGeneration = 0
  private indexingProjectId: string | undefined
  private indexingSettingsRequest = 0
  private indexingStatusRequest = 0
  private indexingTarget?: { source: string; directory: string; projectId?: string }
  private slimEditMetadata = true

  private pendingFollowup: Followup | null = null
  private followupListeners: Array<(session: Session, directory: string) => void> = []
  private statsPoller: GitStatsPoller | null = null
  private statsGitOps: GitOps | null = null
  private statsVisible = true
  private cachedStats: unknown = null
  private cachedGitRepo = false
  private cachedGitDirectory: string | undefined
  private gitStatusRevision = 0
  private sessionRefreshRevision = 0
  private sessionPages = createSessionPageState()

  private onBeforeMessage: ((msg: Record<string, unknown>) => Promise<Record<string, unknown> | null>) | null = null

  private continueInWorktreeHandler:
    | ((sessionId: string, progress: (status: string, detail?: string, error?: string) => void) => Promise<void>)
    | null = null

  private createWorktreeHandler: ((baseBranch?: string, branchName?: string) => Promise<void>) | null = null

  private openLinkHandler: ((url: string, sessionID?: string) => boolean) | null = null

  private diffVirtualProvider: import("./DiffVirtualProvider").DiffVirtualProvider | undefined
  private diffViewerProvider: import("./diff/DiffViewerProvider").DiffViewerProvider | undefined
  private documentViewerProvider: import("./DocumentViewerProvider").DocumentViewerProvider | undefined
  private remoteService: RemoteStatusService | null = null
  private unsubscribeRemote: (() => void) | null = null
  private readonly unsubscribeScope: () => void

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly connectionService: KiloConnectionService,
    private readonly extensionContext?: vscode.ExtensionContext,
    private readonly opts: KiloProviderOptions = {},
  ) {
    this.projectDirectory = opts.projectDirectory
    this.slimEditMetadata = opts.slimEditMetadata ?? true
    this.unsubscribeScope = onAccountScopeChanged(() => {
      this.invalidateDollars()
      this.resetProviders()
      if (this.isWebviewReady && this.connectionState === "connected" && accountScope() !== undefined)
        void this.fetchAndSendProviders()
    })
    this.unsubscribeSandboxPreference = this.connectionService.sandboxPreference?.onChange(() => {
      if (this.connectionState === "connected") void this.fetchAndSendSandboxDefault()
    })
    this.unsubscribeMcpAuth = mcpAuth(this.connectionService).onChange((dir) => {
      if (dir === this.getWorkspaceDirectory()) void this.refreshMcpAuthConsumers()
    })
    this.unsubscribeMcpRemoval = mcpRemoval(this.connectionService).on((event) => {
      if (!sameDirectory(event.directory, this.getWorkspaceDirectory())) return
      if (event.phase === "removed") {
        this.postMessage({ type: "mcpRemoved", name: event.name })
        return
      }
      if (event.phase === "installed") {
        this.postMessage({ type: "mcpInstalled", name: event.name })
        this.postMessage({ type: "agentBehaviourInvalidated" })
        return
      }
      this.postMessage({ type: "mcpRemovalState", name: event.name, removing: event.phase === "removing" })
    })
    const telemetry = TelemetryProxy.getInstance()
    telemetry.setProvider(this)
    this.telemetryDisposable = telemetry.onChange(() => void this.syncTelemetryState())
    this.latch = watchRestore({
      focused: () => vscode.window.state.focused,
      onChange: (listener) => vscode.window.onDidChangeWindowState(listener),
      enabled: () => !this.opts.hideTopBar,
      restore: (live) => {
        if (!live) this.revealHost()
        this.postMessage({ type: "action", action: "restoreInput" })
      },
    })
  }

  setRemoteService(service: RemoteStatusService): void {
    this.remoteService = service
    this.unsubscribeRemote = service.onChange(() => this.sendRemoteStatus())
  }

  setAutoApproveController(ctrl: Parameters<typeof createAutoApproveBridge>[0]): void {
    this.autoApproveBridge?.dispose()
    this.autoApproveBridge = createAutoApproveBridge(
      ctrl,
      (msg) => this.postMessage(msg),
      this.onBeforeMessage,
      (sid) => {
        if (this.connectionState !== "connected") return null
        if (!sid) return this.settingsDirectory()
        const dir = this.routeSessionDirectory(sid)
        if (dir !== undefined) return dir
        return this.owners.get(sid)?.dir ?? this.sessionDirectories.get(sid) ?? null
      },
    )
    this.onBeforeMessage = (msg) => this.autoApproveBridge!.handle(msg)
  }

  private setCurrentSession(session: Session | null): void {
    const ids = new Set([this.currentSession?.id, session?.id])
    for (const id of ids) {
      if (id) this.refreshes.set(id, (this.refreshes.get(id) ?? 0) + 1)
    }
    this.currentSession = session
    this.updateTitle()
  }

  private updateTitle(): void {
    if (!this.opts.tabTitle) return
    const title = nativeTitle(this.currentSession, this.activity, this.opts.tabLabel)
    if (this.caption === title) return
    this.caption = title
    this.opts.tabTitle(title)
  }

  private checkpoint(sid: string, run: () => Promise<void>): void {
    const prior = this.checkpoints.get(sid) ?? Promise.resolve()
    const pending = prior.catch(() => undefined).then(run)
    const cleanup = () => {
      if (this.checkpoints.get(sid) === pending) this.checkpoints.delete(sid)
    }
    this.checkpoints.set(sid, pending)
    void pending.then(cleanup, (error) => {
      console.error("[Kilo New] checkpoint mutation failed:", error)
      cleanup()
    })
  }

  private stopCurrentSessionProcesses(next?: string): void {
    const sid = this.contextSessionID ?? this.currentSession?.id
    if (!sid || sid === next) return
    const session = this.currentSession?.id === sid ? this.currentSession : undefined
    void stopSessionProcesses(this.client, sid, this.getSessionDirectory(sid, session))
  }

  private sendRemoteStatus(): void {
    const s = this.remoteService?.getState()
    if (s) this.postMessage({ type: "remoteStatus", enabled: s.enabled, connected: s.connected })
  }

  private sendWorkspaceScope(): void {
    const folders = vscode.workspace.workspaceFolders
    const first = folders?.at(0)
    // Explicit project hosts (including Agent Manager) do not use the sidebar fallback.
    const scoped = this.projectDirectory != null || this.opts.rootDirectory != null
    this.postMessage({
      type: "workspaceScope",
      folder:
        !scoped && folders && folders.length > 1 && first ? { name: first.name, path: first.uri.fsPath } : undefined,
    })
  }
  private focusSession(id?: string): void {
    if (id && this.adoptedChildSessions.delete(id)) this.bumpAdoptionRequest(id)
    this.streams.focus(id)
    this.registerPresence()
  }

  /**
   * Report presence for this provider: the focused session is visible, and
   * open local tab sessions (plus the focused one) stay attached even while
   * the view is hidden.
   */
  private registerPresence(): void {
    if (this.opts.disableViewedRegistration) return
    const focused = this.streams.focused
    this.connectionService.registerVisible(this.instanceId, focused ? [focused] : [])
    const attached = new Set(this.openSessionIds)
    if (focused) attached.add(focused)
    this.connectionService.registerAttached(this.instanceId, [...attached])
  }

  public setStreamVisibility(active: boolean): void {
    this.visibleTaskStreams.setActive(active)
    this.active = active
    if (!this.isWebviewReady) return
    this.postMessage({ type: "webviewActiveChanged", active })
  }

  public setProjectDirectory(directory: string | null): void {
    if (this.projectDirectory === directory) return
    this.projectDirectory = directory
    this.costRouteRevision++
    this.resetCostAlerts()
    this.invalidateDollars()
    this.providerUsageGeneration++
    this.cachedProviderUsageMessage = null
    this.configBindings.clear()
    this.cachedConfigMessage = null
    this.resetProviders()
    this.postDirectory(directory ?? "")
    this.postMessage({ type: "configBindingExpired", reason: "project-changed" })
    void this.fetchAndSendProviders()
  }

  public setDiffVirtualProvider(provider: import("./DiffVirtualProvider").DiffVirtualProvider): void {
    this.diffVirtualProvider = provider
  }

  public setDiffViewerProvider(provider: import("./diff/DiffViewerProvider").DiffViewerProvider): void {
    this.diffViewerProvider = provider
  }

  public setReviewCommentsHandler(handler: ReviewCommentsHandler): void {
    this.reviewCommentsHandler = handler
  }

  public setDocumentViewerProvider(provider: import("./DocumentViewerProvider").DocumentViewerProvider): void {
    this.documentViewerProvider = provider
  }

  getTelemetryProperties(): Record<string, unknown> {
    return {
      appName: "kilo-code",
      appVersion: this.extensionVersion,
      platform: "vscode",
      editorName: vscode.env.appName,
      vscodeVersion: vscode.version,
      machineId: vscode.env.machineId,
    }
  }

  private forwardTelemetry(message: WebviewMessage) {
    const target = message.target
    if (!target) return TelemetryProxy.capture(message.event, message.properties)
    const session = this.currentSession
    const sid = target.sessionID
    if (!session || session.id !== sid || !this.trackedSessionIds.has(sid)) return
    if (target.messageID !== undefined && typeof target.messageID !== "string") return
    const route = this.routeSessionDirectory(sid)
    if (route === null) return
    const directory = route ?? this.sessionDirectories.get(sid) ?? session.directory
    if (directory) {
      TelemetryProxy.capture(message.event, message.properties, {
        directory,
        workspace: session.workspaceID,
        sessionID: sid,
        messageID: target.messageID,
      })
    }
  }

  /**
   * Convenience getter that returns the shared SDK KiloClient or null if not yet connected.
   * Preserves the existing null-check pattern used throughout handler methods.
   */
  private get client(): KiloClient | null {
    try {
      return this.connectionService.getClient()
    } catch {
      return null
    }
  }

  private postConnectionState(error = this.connectionService.getConnectionError()): void {
    this.postMessage({
      type: "connectionState",
      state: this.connectionState,
      ...(this.connectionState === "error" && {
        error: getErrorMessage(error) || "Connection to CLI backend lost. Retry to reconnect.",
      }),
    })
  }

  private openMarketplacePanel(directory: unknown): void {
    if (typeof directory === "string" && directory) {
      vscode.commands.executeCommand("kilo-code.new.marketplaceButtonClicked", directory)
      return
    }
    vscode.commands.executeCommand("kilo-code.new.marketplaceButtonClicked", this.projectDirectory)
  }

  // Strip metadata unused by the webview to keep session switches fast.
  // Logic in kilo-provider/slim-metadata.ts.
  private slimInfo<T>(info: T): T {
    if (!this.slimEditMetadata) return info
    return slimInfo(info)
  }

  private slimPart<T>(part: T): T {
    if (!this.slimEditMetadata) return part
    return slimPart(part)
  }

  private slimParts<T>(parts: T[]) {
    if (!this.slimEditMetadata) return parts
    return slimParts(parts)
  }

  private get forkCtx() {
    return {
      connection: this.connectionService,
      post: (msg: { type: "error"; message: string }) => this.postMessage(msg),
      register: (session: Session) => this.registerSession(session),
      forked: (session: Session, sourceID: string) =>
        this.postMessage({ type: "sessionForked", sessionID: session.id, forkedFromID: sourceID }),
      status: (sessionID: string) => this.sessionStatusMap.get(sessionID),
      directory: (sessionID: string) => this.getWorkspaceDirectory(sessionID),
    }
  }

  private get removeConfigItemCtx() {
    return {
      connection: this.connectionService,
      marketplace: this.marketplace,
      project: () => this.getProjectDirectory(this.currentSession?.id),
      directory: () => this.getWorkspaceDirectory(),
      refresh: async () => {
        this.cachedAgentsMessage = null
        this.cachedConfigMessage = null
        this.cachedSkillsMessage = null
        this.cachedCommandsMessage = null
        this.cachedMcpBundlesMessage = null
        await Promise.all([
          this.fetchAndSendAgents(),
          this.fetchAndSendConfig(),
          this.fetchAndSendSkills(),
          this.fetchAndSendCommands(),
          this.fetchAndSendMcpBundles(),
          this.fetchAndSendMcpStatus(),
        ])
      },
      storage: this.extensionContext?.globalStorageUri,
    }
  }

  private async syncTelemetryState(): Promise<void> {
    if (!this.isWebviewReady) return
    const webview = this.webview
    const enabled = await TelemetryProxy.getInstance().level()
    if (enabled !== null && this.isWebviewReady && this.webview === webview) {
      pushTelemetryState((msg) => this.postMessage(msg), enabled)
    }
  }

  private async syncWebviewState(reason: string): Promise<void> {
    const serverInfo = this.connectionService.getServerInfo()
    console.log("[Kilo New] KiloProvider: 🔄 syncWebviewState()", {
      reason,
      isWebviewReady: this.isWebviewReady,
      connectionState: this.connectionState,
      hasClient: !!this.client,
      hasServerInfo: !!serverInfo,
    })

    if (!this.isWebviewReady) {
      console.log("[Kilo New] KiloProvider: ⏭️ syncWebviewState skipped (webview not ready)")
      return
    }

    // Always push connection state first so the UI can render appropriately.
    this.postConnectionState()

    // Re-send ready so the webview can recover after refresh.
    if (serverInfo) {
      const langConfig = vscode.workspace.getConfiguration("kilo-code.new")
      this.postMessage({
        type: "ready",
        serverInfo,
        extensionVersion: this.extensionVersion,
        vscodeLanguage: vscode.env.language,
        languageOverride: langConfig.get<string>("language"),
        workspaceDirectory: this.getProjectDirectory(this.currentSession?.id),
      })
    }

    void this.syncTelemetryState()

    // Always attempt to fetch+push profile when connected.
    // Profile returns 401 when user isn't logged into Kilo Gateway — that's expected.
    if (this.connectionState === "connected" && this.client) {
      console.log("[Kilo New] KiloProvider: 👤 syncWebviewState fetching profile...")
      const client = this.client
      await sendProfile(
        client,
        (msg) => this.postMessage(msg),
        () => retry(() => client.kilo.profile({ scope: "policy" })),
        this.profileCurrent(client),
        () => this.notifyLegacyLogin(),
      )

      if (this.currentSession) {
        this.refreshSessionDetails(this.currentSession.id, this.getWorkspaceDirectory(this.currentSession.id))
      }

      // Re-send cached worktree stats and git status after webview reload.
      if (this.cachedStats) this.postMessage(this.cachedStats)
      this.postMessage({ type: "gitStatus", repo: this.cachedGitRepo })

      void this.seedSessionStatusMap()
      void this.seedSessionWakeups()

      this.sendRemoteStatus()
    }
  }

  public resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ) {
    this.isWebviewReady = false
    this.view = webviewView
    this.panel = undefined
    this.webview = webviewView.webview

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    }

    webviewView.webview.html = this._getHtmlForWebview(webviewView.webview, true)
    this.setupWebviewMessageHandler(webviewView.webview)

    this.setSidebarVisible(webviewView.visible)
    this.visibilityDisposable?.dispose()
    this.visibilityDisposable = webviewView.onDidChangeVisibility(() => {
      this.setSidebarVisible(webviewView.visible)
      this.focusSession(webviewView.visible ? this.contextSessionID : undefined)
    })
    this.initializeConnection()
  }

  private setSidebarVisible(visible: boolean): void {
    this.setStatsVisible(visible)
    this.setStreamVisibility(visible)
    vscode.commands.executeCommand("setContext", "kilo-code.new.sidebarVisible", visible)
    if (!visible) this.opts.onHidden?.()
    if (!visible && this.opts.focusContext) {
      void vscode.commands.executeCommand("setContext", this.opts.focusContext, false)
    }
  }

  /** Resolve a WebviewPanel for displaying Kilo in an editor tab. */
  public resolveWebviewPanel(panel: vscode.WebviewPanel): void {
    // WebviewPanel can be restored/reloaded; ensure we don't treat it as ready prematurely.
    this.isWebviewReady = false
    this.panel = panel
    this.view = undefined
    this.webview = panel.webview

    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    }

    panel.webview.html = this._getHtmlForWebview(panel.webview)

    this.setupWebviewMessageHandler(panel.webview)
    this.viewStateDisposable?.dispose()
    this.viewStateDisposable = this.visibleTaskStreams.bindPanel(panel, () => {
      this.setStatsVisible(panel.visible)
      this.setStreamVisibility(panel.active && panel.visible)
      if (this.opts.disableViewedRegistration) return
      const id = this.contextSessionID
      this.streams.focus(panel.visible ? id : undefined)
      this.connectionService.registerVisible(this.instanceId, panel.visible && id ? [id] : [])
    })
    this.setStatsVisible(panel.visible)
    this.setStreamVisibility(panel.active && panel.visible)
    this.initializeConnection()
  }

  /** Register a session created externally and notify the webview. */
  public registerSession(
    session: Session,
    activate = false,
    project = this.opts.projectQualifier?.()?.projectId,
  ): void {
    this.removedSessionIds.delete(session.id)
    if (project === this.opts.projectQualifier?.()?.projectId) {
      this.stopCurrentSessionProcesses(session.id)
      this.setCurrentSession(session)
      this.contextSessionID = session.id
    }
    this.trackedSessionIds.add(session.id)
    this.trackDirectory(session.id, session.directory)
    this.postMessage({
      type: "sessionCreated",
      projectId: project,
      session: this.sessionToWebview(session),
      ...(activate ? { activate: true } : {}),
    })
  }

  /** Add a session ID to the tracked set without changing currentSession. */
  public trackSession(sessionId: string): void {
    this.trackedSessionIds.add(sessionId)
  }

  public loadMessages(sessionID: string): Promise<void> {
    // Sub-agent viewers share the normal paginated transcript and preserve
    // live deltas that arrive while the initial page is loading.
    return this.handleLoadMessages(sessionID, { preserveStream: true })
  }

  /**
   * Register a directory override for a session (e.g., worktree path).
   * When set, all operations for this session use this directory instead of the workspace root.
   */
  public setSessionDirectory(sessionId: string, directory: string): void {
    const current = this.sessionDirectories.get(sessionId) ?? this.getRootDirectory()
    this.aborts.preserve(sessionId, this.sessionStatusMap.get(sessionId), current)
    this.trackDirectory(sessionId, directory)
    if (this.connectionState === "connected") void this.fetchAndSendSandboxStatus(sessionId)
  }

  public clearSessionDirectory(sessionId: string): void {
    const current = this.sessionDirectories.get(sessionId) ?? this.getRootDirectory()
    this.aborts.preserve(sessionId, this.sessionStatusMap.get(sessionId), current)
    const route = this.dollarRoute(sessionId)
    this.sessionDirectories.delete(sessionId)
    this.changeDollarsRoute(sessionId, route)
    this.owners.delete(sessionId)
    if (this.connectionState === "connected") void this.fetchAndSendSandboxStatus(sessionId)
  }

  /** Exposes the session→directory map so callers outside the webview can resolve worktree paths. */
  public getSessionDirectories(): ReadonlyMap<string, string> {
    return this.sessionDirectories
  }

  /** Register a project root with the shared Agent Manager route service. */
  public registerProjectRoute(ref: ProjectRef, root: string, generation: number): void {
    this.opts.routeService?.registerProject(ref.projectId, root, generation)
    this.invalidateDollars(true)
  }

  /** Drop a project and all its session/worktree routes from the route service. */
  public unregisterProjectRoute(projectId: string): void {
    this.opts.routeService?.unregisterProject(projectId)
    this.invalidateDollars(true)
    for (const [sid, owner] of this.owners) {
      if (owner.project === projectId) this.owners.delete(sid)
    }
  }

  /** Register a worktree directory under a project. */
  public registerWorktreeRoute(ref: WorktreeRef, directory: string, generation: number): void {
    this.opts.routeService?.registerWorktree(ref, directory, generation)
  }

  /** Register a session directory under a project (exact routing). */
  public registerSessionRoute(ref: SessionRef, directory: string, generation: number): void {
    const route = this.dollarRoute(ref.sessionId)
    this.opts.routeService?.registerSession(ref, directory, generation)
    this.changeDollarsRoute(ref.sessionId, route)
  }

  /** Drop one session route, keeping the raw ambiguity index consistent. */
  public unregisterSessionRoute(ref: SessionRef): void {
    const route = this.dollarRoute(ref.sessionId)
    this.opts.routeService?.unregisterSession(ref)
    this.changeDollarsRoute(ref.sessionId, route)
  }

  /** Whether a raw session id is known to be ambiguous across projects. */
  public isSessionRouteAmbiguous(sessionId: string): boolean {
    return this.opts.routeService?.isSessionAmbiguous(sessionId) ?? false
  }

  /** Exact directory for a project-qualified session ref, or undefined. */
  public routeSessionDirectoryFor(ref: SessionRef): string | undefined {
    return this.opts.routeService?.trySessionDirectoryFor(ref)
  }

  public async getSessionInfo(sessionId: string): Promise<Session | undefined> {
    await this.initializeConnection()
    const client = this.client
    if (!client) return
    // Agent Manager: never query an ambiguous raw session id against the
    // active root. The same id may exist in two projects, and the
    // sessionDirectories map can only hold one entry per raw id, so falling
    // back to the active root would silently resolve the wrong project's
    // session. Require an exact route (qualified or unambiguous) instead.
    const routed = this.routeSessionDirectory(sessionId)
    if (routed === null) return undefined
    const directory = routed ?? this.getWorkspaceDirectory(sessionId)
    return retry(() => client.session.get({ sessionID: sessionId, directory }, { throwOnError: true }))
      .then((result) => result.data)
      .catch((error: unknown) => {
        console.warn("[Kilo New] KiloProvider: Failed to resolve managed session:", error)
        return undefined
      })
  }

  /** Return the currently active session ID, if any. */
  public getCurrentSessionId(): string | undefined {
    return this.currentSession?.id ?? undefined
  }

  public canReceiveReviewComments(): boolean {
    return this.webview !== null
  }

  /** Return the Git root used by the Changes panel for a session. */
  public getSessionGitDirectory(sessionId: string): string | undefined {
    return this.sessionGitDirectories.get(sessionId)
  }

  /**
   * Re-fetch and send the full session list to the webview.
   * Called by AgentManagerProvider after worktree recovery completes.
   */
  public refreshSessions(): void {
    void this.handleLoadSessions()
  }

  /** Retry failed workspace initialization against the newly selected project. */
  public async retryInitialization(): Promise<void> {
    const dir = this.settingsDirectory()
    if (this.retainedProviders() && this.cachedConfigMessage && sameDirectory(this.cachedConfigDirectory ?? "", dir))
      return
    await this.fetchAndSendConfig()
    await Promise.all([
      this.fetchAndSendProviders(),
      this.fetchAndSendAgents(),
      this.fetchAndSendSkills(),
      this.fetchAndSendCommands(),
    ])
  }

  /** Register a listener invoked when a plan follow-up session is adopted. */
  public onFollowupAdopted(cb: (session: Session, directory: string) => void): void {
    this.followupListeners.push(cb)
  }

  /** Recover permission/question prompts after sessions and directories are tracked. */
  public recoverPendingPrompts(): void {
    this.promptRecoveryQueued = true
    if (!this.isWebviewReady) return
    if (!this.client) return
    if (this.promptRecovery) return

    this.promptRecovery = this.flushPendingPrompts().finally(() => {
      this.promptRecovery = null
      if (this.promptRecoveryQueued && this.isWebviewReady && this.client) this.recoverPendingPrompts()
    })
  }

  private trackOpenSessions(ids: string[]): void {
    const next = new Set(ids)
    for (const id of this.openSessionIds) {
      if (!next.has(id)) this.trackedSessionIds.delete(id)
    }
    this.openSessionIds.clear()
    for (const id of next) {
      this.openSessionIds.add(id)
      this.trackedSessionIds.add(id)
    }
    const now = Date.now()
    for (const [key, session] of this.draftSessions) {
      if (next.has(session.sid) || session.expires <= now) this.draftSessions.delete(key)
    }
    this.registerPresence()
    this.recoverPendingPrompts()
  }

  private async flushPendingPrompts(): Promise<void> {
    while (this.promptRecoveryQueued && this.isWebviewReady) {
      if (!this.client) return
      this.promptRecoveryQueued = false
      await Promise.all([
        fetchAndSendPendingPermissions(this.permissionCtx),
        fetchAndSendPendingQuestions(this.questionCtx),
        fetchAndSendPendingSuggestions(this.questionCtx),
      ])
    }
  }

  public openCloudSession(sessionId: string): void {
    this.postMessage({ type: "openCloudSession", sessionId })
  }

  /**
   * Deep link entry: after a cold launch finishes loading, show the Kilo
   * sign-in view. Authorization stays with the user's in-editor action, so any
   * pending attempt is left untouched.
   */
  public async showSignIn(): Promise<void> {
    await showSignInWhenReady({
      waitForWebview: () => this.waitForReady(),
      waitForBackend: () => this.waitForConnectionSettled(),
      showSignInView: () => this.postMessage({ type: "navigate", view: "profile" }),
    })
  }

  /** Resolve once the backend connection has settled (connected, or failed). */
  private waitForConnectionSettled(): Promise<void> {
    if (this.connectionState !== "connecting") return Promise.resolve()
    const { promise, resolve } = Promise.withResolvers<void>()
    const off = this.connectionService.onStateChange((state) => {
      if (state === "connecting") return
      off()
      resolve()
    })
    return promise
  }

  public rememberSession(sessionID: string, directory?: string): void {
    if (directory) this.trackDirectory(sessionID, directory)
  }

  public async openSession(sessionID: string, directory?: string): Promise<void> {
    this.rememberSession(sessionID, directory)
    await this.waitForReady()
    this.postMessage({ type: "openSession", sessionID })
  }

  public selectKiloModel(modelID?: string, agent?: string): void {
    if (!modelID && !agent) return
    this.pendingKiloModel = { ...(modelID && { modelID }), ...(agent && { agent }) }
    this.flushPendingKiloModel()
  }

  public setContinueInWorktreeHandler(
    handler: (sessionId: string, progress: (status: string, detail?: string, error?: string) => void) => Promise<void>,
  ): void {
    this.continueInWorktreeHandler = handler
  }

  public setCreateWorktreeHandler(handler: (baseBranch?: string, branchName?: string) => Promise<void>): void {
    this.createWorktreeHandler = handler
  }

  public setOpenLinkHandler(handler: (url: string, sessionID?: string) => boolean): void {
    this.openLinkHandler = handler
  }

  public attachToWebview(
    webview: vscode.Webview,
    options?: { onBeforeMessage?: (msg: Record<string, unknown>) => Promise<Record<string, unknown> | null> },
  ): void {
    this.isWebviewReady = false
    this.webview = webview
    if (!this.autoApproveBridge) this.onBeforeMessage = options?.onBeforeMessage ?? null
    this.setupWebviewMessageHandler(webview)
    this.initializeConnection()
  }

  private acknowledge(message: Record<string, unknown>): boolean {
    if (message.type !== "acknowledgeSession") return false
    if (typeof message.sessionID === "string" && typeof message.eventID === "string") {
      this.connectionService.notifySessionAcknowledged(message.sessionID, message.eventID)
    }
    return true
  }

  private setupWebviewMessageHandler(webview: vscode.Webview): void {
    this.webviewMessageDisposable?.dispose()
    this.unsubscribeAcknowledged?.()
    this.unsubscribeAcknowledged = this.connectionService.onSessionAcknowledged((sessionID, eventID) => {
      this.postMessage({ type: "sessionAcknowledged", sessionID, eventID })
    })
    this.setFocusTarget("other")
    this.indexingConfigDisposable?.dispose()
    this.indexingConfigDisposable = watchIndexingConfig(() => void this.sendIndexingSettings())
    this.chatConfigDisposable?.dispose()
    this.chatConfigDisposable = watchChatConfig((msg) => this.postMessage(msg))
    this.throughputConfigDisposable?.dispose()
    this.throughputConfigDisposable = watchThroughputConfig((msg) => this.postMessage(msg))
    this.autoApprovalReasonConfigDisposable?.dispose()
    this.autoApprovalReasonConfigDisposable = watchAutoApprovalReasonConfig((msg) => this.postMessage(msg))
    this.pushFixesConfigDisposable?.dispose()
    this.pushFixesConfigDisposable = watchPushFixesConfig((msg) => this.postMessage(msg))
    this.shortcutHintsConfigDisposable?.dispose()
    this.shortcutHintsConfigDisposable = watchShortcutHintsConfig((msg) => this.postMessage(msg))
    this.workspaceFoldersDisposable?.dispose()
    this.workspaceFoldersDisposable = vscode.workspace.onDidChangeWorkspaceFolders(() => {
      this.costRouteRevision++
      this.resetCostAlerts()
      this.invalidateDollars()
      this.sendWorkspaceScope()
    })
    this.shortcutContextDisposable?.dispose()
    this.shortcutContextDisposable = watchShortcutContext(this.extensionContext, (msg) => this.postMessage(msg))
    this.webviewMessageDisposable = webview.onDidReceiveMessage(async (message) => {
      if (this.acknowledge(message)) return
      const intercepted = await interceptMessage(message, {
        workspaceDir: (sid) => this.getWorkspaceDirectory(sid ?? this.currentSession?.id),
        post: (m) => this.postMessage(m),
        error: getErrorMessage,
        before: this.onBeforeMessage,
      })
      if (intercepted === null) return
      message = intercepted

      if (
        await routeEarlyMessage(message, {
          question: this.questionCtx,
          client: this.client,
          connection: this.connectionService,
          dir: this.getWorkspaceDirectory(this.currentSession?.id),
          post: (msg) => this.postMessage(msg),
          browserSettings: () => this.sendBrowserSettings(),
          exportTranscript: (sessionID) => this.handleExportSessionTranscript(sessionID),
          resume: (sessionID, messageID, requestID) => this.handleResumeSession(sessionID, messageID, requestID),
          copy: (text) => vscode.env.clipboard.writeText(text),
          openSessions: (ids) => this.trackOpenSessions(ids),
          activity: (state) => {
            if (!isActivity(state)) return
            this.activity = state
            this.updateTitle()
          },
          speechToTextModels: () => this.fetchAndSendSpeechToTextModels(),
          speechToTextSource: () => this.speechToTextSource(),
          modelUsage: (msg) => handleModelUsageMessage(msg, this.extensionContext, (value) => this.postMessage(value)),
          backgroundJobs: (sessionID, requestID) => this.fetchAndSendBackgroundJobs(sessionID, requestID),
          board: (msg) => this.handleBoardMessage(msg),
          cancelBackgroundJob: (jobID, sessionID, requestID) => this.cancelBackgroundJob(jobID, sessionID, requestID),
          promoteBackgroundJob: (jobID, sessionID) => this.promoteBackgroundJob(jobID, sessionID),
          caffeination: () => void vscode.commands.executeCommand("kilo-code.new.toggleCaffeination"),
        })
      ) {
        return
      }
      if (this.handleEditorOpenMessage(message)) return
      if (await this.handleMcpMessage(message)) return
      if (await this.handleAgentManagerSettingsMessage(message)) return
      if (await this.handleAutoCleanupMessage(message)) return
      if (
        await handleWorkStyleMessage({
          message,
          connection: this.connectionService,
          directory: this.getWorkspaceDirectory(this.currentSession?.id),
          post: (msg) => this.postMessage(msg),
        })
      )
        return
      if (
        await handleSidebarWorktreeMessage(message, {
          post: (msg) => this.postMessage(msg),
          openAgentManager: () => vscode.commands.executeCommand("kilo-code.new.agentManagerOpen"),
          openAdvancedWorktree: () => vscode.commands.executeCommand("kilo-code.new.agentManager.advancedWorktree"),
          openChanges: (sessionId?: string, turnId?: string) => this.openChanges(sessionId, turnId),
          openProfile: (login) =>
            vscode.commands.executeCommand("kilo-code.new.profileButtonClicked", login ? { login: true } : undefined),
          currentSessionId: this.currentSession?.id,
          createWorktree: async (baseBranch, branchName) => {
            await this.createWorktreeHandler?.(baseBranch, branchName)
          },
          continueInWorktree: this.continueInWorktreeHandler ?? undefined,
        })
      ) {
        return
      }
      if (await this.handleModelSelectorExpandedMessage(message)) return
      this.handleWebviewFocusMessage(message)
      this.visibleTaskStreams.handle(message)
      this.handleStreamVisibilityMessage(message)
      if (this.handleChildSyncMessage(message)) return
      if (await this.handleMemoryMessage(message)) return
      if (await this.handleProfileDataMessage(message)) return
      if (this.handleMigrationMessage(message)) return
      if (this.handleNotificationSettingsMessage(message)) return
      if (await this.handleDollarMessage(message)) return
      if (await this.handleProviderMessage(message)) return
      if (ACCOUNT_ACTION_TYPES.has(message.type))
        return this.handleAccountAction(message.type, this.messageAttemptID(message))
      switch (message.type) {
        case "requestWorkspaceScope":
          this.sendWorkspaceScope()
          break
        case "webviewReady":
          console.log("[Kilo New] KiloProvider: ✅ webviewReady received")
          this.isWebviewReady = true
          this.invalidateDollars()
          this.readyResolvers.splice(0).forEach((r) => r())
          for (const event of this.connectionService.getPendingCompletions()) {
            this.postMessage(mapSSEEventToWebviewMessage(event, event.properties.sessionID))
          }
          this.postMessage({ type: "webviewActiveChanged", active: this.active })
          this.visibleTaskStreams.clear()
          this.flushPendingKiloModel()
          await this.syncWebviewState("webviewReady")
          this.flushPendingReviewComments()
          this.recoverPendingPrompts()
          break
        case "sendMessage": {
          await this.sendWebviewMessage(message as SendWebviewMessage)
          break
        }
        case "sendCommand": {
          const msg = message as typeof message & ContextMessage
          await this.handleSendCommand(
            message.command,
            message.arguments,
            typeof message.messageID === "string" ? message.messageID : undefined,
            message.sessionID,
            typeof message.draftID === "string" ? message.draftID : undefined,
            message.providerID,
            message.modelID,
            message.agent,
            message.variant,
            parseMessageFiles(message.files),
            typeof message.agentManagerContext === "string" ? message.agentManagerContext : undefined,
            typeof msg.contextDirectory === "string" ? msg.contextDirectory : undefined,
          )
          break
        }
        case "abort":
          this.cancelRetry(message.sessionID ?? "")
          await this.handleAbort(message.sessionID, message.scope)
          break
        case "revertSession":
          this.checkpoint(message.sessionID, () =>
            this.handleRevertSession(message.sessionID, message.messageID, message.partID),
          )
          break
        case "unrevertSession":
          this.checkpoint(message.sessionID, () => this.handleUnrevertSession(message.sessionID))
          break
        case "deleteMessage":
          await this.handleDeleteMessage(message.sessionID, message.messageID, message.requestID)
          break
        case "permissionResponse":
          await handlePermissionResponse(
            this.permissionCtx,
            message.permissionId,
            message.sessionID,
            message.response,
            message.approvedAlways,
            message.deniedAlways,
            message.removedAlways,
            message.feedback,
          )
          break
        case "createSession":
          await this.handleCreateSession()
          break
        case "clearSession":
          this.loadMessagesAbort?.abort()
          this.stopCurrentSessionProcesses()
          this.contextSessionID = undefined
          this.setCurrentSession(null)
          this.focusSession()
          this.postDirectory()
          break
        case "loadMessages":
          // Don't await: allow parallel loads so rapid session switching
          // isn't blocked by slow responses for earlier sessions.
          void this.handleLoadMessages(message.sessionID, {
            mode: message.mode,
            focus: message.focus,
            before: message.before,
            limit: message.limit,
          })
          break
        case "loadSessions":
          this.handleLoadSessions(message.more === true).catch((e) =>
            console.error("[Kilo New] handleLoadSessions failed:", e),
          )
          break
        case "logout":
          await this.handleSignOut()
          break
        case "setOrganization": {
          const requestID =
            typeof message.requestID === "string" && message.requestID.length > 0
              ? message.requestID
              : crypto.randomUUID()
          if (typeof message.organizationId === "string" || message.organizationId === null) {
            await this.switchOrganization(message.organizationId, requestID)
            break
          }
          // A malformed id cannot be dispatched, but the caller still waits for its
          // correlated outcome, so answer it rather than leaving the attempt pending.
          // No message is attached, so the webview shows its localized failure copy.
          this.postMessage({
            type: "organizationSwitchResult",
            requestID,
            organizationId: null,
            ok: false,
            data: null,
          })
          break
        }
        case "cancelOrganizationSwitch":
          this.organizationSwitches.get(message.requestID)?.abort()
          break
        case "openSettingsPanel":
          vscode.commands.executeCommand("kilo-code.new.settingsButtonClicked", message.tab, message.projectId)
          break
        case "openConfigFile":
          await openConfig(message.scope, message.labels, this.getProjectDirectory(this.currentSession?.id))
          break
        case "openMarketplacePanel":
          this.openMarketplacePanel(message.directory)
          break
        case "forkSession":
          handleForkSession(this.forkCtx, message.sessionId, message.messageId).catch((e) =>
            console.error("[Kilo New] handleForkSession failed:", e),
          )
          break
        case "retryConnection":
          console.log("[Kilo New] KiloProvider: 🔄 Retrying connection...")
          this.initializeConnection().catch((e) =>
            console.error("[Kilo New] KiloProvider: ❌ Retry connection failed:", e),
          )
          break
        case "reload":
          this.handleReload().catch((e) => console.error("[Kilo New] KiloProvider: Reload failed:", e))
          break
        case "openSubAgentViewer":
          vscode.commands.executeCommand(
            "kilo-code.new.openSubAgentViewer",
            message.sessionID,
            message.title,
            this.getWorkspaceDirectory(message.parentSessionID),
          )
          break
        case "saveImage":
          return saveImage(this.getWorkspaceDirectory(this.currentSession?.id), message)
        case "anacondaDesktopStatus":
        case "anacondaDesktopOpen":
        case "anacondaDesktopSync":
        case "cancelAnacondaDesktopRequest":
          await this.anacondaDesktop.handle(message, {
            client: this.client,
            directory: this.getWorkspaceDirectory(),
            post: (reply) => this.postMessage(reply),
            refresh: () => this.fetchAndSendProviders(),
            error: getErrorMessage,
          })
          break
        case "compact":
          await this.handleCompact(message.sessionID, message.providerID, message.modelID)
          break
        case "requestAgents":
          this.fetchAndSendAgents().catch((e) => console.error("[Kilo New] fetchAndSendAgents failed:", e))
          break
        case "requestSkills":
          this.fetchAndSendSkills().catch((e) => console.error("[Kilo New] fetchAndSendSkills failed:", e))
          break
        case "requestCommands":
          this.fetchAndSendCommands().catch((e) => console.error("[Kilo New] fetchAndSendCommands failed:", e))
          break
        case "removeSkill":
          this.removeSkillViaCli(message.location).catch((e: unknown) =>
            console.error("[Kilo New] removeSkill failed:", e),
          )
          break
        case "removeAgent":
          this.handleRemoveAgent(message.name).catch((e) => console.error("[Kilo New] handleRemoveAgent failed:", e))
          break
        case "questionReply":
          this.noteFollowup(message.answers, message.sessionID)
          if (!(await handleQuestionReply(this.questionCtx, message.requestID, message.answers, message.sessionID))) {
            this.pendingFollowup = null
          }
          break
        case "questionReject":
          this.pendingFollowup = null
          await handleQuestionReject(this.questionCtx, message.requestID, message.sessionID)
          break
        case "requestSandboxStatus":
          await this.fetchAndSendSandboxStatus(message.sessionID)
          break
        case "requestSandboxDefault":
          await this.fetchAndSendSandboxDefault(message.contextDirectory, message.requestID)
          break
        case "setSandboxDefault":
          await this.handleSetSandboxDefault(message.enabled, message.requestID, message.contextDirectory)
          break
        case "toggleSandbox":
          await this.handleToggleSandbox(message)
          break
        case "setTelemetryLevel": {
          const enabled = await TelemetryProxy.getInstance().setLevel(message.enabled)
          if (enabled === null) {
            this.postMessage({ type: "telemetryLevelResult", ok: false })
            break
          }
          this.postMessage({ type: "telemetryLevelResult", ok: true, enabled: message.enabled })
          void this.fetchAndSendGlobalConfig()
          break
        }
        case "requestConfig":
          this.fetchAndSendConfig().catch((e) => console.error("[Kilo New] fetchAndSendConfig failed:", e))
          break
        case "requestGlobalConfig":
          this.fetchAndSendGlobalConfig().catch((e) => console.error("[Kilo New] fetchAndSendGlobalConfig failed:", e))
          break
        case "requestIndexingStatus":
          this.fetchAndSendIndexingStatus().catch((e) =>
            console.error("[Kilo New] fetchAndSendIndexingStatus failed:", e),
          )
          break
        case "requestIndexingSettings": {
          const project = await this.sendIndexingSettings(message.projectId)
          if (message.projectId && project) await this.fetchAndSendIndexingStatus(project.root, project.id)
          break
        }
        case "setIndexingConsent":
          await this.setIndexingConsent(message.projectId, message.enabled)
          break
        case "requestKiloEmbeddingModels":
          this.fetchAndSendKiloEmbeddingModels().catch((e) =>
            console.error("[Kilo New] fetchAndSendKiloEmbeddingModels failed:", e),
          )
          break
        case "requestImageModels":
          this.fetchAndSendImageModels().catch((e) => console.error("[Kilo New] fetchAndSendImageModels failed:", e))
          break
        case "updateConfig":
          await this.handleUpdateConfig(
            message.config,
            message.projectConfig,
            message.globalUnset,
            message.projectUnset,
            message.globalBindingId,
            message.projectBindingId,
            message.requestId,
          )
          break
        case "openSettingsTab":
          if (message.tab === "indexing") {
            await vscode.commands.executeCommand("kilo-code.new.openIndexingSettings")
          } else if (message.tab === "agentBehaviour" && message.subtab === "mcpServers") {
            await vscode.commands.executeCommand("kilo-code.new.openMcpSettings", message.focus)
          }
          break
        case "setLanguage":
          await vscode.workspace
            .getConfiguration("kilo-code.new")
            .update("language", message.locale || undefined, vscode.ConfigurationTarget.Global)
          this.connectionService.notifyLanguageChanged(message.locale as string)
          break
        case "requestFileSearch":
        case "requestSessionSearch":
        case "requestFilePicker":
        case "requestTerminalContext":
          await this.handleContextRequest(message)
          break
        case "toggleRemote":
        case "setRemoteEnabled":
        case "requestRemoteStatus":
          this.remoteService
            ?.handleMessage(message.type, message.enabled)
            .then((s) => {
              if (s) this.sendRemoteStatus()
            })
            .catch((err) => console.error("[Kilo New] remote message failed:", err))
          break
        case "deleteSession":
          await this.handleDeleteSession(message.sessionID)
          break
        case "renameSession":
          await this.handleRenameSession(message.sessionID, message.title)
          break
        case "updateSetting":
          // The handler answers every write itself, so this only logs a failure it could not
          // report; posting here too would answer a write twice.
          this.handleUpdateSetting(message.key, message.value, message.writeId).catch((e) =>
            console.error("[Kilo New] handleUpdateSetting failed:", e),
          )
          break
        case "requestClaudeCompatSetting":
          this.sendClaudeCompatSetting()
          break
        case "requestTimelineSetting":
          this.sendTimelineSetting()
          break
        case "requestNotifications":
          this.fetchAndSendNotifications().catch((e) =>
            console.error("[Kilo New] fetchAndSendNotifications failed:", e),
          )
          break
        case "requestCloudSessions":
          if (typeof message.requestID === "string") await handleRequestCloudSessions(this.cloudSessionCtx, message)
          break
        case "requestGitRemoteUrl":
          void this.getGitRemoteUrl().then((url) => {
            this.postMessage({ type: "gitRemoteUrlLoaded", gitUrl: url ?? null })
          })
          break
        case "importAndSend": {
          const files = parseMessageFiles(message.files)
          const feedback = feedbackMessage(message)
          void handleImportAndSend(
            this.cloudSessionCtx,
            message.cloudSessionId,
            message.text,
            typeof message.messageID === "string" ? message.messageID : undefined,
            message.providerID,
            message.modelID,
            message.agent,
            message.variant,
            files,
            feedback?.review,
            typeof message.command === "string" ? message.command : undefined,
            typeof message.commandArgs === "string" ? message.commandArgs : undefined,
            feedback?.browserFeedback,
            typeof message.injectedTitle === "string" ? message.injectedTitle : undefined,
          )
          break
        }
        case "dismissNotification":
          await this.handleDismissNotification(message.notificationId)
          break
        case "resetAllSettings":
          await this.handleResetAllSettings()
          break
        case "resetReadNotifications":
          await resetReadNotifications(this.notificationsContext())
          break
        case "telemetry":
          this.forwardTelemetry(message)
          break
        case "persistVariant": {
          const stored = this.extensionContext?.globalState.get<Record<string, string>>("variantSelections") ?? {}
          stored[message.key] = message.value
          await this.extensionContext?.globalState.update("variantSelections", stored)
          break
        }
        case "requestVariants": {
          const variants = this.extensionContext?.globalState.get<Record<string, string>>("variantSelections") ?? {}
          this.postMessage({ type: "variantsLoaded", variants })
          break
        }
        case "persistRecents":
          await this.extensionContext?.globalState.update("recentModels", validateRecents(message.recents))
          break
        case "requestRecents": {
          const recents = validateRecents(this.extensionContext?.globalState.get("recentModels"))
          this.postMessage({ type: "recentsLoaded", recents })
          break
        }
        case "toggleFavorite": {
          await this.toggleFavorite(message)
          break
        }
        case "requestFavorites": {
          const favorites = validateFavorites(this.extensionContext?.globalState.get("favoriteModels"))
          this.postMessage({ type: "favoritesLoaded", favorites })
          break
        }
        case "enhancePrompt": {
          const sdkClient = this.client
          if (!sdkClient) {
            this.postMessage({
              type: "enhancePromptError",
              error: "Not connected to CLI backend",
              requestId: message.requestId,
            })
            break
          }
          void sdkClient.enhancePrompt
            .enhance({ text: message.text }, { throwOnError: true })
            .then(({ data }) => {
              this.postMessage({ type: "enhancePromptResult", text: data.text, requestId: message.requestId })
            })
            .catch((err: unknown) => {
              const raw = getErrorMessage(err) || "Failed to enhance prompt"
              const msg = normalizeEnhancePromptErrorMessage(raw)
              console.error("[Kilo New] KiloProvider: Failed to enhance prompt:", err)
              vscode.window.showErrorMessage(`Enhance prompt failed: ${msg}`)
              this.postMessage({
                type: "enhancePromptError",
                error: msg,
                requestId: message.requestId,
              })
            })
          break
        }
      }
    })
    this.webviewMessageDisposable = watchFontSizeConfig((msg) => this.postMessage(msg), this.webviewMessageDisposable)
    this.webviewMessageDisposable = watchWorkStyleConfig((msg) => this.postMessage(msg), this.webviewMessageDisposable)
  }

  private async sendWebviewMessage(message: SendWebviewMessage): Promise<void> {
    const feedback = feedbackMessage(message)
    await this.handleSendMessage(
      message.text,
      typeof message.messageID === "string" ? message.messageID : undefined,
      message.sessionID,
      typeof message.draftID === "string" ? message.draftID : undefined,
      message.providerID,
      message.modelID,
      message.agent,
      message.variant,
      parseMessageFiles(message.files),
      feedback?.review,
      typeof message.agentManagerContext === "string" ? message.agentManagerContext : undefined,
      typeof message.contextDirectory === "string" ? message.contextDirectory : undefined,
      feedback?.browserFeedback,
      typeof message.injectedTitle === "string" ? message.injectedTitle : undefined,
    )
  }

  private async handleProfileDataMessage(message: TypedWebviewMessage): Promise<boolean> {
    if (message.type === "refreshProfile") {
      await handleRefreshProfile(this.authCtx)
      return true
    }
    if (message.type === "requestProviderUsage") {
      await this.fetchAndSendProviderUsage()
      return true
    }
    if (message.type === "refreshProviderUsage") {
      await this.fetchAndSendProviderUsage(true)
      return true
    }
    return false
  }

  private handleWebviewFocusMessage(message: TypedWebviewMessage & { focused?: unknown; target?: unknown }): void {
    if (message.type === "webviewFocusChanged") this.latch?.note(message.focused === true)
    if (message.type === "webviewFocusChanged" && message.focused === true) this.opts.onFocused?.()
    if (message.type === "webviewFocusChanged" && this.opts.focusContext) {
      void vscode.commands.executeCommand("setContext", this.opts.focusContext, message.focused === true)
    }
    if (message.type === "webviewFocusChanged" && message.focused === true) {
      if (this.opts.focusTargetContext) this.postMessage({ type: "agentManager.focusContextRequested" })
      return
    }
    if (message.type === "webviewFocusChanged" && message.focused !== true) {
      this.setFocusTarget("other")
      return
    }
    if (message.type !== "agentManagerFocusChanged") return
    const target =
      message.target === "prompt" || message.target === "mainTerminal" || message.target === "sideTerminal"
        ? message.target
        : "other"
    this.latch?.mark(target)
    this.setFocusTarget(target)
  }

  private revealHost(): void {
    if (this.view?.visible) {
      this.view.show()
      return
    }
    if (this.panel?.visible) this.panel.reveal(this.panel.viewColumn)
  }

  private setFocusTarget(target: "prompt" | "mainTerminal" | "sideTerminal" | "other"): void {
    const contexts = this.opts.focusTargetContext
    if (!contexts) return
    void vscode.commands.executeCommand("setContext", contexts.prompt, target === "prompt")
    void vscode.commands.executeCommand("setContext", contexts.mainTerminal, target === "mainTerminal")
    void vscode.commands.executeCommand("setContext", contexts.sideTerminal, target === "sideTerminal")
  }

  private handleChildSyncMessage(
    message: TypedWebviewMessage & { sessionID?: unknown; parentSessionID?: unknown; scope?: unknown },
  ): boolean {
    if (message.type !== "syncSession" && message.type !== "unsyncSession") return false
    if (typeof message.sessionID !== "string") return true
    const parent = typeof message.parentSessionID === "string" ? message.parentSessionID : undefined
    if (message.type === "syncSession") {
      if (message.scope === "inspector") {
        this.inspectorSessionIds.add(message.sessionID)
        this.handleSyncSession(message.sessionID, parent).catch((e) =>
          console.error("[Kilo New] handleSyncSession failed:", e),
        )
      } else {
        const count = this.taskToolSessions.get(message.sessionID) ?? 0
        this.taskToolSessions.set(message.sessionID, count + 1)
        if (count === 0) {
          this.syncTaskTools(message.sessionID, parent).catch((e) =>
            console.error("[Kilo New] syncTaskTools failed:", e),
          )
        }
      }
      return true
    }
    if (message.scope === "inspector") {
      this.inspectorSessionIds.delete(message.sessionID)
      this.bumpSyncRequest(message.sessionID)
    } else {
      const count = this.taskToolSessions.get(message.sessionID) ?? 0
      if (count > 1) {
        this.taskToolSessions.set(message.sessionID, count - 1)
        return true
      }
      if (count === 1) this.cancelTaskTools(message.sessionID)
    }
    this.releaseChildSession(message.sessionID)
    if (message.scope === "inspector") this.syncedChildSessions.delete(message.sessionID)
    return true
  }

  private handleStreamVisibilityMessage(
    message: TypedWebviewMessage & { sessionID?: unknown; visible?: unknown },
  ): void {
    if (message.type !== "streamSessionVisible" || message.visible !== false || typeof message.sessionID !== "string") {
      return
    }
    this.releaseChildSession(message.sessionID)
  }

  private async openChanges(sessionId?: string, turnId?: string, comment?: PRReviewCommentData): Promise<void> {
    const id = sessionId ?? this.currentSession?.id
    const dir = this.routeSessionDirectory(id)
    if (dir === null) return
    const directory = comment
      ? (dir ?? this.getWorkspaceDirectory(id))
      : id
        ? this.sessionGitDirectories.get(id)
        : undefined
    const args = {
      sessionId: id,
      turnId,
      directory,
      comment,
      beside: this.opts.topBarSurface === "tab",
      onComments: (comments: unknown[], autoSend: boolean) => {
        if (!this.canReceiveReviewComments() && this.reviewCommentsHandler) {
          const draft = id?.startsWith("sidebar-pending:") || id?.startsWith("pending:")
          this.reviewCommentsHandler(comments, draft ? false : autoSend, draft ? undefined : id, directory)
          return
        }
        void this.appendReviewComments(comments, autoSend, id)
      },
    }
    if (this.diffViewerProvider) {
      this.diffViewerProvider.openFromCommand(args)
      return
    }
    await vscode.commands.executeCommand("kilo-code.new.showChanges", args)
  }

  private handleEditorOpenMessage(message: Parameters<typeof handleEditorAction>[0]): boolean {
    return handleEditorAction(message, {
      // An explicit sessionID (e.g. from validateFiles) takes precedence over
      // the live currentSession — see editor-actions.ts's validateFiles case.
      dir: (sessionID) => this.getWorkspaceDirectory(sessionID ?? this.currentSession?.id),
      diff: this.diffVirtualProvider,
      openPRComment: (comment, sessionID) => this.openChanges(sessionID, undefined, comment),
      openLink: this.openLinkHandler ? (url) => this.openLinkHandler!(url, this.currentSession?.id) : undefined,
      openMarkdown: (file, sessionID) => {
        if (!this.documentViewerProvider) return false
        this.documentViewerProvider.openFromCommand({
          sessionId: sessionID,
          directory: this.getWorkspaceDirectory(sessionID ?? this.currentSession?.id),
          file,
        })
        return true
      },
      storage: this.extensionContext?.globalStorageUri,
      post: (msg) => this.postMessage(msg),
    })
  }

  private async handleModelSelectorExpandedMessage(message: TypedWebviewMessage): Promise<boolean> {
    if (message.type === "persistModelSelectorExpanded") {
      if (typeof message.value !== "boolean") return true
      await this.extensionContext?.globalState.update("modelSelectorExpanded", message.value)
      this.connectionService.notifyModelSelectorExpandedChanged(message.value)
      return true
    }
    if (message.type === "requestModelSelectorExpanded") {
      const value = this.extensionContext?.globalState.get("modelSelectorExpanded", true) ?? true
      this.postMessage({ type: "modelSelectorExpandedLoaded", value })
      return true
    }
    return false
  }

  /** Notifications settings traffic, kept out of the main switch to bound its complexity. */
  private handleNotificationSettingsMessage(message: { type: string; sound?: string }): boolean {
    switch (message.type) {
      case "requestNotificationSettings":
        this.sendNotificationSettings()
        break
      case "testNotification":
        previewSound(message.sound ?? "default")
        break
      case "testOSNotification":
        void this.handleTestOSNotification()
        break
      default:
        return false
    }
    return true
  }

  private handleMigrationMessage(message: { type: string }): boolean {
    switch (message.type) {
      case "requestMigrationData": {
        const msg = message as unknown as { source: MigrationSource; operationId: string }
        void handleRequestMigrationData(this.migrationCtx, msg.source, msg.operationId)
        break
      }
      case "startMigration": {
        const msg = message as unknown as {
          source: MigrationSource
          operationId: string
          selections: MigrationSelections
        }
        void handleStartMigration(this.migrationCtx, msg.source, msg.operationId, msg.selections)
        break
      }
      default:
        return false
    }
    return true
  }

  private async toggleFavorite(message: {
    action: "add" | "remove"
    providerID: string
    modelID: string
  }): Promise<void> {
    const current = validateFavorites(this.extensionContext?.globalState.get("favoriteModels"))
    const key = `${message.providerID}/${message.modelID}`
    const exists = current.some((f) => `${f.providerID}/${f.modelID}` === key)
    const favorites =
      message.action === "add" && !exists
        ? [...current, { providerID: message.providerID, modelID: message.modelID }]
        : message.action === "remove" && exists
          ? current.filter((f) => `${f.providerID}/${f.modelID}` !== key)
          : current
    await this.extensionContext?.globalState.update("favoriteModels", favorites)
    this.connectionService.notifyFavoritesChanged(favorites)
  }

  /**
   * Initialize connection to the CLI backend server.
   * Subscribes to the shared KiloConnectionService.
   */
  private initializeConnection(): Promise<void> {
    if (this.initConnectionPromise) {
      return this.initConnectionPromise
    }
    this.initConnectionPromise = this.doInitializeConnection().finally(() => {
      this.initConnectionPromise = null
    })
    return this.initConnectionPromise
  }

  private async doInitializeConnection(): Promise<void> {
    console.log("[Kilo New] KiloProvider: 🔧 Starting initializeConnection...")

    this.connectionState = "connecting"
    this.connectionGeneration++
    this.configBindings.clear()
    this.postMessage({ type: "connectionState", state: "connecting" })

    // Clean up any existing subscriptions (e.g., sidebar re-shown)
    this.unsubscribeEvent?.()
    this.unsubscribeState?.()
    this.unsubscribeNotificationDismiss?.()
    this.unsubscribeLanguageChange?.()
    this.unsubscribeProfileChange?.()
    this.unsubscribeProfileChange = null
    this.unsubscribeEnrollmentChange?.()
    this.unsubscribeFavoritesChange?.()
    this.unsubscribeModelSelectorExpanded?.()
    this.unsubscribeClearPendingPrompts?.()
    this.unsubscribeDirectoryProvider?.()

    try {
      const workspaceDir = this.settingsDirectory()

      // Connect the shared service (no-op if already connected)
      await this.connectionService.connect(workspaceDir)
      this.flushPendingKiloModel()

      // Subscribe to SSE events for this webview (filtered by tracked sessions)
      this.unsubscribeEvent = this.connectionService.onEventFiltered(
        (payload, directory) => {
          const event = unwrapSyncEvent(payload)
          if (!event) return false
          if (event.type === "indexing.status" && directory) {
            return sameDirectory(directory, this.indexingScope.directory)
          }
          if (
            directory &&
            directory !== "global" &&
            event.type !== "server.instance.disposed" &&
            !this.isCurrentProjectDirectory(directory) &&
            !this.routed(event, directory)
          )
            return false
          if (!directory && isEventFromForeignProject(payload, this.projectID)) return false

          // Remote status events are global and should always pass through
          if (event.type === "kilo-sessions.remote-status-changed") return true
          if (event.type === "memory.status" || event.type === "memory.updated" || event.type === "memory.error")
            return true
          const sessionId = this.resolveEventSessionId(event)

          // message.part.* events are always session-scoped; drop if session unknown.
          if (!sessionId) return !isSessionScopedPartEvent(event.type)
          if (!directory && !this.isCurrentProjectSession(sessionId)) return false

          if (
            event.type === "session.created" &&
            (event.properties.info.parentID || this.matchesPendingFollowup(event.properties.info))
          ) {
            return true
          }

          // session.status must always pass through — even for sessions not tracked by this
          // KiloProvider instance. The Settings panel is a separate provider with no tracked
          // sessions, but it needs session.status to populate sessionStatusMap and allStatusMap
          // for the busy-session warning on Save.
          if (event.type === "session.status") return true

          // session.wakeup must also always pass through. Wakeups are cheap and
          // worktree sessions without an open tab still need their scheduled
          // indicator kept current.
          if (event.type === "session.wakeup") return true

          // session.deleted must always pass through so the webview can run its cleanup
          // (messages, parts, stash, todos, permissions, drafts, etc.) — including for
          // sessions that were never explicitly tracked here (e.g. child sessions
          // cascade-deleted with the parent, or external CLI deletions). We deliberately
          // do NOT re-track the deleted id: handleLoadMessages intentionally drops late
          // responses for sessions that have been pruned, and re-tracking would let an
          // in-flight messagesLoaded response resurrect transcript state for a session
          // the webview just cleaned up.
          if (event.type === "session.deleted") return true

          return this.trackedSessionIds.has(sessionId)
        },
        (payload, directory) => {
          const event = unwrapSyncEvent(payload)
          if (event) this.handleEvent(event, directory)
        },
      )

      // Subscribe to connection state changes
      this.unsubscribeState = this.connectionService.onStateChange(async (state, error) => {
        const changed = this.connectionState !== state
        if (changed) {
          this.connectionGeneration++
          this.configBindings.clear()
        }
        this.connectionState = state
        this.postConnectionState(error)
        if (changed) this.resetCostAlerts()

        if (state === "connected") {
          const target = this.indexingScope
          this.fetchAndSendIndexingStatus(target.directory, target.projectId)
          this.flushPendingKiloModel()
          // A fetch that ran without a usable client set this flag. Fetch again
          // so the model picker does not stay on "No providers".
          if (this.providersRetry) void this.fetchAndSendProviders()
          // Fire config warnings independently so a failure in the
          // sequential await chain doesn't prevent warnings from being shown
          void this.checkConfigWarnings("state")
          try {
            // Profile fetch is best-effort — returns 401 when user isn't logged into gateway.
            const sdkClient = this.client
            if (sdkClient) {
              await sendProfile(sdkClient, (msg) => this.postMessage(msg), undefined, this.profileCurrent(sdkClient))
            }
            await this.syncWebviewState("sse-connected")
            await this.flushPendingSessionRefresh("sse-connected")
            this.recoverPendingPrompts()
          } catch (error) {
            console.error("[Kilo New] KiloProvider: ❌ Failed during connected state handling:", error)
            this.postMessage({
              type: "error",
              message: getErrorMessage(error) || "Failed to sync after connecting",
            })
          }
        }
      })

      // Subscribe to notification dismiss broadcast from other KiloProvider instances
      this.unsubscribeNotificationDismiss = this.connectionService.onNotificationDismissed(() => {
        this.fetchAndSendNotifications()
      })

      // Subscribe to language change broadcast from other KiloProvider instances
      this.unsubscribeLanguageChange = this.connectionService.onLanguageChanged((locale) => {
        this.postMessage({ type: "languageChanged", locale })
      })

      // Subscribe to profile change broadcast from other KiloProvider instances
      this.unsubscribeProfileChange = this.connectionService.onProfileChanged((msg) => {
        this.postMessage(msg)
      })
      this.unsubscribeEnrollmentChange = this.connectionService.onEnrollmentChanged(() => {
        if (this.isWebviewReady) void this.refreshLegacyLogin()
      })

      // Subscribe to favorites change broadcast from other KiloProvider instances
      this.unsubscribeFavoritesChange = this.connectionService.onFavoritesChanged((favorites) => {
        this.postMessage({ type: "favoritesLoaded", favorites })
      })

      // Subscribe to model-selector expand/collapse broadcast from other KiloProvider instances
      this.unsubscribeModelSelectorExpanded = this.connectionService.onModelSelectorExpandedChanged((value) => {
        this.postMessage({ type: "modelSelectorExpandedLoaded", value })
      })

      // Subscribe to clear-pending-prompts broadcast (fired after config save drains prompts)
      this.unsubscribeClearPendingPrompts = this.connectionService.onClearPendingPrompts(() => {
        this.promptRevision++
        this.postMessage({ type: "clearPendingPrompts" })
      })

      // Register this provider's directories so drainPendingPrompts() covers all instances
      this.unsubscribeDirectoryProvider = this.connectionService.registerDirectoryProvider(() => {
        return [this.getWorkspaceDirectory(), ...this.sessionDirectories.values()]
      })

      // Get current state and push to webview
      const serverInfo = this.connectionService.getServerInfo()
      this.connectionState = this.connectionService.getConnectionState()

      if (serverInfo) {
        const langConfig = vscode.workspace.getConfiguration("kilo-code.new")
        this.postMessage({
          type: "ready",
          serverInfo,
          extensionVersion: this.extensionVersion,
          vscodeLanguage: vscode.env.language,
          languageOverride: langConfig.get<string>("language"),
          fontSize: getWebviewFontSize(),
          workspaceDirectory: this.getProjectDirectory(this.currentSession?.id),
        })
      }
      this.postConnectionState()

      // connect() can resolve after SSE reaches "connected" but before this
      // provider subscribes to onStateChange(). In that case the initial
      // connected callback is missed, so run the warning check here too.
      if (this.connectionState === "connected") {
        void this.checkConfigWarnings("init")
      }

      await this.syncWebviewState("initializeConnection")
      await this.flushPendingSessionRefresh("initializeConnection")
      this.recoverPendingPrompts()

      // Fetch providers, agents, skills, config, notifications, and session statuses in parallel
      await Promise.all([
        this.fetchAndSendProviders(),
        this.fetchAndSendAgents(),
        this.fetchAndSendSkills(),
        this.fetchAndSendCommands(),
        this.fetchAndSendConfig(),
        this.fetchAndSendIndexingStatus(),
        this.fetchAndSendNotifications(),
        this.memory.fetch(),
        this.seedSessionStatusMap(),
      ])
      await this.refreshGitStatus(this.getWorkspaceDirectory())
      this.sendNotificationSettings()
      this.sendTimelineSetting()
      this.postMessage(buildThroughputSettingMessage())
      this.postMessage(buildAutoApprovalReasonSettingMessage())
      this.postMessage(buildShortcutContextMessage(this.extensionContext))
      this.postMessage({ type: "extensionDataReady" })

      console.log("[Kilo New] KiloProvider: ✅ initializeConnection completed successfully")
    } catch (error) {
      console.error("[Kilo New] KiloProvider: ❌ Failed to initialize connection:", error)
      this.connectionState = "error"
      this.postMessage({
        type: "connectionState",
        state: "error",
        error: getErrorMessage(error) || "Failed to connect to CLI backend",
        ...(error instanceof ServerStartupError && {
          userMessage: error.userMessage,
          userDetails: error.userDetails,
        }),
      })
    }
  }

  private sessionToWebview(session: Session) {
    return sessionToWebview(session)
  }

  private async handleCreateSession(): Promise<void> {
    if (!this.client) {
      this.postMessage({
        type: "error",
        message: "Not connected to CLI backend",
      })
      return
    }

    try {
      const workspaceDir = this.getContextDirectory()
      const project = this.opts.projectQualifier?.()?.projectId
      const metadata = await sandboxSessionMetadata(this.connectionService.sandboxPreference, this.client, workspaceDir)
      const { data: session } = await this.client.session.create(
        { directory: workspaceDir, platform: this.opts.platform, metadata },
        { throwOnError: true },
      )
      if (project === this.opts.projectQualifier?.()?.projectId) {
        this.stopCurrentSessionProcesses(session.id)
        this.setCurrentSession(session)
        this.contextSessionID = session.id
        this.focusSession(session.id)
      }
      this.trackDirectory(session.id, workspaceDir)
      this.trackedSessionIds.add(session.id)

      // Notify webview of the new session
      this.postMessage({
        type: "sessionCreated",
        projectId: project,
        session: this.sessionToWebview(session),
      })
    } catch (error) {
      console.error("[Kilo New] KiloProvider: Failed to create session:", error)
      this.postMessage({
        type: "error",
        message: getErrorMessage(error) || "Failed to create session",
      })
    }
  }

  /** Non-blocking: refresh session metadata + status for the webview after switching. */
  private async refreshSessionDetails(
    sessionID: string,
    dir: string,
    signal?: AbortSignal,
  ): Promise<Session | undefined> {
    if (!this.client) return
    void this.refreshGitStatus(this.sessionGitDirectories.get(sessionID) ?? dir, sessionID)
    const revision = this.revisions.get(sessionID)
    const refresh = (this.refreshes.get(sessionID) ?? 0) + 1
    this.refreshes.set(sessionID, refresh)
    const details = this.client.session
      .get({ sessionID, directory: dir })
      .then((r) => {
        if (!r.data || signal?.aborted || this.contextSessionID !== sessionID) return
        if (this.refreshes.get(sessionID) !== refresh) {
          if (this.revisions.get(sessionID) !== revision) this.refreshSessionDetails(sessionID, dir, signal)
          return
        }
        if (this.revisions.get(sessionID) !== revision) {
          this.refreshSessionDetails(sessionID, dir, signal)
          return
        }
        this.setCurrentSession(r.data)
        this.contextSessionID = r.data.id
        this.postMessage({ type: "sessionUpdated", session: this.sessionToWebview(r.data) })
        return r.data
      })
      .catch((e: unknown) => {
        console.warn("[Kilo New] KiloProvider: getSession failed (non-critical):", e)
        return undefined
      })
    this.postMessage({ type: "workspaceDirectoryChanged", directory: this.getWorkspaceDirectory(sessionID) })
    this.sync(sessionID, dir, signal, refresh)
    return details
  }

  private sync(sessionID: string, dir: string, signal?: AbortSignal, refresh?: number): void {
    const client = this.client
    if (!client) return
    const epoch = this.epoch
    const request = this.begin(dir)
    void client.session
      .status({ directory: dir })
      .then((result) => {
        if (!result.data || signal?.aborted || !this.latest(dir, request)) return
        if (refresh !== undefined && this.refreshes.get(sessionID) !== refresh) return
        for (const [sid, status] of Object.entries(result.data) as [string, SessionStatus][]) {
          if ((!this.trackedSessionIds.has(sid) && !this.owned(sid, dir)) || !this.accept(sid, status, dir, epoch))
            continue
          this.publish(sid, status)
        }
        for (const [sid, current] of this.sessionStatusMap) {
          if (result.data[sid] || current === "idle" || (!this.trackedSessionIds.has(sid) && !this.owned(sid, dir)))
            continue
          const status = { type: "idle" as const }
          if (this.accept(sid, status, dir, epoch)) this.publish(sid, status)
        }
      })
      .catch((error: unknown) => console.error("[Kilo New] KiloProvider: Failed to fetch session statuses:", error))
  }

  private fetchAndSendSessionModelUsage(sessionID: string, requestID: string): Promise<void> {
    const target = { source: "local", sessionID } as const
    const capture = this.dollarSnapshot(target)
    const directory = this.getWorkspaceDirectory(sessionID)
    return this.connectionService
      .getClientAsync(directory)
      .then((client) => client.kilocode.sessionModelUsage({ sessionID, directory }, { throwOnError: true }))
      .then((response) => {
        this.modelUsageSessionIds = new Set(response.data.sessionIDs)
        const current = this.dollarSnapshot(target)
        const dollarScope =
          current?.client === capture?.client && current?.scope === capture?.scope ? capture?.scope : undefined
        this.postMessage({ type: "sessionModelUsageLoaded", sessionID, requestID, data: response.data, dollarScope })
      })
      .catch((error: unknown) => {
        console.warn("[Kilo New] KiloProvider: Failed to load session model usage:", error)
        this.postMessage({ type: "sessionModelUsageLoaded", sessionID, requestID })
      })
  }

  private async handleDollarMessage(message: WebviewMessage): Promise<boolean> {
    switch (message.type) {
      case "requestSessionDollars":
        if (message.source === "local" || message.source === "cloud") {
          void this.fetchAndSendDollars({ source: message.source, sessionID: message.sessionID }, message.requestID)
        }
        return true
      case "requestSessionModelUsage":
        void this.fetchAndSendSessionModelUsage(message.sessionID, message.requestID)
        return true
      case "requestCloudSessionData":
        void this.fetchCloudPreview(message.sessionId, message.requestID)
        return true
      case "sessionCostAlertResponse":
        await this.handleCostAlertResponse(message.sessionID, message.alertID, message.response)
        return true
      default:
        return false
    }
  }

  private invalidateDollars(local?: true): void {
    if (local) this.localDollarsRevision++
    if (!local) this.dollarsRevision++
    if (this.isWebviewReady) {
      this.postMessage({ type: "sessionDollarsInvalidated", local, blocked: accountScope() === undefined })
    }
  }

  private dollarSnapshot(target: SessionDollarTarget) {
    const client = this.client
    const account = accountScope()
    if (!client || this.connectionState !== "connected" || account === undefined) return
    const local = target.source === "local"
    if (local && this.isAmbiguousSession(target.sessionID)) return
    const directory = this.getWorkspaceDirectory(local ? target.sessionID : undefined)
    const scope = JSON.stringify([
      this.connectionGeneration,
      account,
      this.dollarsRevision,
      local ? this.localDollarsRevision : undefined,
      this.opts.projectQualifier?.()?.projectId,
      directory,
    ])
    return { client, directory, scope }
  }

  private async fetchAndSendDollars(target: SessionDollarTarget, requestID: string): Promise<void> {
    if (typeof target.sessionID !== "string" || typeof requestID !== "string") return
    const capture = this.dollarSnapshot(target)
    const data = capture ? await readDollars(capture.client, target, capture.directory) : undefined
    const current = this.dollarSnapshot(target)
    if (current?.scope !== capture?.scope || current?.client !== capture?.client) return
    this.postMessage({
      type: "sessionDollarsLoaded",
      ...target,
      requestID,
      scope: capture?.scope,
      route: target.source === "local" && capture ? this.dollarRoute(target.sessionID, capture.directory) : undefined,
      data,
    })
  }

  private async fetchCloudPreview(sessionId: string, requestID: string): Promise<void> {
    if (typeof sessionId !== "string" || typeof requestID !== "string") return
    const target = { source: "cloud", sessionID: sessionId } as const
    const capture = this.dollarSnapshot(target)
    if (!capture) {
      if (!this.client) {
        this.postMessage({
          type: "cloudSessionImportFailed",
          cloudSessionId: sessionId,
          requestID,
          error: "Not connected to CLI backend",
        })
      }
      return
    }
    await handleRequestCloudSessionData(this.cloudSessionCtx, {
      sessionId,
      requestID,
      scope: capture.scope,
      directory: capture.directory,
      current: () => {
        const current = this.dollarSnapshot(target)
        return current?.client === capture.client && current.scope === capture.scope
      },
    })
  }

  private async handleLoadMessages(
    sessionID: string,
    options: {
      mode?: MessageLoadMode
      focus?: boolean
      before?: string
      limit?: number
      preserveStream?: boolean
    } = {},
  ): Promise<void> {
    const mode = options.mode ?? "replace"
    // Only focus:false loads (the Agent Manager subagent inspector) need
    // rollback protection; normal focus loads are owned by current/open state.
    if (options.focus === false) this.explicitSessionIds.add(sessionID)
    if (mode === "replace" || mode === "focus") {
      this.trackedSessionIds.add(sessionID)
      if (options.focus !== false) {
        this.loadMessagesAbort?.abort()
        this.stopCurrentSessionProcesses(sessionID)
        this.focusSession(sessionID)
        this.contextSessionID = sessionID
      }
    }
    if (!this.client) {
      this.postMessage({ type: "error", message: "Not connected to CLI backend", sessionID })
      return
    }
    const dir = this.getWorkspaceDirectory(sessionID)
    const costRoute = this.dollarRoute(sessionID, dir)
    if (mode === "focus") {
      this.refreshSessionDetails(sessionID, dir)
      // Reconcile tail so SSE drops self-heal. Throttled to skip rapid tab-switching bursts.
      if (Date.now() - (this.lastReconciledAt.get(sessionID) ?? 0) < 1000) return
      await this.handleLoadMessages(sessionID, { mode: "reconcile", limit: options.limit ?? MESSAGE_PAGE_LIMIT })
      return
    }
    // Replace competes for the spinner and cancels earlier loads; prepend/reconcile run in parallel.
    const abort = mode === "replace" && options.focus !== false ? new AbortController() : undefined
    if (abort) {
      this.loadMessagesAbort = abort
    }
    const revision = this.revisions.get(sessionID)
    const details = abort ? this.refreshSessionDetails(sessionID, dir, abort.signal) : undefined
    const since = mode === "reconcile" ? Date.now() : undefined
    try {
      const page = await fetchMessagePage(this.client, {
        sessionID,
        workspaceDir: dir,
        limit: options.limit ?? MESSAGE_PAGE_LIMIT,
        before: options.before,
        signal: abort?.signal,
        tail:
          details &&
          (async () => {
            const session = await details
            return !!session && !session.revert && this.revisions.get(sessionID) === revision
          }),
      })
      if (abort?.signal.aborted) return
      // Drop results for a session deleted mid-fetch. Prepend/reconcile have
      // no abort controller, so this guard prevents ghost entries.
      if (!this.trackedSessionIds.has(sessionID)) return
      const messages = page.items.map((m) => ({
        ...this.slimInfo(m.info),
        ...(m.info.role === "assistant" ? { costRoute } : {}),
        parts: this.slimParts(m.parts),
        createdAt: new Date(m.info.time.created).toISOString(),
      }))
      if (mode === "replace" || mode === "reconcile") {
        void this.recoverSessionGitStatus(
          page.items.flatMap((message) => message.parts),
          sessionID,
          page.cursor,
        )
      }
      for (const message of messages) {
        this.connectionService.recordMessageSessionId(message.id, message.sessionID)
      }
      if ((mode === "replace" || mode === "reconcile") && costRoute && costRoute === this.dollarRoute(sessionID)) {
        this.resetMessageCosts(sessionID, messages)
      }
      // Authoritative snapshots normally supersede buffered deltas. A newly
      // opened sub-agent viewer has no earlier renderer state, so its buffered
      // updates arrived during this fetch and must follow the snapshot.
      if ((mode === "replace" || mode === "reconcile") && !options.preserveStream) this.streams.drop(sessionID)
      if (mode === "reconcile") this.lastReconciledAt.set(sessionID, Date.now())
      this.postMessage({
        type: "messagesLoaded",
        sessionID,
        messages,
        mode,
        cursor: page.cursor,
        hasMore: Boolean(page.cursor),
        since,
      })
      if (options.preserveStream) this.streams.flush(sessionID)
      // Recover any prompts missed while the webview was loading or during an SSE reconnection.
      this.recoverPendingPrompts()
    } catch (error) {
      if (abort?.signal.aborted) return
      console.error("[Kilo New] KiloProvider: Failed to load messages:", error)
      this.postMessage({ type: "error", message: getErrorMessage(error) || "Failed to load messages", sessionID })
    }
  }

  private isHiddenAdoptedChild(sessionID: string): boolean {
    return this.adoptedChildSessions.has(sessionID) && !this.syncedChildSessions.has(sessionID)
  }

  private bumpTaskToolRequest(sessionID: string): number {
    const request = (this.taskToolRequests.get(sessionID) ?? 0) + 1
    this.taskToolRequests.set(sessionID, request)
    return request
  }

  private hasTaskToolSession(sessionID: string): boolean {
    return (this.taskToolSessions.get(sessionID) ?? 0) > 0
  }

  private cancelTaskTools(sessionID: string): void {
    this.taskToolSessions.delete(sessionID)
    this.taskToolPending.delete(sessionID)
    this.bumpTaskToolRequest(sessionID)
  }

  private bumpAdoptionRequest(sessionID: string): number {
    const request = (this.adoptionRequests.get(sessionID) ?? 0) + 1
    this.adoptionRequests.set(sessionID, request)
    return request
  }

  private bumpSyncRequest(sessionID: string): number {
    const request = (this.syncRequests.get(sessionID) ?? 0) + 1
    this.syncRequests.set(sessionID, request)
    return request
  }

  /**
   * Track a child session discovered from a task tool part without fetching its
   * transcript. Hidden/background subagents still emit permission, question and
   * status events through this provider; task cards request lightweight tool
   * summaries, and full history is fetched only by explicit viewers.
   */
  private adoptChildSession(sessionID: string, parentSessionID?: string): Promise<void> {
    if (!this.client) return Promise.resolve()
    const pending = this.adoptions.get(sessionID)
    if (pending) return pending
    if (this.trackedSessionIds.has(sessionID)) return Promise.resolve()

    const request = this.bumpAdoptionRequest(sessionID)
    const adoption = this.doAdoptChildSession(sessionID, parentSessionID, request).finally(() => {
      if (this.adoptions.get(sessionID) === adoption) this.adoptions.delete(sessionID)
    })
    this.adoptions.set(sessionID, adoption)
    return adoption
  }

  private async doAdoptChildSession(
    sessionID: string,
    parentSessionID: string | undefined,
    request: number,
  ): Promise<void> {
    if (!this.client) return
    this.adoptedChildSessions.add(sessionID)
    this.trackedSessionIds.add(sessionID)
    let addedDirectory = false
    let addedGitDirectory = false
    let addedOwner = false

    try {
      if (!this.sessionDirectories.has(sessionID) && parentSessionID) {
        const dir = this.sessionDirectories.get(parentSessionID)
        if (dir) {
          this.trackDirectory(sessionID, dir)
          addedDirectory = true
        }
        const git = this.sessionGitDirectories.get(parentSessionID)
        if (git) {
          this.sessionGitDirectories.set(sessionID, git)
          addedGitDirectory = true
        }
      }
      const workspaceDir = this.getWorkspaceDirectory(sessionID)
      const project = this.opts.projectQualifier?.()
      if (project && this.opts.routeService) {
        this.owners.set(sessionID, { dir: workspaceDir, project: project.projectId })
        addedOwner = true
      }
      const info = await retry(() =>
        this.client!.session.get({ sessionID, directory: workspaceDir }, { throwOnError: true }),
      )
      if (
        this.adoptionRequests.get(sessionID) !== request ||
        !this.trackedSessionIds.has(sessionID) ||
        !this.adoptedChildSessions.has(sessionID)
      ) {
        return
      }
      this.postMessage({ type: "sessionUpdated", session: this.sessionToWebview(info.data) })
      this.recoverPendingPrompts()
    } catch (err) {
      if (
        this.adoptionRequests.get(sessionID) === request &&
        this.adoptedChildSessions.delete(sessionID) &&
        !this.syncedChildSessions.has(sessionID)
      ) {
        this.trackedSessionIds.delete(sessionID)
        if (addedDirectory) this.sessionDirectories.delete(sessionID)
        if (addedGitDirectory) this.sessionGitDirectories.delete(sessionID)
        if (addedOwner) this.owners.delete(sessionID)
      }
      throw err
    }
  }

  private enqueueTaskToolEvent(sessionID: string, event: unknown): void {
    const pending = this.taskToolPending.get(sessionID)
    if (pending) {
      pending.push(event)
      return
    }
    this.postMessage(event)
  }

  /**
   * Task cards only render a compact child-tool list. Load that list directly
   * and stream lightweight tool updates while the card is visible, keeping the
   * child's full transcript out of every webview provider.
   */
  private async syncTaskTools(sessionID: string, parentSessionID?: string): Promise<void> {
    if (!this.client) return
    if (!this.hasTaskToolSession(sessionID)) this.taskToolSessions.set(sessionID, 1)
    const request = this.bumpTaskToolRequest(sessionID)
    this.taskToolPending.set(sessionID, [])
    const active = () => this.hasTaskToolSession(sessionID) && this.taskToolRequests.get(sessionID) === request

    try {
      await this.adoptChildSession(sessionID, parentSessionID)
      if (!this.client || !active()) return
      const workspaceDir = this.getWorkspaceDirectory(sessionID)
      const history = await retry(() =>
        this.client!.session.messages({ sessionID, directory: workspaceDir }, { throwOnError: true }),
      )
      if (!active()) return
      const parts = history.data.flatMap((m) =>
        (m.parts ?? [])
          .filter((part) => part.type === "tool")
          .map((part) =>
            compactToolPart({
              ...part,
              sessionID: part.sessionID ?? m.info.sessionID ?? sessionID,
              messageID: part.messageID ?? m.info.id,
            }),
          ),
      )
      this.postMessage({ type: "sessionToolPartsLoaded", sessionID, parts })
      const pending = this.taskToolPending.get(sessionID) ?? []
      this.taskToolPending.delete(sessionID)
      for (const event of pending) this.postMessage(event)
    } catch (err) {
      if (this.taskToolRequests.get(sessionID) === request) this.taskToolPending.delete(sessionID)
      console.error("[Kilo New] KiloProvider: Failed to load child task tools:", err)
    }
  }

  private toolSummaryEvent(
    sessionID: string,
    msg: { type: string; messageID?: string; partID?: string; part?: unknown },
  ): unknown {
    if (msg.type === "partUpdated") {
      const part = msg.part as Record<string, unknown> | undefined
      if (!part || part.type !== "tool") return
      const messageID = msg.messageID ?? (typeof part.messageID === "string" ? part.messageID : "")
      if (!messageID) return
      return {
        type: "sessionToolPartUpdated",
        sessionID,
        messageID,
        part: compactToolPart({ ...part, sessionID, messageID }),
      }
    }
    if (msg.type === "partRemoved") {
      if (!msg.messageID || !msg.partID) return
      return {
        type: "sessionToolPartRemoved",
        sessionID,
        messageID: msg.messageID,
        partID: msg.partID,
      }
    }
    return undefined
  }

  /**
   * Handle syncing a child session (e.g. spawned by the task tool).
   * Tracks the session for SSE events and fetches its messages for the
   * explicit inspector/sub-agent viewer.
   */
  private async handleSyncSession(sessionID: string, parentSessionID?: string): Promise<void> {
    if (!this.client) return
    if (this.removedSessionIds.has(sessionID)) return
    if (this.syncedChildSessions.has(sessionID)) return

    const request = this.bumpSyncRequest(sessionID)
    this.syncedChildSessions.add(sessionID)
    this.trackedSessionIds.add(sessionID)
    const active = () =>
      this.syncRequests.get(sessionID) === request &&
      this.syncedChildSessions.has(sessionID) &&
      this.trackedSessionIds.has(sessionID) &&
      !this.removedSessionIds.has(sessionID)

    // Inherit the parent's worktree directory so permission responses use
    // the correct backend Instance. Without this, child sessions in Agent
    // Manager worktrees fall back to workspace root and fail to find the
    // pending permission request.
    if (!this.sessionDirectories.has(sessionID) && parentSessionID) {
      const dir = this.sessionDirectories.get(parentSessionID)
      if (dir) {
        this.trackDirectory(sessionID, dir)
      }
      const git = this.sessionGitDirectories.get(parentSessionID)
      if (git) this.sessionGitDirectories.set(sessionID, git)
    }

    try {
      const workspaceDir = this.getWorkspaceDirectory(sessionID)
      const costRoute = this.dollarRoute(sessionID, workspaceDir)
      const project = this.opts.projectQualifier?.()
      if (project && this.opts.routeService) {
        this.owners.set(sessionID, { dir: workspaceDir, project: project.projectId })
      }
      const [info, history] = await Promise.all([
        retry(() => this.client!.session.get({ sessionID, directory: workspaceDir }, { throwOnError: true })),
        retry(() => this.client!.session.messages({ sessionID, directory: workspaceDir }, { throwOnError: true })),
      ])
      if (!active()) return
      this.postMessage({ type: "sessionUpdated", session: this.sessionToWebview(info.data) })

      const messages = history.data.map((m) => ({
        ...this.slimInfo(m.info),
        ...(m.info.role === "assistant" ? { costRoute } : {}),
        parts: this.slimParts(m.parts),
        createdAt: new Date(m.info.time.created).toISOString(),
      }))

      for (const message of messages) {
        this.connectionService.recordMessageSessionId(message.id, message.sessionID)
      }
      if (costRoute && costRoute === this.dollarRoute(sessionID)) this.resetMessageCosts(sessionID, messages)

      // Snapshot supersedes any queued deltas (see handleLoadMessages for the
      // snapshot-freshness assumption that governs drop() here).
      if (!active()) return
      this.streams.drop(sessionID)
      this.postMessage({
        type: "messagesLoaded",
        sessionID,
        messages,
        mode: "replace",
        hasMore: false,
      })

      // Recover any prompts emitted by the child before we started tracking it.
      this.recoverPendingPrompts()
    } catch (err) {
      if (this.syncRequests.get(sessionID) === request) {
        this.releaseChildSession(sessionID, true)
        if (this.syncRequests.get(sessionID) === request) this.syncedChildSessions.delete(sessionID)
      }
      console.error("[Kilo New] KiloProvider: Failed to sync child session:", err)
    }
  }

  private releaseChildSession(sessionID: string, rollback = false): void {
    if (
      (!rollback && this.inspectorSessionIds.has(sessionID)) ||
      this.visibleTaskStreams.has(sessionID) ||
      this.currentSession?.id === sessionID ||
      this.openSessionIds.has(sessionID) ||
      this.hasTaskToolSession(sessionID) ||
      (rollback && (this.adoptedChildSessions.has(sessionID) || this.explicitSessionIds.has(sessionID)))
    ) {
      return
    }
    const synced = this.syncedChildSessions.delete(sessionID)
    const adopted = this.adoptedChildSessions.delete(sessionID)
    const loaded = this.explicitSessionIds.delete(sessionID)
    if (!synced && !adopted && !loaded) return
    this.bumpSyncRequest(sessionID)
    this.cancelTaskTools(sessionID)
    this.bumpAdoptionRequest(sessionID)
    this.adoptions.delete(sessionID)
    const status = this.sessionStatusMap.get(sessionID)
    // Offline is not the end of a turn: the session reconnects and continues. Keep the owner so a
    // later status can clear the offline state on the row.
    if (!status || status === "idle") this.owners.delete(sessionID)
    this.trackedSessionIds.delete(sessionID)
    this.streams.drop(sessionID)
    this.visibleTaskStreams.delete(sessionID)
    this.sessionDirectories.delete(sessionID)
    this.sessionGitDirectories.delete(sessionID)
    this.sessionGitRecoveries.delete(sessionID)
    this.connectionService.pruneSession(sessionID)
  }

  /**
   * Build the context object used by the extracted session-refresh helpers.
   */
  private getSessionRefreshContext(revision: number): SessionRefreshContext {
    const client = this.client
    const project = this.opts.projectQualifier?.()
    return {
      pendingSessionRefresh: this.pendingSessionRefresh,
      connectionState: this.connectionState,
      listSessions: client
        ? (dir: string) =>
            client.session.list({ directory: dir, roots: true }, { throwOnError: true }).then(({ data }) => data)
        : null,
      listSessionPage: client ? (dir: string, cursor?: number) => fetchSessionPage(client, { dir, cursor }) : null,
      page: this.sessionPages,
      sessionDirectories: this.sessionDirectories,
      worktreeDirectories: this.opts.worktreeDirectories,
      workspaceDirectory: this.getWorkspaceDirectory(),
      isCurrent: () => revision === this.sessionRefreshRevision,
      postMessage: (msg: unknown) =>
        this.postMessage(project && typeof msg === "object" && msg !== null ? { ...msg, ...project } : msg),
    }
  }

  /**
   * Retry a deferred sessions refresh once the client is ready.
   */
  private async flushPendingSessionRefresh(reason: string): Promise<void> {
    if (!this.pendingSessionRefresh) return
    console.log("[Kilo New] KiloProvider: 🔄 Flushing deferred sessions refresh", { reason })
    const revision = ++this.sessionRefreshRevision
    const scope = this.opts.projectQualifier?.()?.projectId
    if (scope !== undefined) this.projectID = undefined
    const ctx = this.getSessionRefreshContext(revision)
    try {
      const resolved = await flushPendingSessionRefreshUtil(ctx)
      if (resolved && scope === this.opts.projectQualifier?.()?.projectId) this.projectID = resolved
    } catch (error) {
      console.error("[Kilo New] KiloProvider: Failed to flush session refresh:", error)
    }
    this.pendingSessionRefresh = ctx.pendingSessionRefresh
  }

  /**
   * Handle loading all sessions.
   */
  private async handleLoadSessions(more = false): Promise<void> {
    const revision = ++this.sessionRefreshRevision
    const scope = this.opts.projectQualifier?.()?.projectId
    if (!more && scope !== undefined) this.projectID = undefined
    const ctx = this.getSessionRefreshContext(revision)
    try {
      if (more) {
        await loadMoreSessionsUtil(ctx)
      } else {
        const resolved = await loadSessionsUtil(ctx)
        if (resolved && scope === this.opts.projectQualifier?.()?.projectId) this.projectID = resolved
      }
    } catch (error) {
      console.error("[Kilo New] KiloProvider: Failed to load sessions:", error)
      if (!more) {
        this.postMessage({
          type: "error",
          message: getErrorMessage(error) || "Failed to load sessions",
        })
      }
    }
    this.pendingSessionRefresh = ctx.pendingSessionRefresh
  }

  private async handleContextRequest(message: ContextRequestMessage): Promise<void> {
    if (message.type === "requestFileSearch") {
      await handleFileSearch({
        client: this.client,
        message,
        current: this.currentSession?.id,
        context: this.contextSessionID,
        dir: (id) => this.getWorkspaceDirectory(id),
        open: (dir) => this.getOpenTabPaths(dir),
        roots: () => this.getWorkspaceRoots(),
        allowed: (dir, files) => this.filterIgnored(dir, files),
        post: (msg) => this.postMessage(msg),
      })
      return
    }
    if (message.type === "requestSessionSearch") {
      await handleSessionSearch({
        client: this.client,
        message,
        current: this.currentSession?.id,
        context: this.contextSessionID,
        dir: (id) => this.getWorkspaceDirectory(id),
        exclude: this.currentSession?.id,
        post: (msg) => this.postMessage(msg),
      })
      return
    }
    if (message.type === "requestFilePicker") {
      await handleFilePicker({ requestId: message.requestId, post: (msg) => this.postMessage(msg) })
      return
    }
    if (message.type === "requestTerminalContext") {
      void this.handleTerminalContext(message.requestId)
    }
  }

  private async handleTerminalContext(requestId: string): Promise<void> {
    try {
      const output = await getTerminalContents(-1)
      this.postMessage({
        type: "terminalContextResult",
        requestId,
        content: output.content,
        truncated: output.truncated,
      })
    } catch (error) {
      console.error("[Kilo New] Failed to capture terminal context:", error)
      this.postMessage({
        type: "terminalContextError",
        requestId,
        error: getErrorMessage(error) || "Failed to capture terminal output",
      })
    }
  }

  /**
   * Drops every per-session cache entry we hold for the given id. Shared between
   * the user-initiated delete path (handleDeleteSession, after the backend
   * confirms) and the SSE session.deleted path (cascaded child deletes and
   * external CLI/TUI deletes that arrive via the event stream), so both paths
   * leave trackedSessionIds, sessionDirectories, and the related Maps in the
   * same state — including currentSession / contextSessionID / focused-session
   * registration. Without clearing those three, resolveSession() would still
   * see the deleted id via this.currentSession and the next send would target
   * a session the backend has already deleted.
   */
  private pruneDeletedSession(sessionID: string): void {
    this.removedSessionIds.add(sessionID)
    this.trackedSessionIds.delete(sessionID)
    this.openSessionIds.delete(sessionID)
    for (const [key, session] of this.draftSessions) {
      if (session.sid === sessionID) this.draftSessions.delete(key)
    }
    this.streams.drop(sessionID)
    this.visibleTaskStreams.delete(sessionID)
    this.syncedChildSessions.delete(sessionID)
    this.adoptedChildSessions.delete(sessionID)
    this.taskToolSessions.delete(sessionID)
    this.taskToolPending.delete(sessionID)
    this.taskToolRequests.delete(sessionID)
    this.syncRequests.delete(sessionID)
    this.explicitSessionIds.delete(sessionID)
    this.adoptions.delete(sessionID)
    this.adoptionRequests.delete(sessionID)
    this.inspectorSessionIds.delete(sessionID)
    this.sessionDirectories.delete(sessionID)
    this.owners.delete(sessionID)
    this.sessionGitDirectories.delete(sessionID)
    this.sessionGitRecoveries.delete(sessionID)
    this.aborts.delete(sessionID)
    this.lastReconciledAt.delete(sessionID)
    this.checkpoints.delete(sessionID)
    this.revisions.delete(sessionID)
    this.refreshes.delete(sessionID)
    this.epochs.delete(sessionID)
    this.sessionStatusMap.delete(sessionID)
    this.invalidateDollars(true)
    this.costs.onSessionDeleted(sessionID)
    this.closeCostAlert(sessionID)
    this.connectionService.clearPermissionSession(sessionID)
    this.connectionService.pruneSession(sessionID)
    if (this.currentSession?.id === sessionID) {
      this.contextSessionID = undefined
      this.setCurrentSession(null)
    }
    if (this.streams.focused === sessionID) this.focusSession(undefined)
  }

  /**
   * Handle deleting a session.
   */
  private async handleDeleteSession(sessionID: string): Promise<void> {
    if (!this.client) {
      this.postMessage({ type: "error", message: "Not connected to CLI backend" })
      return
    }

    if (this.isAmbiguousSession(sessionID)) {
      this.postAmbiguousSession(sessionID)
      return
    }

    try {
      const workspaceDir = this.getSessionDirectory(
        sessionID,
        this.currentSession?.id === sessionID ? this.currentSession : undefined,
      )
      await stopSessionProcesses(this.client, sessionID, workspaceDir)
      await this.client.session.delete({ sessionID, directory: workspaceDir }, { throwOnError: true })
      this.pruneDeletedSession(sessionID)
      if (this.currentSession?.id === sessionID) {
        this.contextSessionID = undefined
        this.setCurrentSession(null)
        this.focusSession(undefined)
      }
      this.postMessage({ type: "sessionDeleted", sessionID })
    } catch (error) {
      console.error("[Kilo New] KiloProvider: Failed to delete session:", error)
      this.postMessage({
        type: "error",
        message: getErrorMessage(error) || "Failed to delete session",
      })
    }
  }

  private async handleDeleteMessage(sessionID: string, messageID: string, requestID?: string): Promise<void> {
    const result = {
      type: "deleteMessageResult" as const,
      sessionID,
      messageID,
      ...(requestID !== undefined ? { requestID } : {}),
    }
    const client = this.client
    if (!client) {
      this.postMessage({ type: "error", message: "Not connected to CLI backend", sessionID })
      this.postMessage({ ...result, success: false })
      return
    }

    if (this.isAmbiguousSession(sessionID)) {
      this.postAmbiguousSession(sessionID)
      this.postMessage({ ...result, success: false })
      return
    }

    try {
      const response = await client.session.deleteMessage(
        { sessionID, messageID, directory: this.getWorkspaceDirectory(sessionID), queued: true },
        { throwOnError: true },
      )
      this.postMessage({ ...result, success: response.data === true })
    } catch (error) {
      console.error("[Kilo New] KiloProvider: Failed to delete message:", error)
      this.postMessage({
        type: "error",
        message: getErrorMessage(error) || "Failed to delete message",
        sessionID,
      })
      this.postMessage({ ...result, success: false })
    }
  }

  /**
   * Handle renaming a session.
   */
  private async handleRenameSession(sessionID: string, title: string): Promise<void> {
    if (!this.client) {
      this.postMessage({ type: "error", message: "Not connected to CLI backend" })
      return
    }

    if (this.isAmbiguousSession(sessionID)) {
      this.postAmbiguousSession(sessionID)
      return
    }

    try {
      const updated = await renameSession({
        client: this.client,
        sessionID,
        title,
        directory: this.getWorkspaceDirectory(sessionID),
      })
      if (this.currentSession?.id === sessionID) this.setCurrentSession(updated)
      this.postMessage({ type: "sessionUpdated", session: this.sessionToWebview(updated) })
    } catch (error) {
      console.error("[Kilo New] KiloProvider: Failed to rename session:", error)
      this.postMessage({ type: "error", message: getErrorMessage(error) || "Failed to rename session" })
    }
  }

  /**
   * Export a full session transcript as Markdown.
   */
  private async handleExportSessionTranscript(sessionID: string): Promise<void> {
    if (!this.client) {
      this.postMessage({ type: "error", message: "Not connected to CLI backend" })
      return
    }

    try {
      const saved = await exportTranscript(this.client, {
        sessionID,
        dir: this.getWorkspaceDirectory(sessionID),
      })
      if (saved) void vscode.window.showInformationMessage("Session transcript exported as Markdown.")
    } catch (error) {
      console.error("[Kilo New] KiloProvider: Failed to export session transcript:", error)
      this.postMessage({
        type: "error",
        message: getErrorMessage(error) || "Failed to export session transcript",
      })
    }
  }

  private async fetchAndSendProviderUsage(force = false): Promise<void> {
    const generation = ++this.providerUsageGeneration
    const directory = this.getProjectDirectory(this.currentSession?.id)
    const result = await this.connectionService
      .getClientAsync(directory)
      .then((client) =>
        force ? client.kilocode.providerUsage.refresh({ directory }) : client.kilocode.providerUsage.get({ directory }),
      )
      .catch((error) => {
        console.error("[Kilo New] KiloProvider: Failed to fetch provider usage:", error)
        return undefined
      })
    if (generation !== this.providerUsageGeneration) return
    if (!result?.data) {
      if (this.cachedProviderUsageMessage) {
        this.postMessage(
          force
            ? { ...this.cachedProviderUsageMessage, error: "Provider usage could not be refreshed." }
            : this.cachedProviderUsageMessage,
        )
        return
      }
      this.postMessage({ type: "providerUsageLoaded", error: "Provider usage could not be loaded." })
      return
    }

    const message = { type: "providerUsageLoaded" as const, data: result.data }
    this.cachedProviderUsageMessage = message
    this.postMessage(message)
  }

  private invalidateProviders(reset = false): void {
    this.providersGeneration++
    this.cachedProvidersMessage = null
    this.cachedProvidersDirectory = null
    if (reset) this.storedProviderKeys = {}
    this.postMessage({ type: reset ? "providersReset" : "providersLoading" })
  }

  /** Drop all provider rows and stored keys when the project or account scope changes. */
  private resetProviders(): void {
    this.invalidateProviders(true)
  }

  /** Fetch providers and send to webview. Coalesced: at most one in-flight + one queued. */
  private async fetchAndSendProviders(): Promise<void> {
    const next = ++this.providersGeneration
    if (this.providersRefresh) {
      this.providersQueued = true
      await this.providersRefresh
      return
    }
    const task = (async () => {
      let generation = next
      while (true) {
        this.providersQueued = false
        const client = this.client
        const scope = accountScope()
        const epoch = this.connectionGeneration
        if (scope === undefined) return
        if (!client) {
          // Keep the provider view on the panel's project: replay only a payload loaded for
          // that project, and mark the fetch to run once a client is available.
          const retained = this.retainedProviders()
          if (retained && generation === this.providersGeneration) this.postMessage(retained)
          else this.providersRetry = true
          return
        }
        try {
          // Read the provider view for the same directory that keys the retained payload, so a
          // panel with an explicit project reads that project.
          const dir = this.settingsDirectory()
          const {
            response,
            authMethods,
            authStates,
            storedKeys,
            organizationId,
            ready,
            unavailable,
            byokRestricted,
            policy,
          } = await fetchProviderData(client, dir)
          if (
            generation !== this.providersGeneration ||
            client !== this.client ||
            scope !== accountScope() ||
            epoch !== this.connectionGeneration
          ) {
            if (!this.providersQueued) return
            generation = this.providersGeneration
            continue
          }
          this.storedProviderKeys = storedKeys
          const settings = vscode.workspace.getConfiguration("kilo-code.new.model")
          const message = {
            type: "providersLoaded",
            providers: indexProvidersById(response.all),
            connected: response.connected,
            defaults: response.default,
            organizationId,
            ready,
            defaultSelection: computeDefaultSelection(
              this.cachedConfigMessage as { config?: { model?: string } } | null,
              settings.get<string>("providerID", ""),
              settings.get<string>("modelID", ""),
            ),
            authMethods,
            authStates,
            kiloUnavailable: unavailable,
            byokRestricted,
            policy,
            failures: response.failures,
          }
          this.cachedProvidersMessage = message
          this.cachedProvidersDirectory = dir
          this.providersRetry = false
          this.postMessage(message)
          this.catalogRetry.update(unavailable)
        } catch (error) {
          if (
            generation !== this.providersGeneration ||
            scope !== accountScope() ||
            epoch !== this.connectionGeneration
          ) {
            if (!this.providersQueued) return
            generation = this.providersGeneration
            continue
          }
          // This project has no provider payload yet, so publish an explicit failure for it:
          // the view reports the failure rather than a loading state. Either way the fetch runs
          // again on the next connect.
          this.providersRetry = true
          if (!this.retainedProviders()) {
            this.postMessage({
              type: "providersLoaded",
              providers: {},
              connected: [],
              defaults: {},
              ready: false,
              defaultSelection: computeDefaultSelection(null, "", ""),
              authMethods: {},
              authStates: {},
              loadFailed: true,
            })
          }
          // Keep backing off while the last loaded Kilo catalog was unavailable.
          const last = this.cachedProvidersMessage as { kiloUnavailable?: boolean } | null
          this.catalogRetry.update(last?.kiloUnavailable === true)
          console.error("[Kilo New] KiloProvider: Failed to fetch providers:", error)
        }
        if (!this.providersQueued) return
        generation = this.providersGeneration
      }
    })()
    const done = task.finally(() => {
      if (this.providersRefresh === done) this.providersRefresh = null
    })
    this.providersRefresh = done
    await done
  }

  private async handleProviderMessage(msg: WebviewMessage): Promise<boolean> {
    switch (msg.type) {
      case "requestProviders":
        void this.fetchAndSendProviders().catch((err) => console.error("[Kilo New] fetchAndSendProviders failed:", err))
        return true
      case "modelSelected":
        if (
          typeof msg.providerID === "string" &&
          msg.providerID.length > 0 &&
          typeof msg.modelID === "string" &&
          msg.modelID.length > 0
        ) {
          this.rememberActiveModel(msg.providerID, msg.modelID)
        }
        return true
      case "fetchCustomProviderModels":
        void this.handleFetchCustomProviderModels(msg).catch((err) =>
          console.error("[Kilo New] fetchCustomProviderModels failed:", err),
        )
        return true
      case "connectProvider":
      case "authorizeProviderOAuth":
      case "completeProviderOAuth":
      case "disconnectProvider":
      case "saveCustomProvider":
        await this.handleProviderAction(msg)
        return true
      default:
        return false
    }
  }

  private async handleProviderAction(msg: Record<string, unknown>): Promise<void> {
    const rid = typeof msg.requestId === "string" ? msg.requestId : ""
    const pid = typeof msg.providerID === "string" ? msg.providerID : ""
    if (!rid || !pid) return
    if (!this.client) {
      const action =
        msg.type === "disconnectProvider"
          ? "disconnect"
          : msg.type === "authorizeProviderOAuth"
            ? "authorize"
            : "connect"
      this.postMessage({
        type: "providerActionError",
        requestId: rid,
        providerID: pid,
        action,
        message: "Not connected to CLI backend",
      })
      return
    }
    const ctx = buildActionContext(
      this.client,
      (m) => this.postMessage(m),
      getErrorMessage,
      // Provider actions read and write the config of the project the panel shows.
      this.settingsDirectory(),
      () => this.fetchAndSendProviders(),
    )
    const set = (m: unknown) => {
      this.cachedConfigMessage = m
      if (m && typeof m === "object" && "globalConfig" in m)
        this.cachedGlobalConfig = (m as { globalConfig?: Config }).globalConfig ?? null
    }
    const method = typeof msg.method === "number" ? msg.method : 0
    const key = typeof msg.apiKey === "string" ? msg.apiKey : undefined
    const keyChanged = msg.apiKeyChanged === true
    const code = typeof msg.code === "string" ? msg.code : undefined
    const config = msg.config && typeof msg.config === "object" ? (msg.config as Record<string, unknown>) : undefined
    const metadata =
      msg.metadata && typeof msg.metadata === "object" ? (msg.metadata as Record<string, unknown>) : undefined
    const inputs = msg.inputs && typeof msg.inputs === "object" ? (msg.inputs as Record<string, string>) : undefined
    if (msg.type === "connectProvider" && key) return connectProviderAction(ctx, rid, pid, key, metadata)
    if (msg.type === "authorizeProviderOAuth") return authorizeOAuthAction(ctx, rid, pid, method, inputs)
    if (msg.type === "completeProviderOAuth") return completeOAuthAction(ctx, rid, pid, method, code)
    if (msg.type === "disconnectProvider") return disconnectProviderAction(ctx, rid, pid, this.cachedConfigMessage, set)
    if (msg.type === "saveCustomProvider" && config)
      return saveCustomProviderAction(ctx, rid, pid, config, key, keyChanged, this.cachedConfigMessage, set)
  }

  private async handleFetchCustomProviderModels(msg: Record<string, unknown>): Promise<void> {
    const rid = typeof msg.requestId === "string" ? msg.requestId : ""
    const url = typeof msg.baseURL === "string" ? msg.baseURL : ""
    if (!rid || !url) return
    const client = this.client
    const dir = this.settingsDirectory()
    const scope = accountScope()
    const epoch = this.connectionGeneration
    const current = () =>
      scope !== undefined &&
      scope === accountScope() &&
      epoch === this.connectionGeneration &&
      client === this.client &&
      dir === this.settingsDirectory()
    try {
      const models = await fetchCustomModels(client, dir, current, () => ({
        baseURL: url,
        apiKey: typeof msg.apiKey === "string" ? msg.apiKey : undefined,
        providerID: msg.providerID,
        storedKeys: this.storedProviderKeys,
        headers: msg.headers && typeof msg.headers === "object" ? (msg.headers as Record<string, string>) : undefined,
      }))
      this.postMessage({ type: "customProviderModelsFetched", requestId: rid, models })
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to fetch models"
      const auth = err instanceof FetchModelsError && err.auth
      this.postMessage({ type: "customProviderModelsFetched", requestId: rid, error: message, auth })
    }
  }

  /**
   * Fetch agents (modes) from the backend and send to webview.
   */
  private async fetchAndSendAgents(): Promise<void> {
    if (!this.client) {
      if (this.cachedAgentsMessage) {
        this.postMessage(this.cachedAgentsMessage)
      }
      return
    }

    try {
      const workspaceDir = this.getWorkspaceDirectory()
      const { data: agents } = await retry(() =>
        this.client!.app.agents({ directory: workspaceDir }, { throwOnError: true }),
      )

      const { visible, defaultAgent } = filterVisibleAgents(agents)

      const message = {
        type: "agentsLoaded",
        agents: visible.map(mapAgent),
        allAgents: agents.map(mapAgent),
        defaultAgent,
      }
      this.cachedAgentsMessage = message
      this.postMessage(message)
    } catch (error) {
      console.error("[Kilo New] KiloProvider: Failed to fetch agents:", error)
    }
  }

  private async fetchAndSendSkills(): Promise<void> {
    if (!this.client) {
      if (this.cachedSkillsMessage) {
        this.postMessage(this.cachedSkillsMessage)
      }
      return
    }

    try {
      const workspaceDir = this.getWorkspaceDirectory()
      const { data: skills } = await retry(() =>
        this.client!.app.skills({ directory: workspaceDir }, { throwOnError: true }),
      )

      const message = {
        type: "skillsLoaded",
        skills,
      }
      this.cachedSkillsMessage = message
      this.postMessage(message)
    } catch (error) {
      console.error("[Kilo New] KiloProvider: Failed to fetch skills:", error)
    }
  }

  private clearCommandsCache(): void {
    this.cachedCommandsMessage = null
    clearCommandsCache()
  }

  private async fetchAndSendCommands(): Promise<void> {
    if (!this.client) {
      if (this.cachedCommandsMessage) {
        this.postMessage(this.cachedCommandsMessage)
      }
      return
    }

    try {
      const dir = this.getWorkspaceDirectory()
      const message = await loadCommands(this.client, dir)

      this.cachedCommandsMessage = message
      this.postMessage(message)
    } catch (error) {
      console.error("[Kilo New] KiloProvider: Failed to fetch commands:", error)
    }
  }

  /**
   * Remove a skill via the CLI backend (deletes from disk + clears cache), then refresh.
   * Returns true on success, false on failure.
   * On failure, re-fetches skills so the webview reverts to the authoritative state.
   */
  private async removeSkillViaCli(location: string): Promise<boolean> {
    if (!this.client) return false
    try {
      const dir = this.getWorkspaceDirectory()
      const result = await this.client.kilocode.removeSkill({ location, directory: dir })
      if (result.error) {
        console.error("[Kilo New] removeSkill returned error:", result.error)
        this.cachedSkillsMessage = null
        this.clearCommandsCache()
        await Promise.all([this.fetchAndSendSkills(), this.fetchAndSendCommands()])
        return false
      }
    } catch (error) {
      console.error("[Kilo New] Failed to remove skill:", error)
      this.cachedSkillsMessage = null
      this.cachedCommandsMessage = null
      await Promise.all([this.fetchAndSendSkills(), this.fetchAndSendCommands()])
      return false
    }
    this.cachedSkillsMessage = null
    this.cachedCommandsMessage = null
    await Promise.all([this.fetchAndSendSkills(), this.fetchAndSendCommands()])
    return true
  }

  /** Remove an agent via the CLI backend, then refresh. */
  private async handleRemoveAgent(name: string): Promise<void> {
    const result = await removeAgent({
      connection: this.connectionService,
      directory: this.getWorkspaceDirectory(),
      name,
    })
    if (!result.success) {
      console.error("[Kilo New] Failed to remove agent:", result.error)
      void vscode.window.showErrorMessage(result.error ?? `Failed to remove agent "${name}".`)
    }
    this.cachedAgentsMessage = null
    await this.fetchAndSendAgents()
  }

  private async handleRemoveMcp(name: string): Promise<void> {
    const bus = mcpRemoval(this.connectionService)
    const directory = this.getWorkspaceDirectory()
    bus.emit({ directory, name, phase: "removing" })
    const removed = await removeMcp(this.removeConfigItemCtx, name)
    if (!removed) {
      console.error("[Kilo New] KiloProvider: Failed to remove MCP server:", name)
    } else {
      bus.emit({ directory, name, phase: "removed" })
      // Clears the removed server's stale "needs sign-in" state via the same
      // mcpAuth broadcast handleSignInMcp/handleResetMcpAuth already use.
      await this.refreshMcpAuthConsumers()
    }
    bus.emit({ directory, name, phase: "idle" })
  }

  private async refreshMcpStatus(): Promise<void> {
    await this.fetchAndSendMcpStatus()
  }

  private async fetchAndSendMcpStatus(): Promise<void> {
    if (!this.client) {
      if (this.cachedMcpStatusMessage) {
        this.postMessage(this.cachedMcpStatusMessage)
      }
      return
    }

    try {
      const directory = this.getWorkspaceDirectory()
      const { data } = await retry(() => this.client!.mcp.status({ directory }))
      if (data) {
        const message = { type: "mcpStatusLoaded", status: data }
        this.cachedMcpStatusMessage = message
        this.postMessage(message)
      }
    } catch (error) {
      console.error("[Kilo New] KiloProvider: Failed to fetch MCP status:", error)
    }
  }

  /**
   * Handle the MCP status/connect and OAuth sign-in webview messages.
   * Routed ahead of the main message switch (rather than as cases in it) to
   * keep that function within its complexity budget.
   * Returns true when the message belonged to this family and was consumed.
   */
  private async handleMcpMessage(message: { type?: unknown; name?: unknown; notify?: unknown }): Promise<boolean> {
    if (typeof message.type !== "string" || !MCP_MESSAGE_TYPES.has(message.type)) return false
    await this.routeMcpMessage(message.type, typeof message.name === "string" ? message.name : undefined, message)
    return true
  }

  private async routeMcpMessage(type: string, name: string | undefined, message: { notify?: unknown }): Promise<void> {
    const fail = (e: unknown) => console.error("[Kilo New] handleMcpMessage failed:", type, e)
    if (type === "requestMcpStatus") return this.fetchAndSendMcpStatus().catch(fail)
    if (type === "requestMcpAuthState") return this.refreshMcpAuthConsumers().catch(fail)
    if (type === "requestMcpBundles") return this.fetchAndSendMcpBundles().catch(fail)
    if (!name) return
    if (type === "removeMcp") return this.handleRemoveMcp(name).catch(fail)
    if (type === "signInMcp") return this.handleSignInMcp(name, message.notify !== false).catch(fail)
    if (type === "resetMcpAuth") return this.handleResetMcpAuth(name).catch(fail)
    if (type === "cancelMcpSignIn") {
      await mcpAuth(this.connectionService).cancel(this.getWorkspaceDirectory(), name).catch(fail)
      return
    }
    const client = this.client
    if (!client) return
    const dir = this.getWorkspaceDirectory()
    const refresh = () => this.refreshMcpStatus()
    if (type === "connectMcp") return McpOAuth.connectMcpServer(client, name, dir, refresh).catch(fail)
    await McpOAuth.disconnectMcpServer(client, name, dir, refresh).catch(fail)
  }

  /** Push the current MCP auth state (needs-auth / busy server names) for this provider's workspace directory. */
  private fetchAndSendMcpAuthState(): void {
    const dir = this.getWorkspaceDirectory()
    const auth = mcpAuth(this.connectionService)
    const message = {
      type: "mcpAuthState",
      directory: dir,
      needsAuth: auth.needsAuth(dir),
      busy: auth.busy(dir),
    }
    this.postMessage(message)
  }

  /** Keep Settings and prompt consumers synchronized when any webview completes MCP authentication. */
  private refreshMcpAuthConsumers(): Promise<void> {
    const active = this.mcpAuthRefresh
    if (active) return active
    const refresh = this.performMcpAuthRefresh().finally(() => {
      if (this.mcpAuthRefresh === refresh) this.mcpAuthRefresh = undefined
    })
    this.mcpAuthRefresh = refresh
    return refresh
  }

  private async performMcpAuthRefresh(): Promise<void> {
    const dir = this.getWorkspaceDirectory()
    const status = await mcpAuth(this.connectionService).refreshStatus(dir)
    this.fetchAndSendMcpAuthState()
    if (status) {
      const message = { type: "mcpStatusLoaded", status }
      this.cachedMcpStatusMessage = message
      this.postMessage(message)
    }
    this.postMessage({ type: "agentBehaviourInvalidated" })
  }

  private async handleSignInMcp(name: string, notify: boolean): Promise<void> {
    const dir = this.getWorkspaceDirectory()
    const result = await mcpAuth(this.connectionService).signIn(dir, name)
    this.postMessage({ type: "mcpAuthResult", name, status: result.status, error: result.error })
    await this.refreshMcpAuthConsumers()
    if (notify) McpOAuth.notifySignInResult(name, result)
  }

  private async handleResetMcpAuth(name: string): Promise<void> {
    const dir = this.getWorkspaceDirectory()
    const reconnected = await mcpAuth(this.connectionService).reset(dir, name)
    await this.refreshMcpAuthConsumers()
    if (!reconnected) McpOAuth.notifyResetFailed(name)
  }

  private async fetchAndSendMcpBundles(): Promise<void> {
    if (!this.client) {
      if (this.cachedMcpBundlesMessage) {
        this.postMessage(this.cachedMcpBundlesMessage)
      }
      return
    }

    try {
      const dir = this.getWorkspaceDirectory()
      const bundles = await marketplaceBundles(this.client, dir)
      const message = { type: "mcpBundles", bundles }
      this.cachedMcpBundlesMessage = message
      this.postMessage(message)
    } catch (error) {
      console.error("[Kilo New] KiloProvider: Failed to fetch MCP bundles:", error)
    }
  }

  private async handleMemoryMessage(message: Record<string, unknown>): Promise<boolean> {
    return this.memory.handle(message)
  }

  /**
   * Fetch backend config and send to webview.
   */
  private async fetchAndSendConfig(): Promise<void> {
    if (!this.client || this.connectionState !== "connected") {
      if (this.cachedConfigMessage) {
        this.postMessage(this.cachedConfigMessage)
      }
      return
    }

    // Skip if handleUpdateConfig is in flight — sending a configLoaded now
    // would race with the write and potentially overwrite optimistic webview state.
    if (this.pending > 0) {
      return
    }

    try {
      await this.refreshConfig("configLoaded")
    } catch (error) {
      console.error("[Kilo New] KiloProvider: Failed to fetch config:", error)
    }
  }

  /** Fetch global-only config (no project/managed layers) for settings export. */
  private async fetchAndSendGlobalConfig(): Promise<void> {
    if (!this.client || this.connectionState !== "connected") return
    try {
      const { data: config } = await this.client.global.config.get({ throwOnError: true })
      this.cachedGlobalConfig = config ?? null
      this.postMessage({ type: "globalConfigLoaded", config })
    } catch (error) {
      console.error("[Kilo New] KiloProvider: Failed to fetch global config:", error)
    }
  }

  private get indexingScope() {
    const source = this.getWorkspaceDirectory(this.currentSession?.id)
    const target = this.indexingTarget
    if (target && (target.source === source || sameDirectory(target.source, source))) return target
    return { source, directory: source, projectId: undefined }
  }

  private async fetchAndSendIndexingStatus(directory?: string, projectId?: string): Promise<void> {
    if (!this.client || !this.extensionContext) {
      if (this.cachedIndexingStatusMessage) {
        this.postMessage(this.cachedIndexingStatusMessage)
      }
      return
    }

    const config = this.connectionService.getServerConfig()
    if (!config) return
    const source = this.getWorkspaceDirectory(this.currentSession?.id)
    const dir = directory ?? source
    if (!dir) return
    const target = { source, directory: dir, projectId }
    this.indexingTarget = target

    try {
      const store = indexingConsentStore(this.extensionContext)
      const project = await store.project(dir)
      if (target !== this.indexingScope) return
      target.directory = project.root
      const request = ++this.indexingStatusRequest
      const status = await this.syncIndexingConsent(project.root, store.enabled(project.id), config)
      if (request !== this.indexingStatusRequest || target !== this.indexingScope) return
      const message = {
        type: "indexingStatusLoaded",
        status,
        projectId,
      }
      this.cachedIndexingStatusMessage = message
      this.postMessage(message)
    } catch (error) {
      console.error("[Kilo New] KiloProvider: Failed to fetch indexing status:", error)
    }
  }

  private async fetchAndSendKiloEmbeddingModels(): Promise<void> {
    const catalog = await fetchKiloEmbeddingModelCatalog()
    const message = { type: "kiloEmbeddingModelsLoaded", catalog }
    this.cachedKiloEmbeddingModelsMessage = message
    this.postMessage(message)
  }

  private async fetchAndSendImageModels(): Promise<void> {
    const dir = this.getWorkspaceDirectory()
    const result = await fetchImageModels(this.connectionService, dir)
    if (!result.ok) {
      if (this.cachedImageModelsMessage) {
        this.postMessage(this.cachedImageModelsMessage)
      }
      return
    }
    const message = { type: "imageModelsLoaded" as const, models: result.models }
    this.cachedImageModelsMessage = message
    this.postMessage(message)
  }

  private speechToTextSource(): SpeechToTextSource | undefined {
    // A project kilo.json must not enable or redirect voice input, so the custom
    // source comes from the global layer only.
    return resolveSpeechToTextSource(this.cachedGlobalConfig ?? undefined)
  }

  /** Monotonic stamp so the webview can discard stale or out-of-order catalogs. */
  private speechToTextSeq = 0

  private async fetchAndSendSpeechToTextModels(): Promise<void> {
    const seq = ++this.speechToTextSeq
    const source = this.speechToTextSource()
    const kind = hasCustomSource(source) ? ("custom" as const) : ("gateway" as const)
    const result = await fetchSpeechToTextModels(
      this.connectionService,
      this.getWorkspaceDirectory(),
      undefined,
      source,
    )
    // A newer fetch started while this one was in flight, so drop this result.
    if (seq !== this.speechToTextSeq) return
    if (result.ok) {
      this.postMessage({
        type: "speechToTextModelsLoaded" as const,
        models: result.models,
        source: kind,
        epoch: this.instanceId,
        seq,
      })
      return
    }
    // Gateway keeps its static fallback. A custom failure must not surface Gateway
    // models, so it reports an empty catalog and uses the explicit model ID instead.
    const models = kind === "gateway" ? [...SPEECH_TO_TEXT_MODELS] : []
    this.postMessage({
      type: "speechToTextModelsLoaded" as const,
      models,
      source: kind,
      epoch: this.instanceId,
      seq,
    })
  }

  private handleBoardMessage(message: Record<string, unknown>): Promise<boolean> {
    return Board.handle(message, {
      client: this.connectionState === "connected" ? this.client : null,
      routes: this.opts.routeService,
      projectId: this.opts.projectQualifier?.()?.projectId,
      directories: this.sessionDirectories,
      session: this.currentSession,
      post: (msg) => this.postMessage(msg),
    })
  }

  private async fetchAndSendBackgroundJobs(sessionID: string, requestID: string): Promise<void> {
    const client = this.client
    if (!client || this.connectionState !== "connected") {
      this.postMessage({ type: "backgroundJobsLoaded", sessionID, requestID, jobs: [], error: "Not connected" })
      return
    }
    try {
      const { data } = await client.kilocode.backgroundJobs(
        { directory: this.getWorkspaceDirectory(sessionID), sessionID },
        { throwOnError: true },
      )
      this.postMessage({ type: "backgroundJobsLoaded", sessionID, requestID, jobs: data })
    } catch (error) {
      console.error("[Kilo New] KiloProvider: Failed to fetch background jobs:", error)
      this.postMessage({
        type: "backgroundJobsLoaded",
        sessionID,
        requestID,
        jobs: [],
        error: getErrorMessage(error) || "Failed to fetch background jobs",
      })
    }
  }

  private async cancelBackgroundJob(jobID: string, sessionID: string, requestID: string): Promise<void> {
    const client = this.client
    if (!client || this.connectionState !== "connected") {
      this.postMessage({ type: "backgroundJobsLoaded", sessionID, requestID, jobs: [], error: "Not connected" })
      return
    }
    try {
      await client.kilocode.backgroundJob.cancel(
        { jobID, directory: this.getWorkspaceDirectory(sessionID) },
        { throwOnError: true },
      )
      await this.fetchAndSendBackgroundJobs(sessionID, requestID)
    } catch (error) {
      console.error("[Kilo New] KiloProvider: Failed to cancel background job:", error)
      this.postMessage({
        type: "backgroundJobsLoaded",
        sessionID,
        requestID,
        jobs: [],
        error: getErrorMessage(error) || "Failed to cancel background job",
      })
    }
  }

  private async promoteBackgroundJob(jobID: string, sessionID: string): Promise<void> {
    const client = this.client
    if (!client || this.connectionState !== "connected") return
    try {
      await client.kilocode.backgroundJob.promote(
        { jobID, directory: this.getWorkspaceDirectory(sessionID) },
        { throwOnError: true },
      )
    } catch (error) {
      console.error("[Kilo New] KiloProvider: Failed to promote background job:", error)
    }
  }

  private begin(dir: string): number {
    const key = [...this.requests.keys()].find((entry) => sameDirectory(entry, dir)) ?? dir
    const request = (this.requests.get(key) ?? 0) + 1
    this.requests.set(key, request)
    return request
  }

  private latest(dir: string, request: number): boolean {
    return [...this.requests].some(([entry, value]) => value === request && sameDirectory(entry, dir))
  }

  private mark(sessionID: string, dir?: string): void {
    const entries = this.epochs.get(sessionID) ?? new Map<string, number>()
    const key = dir ? ([...entries.keys()].find((entry) => entry && sameDirectory(entry, dir)) ?? dir) : ""
    entries.set(key, ++this.epoch)
    this.epochs.set(sessionID, entries)
  }

  private stale(sessionID: string, dir: string, epoch: number): boolean {
    const entries = this.epochs.get(sessionID)
    if (!entries) return false
    return [...entries].some(([entry, value]) => value > epoch && (!entry || sameDirectory(entry, dir)))
  }

  private accept(sessionID: string, status: SessionStatus, dir: string, epoch: number): boolean {
    if (this.stale(sessionID, dir, epoch)) return false
    const owner = this.owners.get(sessionID)?.dir ?? this.getWorkspaceDirectory(sessionID)
    if (status.type === "idle" && !sameDirectory(owner, dir)) return false
    this.mark(sessionID, dir)
    this.aborts.observe(sessionID, status.type, dir)
    return true
  }

  private publish(sessionID: string, raw: SessionStatus): void {
    // A session asleep on a pending wakeup is not a running turn; the webview
    // would otherwise render `scheduled` as permanently working.
    const status = clientSessionStatus(raw)
    const previous = this.sessionStatusMap.get(sessionID)
    if ((previous === undefined || previous === "idle") && status.type !== "idle") this.costs.rearm(sessionID)
    this.sessionStatusMap.set(sessionID, status.type)
    // Offline sessions reconnect and continue, so keep the owner until the session is idle.
    if (status.type === "idle" && !this.syncedChildSessions.has(sessionID)) {
      this.owners.delete(sessionID)
    }
    this.streams.flush(sessionID)
    this.postMessage({
      type: "sessionStatus",
      sessionID,
      status: status.type,
      ...(status.type === "retry" ? { attempt: status.attempt, message: status.message, next: status.next } : {}),
      ...(status.type === "offline" ? { message: status.message } : {}),
    })
  }

  private reconcileDisposedSessions(dir?: string): void {
    const ids = new Set<string>(dir ? this.aborts.dispose(dir) : this.aborts.disposeAll())
    const owns = (sid: string) =>
      !dir || sameDirectory(this.owners.get(sid)?.dir ?? this.getWorkspaceDirectory(sid), dir)
    for (const [sid, status] of this.sessionStatusMap) {
      if (status === "idle") continue
      if (dir && this.aborts.has(sid)) continue
      if (owns(sid)) ids.add(sid)
    }
    for (const sid of this.retryAbortControllers.keys()) {
      if (owns(sid)) ids.add(sid)
    }
    for (const sid of ids) {
      this.cancelRetry(sid, false)
      this.mark(sid, dir)
      this.publish(sid, { type: "idle" })
    }
  }

  private async seedSessionStatusMap(reconcile = true): Promise<void> {
    if (!this.client || this.connectionState !== "connected") return
    const client = this.client
    // Status snapshots are directory-scoped, including sessions in inactive projects.
    const dirs = new Set([
      this.getWorkspaceDirectory(),
      ...(this.opts.worktreeDirectories?.() ?? []),
      ...this.sessionDirectories.values(),
      ...[...this.owners.values()].map((owner) => owner.dir),
      ...[...this.trackedSessionIds].map((id) => this.getWorkspaceDirectory(id)),
    ])
    await Promise.all(
      [...dirs].map(async (dir) => {
        const epoch = this.epoch
        const request = this.begin(dir)
        await seedSessionStatuses(
          client,
          dir,
          this.sessionStatusMap,
          (message) => this.postMessage(message),
          reconcile,
          (sessionID, status) =>
            (this.isCurrentProjectDirectory(dir) || this.owned(sessionID, dir)) &&
            this.latest(dir, request) &&
            this.accept(sessionID, status, dir, epoch),
        )
      }),
    )
  }

  private async seedSessionWakeups(): Promise<void> {
    if (!this.client || this.connectionState !== "connected") return
    if (this.wakeupSeeding) return
    this.wakeupSeeding = true
    // Snapshot before the awaits and record live events that arrive while the
    // seed requests are in flight: they are newer than the responses, so they
    // override both the snapshot and `seen` below.
    const before = new Set(this.wakeupSessions)
    this.wakeupLive = new Map()
    try {
      const { seen, complete } = await seedSessionWakeups(
        this.client,
        this.connectionService.getKnownDirectories(),
        (message) => this.postMessage(message),
        (sessionID) => !this.removedSessionIds.has(sessionID),
      )
      // Only reconcile when every directory answered. A failed directory is
      // absent from `seen`, so clearing on a partial result would drop valid
      // wakeups for that directory's sessions.
      if (complete) {
        const live = this.wakeupLive
        const next = new Set(seen)
        for (const [sessionID, pending] of live) {
          if (pending > 0) next.add(sessionID)
          else next.delete(sessionID)
        }
        // A wakeup that fired or was cancelled while disconnected is absent
        // from the seed response, so clear any session the previous seed saw
        // that no live event has since updated. A session scheduled during the
        // seed is absent from `seen` but present in `live`, so it survives.
        for (const sessionID of before) {
          if (!seen.has(sessionID) && !live.has(sessionID))
            this.postMessage({ type: "sessionWakeup", sessionID, pending: 0 })
        }
        this.wakeupSessions = next
      } else {
        // Keep tracking sessions from failed directories so a later complete
        // seed can still reconcile them.
        this.wakeupSessions = new Set([...this.wakeupSessions, ...seen])
      }
    } catch (error) {
      console.error("[Kilo New] KiloProvider: Failed to seed session wakeups:", error)
    } finally {
      this.wakeupSeeding = false
    }
  }

  /**
   * Fetch the latest merged config and push it as configUpdated.
   * Called when global.config.updated SSE fires (config changed without a full dispose).
   */
  private async fetchAndSendConfigUpdated(): Promise<void> {
    if (!this.client || this.connectionState !== "connected") return
    try {
      await this.refreshConfig("configUpdated")
    } catch (error) {
      console.error("[Kilo New] KiloProvider: Failed to fetch config after update:", error)
    }
  }

  /**
   * Fetch config warnings from the server and display a single consolidated
   * VS Code warning with a "Show Details" action button.
   * Only shown once per provider lifecycle (flag resets on dispose/re-create, not on SSE reconnect).
   */
  private async checkConfigWarnings(from: string): Promise<void> {
    if (this.configWarningsShown) {
      console.log("[Kilo New] KiloProvider: config warnings already shown", { from })
      return
    }
    if (!this.client) {
      console.log("[Kilo New] KiloProvider: config warnings skipped (no client)", { from })
      return
    }
    try {
      const dir = this.getWorkspaceDirectory()
      console.log("[Kilo New] KiloProvider: checking config warnings", { from, dir })
      const result = await this.client.config.warnings({ directory: dir })
      const list = result?.data ?? []
      console.log("[Kilo New] KiloProvider: config warnings fetched", { from, count: list.length })
      if (list.length === 0) return
      this.configWarningsShown = true

      const first = list[0]!
      const summary = list.length === 1 ? first.message : `${first.message} (and ${list.length - 1} more)`
      console.warn("[Kilo New] KiloProvider: showing config warnings", { from, count: list.length, path: first.path })

      const action = await vscode.window.showWarningMessage(`Config: ${summary}`, "Show Details")
      if (action === "Show Details") {
        const lines = list.map((w) => {
          const base = `${w.path}\n  ${w.message}`
          return w.detail ? `${base}\n  ${w.detail}` : base
        })
        const channel = vscode.window.createOutputChannel("Kilo Config Warnings")
        channel.clear()
        channel.appendLine(lines.join("\n\n"))
        channel.show()
      }
    } catch (err) {
      console.warn("[Kilo New] KiloProvider: checkConfigWarnings failed:", { from, err })
    }
  }

  private notificationsContext(): NotificationsContext {
    return {
      context: this.extensionContext,
      client: this.client,
      cached: () => this.cachedNotificationsMessage,
      set: (message) => {
        this.cachedNotificationsMessage = message
      },
      post: (message) => this.postMessage(message),
      notify: (id) => this.connectionService.notifyNotificationDismissed(id),
    }
  }

  private async fetchAndSendNotifications(): Promise<void> {
    await fetchNotifications(this.notificationsContext())
  }

  // Cloud session methods extracted to kilo-provider/handlers/cloud-session.ts

  private async handleDismissNotification(notificationId: string): Promise<void> {
    await dismissNotification(this.notificationsContext(), notificationId)
  }

  /** Read attention settings from VS Code config and push to webview. */
  private sendNotificationSettings(): void {
    const attention = vscode.workspace.getConfiguration("kilo-code.new.attention")
    this.postMessage({
      type: "notificationSettingsLoaded",
      settings: {
        attentionEnabled: attention.get<boolean>("enabled", false),
        attentionNotifications: attention.get<boolean>("notifications", false),
        attentionOSNotifications: attention.get<boolean>("OSNotifications", false),
        attentionSound: attention.get<string>("sound", "default"),
        osNotificationsAvailable: ["win32", "darwin", "linux"].includes(process.platform),
      },
    })
  }

  private async handleTestOSNotification(): Promise<void> {
    const result = await testOSNotification()
    this.postMessage({ type: "osNotificationTestResult", ...result })
  }

  private sendTimelineSetting(): void {
    this.postMessage(buildTimelineSettingMessage())
  }

  private autoCleanup() {
    return this.extensionContext ? retention(this.connectionService, this.extensionContext) : undefined
  }

  private async handleAutoCleanupMessage(message: TypedWebviewMessage & { requestID?: unknown }): Promise<boolean> {
    const requestID = typeof message.requestID === "string" ? message.requestID : undefined
    if (message.type === "requestAutoCleanupState") {
      const service = this.autoCleanup()
      const result = await service?.status().then(
        (status) => ({ status, error: undefined }),
        (error: unknown) => {
          const diagnostic = failure(error)
          console.warn("[Kilo New] Session cleanup status request failed:", {
            ...diagnostic,
            connection: this.connectionState,
          })
          return { status: null, error: diagnostic.reason }
        },
      )
      const status = result?.status
      this.postMessage({
        type: "autoCleanupStateLoaded",
        requestID,
        last: status?.last ?? service?.lastResult() ?? null,
        progress: status?.progress,
        pending: service?.running,
        ...(!status ? { error: result?.error ?? "status" } : {}),
      })
      return true
    }
    if (message.type === "runAutoCleanupNow") {
      const service = this.autoCleanup()
      const status = await service?.run(true).catch(() => null)
      this.postMessage({
        type: "autoCleanupStateLoaded",
        requestID,
        last: status?.last ?? service?.lastResult() ?? null,
        progress: status?.progress,
        pending: service?.running,
        ...(!status ? { error: "run" } : {}),
      })
      return true
    }
    if (message.type === "stopAutoCleanupNow") {
      const service = this.autoCleanup()
      const requested = await service?.cancel().catch(() => false)
      const status = await service?.status().catch(() => null)
      this.postMessage({
        type: "autoCleanupStateLoaded",
        requestID,
        last: status?.last ?? service?.lastResult() ?? null,
        progress: status?.progress,
        pending: service?.running,
        ...(!requested && !status ? { error: "run" } : {}),
      })
      return true
    }
    return false
  }

  private sendWorkStyle(): void {
    this.postMessage(getWorkStylePayload())
  }

  private async fetchAndSendSandboxDefault(directory = this.getContextDirectory(), requestID?: string): Promise<void> {
    const revision = ++this.sandboxRevision
    const generation = this.connectionGeneration
    const client = this.client
    const sandbox = sandboxClient(client)
    if (!client || !sandbox || this.connectionState !== "connected") return
    try {
      const [desired, result] = await Promise.all([
        sandboxDefault(this.connectionService.sandboxPreference, client, directory),
        sandbox.support({ directory }, { throwOnError: true }),
      ])
      if (this.connectionState !== "connected" || this.connectionGeneration !== generation || this.client !== client)
        return
      this.postMessage({
        type: "sandboxDefaultStatus",
        desired,
        enabled: desired && result.data.available,
        available: result.data.available,
        reason: result.data.reason,
        revision,
        requestID,
      })
    } catch (error) {
      if (this.connectionState !== "connected" || this.connectionGeneration !== generation || this.client !== client)
        return
      this.postMessage({
        type: "sandboxDefaultStatus",
        desired: false,
        enabled: false,
        available: false,
        reason: getErrorMessage(error) || "Failed to load sandbox default",
        revision,
        requestID,
      })
    }
  }

  private async handleSetSandboxDefault(
    enabled: boolean,
    requestID: string,
    directory = this.getContextDirectory(),
  ): Promise<void> {
    const client = this.client
    const sandbox = sandboxClient(client)
    if (!client || !sandbox || this.connectionState !== "connected") {
      await this.fetchAndSendSandboxDefault(directory, requestID)
      return
    }
    try {
      await this.connectionService.sandboxPreference.set(enabled, async () => {
        const { data } = await sandbox.support({ directory }, { throwOnError: true })
        if (!data.available) throw new Error(data.reason ?? "Sandbox backend is unavailable")
      })
      await this.fetchAndSendSandboxDefault(directory, requestID)
      vscode.window.showInformationMessage(
        enabled ? "Sandbox enabled for new sessions" : "Sandbox disabled for new sessions",
      )
    } catch (error) {
      this.postMessage({
        type: "sandboxDefaultStatus",
        desired: this.connectionService.sandboxPreference.resolve(false),
        enabled: false,
        available: false,
        reason: getErrorMessage(error) || "Failed to update sandbox default",
        revision: ++this.sandboxRevision,
        requestID,
      })
    }
  }

  private postSandboxError(sessionID: string, error: unknown, revision: number, requestID?: string): void {
    this.postMessage({
      type: "sandboxStatusError",
      sessionID,
      directory: this.getWorkspaceDirectory(sessionID),
      message: getErrorMessage(error) || "Failed to update sandbox",
      requestID,
      revision,
    })
  }

  private async fetchAndSendSandboxStatus(sessionID: string, requestID?: string): Promise<void> {
    const revision = ++this.sandboxRevision
    const generation = this.connectionGeneration
    const client = this.client
    const sandbox = client?.sandbox
    if (!sandbox?.status) return
    if (this.connectionState !== "connected") {
      this.postSandboxError(sessionID, "Not connected to CLI backend", revision, requestID)
      return
    }
    try {
      const directory = this.getWorkspaceDirectory(sessionID)
      const { data } = await sandbox.status({ sessionID, directory }, { throwOnError: true })
      if (this.connectionState !== "connected" || this.connectionGeneration !== generation || this.client !== client)
        return
      if (!sameDirectory(data.directory, this.getWorkspaceDirectory(sessionID))) {
        if (requestID) void this.fetchAndSendSandboxStatus(sessionID, requestID)
        return
      }
      this.postMessage({ type: "sandboxStatus", sessionID, revision, ...data, requestID })
    } catch (error) {
      if (this.connectionState !== "connected" || this.connectionGeneration !== generation || this.client !== client)
        return
      this.postSandboxError(sessionID, error, revision, requestID)
    }
  }

  private sandboxKey(input: {
    sessionID?: string
    draftID?: string
    agentManagerContext?: string
    contextDirectory?: string
  }): string {
    if (input.sessionID) return `session:${input.sessionID}`
    if (input.draftID) return `draft:${input.draftID}`
    return `context:${input.agentManagerContext ?? ""}:${input.contextDirectory ?? this.getRootDirectory()}`
  }

  private handleToggleSandbox(input: {
    sessionID?: string
    draftID?: string
    requestID: string
    agentManagerContext?: string
    contextDirectory?: string
  }): Promise<void> {
    const key = this.sandboxKey(input)
    const pending = this.sandboxTransitions.get(key)
    if (pending) return pending.catch(() => undefined)
    const operation = this.runToggleSandbox(input, key)
    this.sandboxTransitions.set(key, operation)
    return operation
      .catch(() => undefined)
      .finally(() => {
        for (const [id, active] of this.sandboxTransitions) {
          if (active === operation) this.sandboxTransitions.delete(id)
        }
      })
  }

  private async runToggleSandbox(
    input: {
      sessionID?: string
      draftID?: string
      requestID: string
      agentManagerContext?: string
      contextDirectory?: string
    },
    key: string,
  ): Promise<void> {
    const revision = ++this.sandboxRevision
    if (!input.sessionID) {
      const error = new Error("Sandbox session is required")
      this.postSandboxError("", error, revision, input.requestID)
      throw error
    }
    const generation = this.connectionGeneration
    const client = this.client
    const sandbox = client?.sandbox
    if (!sandbox?.toggle || this.connectionState !== "connected") {
      const error = new Error("Not connected to CLI backend")
      this.postSandboxError(input.sessionID ?? "", error, revision, input.requestID)
      throw error
    }
    const resolved = await this.resolveSession(
      input.sessionID,
      input.draftID,
      input.agentManagerContext,
      input.contextDirectory,
    ).catch((error) => {
      this.postSandboxError(input.sessionID ?? "", error, revision, input.requestID)
      throw error
    })
    if (!resolved) {
      const error = new Error("Failed to resolve sandbox session")
      this.postSandboxError(input.sessionID ?? "", error, revision, input.requestID)
      throw error
    }
    const operation = this.sandboxTransitions.get(key)
    if (operation) this.sandboxTransitions.set(`session:${resolved.sid}`, operation)
    if (this.connectionGeneration !== generation || this.client !== client) {
      throw new Error("Sandbox connection changed")
    }
    try {
      const { data } = await sandbox.toggle(
        { sessionID: resolved.sid, directory: resolved.dir },
        { throwOnError: true },
      )
      if (this.connectionState !== "connected" || this.connectionGeneration !== generation || this.client !== client) {
        throw new Error("Sandbox connection changed")
      }
      if (!data.available) throw new Error(data.reason ?? "Sandbox backend is unavailable")
      if (!sameDirectory(data.directory, this.getWorkspaceDirectory(resolved.sid))) {
        throw new Error("Session directory changed during sandbox toggle")
      }
      const remembered = await this.connectionService.sandboxPreference
        .set(data.enabled)
        .then(() => true)
        .catch((error) => {
          console.error("[Kilo New] Failed to persist sandbox default:", error)
          return false
        })
      this.postMessage({
        type: "sandboxStatus",
        sessionID: resolved.sid,
        revision,
        ...data,
        requestID: input.requestID,
      })
      if (!remembered) {
        vscode.window.showWarningMessage(
          `Sandbox ${data.enabled ? "enabled" : "disabled"} for this session, but the new-session default could not be saved`,
        )
        return
      }
      vscode.window.showInformationMessage(data.enabled ? "Sandbox enabled" : "Sandbox disabled")
    } catch (error) {
      if (this.connectionState === "connected" && this.connectionGeneration === generation && this.client === client) {
        this.postSandboxError(resolved.sid, error, revision, input.requestID)
        void this.fetchAndSendSandboxStatus(resolved.sid)
      }
      throw error
    }
  }

  private async handleUpdateConfig(
    partial: Partial<Config>,
    project: Partial<Config> = {},
    globalUnset: string[][] = [],
    projectUnset: string[][] = [],
    globalBindingId?: string,
    projectBindingId?: string,
    requestId?: string,
  ): Promise<void> {
    if (!this.client || this.connectionState !== "connected") {
      this.postMessage({
        type: "configUpdateFailed",
        message: "Not connected to CLI backend",
        ...(requestId !== undefined ? { requestId } : {}),
      })
      return
    }

    const refreshProviders =
      partial.provider !== undefined ||
      partial.disabled_providers !== undefined ||
      partial.enabled_providers !== undefined ||
      partial.hide_prompt_training_models !== undefined
    const refreshAgents =
      partial.default_agent !== undefined ||
      partial.agent !== undefined ||
      project.default_agent !== undefined ||
      project.agent !== undefined
    const hasGlobal = Object.keys(partial).length > 0 || globalUnset.length > 0
    const hasProject = Object.keys(project).length > 0 || projectUnset.length > 0
    if (!hasGlobal && !hasProject) return

    const globalBinding = hasGlobal
      ? this.configBindings.get(globalBindingId, this.connectionGeneration, (project) =>
          this.validConfigProject(project),
        )
      : undefined
    const projectBinding = hasProject
      ? this.configBindings.get(projectBindingId, this.connectionGeneration, (project) =>
          this.validConfigProject(project),
        )
      : undefined
    if ((hasGlobal && !globalBinding) || (hasProject && !projectBinding)) {
      this.postMessage({
        type: "configUpdateFailed",
        message: "Settings changed or expired. Reload before saving.",
        ...(requestId !== undefined ? { requestId } : {}),
      })
      return
    }

    this.pending++
    const dir = projectBinding?.directory ?? globalBinding?.directory ?? this.settingsDirectory()
    const completed: Array<"global" | "project"> = []
    let snapshot: ConfigSnapshot | undefined

    try {
      await this.connectionService.drainPendingPrompts()
      if (hasGlobal) {
        const result = await this.client.config.overlayUpdate(
          {
            scope: "global",
            set: partial,
            unset: globalUnset,
            directory: globalBinding!.directory,
            expected: {
              path: globalBinding!.target.path,
              revision: globalBinding!.target.revision,
            },
          },
          { throwOnError: true },
        )
        snapshot = fromOverlay(result.data)
        completed.push("global")
      }
      if (hasProject) {
        const result = await this.client.config.overlayUpdate(
          {
            scope: "project",
            set: project,
            unset: projectUnset,
            directory: projectBinding!.directory,
            expected: {
              path: projectBinding!.target.path,
              revision: projectBinding!.target.revision,
            },
          },
          { throwOnError: true },
        )
        snapshot = fromOverlay(result.data)
        completed.push("project")
      }
    } catch (error) {
      if (completed.length > 0) {
        if (globalBinding) this.configBindings.consume(globalBinding.id)
        if (projectBinding) this.configBindings.consume(projectBinding.id)
      }
      this.postConfigFailure(error, completed, snapshot, dir, requestId)
      this.pending--
      return
    }
    if (globalBinding) this.configBindings.consume(globalBinding.id)
    if (projectBinding) this.configBindings.consume(projectBinding.id)

    try {
      if (!snapshot) throw new Error("Config update returned no authoritative snapshot")
      const features = configFeatures(snapshot.effective, await serverFeatures(this.client, dir))
      // Issue bindings after async reads so a concurrent refresh cannot expire them before publication.
      const bindings = this.bindingsFor(dir, snapshot.targets)
      const global = snapshot.targets.global.raw as Config
      const projectConfig = bindings.project ? (snapshot.targets.project.raw as Config) : undefined
      // The overlay response carries the merged workspace scope as `project`; the
      // config snapshot names the same data `workspaceConfig`.
      const workspaceConfig = snapshot.project as Config | undefined
      // The merged global scope is every global config file combined, which differs
      // from the single file the delete targets.
      const mergedGlobalConfig = (snapshot.mergedGlobal ?? global) as Config
      const homeDir = snapshot.homeDir
      // Capture the previous source before cachedGlobalConfig moves, so a source
      // change still triggers a catalog refresh.
      const previousSpeech = this.speechToTextSource()
      this.cachedGlobalConfig = global
      this.cachedConfigMessage = {
        type: "configLoaded",
        config: snapshot.effective,
        globalConfig: global,
        mergedGlobalConfig,
        ...(homeDir !== undefined ? { homeDir } : {}),
        projectConfig,
        workspaceConfig,
        bindings,
        settings: this.configSettings(),
        features,
      }
      this.cachedConfigDirectory = dir
      this.postMessage({
        type: "configUpdated",
        config: snapshot.effective,
        globalConfig: global,
        mergedGlobalConfig,
        ...(homeDir !== undefined ? { homeDir } : {}),
        projectConfig,
        workspaceConfig,
        bindings,
        settings: this.configSettings(),
        features,
        ...(requestId !== undefined ? { requestId } : {}),
      })
      const currentSpeech = this.speechToTextSource()
      // Re-discover the catalog only when the saved source changed, so a draft
      // switch alone never fetches data for an unsaved source.
      const refreshSpeech =
        previousSpeech?.baseUrl !== currentSpeech?.baseUrl || previousSpeech?.apiKey !== currentSpeech?.apiKey
      await Promise.all([
        refreshProviders ? this.fetchAndSendProviders() : Promise.resolve(),
        refreshAgents ? this.fetchAndSendAgents() : Promise.resolve(),
        refreshSpeech ? this.fetchAndSendSpeechToTextModels() : Promise.resolve(),
      ]).catch((error) => console.error("[Kilo New] KiloProvider: Post-config refresh failed:", error))
    } catch (error) {
      this.postConfigFailure(error, completed, snapshot, dir, requestId)
    } finally {
      this.pending--
    }
  }
  private async refreshConfig(type: "configLoaded" | "configUpdated", dir = this.settingsDirectory()) {
    const snapshot = await fetchSnapshot(this.client!, dir, () => this.configSettings())
    if (dir !== this.settingsDirectory()) return
    const bindings = this.bindingsFor(dir, snapshot.targets)
    const globalConfig = (snapshot.targets?.global.raw ?? snapshot.globalConfig) as Config
    const projectConfig = bindings.project ? (snapshot.targets?.project.raw as Config) : undefined
    const previousSpeech = this.speechToTextSource()
    this.cachedGlobalConfig = globalConfig ?? null
    const mergedGlobalConfig = (snapshot.mergedGlobal ?? snapshot.globalConfig ?? globalConfig) as Config
    const workspaceConfig = snapshot.workspaceConfig
    const homeDir = snapshot.homeDir
    this.cachedConfigMessage = {
      type: "configLoaded",
      config: snapshot.config,
      globalConfig,
      mergedGlobalConfig,
      ...(homeDir !== undefined ? { homeDir } : {}),
      projectConfig,
      workspaceConfig,
      bindings,
      collections: snapshot.collections,
      settings: snapshot.settings,
      features: snapshot.features,
    }
    this.cachedConfigDirectory = dir
    this.postMessage({
      type,
      config: snapshot.config,
      globalConfig,
      mergedGlobalConfig,
      ...(homeDir !== undefined ? { homeDir } : {}),
      projectConfig,
      workspaceConfig,
      bindings,
      collections: snapshot.collections,
      settings: snapshot.settings,
      features: snapshot.features,
    })
    // Every provider instance sees settings saved from another webview through the
    // config-updated event, so refresh its catalog when the saved source changed.
    const currentSpeech = this.speechToTextSource()
    if (previousSpeech?.baseUrl !== currentSpeech?.baseUrl || previousSpeech?.apiKey !== currentSpeech?.apiKey) {
      await this.fetchAndSendSpeechToTextModels()
    }
  }

  private postConfigFailure(
    error: unknown,
    completed: Array<"global" | "project"> = [],
    snapshot?: ConfigSnapshot,
    directory?: string,
    requestId?: string,
  ): void {
    console.error("[Kilo New] KiloProvider: Failed to update config:", error)
    const bindings = snapshot && directory ? this.bindingsFor(directory, snapshot.targets) : undefined
    this.postMessage({
      type: "configUpdateFailed",
      message: getErrorMessage(error) || "Failed to update config",
      details: getConfigErrorDetails(error),
      completedScopes: completed,
      config: snapshot?.effective,
      globalConfig: snapshot?.targets.global.raw,
      mergedGlobalConfig: snapshot?.mergedGlobal ?? snapshot?.targets.global.raw,
      ...(snapshot?.homeDir !== undefined ? { homeDir: snapshot.homeDir } : {}),
      projectConfig: bindings?.project ? snapshot?.targets.project.raw : undefined,
      bindings,
      ...(requestId !== undefined ? { requestId } : {}),
    })
  }
  private async resolveSession(sessionID?: string, draftID?: string, context?: string, contextDirectory?: string) {
    if (!this.client) return undefined
    const project = this.opts.projectQualifier?.()?.projectId

    // Agent Manager: consult the shared route service for an exact directory
    // before the legacy sessionDirectories/workspace-root resolution. When a
    // raw session id is ambiguous across projects, refuse to resolve rather
    // than fall back to the active root or a stale single-entry map — share,
    // unshare, send, and other command paths route through here. A project
    // qualifier (when configured) disambiguates to the exact directory.
    let routedDir: string | null | undefined = undefined
    if (sessionID) {
      routedDir = this.routeSessionDirectory(sessionID)
      if (routedDir === null) {
        throw new Error(
          `Session ${sessionID} is ambiguous across projects; cannot resolve a directory without a project qualifier.`,
        )
      }
    }

    const dir =
      routedDir ??
      resolveNewSessionDirectory({
        sessionID,
        currentSessionID: this.currentSession?.id,
        contextSessionID: this.contextSessionID,
        agentManagerContext: context,
        contextDirectory,
        sessionDirectories: this.sessionDirectories,
        workspaceDirectory: this.getRootDirectory(),
      })

    const key = `${draftID ?? context ?? "new"}\0${dir}`
    const now = Date.now()
    for (const [draft, session] of this.draftSessions) {
      if (session.expires <= now) this.draftSessions.delete(draft)
    }
    if (!sessionID && draftID) {
      const resolved = this.draftSessions.get(key)
      if (resolved) {
        this.trackedSessionIds.add(resolved.sid)
        return { sid: resolved.sid, dir: resolved.dir }
      }
    }

    if (!sessionID && (draftID || !this.currentSession)) {
      const pending = this.sessionCreations.get(key)
      if (pending) return pending
      if (draftID) this.creatingDrafts.add(draftID)
      const creation = (async () => {
        const metadata = await sandboxSessionMetadata(this.connectionService.sandboxPreference, this.client!, dir)
        const { data: session } = await this.client!.session.create(
          { directory: dir, platform: this.opts.platform, metadata },
          { throwOnError: true },
        )
        if (draftID && this.closedDrafts.delete(draftID)) {
          await this.client!.session.delete({ sessionID: session.id, directory: dir }, { throwOnError: true })
          return undefined
        }
        if (project === this.opts.projectQualifier?.()?.projectId) {
          this.stopCurrentSessionProcesses(session.id)
          this.setCurrentSession(session)
          this.contextSessionID = session.id
          this.focusSession(session.id)
        }
        this.trackDirectory(session.id, dir)
        this.trackedSessionIds.add(session.id)
        this.postMessage({
          type: "sessionCreated",
          projectId: project,
          session: this.sessionToWebview(session),
          draftID,
        })
        const resolved = { sid: session.id, dir }
        if (draftID) this.draftSessions.set(key, { ...resolved, expires: Date.now() + 60_000 })
        return resolved
      })().finally(() => {
        this.sessionCreations.delete(key)
        if (draftID) this.creatingDrafts.delete(draftID)
      })
      this.sessionCreations.set(key, creation)
      return creation
    }

    const sid = sessionID || this.currentSession?.id
    if (!sid) throw new Error("No session available")
    this.trackedSessionIds.add(sid)
    return { sid, dir }
  }

  /** Drafts closed while their backend session is being created or submitted. */
  private closedDrafts = new Set<string>()
  private creatingDrafts = new Set<string>()

  /** Abort controllers for active retry loops, keyed by session ID */
  private retryAbortControllers = new Map<string, AbortController>()

  /** Execute an SDK call with visible exponential backoff for retryable HTTP errors. */
  private async withRetry(
    fn: () => Promise<{ error?: unknown; response?: Response }>,
    sid: string,
    messageID?: string,
  ): Promise<void> {
    const abortController = new AbortController()
    this.retryAbortControllers.set(sid, abortController)

    try {
      for (let attempt = 1; ; attempt++) {
        if (abortController.signal.aborted) {
          // User cancelled — return normally without triggering sendMessageFailed
          return
        }

        const result = await fn()
        if (!result.error) return
        if (this.confirmations.has(messageID)) return
        if (abortController.signal.aborted) return

        const status = result.response?.status ?? 0

        // Non-retryable status codes fail immediately without retry
        if (!retryableRequest(status, result.error)) {
          this.postMessage({ type: "sessionStatus", sessionID: sid, status: "idle" })
          throw result.error
        }

        // Stop retrying after MAX_RETRIES attempts
        if (attempt >= MAX_RETRIES) {
          this.postMessage({ type: "sessionStatus", sessionID: sid, status: "idle" })
          throw result.error
        }

        const delay = backoff(attempt, result.response?.headers)
        console.log(`[Kilo New] KiloProvider: Retry on ${status}, attempt ${attempt}/${MAX_RETRIES}, delay ${delay}ms`)

        this.postMessage({
          type: "sessionStatus",
          sessionID: sid,
          status: "retry",
          attempt,
          message: `Error (${status}). Retrying...`,
          next: Date.now() + delay,
        })

        // Wait for delay or until aborted
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer)
            abortController.signal.removeEventListener("abort", done)
            resolve()
          }
          const timer = setTimeout(done, delay)
          abortController.signal.addEventListener("abort", done, { once: true })
        })
        if (this.confirmations.has(messageID)) return
      }
    } finally {
      if (this.retryAbortControllers.get(sid) === abortController) this.retryAbortControllers.delete(sid)
    }
  }

  /** Cancel an active retry loop for a session */
  private cancelRetry(sid: string, notify = true): void {
    const controller = this.retryAbortControllers.get(sid)
    // More than one caller can cancel the same retry; only the first one reports the idle state.
    if (!controller || controller.signal.aborted) return
    controller.abort()
    if (notify) this.postMessage({ type: "sessionStatus", sessionID: sid, status: "idle" })
  }

  private maxCostSetting(): number {
    return this.setMaxCost(vscode.workspace.getConfiguration("kilo-code.new").get<number>("maxCost", 0))
  }

  private commitMessageLanguageSetting(): string {
    return vscode.workspace.getConfiguration("kilo-code.new").get<string>("languageCommitMessage", "sync")
  }

  private claudeMigrationSetting(): boolean {
    return vscode.workspace.getConfiguration("kilo-code.new.experimental").get<boolean>("claudeMigration", false)
  }
  private conversationPromptHistorySetting(): boolean {
    return vscode.workspace
      .getConfiguration("kilo-code.new.experimental")
      .get<boolean>("conversationPromptHistory", false)
  }
  private browserAutomationSetting(): boolean {
    return vscode.workspace.getConfiguration("kilo-code.new.experimental").get<boolean>("browserAutomation", false)
  }

  private async sendIndexingSettings(projectId?: string) {
    if (!this.extensionContext) {
      this.postMessage(buildIndexingSettingsMessage())
      return undefined
    }
    const request = ++this.indexingSettingsRequest
    const store = indexingConsentStore(this.extensionContext)
    const projects = await store.list(this.getRootDirectory(), registeredProjects(this.extensionContext))
    if (request !== this.indexingSettingsRequest) return undefined
    const id = projects.some((project) => project.id === projectId)
      ? projectId
      : projects.some((project) => project.id === this.indexingProjectId)
        ? this.indexingProjectId
        : projects[0]?.id
    this.indexingProjectId = id
    this.postMessage(buildIndexingSettingsMessage(id ? store.enabled(id) : false, projects, id))
    return projects.find((project) => project.id === id)
  }

  private async setIndexingConsent(projectId: string, enabled: boolean): Promise<void> {
    if (!this.extensionContext) return
    const store = indexingConsentStore(this.extensionContext)
    const projects = await store.list(this.getRootDirectory(), registeredProjects(this.extensionContext))
    const project = projects.find((item) => item.id === projectId)
    if (!project) return
    await store.set(project.id, enabled)
    this.indexingProjectId = project.id
    await this.sendIndexingSettings(project.id)
    const config = this.connectionService.getServerConfig()
    if (!config) return
    if (this.indexingProjectId !== project.id) {
      await this.syncIndexingConsent(project.root, enabled, config)
      return
    }
    const target = {
      source: this.getWorkspaceDirectory(this.currentSession?.id),
      directory: project.root,
      projectId: project.id,
    }
    this.indexingTarget = target
    const request = ++this.indexingStatusRequest
    const status = await this.syncIndexingConsent(project.root, enabled, config)
    if (
      (enabled && request !== this.indexingStatusRequest) ||
      target !== this.indexingScope ||
      this.indexingProjectId !== project.id
    )
      return
    const message = { type: "indexingStatusLoaded", status, projectId: project.id }
    this.cachedIndexingStatusMessage = message
    this.postMessage(message)
  }

  private async syncIndexingConsent(
    dir: string,
    enabled: boolean,
    config: { baseUrl: string; password: string },
  ): Promise<IndexingStatus> {
    const auth = Buffer.from(`kilo:${config.password}`).toString("base64")
    const res = await fetch(`${config.baseUrl}/indexing/consent`, {
      method: "PUT",
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/json",
        "x-kilo-directory": encodeURIComponent(dir),
      },
      body: JSON.stringify({ enabled }),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return (await res.json()) as IndexingStatus
  }

  private configSettings() {
    const naming = vscode.workspace.getConfiguration("kilo-code.new.agentManager")
    return {
      maxCost: this.maxCostSetting(),
      languageCommitMessage: this.commitMessageLanguageSetting(),
      claudeMigration: this.claudeMigrationSetting(),
      browserAutomation: this.browserAutomationSetting(),
      conversationPromptHistory: this.conversationPromptHistorySetting(),
      agentManagerBrowserUseSystemChrome: integratedBrowserUseSystemChrome(),
      agentManagerBrowserOpenLinksIn: integratedBrowserLinkDestination(),
      "agentManager.autoBranchNaming": naming.get<boolean>("autoBranchNaming", true),
      "agentManager.branchPrefix": naming.get<string>("branchPrefix", ""),
      "agentManager.worktreePool": naming.get<boolean>("worktreePool", true),
      "agentManager.pushFixes": pushFixes(),
      showShortcutHints: shortcutHints(),
    }
  }

  private settingsDirectory(): string {
    return this.projectDirectory ?? this.getRootDirectory()
  }

  /** The retained provider payload, only while it was loaded for the panel's project. */
  private retainedProviders(): unknown | null {
    if (this.cachedProvidersMessage === null || this.cachedProvidersDirectory === null) return null
    if (!sameDirectory(this.cachedProvidersDirectory, this.settingsDirectory())) return null
    return this.cachedProvidersMessage
  }

  private async handleAgentManagerSettingsMessage(
    message: TypedWebviewMessage & { projectId?: string; branch?: string; requestId?: string },
  ): Promise<boolean> {
    const handler = this.opts.agentManagerSettings
    if (!handler) return false
    const requestId = message.requestId
    if (typeof requestId !== "string") return false
    // Only Agent Manager settings messages participate in the generation
    // guard: unrelated Settings-panel requests also carry requestId and must
    // not invalidate an in-flight projects/branches response.
    if (
      message.type !== "requestAgentManagerSettings" &&
      message.type !== "requestAgentManagerSettingsBranches" &&
      message.type !== "setAgentManagerDefaultBaseBranch" &&
      message.type !== "configureAgentManagerSetupScript"
    )
      return false
    // The settings handler is project-scoped by projectId; the panel's own
    // project directory (config bindings, saves, local-config opens) must
    // stay untouched so Agent Manager tab traffic cannot expire unsaved
    // config edits.
    const generation = ++this.settingsGeneration
    if (message.type === "requestAgentManagerSettings") {
      await this.sendAgentManagerSettings(message.projectId, false, generation, requestId)
      return true
    }
    if (message.type === "requestAgentManagerSettingsBranches" && message.projectId) {
      await this.sendAgentManagerSettingsBranches(message.projectId, generation, requestId)
      return true
    }
    if (message.type === "setAgentManagerDefaultBaseBranch" && message.projectId) {
      await handler.setDefaultBaseBranch(message.projectId, message.branch)
      if (this.settingsGeneration !== generation) return true
      await this.sendAgentManagerSettings(message.projectId, false, generation, requestId)
      return true
    }
    if (message.type === "configureAgentManagerSetupScript" && message.projectId) {
      await handler.configureSetupScript(message.projectId)
      if (this.settingsGeneration !== generation) return true
      await this.sendAgentManagerSettings(message.projectId, false, generation, requestId)
      return true
    }
    return false
  }

  private async sendAgentManagerSettings(
    projectId: string | undefined,
    withBranches: boolean,
    generation: number,
    requestId: string,
  ): Promise<void> {
    const handler = this.opts.agentManagerSettings
    if (!handler) return
    const projects = await handler.projects(projectId)
    if (this.settingsGeneration !== generation) return
    const selected = projects.some((project) => project.id === projectId) ? projectId : projects[0]?.id
    const branch = selected ? await handler.defaultBranch(selected) : undefined
    if (this.settingsGeneration !== generation) return
    const items = selected
      ? projects.map((project) => (project.id === selected ? { ...project, defaultBranch: branch } : project))
      : projects
    this.postMessage({ type: "agentManagerSettingsLoaded", projects: items, projectId: selected, requestId })
    if (withBranches && selected) await this.sendAgentManagerSettingsBranches(selected, generation, requestId)
  }

  private async sendAgentManagerSettingsBranches(
    projectId: string,
    generation: number,
    requestId: string,
  ): Promise<void> {
    const handler = this.opts.agentManagerSettings
    if (!handler) return
    const data = await handler.branches(projectId)
    if (this.settingsGeneration !== generation) return
    this.postMessage(
      data
        ? { type: "agentManagerSettingsBranchesLoaded", ...data, requestId }
        : {
            type: "agentManagerSettingsBranchesLoaded",
            projectId,
            branches: [],
            defaultBranch: "",
            requestId,
            error: true,
          },
    )
  }

  private bindingsFor(
    directory: string,
    targets:
      | {
          global: ConfigTarget
          project: ConfigTarget
        }
      | undefined,
  ): { global?: ConfigBinding; project?: ConfigBinding } {
    if (!targets) return {}
    const project = this.configProject(directory)
    return {
      global: this.configBindings.create({
        connection: this.connectionGeneration,
        scope: "global",
        directory,
        target: this.configTarget(targets.global),
      }),
      project: project
        ? this.configBindings.create({
            connection: this.connectionGeneration,
            scope: "project",
            directory: project.root,
            target: this.configTarget(targets.project),
            project,
          })
        : undefined,
    }
  }

  private configTarget(target: ConfigTarget): ConfigTarget {
    return { ...target, raw: { ...target.raw } }
  }

  private configProject(directory: string): ConfigProject | undefined {
    const root = canonicalizePath(directory)
    const pinned = canonicalizePath(this.getRootDirectory())
    if (samePath(root, pinned)) {
      return { id: projectIdFor(root), root, generation: 0, pinned: true }
    }
    if (!this.extensionContext) return undefined
    const project = registeredProjects(this.extensionContext).find((item) => samePath(item.root, root))
    if (!project || !existsSync(project.root)) return undefined
    return { id: project.id, root: project.root, generation: 0, pinned: false }
  }

  private validConfigProject(project: ConfigProject): boolean {
    if (project.pinned) {
      return samePath(project.root, canonicalizePath(this.getRootDirectory())) && existsSync(project.root)
    }
    if (!this.extensionContext) return false
    const current = registeredProjects(this.extensionContext).find((item) => item.id === project.id)
    return !!current && samePath(current.root, project.root) && existsSync(current.root)
  }

  private setMaxCost(value: unknown): number {
    maxCost = MaxCostNudge.normalizeLimit(typeof value === "number" ? value : Number(value)) ?? 0
    this.costs.setLimit(maxCost)
    return maxCost
  }

  private costLimit(): number | undefined {
    const limit = maxCost
    this.costs.setLimit(limit)
    return this.costs.limit
  }

  private requestCostAlert(sid: string, cost: number): void {
    const limit = this.costLimit()
    if (limit === undefined || !Number.isFinite(cost) || cost < limit) return

    this.costs.setSessionCost(sid, cost)
    const alert = this.costs.check(sid)
    if (!alert) return
    this.closeCostAlert(sid)
    const id = crypto.randomUUID()
    const route = this.dollarRoute(sid)
    this.activeAlerts.set(sid, { id, route, limit: alert.limit })
    this.postMessage({
      type: "sessionCostAlert",
      sessionID: sid,
      alertID: id,
      route,
      limit: alert.limit,
      cost: MaxCostNudge.formatCost(alert.cost),
    })
  }

  private closeCostAlert(sid: string) {
    const alert = this.activeAlerts.get(sid)
    if (!alert) return
    this.activeAlerts.delete(sid)
    this.postMessage({ type: "sessionCostAlertResolved", sessionID: sid, alertID: alert.id })
  }

  private resetCostAlerts() {
    for (const sid of this.activeAlerts.keys()) this.closeCostAlert(sid)
    const limit = this.costs.limit
    this.costs = new MaxCostNudge()
    this.costs.setLimit(limit)
  }

  private async handleCostAlertResponse(sid: string, id: string, response: MaxCostChoice): Promise<void> {
    const alert = this.activeAlerts.get(sid)
    if (!alert || alert.id !== id || (response !== "continue" && response !== "stop")) return
    this.closeCostAlert(sid)
    if (!alert.route || alert.route !== this.dollarRoute(sid)) return
    this.costs.resolve(sid, response, alert.limit)
    if (response !== "continue") await this.handleAbort(sid)
  }

  private resetMessageCosts(
    sid: string,
    messages: Array<{ id: string; sessionID: string; role?: string; cost?: number }>,
  ) {
    const total = this.costs.resetMessageCosts(sid, messages)
    this.requestCostAlert(sid, total)
  }

  private updateMessageCost(
    sid: string,
    id: string,
    role: string | undefined,
    cost: number | undefined,
  ): number | undefined {
    if (role !== "assistant" || !Number.isFinite(cost)) return undefined
    return this.costs.updateMessageCost(sid, id, role, cost)
  }

  private removeMessageCost(id: string): void {
    this.costs.removeMessageCost(id)
  }

  private rememberActiveModel(providerID: string, modelID: string): void {
    void Promise.resolve(this.extensionContext?.globalState.update("kilo.activeModel", { providerID, modelID })).catch(
      (err) => console.warn("[Kilo New] Failed to persist active model:", err),
    )
  }

  public getActiveModel(): { providerID: string; modelID: string } | undefined {
    return this.extensionContext?.globalState.get<{ providerID: string; modelID: string }>("kilo.activeModel")
  }

  private async handleSendMessage(
    text: string,
    messageID?: string,
    sessionID?: string,
    draftID?: string,
    providerID?: string,
    modelID?: string,
    agent?: string,
    variant?: string,
    files?: MessageFile[],
    review?: ReviewMessageData,
    context?: string,
    contextDirectory?: string,
    browserFeedback?: BrowserFeedbackData,
    injectedTitle?: string,
  ): Promise<void> {
    if (providerID && modelID) this.rememberActiveModel(providerID, modelID)
    if (!this.client) {
      this.postMessage({
        type: "sendMessageFailed",
        error: "Not connected to CLI backend",
        text,
        sessionID,
        draftID,
        messageID,
        files,
        review,
        browserFeedback,
      })
      return
    }

    let resolved: { sid: string; dir: string } | undefined
    try {
      const sandbox = this.sandboxTransitions.get(
        this.sandboxKey({ sessionID, draftID, agentManagerContext: context, contextDirectory }),
      )
      resolved = await this.resolveSession(sessionID, draftID, context, contextDirectory)
      if (!resolved) return
      if (sandbox) await sandbox
      const sid = resolved.sid
      const dir = resolved.dir

      const parts: Array<TextPartInput | FilePartInput> = []
      if (files) {
        for (const f of files) {
          parts.push({ type: "file", mime: f.mime, url: f.url, filename: f.filename, source: f.source })
        }
      }
      parts.push({
        type: "text",
        text,
        metadata: mergeInjected(feedbackMetadata(review, browserFeedback), injectedTitle),
      })

      const editorContext = await this.gatherEditorContext(dir)
      if (draftID && this.closedDrafts.delete(draftID)) {
        for (const [k, v] of this.draftSessions) if (v.sid === sid) this.draftSessions.delete(k)
        return
      }

      if (messageID) {
        this.connectionService.recordMessageSessionId(messageID, sid)
      }

      await this.checkpoints.get(sid)
      // Wait for Playwright MCP before the prompt so its tools are advertised.
      // Kept outside withRetry so retryable prompt errors keep their backoff.
      // The Integrated Browser does not use Playwright and is not affected.
      await this.connectionService.prepareTools(dir)
      await runWithMessageConfirmation(this.confirmations, messageID, "KiloProvider: Message request", () =>
        this.withRetry(
          () =>
            this.client!.session.promptAsync({
              sessionID: sid,
              directory: dir,
              messageID,
              parts,
              model: providerID && modelID ? { providerID, modelID } : undefined,
              agent,
              variant,
              editorContext,
              snapshotInitialization: this.opts.snapshotInitialization,
            }),
          sid,
          messageID,
        ),
      )
    } catch (error) {
      console.error("[Kilo New] KiloProvider: Failed to send message:", error)
      const reason = accountReason(error)
      this.postMessage({
        type: "sendMessageFailed",
        error: getErrorMessage(error) || "Failed to send message",
        ...(reason ? { reason } : {}),
        text,
        sessionID: resolved?.sid ?? sessionID,
        draftID,
        messageID,
        files,
        review,
        browserFeedback,
      })
    }
  }

  private async handleSendCommand(
    command: string,
    args: string,
    messageID?: string,
    sessionID?: string,
    draftID?: string,
    providerID?: string,
    modelID?: string,
    agent?: string,
    variant?: string,
    files?: MessageFile[],
    context?: string,
    contextDirectory?: string,
  ): Promise<void> {
    if (!this.client) {
      this.postMessage({
        type: "sendMessageFailed",
        error: "Not connected to CLI backend",
        text: `/${command} ${args}`.trim(),
        sessionID,
        draftID,
        messageID,
        files,
      })
      return
    }

    let resolved: { sid: string; dir: string } | undefined
    try {
      const sandbox = this.sandboxTransitions.get(
        this.sandboxKey({ sessionID, draftID, agentManagerContext: context, contextDirectory }),
      )
      resolved = await this.resolveSession(sessionID, draftID, context, contextDirectory)
      if (!resolved) return
      const control = goalControl(command, args)
      const stopping = control && args.trim() !== ""
      if (sandbox && !stopping) await sandbox
      const sid = resolved.sid
      const dir = resolved.dir

      if (messageID) {
        this.connectionService.recordMessageSessionId(messageID, sid)
      }

      const parts = files?.map((f) => ({
        type: "file" as const,
        mime: f.mime,
        url: f.url,
        filename: f.filename,
        source: f.source,
      }))

      if (!control) {
        await this.checkpoints.get(sid)
        await this.connectionService.prepareTools(dir)
      }
      const send = () =>
        this.client!.session.command({
          sessionID: sid,
          directory: dir,
          command,
          arguments: args,
          messageID,
          model: !control && providerID && modelID ? `${providerID}/${modelID}` : undefined,
          agent: control ? undefined : agent,
          variant: control ? undefined : variant,
          parts,
          snapshotInitialization: this.opts.snapshotInitialization,
        })
      await runWithMessageConfirmation(this.confirmations, messageID, "KiloProvider: Command request", async () => {
        if (command !== "goal") return this.withRetry(send, sid, messageID)
        const result = await send()
        if (result.error) throw result.error
        if (args.trim()) return
        const message = result.data?.parts
          .filter((part) => part.type === "text")
          .map((part) => part.text)
          .join("\n")
        if (message) void vscode.window.showInformationMessage(message)
      })
      if (messageID && completesWithoutStatus(command)) {
        this.postMessage({ type: "sessionCommandCompleted", messageID })
      }
    } catch (error) {
      console.error("[Kilo New] KiloProvider: Failed to send command:", error)
      const reason = accountReason(error)
      this.postMessage({
        type: "sendMessageFailed",
        error: getErrorMessage(error) || "Failed to send command",
        ...(reason ? { reason } : {}),
        text: `/${command} ${args}`.trim(),
        sessionID: resolved?.sid ?? sessionID,
        draftID,
        messageID,
        files,
      })
    }
  }

  public acknowledgeDraft(draftID: string, sessionID: string): void {
    for (const [k, v] of this.draftSessions) {
      if (v.sid === sessionID) {
        this.draftSessions.delete(k)
        break
      }
    }
    this.closedDrafts.delete(draftID)
  }

  public async abortSessions(ids: readonly string[]): Promise<void> {
    const sessions = [...new Set(ids)]
    const targets = new Set(sessions.filter((sid) => !sid.startsWith("pending:")))
    for (const draft of sessions.filter((sid) => sid.startsWith("pending:"))) {
      let sid: string | undefined
      for (const [k, v] of this.draftSessions) {
        if (k.startsWith(`${draft}\0`)) {
          sid = v.sid
          break
        }
      }
      if (!sid && !this.creatingDrafts.has(draft)) continue
      this.closedDrafts.add(draft)
      if (sid) targets.add(sid)
    }
    await Promise.all([...targets].map((sid) => this.stopSession(sid)))
  }

  private stopSession(sid: string, scope?: "session" | "tree"): Promise<boolean> {
    this.cancelRetry(sid)
    if (this.isAmbiguousSession(sid)) {
      // Local retry state must still settle; only the backend call is refused.
      console.warn("[Kilo New] KiloProvider: not aborting a session with no single owning directory:", sid)
      return Promise.resolve(false)
    }
    const client = this.client
    if (!client) return Promise.resolve(false)
    const dir = this.getWorkspaceDirectory(sid)
    this.aborts.preserve(sid, this.sessionStatusMap.get(sid), dir)
    return this.aborts.stop(
      client,
      sid,
      dir,
      (dir, action) => this.connectionService.runExplicitAbort(sid, dir, action),
      scope,
    )
  }

  private async handleResumeSession(sessionID: string, messageID: string, requestID: string): Promise<void> {
    try {
      if (!this.client) throw new Error("Not connected to CLI backend")
      const directory = this.getWorkspaceDirectory(sessionID)
      await this.checkpoints.get(sessionID)
      await this.client.kilocode.resumeSession(
        { sessionID, messageID, directory, snapshotInitialization: this.opts.snapshotInitialization },
        { throwOnError: true },
      )
      this.postMessage({ type: "sessionResumeResult", sessionID, requestID })
    } catch (error) {
      console.error("[Kilo New] Failed to resume session:", error)
      this.postMessage({
        type: "sessionResumeResult",
        sessionID,
        requestID,
        error: getErrorMessage(error) || "Failed to resume session",
      })
    }
  }

  private async handleAbort(sessionID?: string, scope?: "session" | "tree"): Promise<void> {
    const sid = sessionID || this.currentSession?.id
    if (!sid) return
    if (this.isAmbiguousSession(sid)) {
      // stopSession settles local retry state, and this refusal returns before it, so settle it here.
      this.cancelRetry(sid)
      this.postAmbiguousSession(sid)
      return
    }
    if (!(await this.stopSession(sid, scope))) return
    this.mark(sid)
    this.publish(sid, { type: "idle" })
  }

  private async handleRevertSession(sessionID: string, messageID: string, partID?: string): Promise<void> {
    if (!this.client) return
    if (this.isAmbiguousSession(sessionID)) {
      this.postAmbiguousSession(sessionID)
      return
    }
    const dir = this.getWorkspaceDirectory(sessionID)
    const { data, error } = await this.client.session.revert({ sessionID, messageID, partID, directory: dir })
    if (error) {
      console.error("[Kilo New] KiloProvider: Failed to revert session:", error)
      this.postMessage({
        type: "error",
        message: getErrorMessage(error),
        code: REVERT_ERROR_CODE,
        sessionID,
      })
      throw error
    }
    if (!data) throw new Error("Revert returned no session")
    this.refreshes.set(sessionID, (this.refreshes.get(sessionID) ?? 0) + 1)
    if (this.currentSession?.id === sessionID) this.setCurrentSession(data)
    this.postMessage({ type: "sessionUpdated", session: sessionToWebview(data) })
  }

  private async handleUnrevertSession(sessionID: string): Promise<void> {
    if (!this.client) return
    if (this.isAmbiguousSession(sessionID)) {
      this.postAmbiguousSession(sessionID)
      return
    }
    const dir = this.getWorkspaceDirectory(sessionID)
    const { data, error } = await this.client.session.unrevert({ sessionID, directory: dir })
    if (error) {
      console.error("[Kilo New] KiloProvider: Failed to unrevert session:", error)
      this.postMessage({
        type: "error",
        message: getErrorMessage(error),
        code: REVERT_ERROR_CODE,
        sessionID,
      })
      throw error
    }
    if (!data) throw new Error("Redo returned no session")
    this.refreshes.set(sessionID, (this.refreshes.get(sessionID) ?? 0) + 1)
    if (this.currentSession?.id === sessionID) this.setCurrentSession(data)
    this.postMessage({ type: "sessionUpdated", session: sessionToWebview(data) })
  }

  /**
   * Handle compact (context summarization) request from the webview.
   */
  private async handleCompact(sessionID?: string, providerID?: string, modelID?: string): Promise<void> {
    if (!this.client) {
      this.postMessage({
        type: "error",
        message: "Not connected to CLI backend",
      })
      return
    }

    const target = sessionID || this.currentSession?.id
    if (!target) {
      console.error("[Kilo New] KiloProvider: No sessionID for compact")
      return
    }

    if (!providerID || !modelID) {
      console.error("[Kilo New] KiloProvider: No model selected for compact")
      this.postMessage({
        type: "error",
        message: "No model selected. Connect a provider to compact this session.",
      })
      return
    }

    if (this.isAmbiguousSession(target)) {
      this.postAmbiguousSession(target)
      return
    }

    try {
      const workspaceDir = this.getWorkspaceDirectory(target)
      await this.client.session.summarize(
        { sessionID: target, directory: workspaceDir, providerID, modelID },
        { throwOnError: true },
      )
    } catch (error) {
      console.error("[Kilo New] KiloProvider: Failed to compact session:", error)
      this.postMessage({
        type: "error",
        message: getErrorMessage(error) || "Failed to compact session",
      })
    }
  }

  // Permission + question handlers extracted to kilo-provider/handlers/permission.ts and question.ts

  private get permissionCtx(): PermissionContext {
    return {
      client: this.client,
      currentSessionId: this.currentSession?.id,
      trackedSessionIds: this.trackedSessionIds,
      sessionDirectories: this.sessionDirectories,
      extraDirectories: this.opts.worktreeDirectories,
      postMessage: (msg) => this.postMessage(msg),
      getWorkspaceDirectory: (sid) => this.getWorkspaceDirectory(sid),
      recordPermissionDirectory: (id, dir, sid) => this.connectionService.recordPermissionDirectory(id, dir, sid),
      getPermissionDirectory: (id) => this.connectionService.getPermissionDirectory(id),
      getPermissionSession: (id) => this.connectionService.getPermissionSession(id),
      clearPermissionDirectory: (id) => this.connectionService.clearPermissionDirectory(id),
      getPermissionRevision: () => this.connectionService.getPermissionRevision() + this.promptRevision,
      prunePermissionDirectories: (active, dirs) => this.connectionService.prunePermissionDirectories(active, dirs),
      runPermissionResponse: (id, sid, action) => this.connectionService.runPermissionResponse(id, sid, action),
      isPermissionResponseClaimed: (id) => this.connectionService.isPermissionResponseClaimed(id),
      clearPermissionResponse: (id) => this.connectionService.clearPermissionResponse(id),
      isSessionAmbiguous: (sid) => this.isAmbiguousSession(sid),
    }
  }

  private get questionCtx() {
    return {
      client: this.client,
      currentSessionId: this.currentSession?.id,
      trackedSessionIds: this.trackedSessionIds,
      sessionDirectories: this.sessionDirectories,
      extraDirectories: this.opts.worktreeDirectories,
      postMessage: (msg: unknown) => this.postMessage(msg),
      getWorkspaceDirectory: (sid?: string) => this.getWorkspaceDirectory(sid),
      recordQuestionDirectory: (id: string, dir: string) => this.connectionService.recordQuestionDirectory(id, dir),
      getQuestionDirectory: (id: string) => this.connectionService.getQuestionDirectory(id),
      clearQuestionDirectory: (id: string) => this.connectionService.clearQuestionDirectory(id),
      getQuestionRevision: () => this.connectionService.getQuestionRevision() + this.promptRevision,
      pruneQuestionDirectories: (active: Set<string>, dirs: Set<string>) =>
        this.connectionService.pruneQuestionDirectories(active, dirs),
      isSessionAmbiguous: (sid: string) => this.isAmbiguousSession(sid),
    }
  }

  // Cloud session handlers extracted to kilo-provider/handlers/cloud-session.ts

  private get cloudSessionCtx(): CloudSessionContext {
    const self = this
    const client = this.client
    const generation = this.connectionGeneration
    const account = accountScope()
    const directory = this.getWorkspaceDirectory()
    const project = this.opts.projectQualifier?.()?.projectId
    return {
      client,
      current: () =>
        client === this.client &&
        generation === this.connectionGeneration &&
        account !== undefined &&
        account === accountScope() &&
        directory === this.getWorkspaceDirectory() &&
        project === this.opts.projectQualifier?.()?.projectId,
      get currentSession() {
        return self.currentSession
      },
      set currentSession(session) {
        self.stopCurrentSessionProcesses(session?.id)
        self.setCurrentSession(session)
        if (session) self.contextSessionID = session.id
      },
      trackedSessionIds: this.trackedSessionIds,
      connectionService: this.connectionService,
      postMessage: (msg) => this.postMessage(msg),
      notify: (message) => void vscode.window.showInformationMessage(message),
      getWorkspaceDirectory: (sid) => this.getWorkspaceDirectory(sid),
      gatherEditorContext: () => this.gatherEditorContext(),
      runWithMessageConfirmation: (id, label, run) => runWithMessageConfirmation(this.confirmations, id, label, run),
    }
  }

  // Auth handlers extracted to kilo-provider/handlers/auth.ts
  /** The exact reconnect attempt a webview message names, when it names one. */
  private messageAttemptID(message: TypedWebviewMessage): string | undefined {
    return "attemptID" in message && typeof message.attemptID === "string" ? message.attemptID : undefined
  }

  private openEnrollment(): EnrollmentOwner | undefined {
    this.retireEnrollment()
    const client = this.client
    if (!client) {
      // A cold-launch click can land before the backend connects. Answer with a
      // retryable error so the card leaves the initiating state and can be retried.
      this.postMessage({
        type: "deviceAuthFailed",
        error: BACKEND_STARTING_ERROR,
      })
      return
    }
    const owner = { token: ++this.enrollmentSerial, client, directory: this.getWorkspaceDirectory() }
    this.enrollment = { kind: "preflight", owner }
    return owner
  }

  private ownsEnrollment(owner: EnrollmentOwner): boolean {
    return this.enrollment.kind !== "idle" && this.enrollment.owner === owner
  }

  private postEnrollment(owner: EnrollmentOwner, message: unknown): void {
    if (!this.ownsEnrollment(owner)) return
    const type = typeof message === "object" && message !== null && "type" in message ? message.type : undefined
    if (owner.client !== this.client && type !== "deviceAuthCancelled") {
      this.cancelLogin()
      return
    }
    if (type === "deviceAuthFailed") this.enrollment = { kind: "failed", owner }
    if (type === "deviceAuthCancelled" || type === "deviceAuthComplete") {
      this.enrollment = { kind: "idle" }
    }
    this.postMessage(message)
  }

  /** The account actions, dispatched from the message router as one arm so it stays within the lint complexity budget. */
  private async handleAccountAction(type: string, attemptID?: string): Promise<void> {
    switch (type) {
      case "login":
      case "reconnectKilo":
        await this.startEnrollment(type === "reconnectKilo")
        return
      case "cancelLogin":
        this.cancelLogin(attemptID)
        return
      case "confirmReconnect":
        await this.confirmReconnect(attemptID)
        return
    }
  }

  private async confirmReconnect(attemptID?: string): Promise<void> {
    const enrollment = this.enrollment
    if (enrollment.kind !== "reconnect" || attemptID === undefined) return
    if (enrollment.owner.client !== this.client) {
      this.cancelLogin(attemptID)
      return
    }
    await enrollment.flow.confirm(attemptID)
  }

  private retireEnrollment(): void {
    const enrollment = this.enrollment
    this.enrollment = { kind: "idle" }
    if (enrollment.kind === "reconnect") enrollment.flow.cancel()
    if (enrollment.kind === "login" && enrollment.attemptID !== undefined) {
      void this.cancelManagedLogin(enrollment.owner, enrollment.attemptID)
    }
  }

  /** The live CLI process every panel shares; a replaced SDK client still belongs to the same owner. */
  private serverKey(): object {
    // The accessor is part of the live service; a narrowed double that omits it keys on the service itself.
    return this.connectionService.getServerInstance?.() ?? this.connectionService
  }

  private cancelLogin(attemptID?: string): void {
    const enrollment = this.enrollment
    const wasOpen = enrollment.kind !== "idle"
    if (attemptID !== undefined) {
      if (enrollment.kind === "reconnect") {
        enrollment.flow.cancel(attemptID)
        return
      }
      if (enrollment.kind !== "login" || enrollment.attemptID !== attemptID) return
    }
    // A Cancel before the CLI named the attempt cannot DELETE it yet. Gate a replacement on this live CLI until the
    // in-flight start returns and the CLI reports the enrollment settled, for both flows.
    const server = this.serverKey()
    const gate = serverGate(server)
    const pending = gate.pending
    const active = enrollment.kind === "login" || enrollment.kind === "reconnect"
    if (pending && active && !(enrollment.kind === "login" && enrollment.attemptID !== undefined)) {
      // The gate stays registered until authoritative settlement; a UI timeout below ends only the user's wait.
      claimSettlement(
        gate,
        pending.then(() => this.awaitEnrollmentSettled(server)),
      )
    }
    // A cancelled enrollment no longer owns the next start. Releasing the claim lets the retry it starts take over
    // while a later answer from the retired start cannot release the retry's claim.
    if (enrollment.kind !== "idle" && gate.pendingOwner === enrollment.owner) {
      gate.pending = undefined
      gate.pendingOwner = undefined
    }
    this.retireEnrollment()
    if (wasOpen) this.postMessage({ type: "deviceAuthCancelled" })
  }

  private waitBounded(): Promise<boolean> {
    const { promise, resolve } = Promise.withResolvers<boolean>()
    setTimeout(() => resolve(false), 30_000)
    return promise
  }

  /** Wait for authoritative CLI truth that no enrollment is still in flight; a replaced process ends the wait. */
  private async awaitEnrollmentSettled(server: object): Promise<void> {
    while (this.serverKey() === server) {
      const client = this.client
      // A transport reconnect keeps the same live CLI; stay gated and resume the status checks when it returns.
      if (client) {
        const status = await this.readEnrollmentStatus(client)
        if (managedEnrollmentSettled(status) || this.serverKey() !== server) return
      }
      const waited = Promise.withResolvers<void>()
      setTimeout(waited.resolve, 250)
      await waited.promise
    }
  }

  /**
   * Sign out. The handler records the request and its confirmed outcome around the credential removal itself,
   * so the shared account phase never depends on how late this host's cleanup finishes.
   */
  private async handleSignOut(): Promise<void> {
    const outcome = await handleLogoutResult(this.authCtx)
    if (outcome === "local_reset") {
      void vscode.window.showWarningMessage(
        vscode.l10n.t("Removed the local Kilo account. Could not confirm all remote revocations."),
      )
    } else if (outcome === "still_signed_in") {
      void vscode.window.showInformationMessage(vscode.l10n.t("A newer Kilo sign-in is active."))
    }
  }

  /** Sign out from a VS Code command even if no Kilo webview has started the shared CLI backend yet. */
  public async signOut(): Promise<LogoutResult> {
    if (!this.client) await this.connectionService.connect(this.settingsDirectory())
    return handleLogoutResult(this.authCtx)
  }

  private profileCurrent(client: KiloClient): () => boolean {
    const generation = accountGeneration()
    const scope = accountScope()
    const version = cliAccountVersion()
    return () =>
      this.client === client &&
      accountCurrent(generation) &&
      accountScope() === scope &&
      cliAccountVersion() === version
  }

  private async switchOrganization(id: string | null, requestID: string): Promise<void> {
    // Every surface uses this shared account. Don't start a second consent while a change is in flight.
    if (accountScope() === undefined) {
      this.postMessage({ type: "organizationSwitchResult", requestID, organizationId: id, ok: false, data: null })
      return
    }
    const basis = this.authCtx
    const generation = accountGeneration()
    const ctx: AuthContext = {
      ...basis,
      accountGeneration: () => generation,
      disposeGlobal: (canPublish) => this.disposeGlobal(canPublish, basis.client),
    }
    await withAccountTransition(async () => {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: vscode.l10n.t("Updating Kilo organization. Check your browser if approval is required."),
          cancellable: true,
        },
        async (_progress, token) => {
          const ctrl = new AbortController()
          const cancel = token.onCancellationRequested(() => ctrl.abort())
          if (token.isCancellationRequested) ctrl.abort()
          // The webview's inline Cancel ends the same switch as the notification's.
          this.organizationSwitches.set(requestID, ctrl)
          try {
            await handleSetOrganization(ctx, id, requestID, ctrl.signal)
          } finally {
            this.organizationSwitches.delete(requestID)
            cancel.dispose()
          }
        },
      )
    })
  }

  private notifyLegacyLogin(): void {
    if (legacyNotices.has(this.connectionService)) return
    legacyNotices.add(this.connectionService)
    const open = vscode.l10n.t("Open Kilo Profile")
    const message = vscode.l10n.t("Your previous Kilo sign-in is no longer used. Sign in again to continue.")
    void Promise.resolve(vscode.window.showInformationMessage(message, open))
      .then((choice) =>
        choice === open ? vscode.commands.executeCommand("kilo-code.new.profileButtonClicked") : undefined,
      )
      .catch((error) => console.error("[Kilo New] Could not show the Kilo sign-in notification:", error))
  }

  private get authCtx(): AuthContext {
    const client = this.client
    return {
      client,
      ownsBackend: () => this.client === client,
      postMessage: (msg) => this.postMessage(msg),
      notifyLegacyLogin: () => this.notifyLegacyLogin(),
      getWorkspaceDirectory: () => this.getWorkspaceDirectory(),
      openExternal: (url) => (isWebLink(url) ? vscode.env.openExternal(vscode.Uri.parse(url)) : undefined),
      isRemote: () => Boolean(vscode.env.remoteName),
      disposeGlobal: (canPublishProfile) => this.disposeGlobal(canPublishProfile),
      invalidateProviderUsage: () => this.invalidateProviderUsage(),
      invalidateProviders: () => this.invalidateProviders(),
      fetchAndSendProviders: () => this.fetchAndSendProviders(),
      fetchAndSendAgents: () => this.fetchAndSendAgents(),
      fetchAndSendSpeechToTextModels: () => this.fetchAndSendSpeechToTextModels(),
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
      accountPhaseSnapshot,
      claimFrom,
      broadcastProfile: (msg) => this.connectionService.notifyProfileChanged(msg),
      rememberWorkspaceOrganization: (id) =>
        this.extensionContext?.workspaceState.update(WORKSPACE_ORGANIZATION_KEY, id ?? "personal"),
      forgetWorkspaceOrganization: () =>
        this.extensionContext?.workspaceState.update(WORKSPACE_ORGANIZATION_KEY, undefined),
    }
  }

  private async beginLogin(owner: EnrollmentOwner): Promise<void> {
    this.enrollment = { kind: "login", owner }
    const current = () => this.ownsEnrollment(owner) && this.client === owner.client
    const authorizeSettled = Promise.withResolvers<void>()
    if (!claimPending(serverGate(this.serverKey()), authorizeSettled.promise, owner)) {
      // Another surface owns this CLI's in-flight start; never overwrite it or its Cancel would find nothing.
      this.postEnrollment(owner, { type: "deviceAuthFailed", error: ENROLLMENT_IN_PROGRESS })
      return
    }
    try {
      await handleLogin(
        {
          ...this.authCtx,
          getWorkspaceDirectory: () => owner.directory,
          ownsBackend: () => this.client === owner.client,
          broadcastProfile: (message) => {
            if (this.client === owner.client) this.connectionService.notifyProfileChanged(message)
          },
          postMessage: (message) => {
            // A committed ordinary login is still CLI truth after Cancel. Its card messages are not.
            if (
              typeof message === "object" &&
              message !== null &&
              "type" in message &&
              message.type === "profileData"
            ) {
              // When connected, `broadcastProfile` already delivers `profileData` to this panel via `onProfileChanged`.
              if (this.client === owner.client && !this.unsubscribeProfileChange) this.postMessage(message)
            } else {
              this.postEnrollment(owner, message)
            }
          },
          disposeGlobal: (canPublish) =>
            this.disposeGlobal(() => this.client === owner.client && canPublish?.() !== false, owner.client),
          setManagedAttempt: (attemptID) => {
            const enrollment = this.enrollment
            if (enrollment.kind === "login" && enrollment.owner === owner) enrollment.attemptID = attemptID
          },
          clearManagedAttempt: () => {
            const enrollment = this.enrollment
            if (enrollment.kind === "login" && enrollment.owner === owner) delete enrollment.attemptID
          },
          cancelManagedAttempt: (attemptID) => this.cancelManagedLogin(owner, attemptID),
        },
        owner.token,
        () => (current() ? owner.token : -1),
      )
    } finally {
      authorizeSettled.resolve()
    }
    if (this.ownsEnrollment(owner) && this.client !== owner.client) this.cancelLogin()
  }

  /** Retire an exact attempt through the transport that created it, even after a client replacement. */
  private cancelManagedLogin(owner: EnrollmentOwner, attemptID: string): Promise<void> {
    const previous = managedCancellations.get(this.connectionService)
    const { promise: gate, resolve } = Promise.withResolvers<void>()
    const cancellation: ManagedCancellation = { gate, settled: new AbortController(), phase: "waiting" }
    managedCancellations.set(this.connectionService, cancellation)
    void this.finishManagedCancellation(owner, attemptID, cancellation, previous?.gate).finally(resolve)
    return gate
  }

  private async finishManagedCancellation(
    { client, directory }: EnrollmentOwner,
    attemptID: string,
    cancellation: ManagedCancellation,
    previous?: Promise<void>,
  ): Promise<void> {
    await previous
    const { promise: deadline, resolve } = Promise.withResolvers<void>()
    const timer = setTimeout(resolve, MANAGED_CANCEL_ACK_MS)
    const answer = client.provider.oauth.cancelKilo({ directory, attemptID }, { throwOnError: true }).then(
      () => this.settleManagedCancellation(cancellation),
      () => undefined,
    )
    await Promise.race([answer, deadline])
    clearTimeout(timer)
    if (cancellation.phase === "settled") return
    cancellation.phase = "unconfirmed"
    console.warn("[Kilo New] KiloProvider: managed sign-in cancel was not acknowledged")
    if (managedCancellations.get(this.connectionService) === cancellation) {
      this.connectionService.notifyEnrollmentChanged()
    }
  }

  private settleManagedCancellation(cancellation: ManagedCancellation): void {
    if (cancellation.phase === "settled") return
    cancellation.phase = "settled"
    cancellation.settled.abort()
    if (managedCancellations.get(this.connectionService) === cancellation) {
      this.connectionService.notifyEnrollmentChanged()
    }
  }

  private async readEnrollmentStatus(client: KiloClient, settled?: AbortSignal): Promise<unknown> {
    const deadline = new AbortController()
    const timer = setTimeout(() => deadline.abort(), ENROLLMENT_STATUS_MS)
    const signal = settled === undefined ? deadline.signal : AbortSignal.any([deadline.signal, settled])
    const { promise: stopped, resolve } = Promise.withResolvers<undefined>()
    const stop = () => resolve(undefined)
    signal.addEventListener("abort", stop, { once: true })
    try {
      const answer = client.kilo.authStatus(undefined, { throwOnError: true, signal }).then(
        ({ data }) => data,
        () => undefined,
      )
      return await Promise.race([answer, stopped])
    } finally {
      clearTimeout(timer)
      signal.removeEventListener("abort", stop)
    }
  }

  /** Cancellation or a lost callback may race a commit. Recover CLI truth, not the retired reply. */
  private async reconcileReconnect(owner: EnrollmentOwner, gate?: Promise<void>): Promise<void> {
    const { client, token } = owner
    const generation = accountGeneration()
    const current = () => this.client === client && this.enrollmentSerial === token && accountCurrent(generation)
    await gate
    const phase = accountPhase()
    if (!current() || phase.kind === "signing-out" || phase.kind === "reconnecting") return
    const result = await client.kilo.profile({ scope: "policy" }).catch(() => undefined)
    const data = result?.data
    const version = data?.accountVersion
    if (!data || !current() || typeof version !== "string") return
    if (phase.kind === "signed-out") claimAccount()
    recordCliAccountVersion(version)
    this.connectionService.notifyProfileChanged({ type: "profileData", data })
    if (this.enrollment.kind === "failed") this.postEnrollment(owner, { type: "deviceAuthCancelled" })
  }

  private async enrollmentStatus(
    client: KiloClient,
    current: () => boolean,
    readStatus: boolean,
    cancellation: ManagedCancellation | undefined,
  ): Promise<EnrollmentStatus> {
    const sameCancellation = () => managedCancellations.get(this.connectionService) === cancellation
    if (cancellation?.phase === "waiting") await cancellation.gate
    while (current() && sameCancellation()) {
      const phase = cancellation?.phase
      if (!readStatus && phase !== "unconfirmed") return { kind: "ready", status: undefined }
      const status = await this.readEnrollmentStatus(
        client,
        cancellation?.phase === "unconfirmed" ? cancellation.settled.signal : undefined,
      )
      if (!current() || !sameCancellation()) break
      // An ACK or another reader proved settlement during this read. Do not publish the older snapshot.
      if (phase !== cancellation?.phase) continue
      if (cancellation?.phase === "unconfirmed") {
        if (!managedEnrollmentSettled(status)) return { kind: "blocked" }
        this.settleManagedCancellation(cancellation)
      }
      return { kind: "ready", status }
    }
    return { kind: "stale" }
  }

  /** Recheck legacy-only state after an enrollment finishes or is cancelled. */
  private async refreshLegacyLogin(): Promise<void> {
    const client = this.client
    if (!client) return
    const generation = accountGeneration()
    const token = this.enrollmentSerial
    const current = () => this.client === client && this.enrollmentSerial === token && accountCurrent(generation)
    const cancellation = managedCancellations.get(this.connectionService)
    const result = await this.enrollmentStatus(client, current, true, cancellation)
    if (!current() || managedCancellations.get(this.connectionService) !== cancellation || result.kind !== "ready")
      return
    if (legacyLogin(result.status)) this.notifyLegacyLogin()
  }

  private async startEnrollment(reconnect: boolean): Promise<void> {
    const owner = this.openEnrollment()
    if (!owner) return
    const server = this.serverKey()
    const gate = serverGate(server)
    if (gate.settlement) {
      const bounded = await Promise.race([gate.settlement.then(() => true), this.waitBounded()])
      if (!bounded) {
        if (this.serverKey() === server) {
          this.postEnrollment(owner, { type: "deviceAuthFailed", error: ENROLLMENT_IN_PROGRESS })
          return
        }
      }
      if (!this.ownsEnrollment(owner)) return
    } else if (gate.pending) {
      // Another surface owns this CLI's in-flight start; replacing it would strand that panel's Cancel.
      this.postEnrollment(owner, { type: "deviceAuthFailed", error: ENROLLMENT_IN_PROGRESS })
      return
    }
    const current = () => this.ownsEnrollment(owner) && this.client === owner.client
    const cancellation = managedCancellations.get(this.connectionService)
    const result = await this.enrollmentStatus(owner.client, current, reconnect, cancellation)
    if (!this.ownsEnrollment(owner)) return
    if (result.kind === "stale" || !current() || managedCancellations.get(this.connectionService) !== cancellation) {
      this.cancelLogin()
      return
    }
    const refusal =
      result.kind === "blocked" ? ENROLLMENT_IN_PROGRESS : reconnect ? reconnectRefusal(result.status) : undefined
    if (refusal !== undefined) {
      this.postEnrollment(owner, { type: "deviceAuthFailed", error: refusal })
      return
    }
    await (reconnect ? this.beginReconnect(owner) : this.beginLogin(owner))
  }

  private async beginReconnect(owner: EnrollmentOwner): Promise<void> {
    const flow = this.reconnectFlowFor(owner)
    this.enrollment = { kind: "reconnect", owner, flow }
    const started = Promise.withResolvers<void>()
    if (!claimPending(serverGate(this.serverKey()), started.promise, owner)) {
      this.postEnrollment(owner, { type: "deviceAuthFailed", error: ENROLLMENT_IN_PROGRESS })
      return
    }
    try {
      await flow.start()
    } finally {
      started.resolve()
    }
  }

  private reconnectFlowFor(owner: EnrollmentOwner): ReconnectFlow {
    const { client, directory } = owner
    const host: ReconnectHost = {
      post: (message) => this.postEnrollment(owner, message),
      refreshAvailability: () => {
        if (this.enrollmentSerial === owner.token) void this.refreshLegacyLogin()
      },
      reconcile: (gate) => void this.reconcileReconnect(owner, gate),
      commit: async (_attemptID, accountVersion, accountEmail, basis, ownsFlow) => {
        const current = () => this.ownsEnrollment(owner) && this.client === client && ownsFlow()
        const context = {
          ...this.authCtx,
          ownsBackend: () => this.client === client,
          disposeGlobal: (canPublish?: () => boolean) => this.disposeGlobal(canPublish, client),
        }
        return publishConfirmedAccount(context, client, accountVersion, accountEmail, basis, current)
      },
    }
    return createReconnect(
      {
        ...cliReconnect(client, () => directory),
        cancel: (attemptID) => this.cancelManagedLogin(owner, attemptID),
      },
      host,
      {
        begin: beginReconnect,
        current: (token) => this.ownsEnrollment(owner) && this.client === client && accountCurrent(token),
        named: nameReconnectAttempt,
        end: endReconnect,
        basis: accountPhaseSnapshot,
      },
    )
  }

  private invalidateProviderUsage(): void {
    this.providerUsageGeneration++
    this.cachedProviderUsageMessage = null
    this.postMessage({ type: "providerUsageLoaded", reset: true })
  }

  private async disposeGlobal(canPublishProfile?: () => boolean, client = this.client): Promise<void> {
    if (!client) return

    await client.global
      .dispose()
      .catch((e: unknown) => console.warn("[Kilo New] KiloProvider: global.dispose() after org switch failed:", e))

    // Re-read independently, but the account may move during disposal or the profile request: the generation
    // captured here (or the caller's own claim) decides whether this read still owns the broadcast.
    const generation = accountGeneration()
    const publish = () => accountCurrent(generation) && canPublishProfile?.() !== false
    if (publish()) {
      await sendProfile(client, (msg) => this.connectionService.notifyProfileChanged(msg), undefined, publish)
    }
    try {
      await this.fetchAndSendProviders()
    } catch (error) {
      console.error("[Kilo New] KiloProvider: Failed to refresh providers after org switch:", error)
    }
  }

  /**
   * Handle a generic setting update from the webview.
   */
  private async handleUpdateSetting(key: string, value: unknown, writeId?: string): Promise<void> {
    // Every write answers with exactly one terminal message so the webview can
    // reconcile optimistic state: `settingUpdated` for a stored write and
    // `settingUpdateFailed` for an invalid value or a rejected write. A write id
    // from the request comes back unchanged on that message, so a sender can
    // tell which write it settles; a request without one yields no id.
    const echo = writeId == null ? {} : { writeId }
    try {
      if (key === "maxCost") {
        const config = vscode.workspace.getConfiguration("kilo-code.new")
        // The runtime limit takes effect before the write so in-flight sessions
        // see the new limit immediately. When the write does not commit, the limit is
        // re-read from the stored setting, so a concurrent write that did commit is not
        // overwritten by a value captured before it.
        const normalized = this.setMaxCost(value)
        try {
          await config.update("maxCost", normalized, vscode.ConfigurationTarget.Global)
        } catch (error) {
          this.setMaxCost(config.get<number>("maxCost", 0))
          throw error
        }
        // Re-apply the committed limit so an older write that rejects in between
        // cannot leave the runtime limit on the value it restored.
        this.setMaxCost(normalized)
        for (const sid of this.trackedSessionIds) {
          this.closeCostAlert(sid)
          this.costs.rearm(sid)
          this.requestCostAlert(sid, this.costs.sessionCost(sid))
        }
        this.postMessage({ type: "settingUpdated", key, value: normalized, ...echo })
        return
      }
      const { section, leaf } = buildSettingPath(key)
      const invalid =
        (section === "indexing" && !validIndexingSetting(leaf, value)) ||
        (section === "chat" && !validChatSetting(leaf, value))
      if (invalid) {
        this.postMessage({
          type: "settingUpdateFailed",
          key,
          message: `Invalid value for the ${key} setting.`,
          ...echo,
        })
        return
      }
      const config = vscode.workspace.getConfiguration(`kilo-code.new${section ? `.${section}` : ""}`)
      // Normalize a webview-side clear to `undefined` so VS Code removes the
      // key from settings.json rather than persisting a literal `null`. This
      // lets the runtime fall back to the resolved default.
      const next = value === null ? undefined : value
      await config.update(leaf, next, vscode.ConfigurationTarget.Global)
      if (isWorkStyleSetting(key)) this.sendWorkStyle()
      this.postMessage({ type: "settingUpdated", key, value: next, ...echo })
    } catch (error) {
      this.postMessage({
        type: "settingUpdateFailed",
        key,
        message: getErrorMessage(error) || `Failed to update the ${key} setting.`,
        ...echo,
      })
    }
  }

  /**
   * Reset all "kilo-code.new.*" extension settings to their defaults by reading
   * contributes.configuration from the extension's package.json at runtime.
   * Only resets settings under the "kilo-code.new." namespace to avoid touching
   * settings from the previous version of the extension which shares the same
   * extension ID and "kilo-code.*" namespace.
   */
  private async handleResetAllSettings(): Promise<void> {
    const confirmed = await vscode.window.showWarningMessage(
      "Reset all Kilo Code extension settings to defaults?",
      { modal: true },
      "Reset",
    )
    if (confirmed !== "Reset") return

    const prefix = "kilo-code.new."
    const ext = vscode.extensions.getExtension("kilocode.kilo-code")
    const properties = ext?.packageJSON?.contributes?.configuration?.properties as Record<string, unknown> | undefined
    if (!properties) return

    for (const key of Object.keys(properties)) {
      if (!key.startsWith(prefix)) continue
      const parts = key.split(".")
      const section = parts.slice(0, -1).join(".")
      const leaf = parts[parts.length - 1]!
      const config = vscode.workspace.getConfiguration(section)
      await config.update(leaf, undefined, vscode.ConfigurationTarget.Global)
    }

    // Clear globalState items that are not part of the configuration
    await this.extensionContext?.globalState.update("variantSelections", undefined)
    await this.extensionContext?.globalState.update("recentModels", undefined)
    await this.extensionContext?.globalState.update("modelUsage", undefined)
    await this.extensionContext?.globalState.update("kilo.dismissedNotificationIds", undefined)
    await this.extensionContext?.globalState.update("kilo.agentMigrationBannerDismissed", undefined)
    await this.extensionContext?.globalState.update("kilo.marketplace.dismissedSuggestions", undefined)

    // Re-send all settings to the webview so the UI reflects the reset
    await this.sendIndexingSettings()
    this.sendBrowserSettings()
    this.sendNotificationSettings()
    this.sendTimelineSetting()
    this.postMessage(buildThroughputSettingMessage())
    this.postMessage(buildAutoApprovalReasonSettingMessage())
    this.postMessage(buildPushFixesSettingMessage())
    this.postMessage(buildShortcutHintsSettingMessage())
    this.postMessage(buildShortcutContextMessage(this.extensionContext))
    this.sendWorkStyle()

    // Re-send globalState items to the webview
    this.postMessage({ type: "variantsLoaded", variants: {} })
    this.postMessage({ type: "recentsLoaded", recents: [] })
    this.postMessage({ type: "modelUsageLoaded", usage: {} })

    // Re-fetch notifications to reflect cleared dismissed IDs
    await this.fetchAndSendNotifications()

    vscode.window.showInformationMessage("Kilo Code settings have been reset to defaults.")
  }

  /**
   * Read the current browser automation settings and push them to the webview.
   */
  private sendBrowserSettings(): void {
    const config = vscode.workspace.getConfiguration("kilo-code.new.browserAutomation")
    this.postMessage({
      type: "browserSettingsLoaded",
      settings: {
        enabled: config.get<boolean>("enabled", false),
        useSystemChrome: config.get<boolean>("useSystemChrome", true),
        headless: config.get<boolean>("headless", false),
      },
    })
  }

  /**
   * Read the current Claude Code compatibility setting and push it to the webview.
   */
  private sendClaudeCompatSetting(): void {
    const enabled = vscode.workspace.getConfiguration("kilo-code.new").get<boolean>("claudeCodeCompat", false)
    this.postMessage({
      type: "claudeCompatSettingLoaded",
      enabled: enabled ?? false,
    })
  }

  /** Re-fetch all server-side state after an auth change. */
  private async reloadAfterAuthChange(): Promise<void> {
    this.promptRevision++
    this.postMessage({ type: "clearPendingPrompts" })
    this.invalidateProviderUsage()
    this.invalidateProviders()
    this.recoverPendingPrompts()
    await Promise.all([
      this.fetchAndSendProviders(),
      this.seedSessionStatusMap(),
      this.seedSessionWakeups(),
      this.fetchAndSendConfig().then(() =>
        Promise.all([
          this.fetchAndSendAgents(),
          this.fetchAndSendSkills(),
          this.fetchAndSendCommands(),
          this.fetchAndSendIndexingStatus(),
          this.fetchAndSendNotifications(),
        ]),
      ),
    ])
  }

  /** Reload project configuration and revalidate organization policy in Core. */
  private async handleReload(): Promise<void> {
    if (!this.client) {
      console.warn("[Kilo New] handleReload: no client connection")
      return
    }
    const dir = this.getWorkspaceDirectory(this.currentSession?.id)
    try {
      await this.client.instance.reload({ directory: dir }, { throwOnError: true })
    } catch (err) {
      // wrapClientError exposes the HTTP status via `cause`, not `response`.
      const cause = err instanceof Error ? err.cause : undefined
      const status =
        cause && typeof cause === "object" && "status" in cause ? (cause as { status?: number }).status : undefined
      if (status === 409) {
        vscode.window.showWarningMessage(
          "Cannot reload while a session is running in this project. Wait for it to finish or abort it first.",
        )
        return
      }
      console.error("[Kilo New] handleReload: reload endpoint failed:", err)
      const detail = err instanceof Error && err.message ? err.message : "See extension logs for details."
      vscode.window.showErrorMessage(
        status === 503
          ? "Project reloaded, but Kilo could not refresh the organization policy. Retry /reload."
          : `Reload failed. ${detail}`,
      )
      if (status === 503) {
        this.invalidateDollars()
        await this.autoApproveBridge?.refresh()
      }
      return
    }
    this.clearCommandsCache()
    this.invalidateDollars()
    void this.autoApproveBridge?.refresh()
    const profile = handleRefreshProfile(this.authCtx)
    if (!sameDirectory(dir, this.getWorkspaceDirectory())) {
      await Promise.all([this.reloadAfterAuthChange(), profile])
      return
    }
    await Promise.all([
      this.fetchAndSendConfig(),
      this.fetchAndSendAgents(),
      this.fetchAndSendSkills(),
      this.fetchAndSendCommands(),
      this.fetchAndSendProviders(),
      profile,
    ])
  }

  /** Public reload entry point for VS Code commands. */
  async reload(): Promise<void> {
    return this.handleReload()
  }

  private mapSyncEventToWebviewMessage(event: LegacySyncEvent) {
    switch (event.type) {
      case "message.updated": {
        const info = event.properties.info
        return {
          type: "messageCreated" as const,
          message: {
            ...info,
            createdAt: new Date(info.time.created).toISOString(),
          },
        }
      }
      case "message.removed":
        return {
          type: "messageRemoved" as const,
          sessionID: event.properties.sessionID,
          messageID: event.properties.messageID,
        }
      case "message.part.updated":
        return {
          type: "partUpdated" as const,
          sessionID: event.properties.sessionID,
          messageID: event.properties.part.messageID,
          part: event.properties.part,
        }
      case "message.part.removed":
        return {
          type: "partRemoved" as const,
          sessionID: event.properties.sessionID,
          messageID: event.properties.messageID,
          partID: event.properties.partID,
        }
      case "session.created":
        return {
          type: "sessionCreated" as const,
          session: this.sessionToWebview(event.properties.info),
        }
      case "session.updated":
        return {
          type: "sessionUpdated" as const,
          session: this.sessionToWebview(event.properties.info),
        }
      case "session.deleted":
        return {
          type: "sessionDeleted" as const,
          sessionID: event.properties.sessionID,
        }
    }
  }

  private resolveEventSessionId(event: ProviderEvent): string | undefined {
    switch (event.type) {
      case "session.created":
      case "session.updated":
      case "session.deleted":
        return event.properties.sessionID
      case "message.updated":
        this.connectionService.recordMessageSessionId(event.properties.info.id, event.properties.sessionID)
        return event.properties.sessionID
      case "message.removed":
      case "message.part.updated":
      case "message.part.removed":
        return event.properties.sessionID
      default:
        return this.connectionService.resolveEventSessionId(event)
    }
  }

  private postModelUsageChanged(event: ProviderEvent, sessionID: string | undefined): boolean {
    if (!sessionID || this.trackedSessionIds.has(sessionID)) return false
    if (event.type === "session.created") {
      const parent = event.properties.info.parentID
      if (!parent || !this.modelUsageSessionIds.has(parent)) return false
      this.modelUsageSessionIds.add(sessionID)
      this.postMessage({ type: "sessionModelUsageChanged", sessionID })
      return true
    }
    if (!this.modelUsageSessionIds.has(sessionID)) return false
    if (event.type === "message.part.updated") {
      const part = event.properties.part as {
        type?: string
        tool?: string
        metadata?: { sessionId?: string }
        state?: { metadata?: { sessionId?: string } }
      }
      const child = childID(part)
      if (child && !this.modelUsageSessionIds.has(child)) {
        this.modelUsageSessionIds.add(child)
        this.postMessage({ type: "sessionModelUsageChanged", sessionID: child })
        return true
      }
    }
    const changed =
      event.type === "message.removed" ||
      event.type === "message.part.removed" ||
      event.type === "session.deleted" ||
      (event.type === "message.part.updated" && event.properties.part.type === "step-finish")
    if (!changed) return false
    if (event.type === "session.deleted") this.modelUsageSessionIds.delete(sessionID)
    this.postMessage({ type: "sessionModelUsageChanged", sessionID })
    return true
  }

  /**
   * Handle SSE events from the CLI backend.
   * Filters events by project ID and tracked session IDs so each webview only sees its own sessions.
   */
  private handleEvent(event: ProviderEvent, directory?: string): void {
    if (event.type === "indexing.status") {
      const target = this.indexingScope
      if (directory && !sameDirectory(directory, target.directory)) return
      this.indexingStatusRequest++
      const message = {
        type: "indexingStatusLoaded",
        status: event.properties.status,
        projectId: target.projectId,
      }
      this.cachedIndexingStatusMessage = message
      this.postMessage(message)
      return
    }

    if (event.type === "kilo-sessions.remote-status-changed") {
      this.remoteService?.updateFromEvent({ enabled: event.properties.enabled, connected: event.properties.connected })
      return
    }

    if (event.type === "memory.status" || event.type === "memory.updated" || event.type === "memory.error") {
      const props = event.properties as { sessionID?: unknown; detail?: unknown; reason?: unknown }
      const eventSessionID = typeof props.sessionID === "string" ? props.sessionID : undefined
      const active = this.currentSession?.id
      const local =
        !directory || sameDirectory(directory, this.getProjectDirectory(active) ?? this.getWorkspaceDirectory(active))
      const trackedById = Boolean(eventSessionID && this.trackedSessionIds.has(eventSessionID))
      // Directory-scoped events (enable/disable/rebuild/configure/purge) carry no
      // sessionID, so also match any tracked session sharing the event directory —
      // e.g. a non-active Agent Manager tab on the same worktree.
      const trackedByDir = directory
        ? [...this.sessionDirectories.entries()]
            .filter(([sid, dir]) => this.trackedSessionIds.has(sid) && sameDirectory(directory, dir))
            .map(([sid]) => sid)
        : []
      const tracked = trackedById || trackedByDir.length > 0
      if (!local && !tracked) return
      if (trackedById && eventSessionID && directory) this.trackDirectory(eventSessionID, directory)
      const targets = new Set<string | undefined>()
      if (trackedById && eventSessionID) targets.add(eventSessionID)
      for (const sid of trackedByDir) targets.add(sid)
      if (local && active) targets.add(active)
      if (targets.size === 0 && local) targets.add(undefined)
      const transient = event.type === "memory.error" && props.reason === MEMORY_TRANSIENT
      const detail = transient
        ? undefined
        : props.detail && typeof props.detail === "object"
          ? props.detail
          : event.type === "memory.error" && typeof props.reason === "string"
            ? { type: "error", message: props.reason, reason: props.reason }
            : undefined
      for (const sessionID of targets) {
        if (detail) {
          this.postMessage({
            type: "memoryEvent",
            sessionID,
            detail,
          })
        }
        void this.memory.fetch(sessionID)
      }
      return
    }

    // Drop session events from other projects before any tracking logic.
    // This must come first: the trackedSessionIds guard below would otherwise
    // let a foreign session through if it was accidentally tracked.
    if (
      directory &&
      directory !== "global" &&
      event.type !== "server.instance.disposed" &&
      !this.isCurrentProjectDirectory(directory) &&
      !this.routed(event, directory)
    )
      return
    if (
      this.projectID &&
      (!this.opts.projectQualifier || !directory) &&
      (event.type === "session.created" || event.type === "session.updated") &&
      event.properties.info.projectID !== undefined &&
      event.properties.info.projectID !== null &&
      event.properties.info.projectID !== this.projectID
    ) {
      return
    }

    if (event.type === "message.updated") {
      this.confirmations.confirm(event.properties.info.id)
    }

    // session.status events pass the onEventFiltered pre-filter for all providers (see line 842),
    // so this runs on every KiloProvider instance — including the Settings panel which has no
    // tracked sessions. Update sessionStatusMap and forward to webview before the
    // trackedSessionIds guard so the Settings panel's allStatusMap stays current for the
    // busy-session warning on Save.
    if (event.type === "session.status") {
      const sid = event.properties.sessionID
      if (this.removedSessionIds.has(sid)) return
      const status = event.properties.status
      if (status.type === "busy") this.invalidateDollars(true)
      this.mark(sid, directory)
      this.aborts.observe(sid, status.type, directory)
      this.publish(sid, status)
      return
    }

    // session.wakeup also passes the pre-filter for all providers. Forward it
    // before the trackedSessionIds guard so worktree sessions without an open
    // tab keep their scheduled indicator current.
    if (event.type === "session.wakeup") {
      const sid = event.properties.sessionID
      if (this.removedSessionIds.has(sid)) return
      // Track live sessions too, so a wakeup cancelled while disconnected is
      // still reconciled to zero by the next complete seed.
      if (event.properties.pending > 0) this.wakeupSessions.add(sid)
      else this.wakeupSessions.delete(sid)
      // While a seed is in flight, remember the live pending count. It is newer
      // than the seed response and must win over the seed's reconcile step.
      if (this.wakeupSeeding) this.wakeupLive.set(sid, event.properties.pending)
      this.postMessage({ type: "sessionWakeup", sessionID: sid, pending: event.properties.pending })
      return
    }

    if (event.type === "session.deleted" || (event.type === "session.created" && event.properties.info.parentID)) {
      this.invalidateDollars(true)
    }

    // Extract sessionID from the event
    if (event.type === "session.created" && this.adoptPendingFollowup(event.properties.info)) {
      return
    }

    const sessionID = this.resolveEventSessionId(event)

    // Events without sessionID (server.connected, server.heartbeat, indexing.status) → always forward
    // Events with sessionID → only forward if this webview tracks that session
    // message.part.* events are always session-scoped; drop if session unknown.
    if (!sessionID && isSessionScopedPartEvent(event.type)) return
    if (this.postModelUsageChanged(event, sessionID)) return
    if (event.type !== "session.deleted" && sessionID && !this.trackedSessionIds.has(sessionID)) return

    // Streamed tool input becomes pending part updates, so a tool row shows its
    // arguments while the model still generates them.
    if (event.type === "session.next.tool.input.delta") {
      if (sessionID) {
        if (this.isHiddenAdoptedChild(sessionID)) this.inputs.discard(event.properties.callID)
        else this.inputs.delta(event.properties)
      }
      return
    }

    if (event.type === "message.part.updated") this.refreshGitStatusFromPart(event, sessionID)

    if (
      event.type === "session.updated" &&
      typeof event.properties.info.cost === "number" &&
      this.dollarRoute(event.properties.sessionID, directory)
    ) {
      const cost = this.costs.setSessionCost(event.properties.sessionID, event.properties.info.cost)
      this.requestCostAlert(event.properties.sessionID, cost)
    }

    if (event.type === "session.updated") {
      // Full bus snapshots duplicate sync patches with the same event ID but no sequence metadata.
      if (!isLegacySyncEvent(event)) return
      const sid = event.properties.sessionID
      const revision = this.revisions.get(sid)
      const versioned = event.seq > 0 || (revision?.seq ?? 0) > 0
      if (revision && (versioned ? event.seq <= revision.seq : event.id <= revision.id)) return
      this.revisions.set(sid, { id: event.id, seq: event.seq })
    }

    // Refresh provider and agent lists when the server signals a state disposal
    if (event.type === "global.disposed") {
      this.invalidateDollars()
      this.reconcileDisposedSessions()
      void this.reloadAfterAuthChange()
      return
    }

    if (event.type === "server.instance.disposed") {
      this.invalidateDollars()
      const props = event.properties as Record<string, unknown> | null
      const dir = typeof props?.directory === "string" ? props.directory : directory
      if (dir) this.reconcileDisposedSessions(dir)
      if (dir && !sameDirectory(dir, this.getWorkspaceDirectory())) return
      void this.reloadAfterAuthChange().finally(() => this.postMessage({ type: "agentBehaviourInvalidated" }))
      return
    }

    // Config was updated without a full dispose (e.g. permission-only save).
    // Fetch and push the updated config + refresh agents and providers so the
    // Settings panel and mode/model pickers reflect the change.
    if (event.type === "global.config.updated") {
      void Promise.all([
        this.fetchAndSendConfigUpdated(),
        this.fetchAndSendAgents(),
        this.fetchAndSendProviders(),
      ]).finally(() => this.postMessage({ type: "agentBehaviourInvalidated" }))
      return
    }

    // The model catalog was refreshed, so the picker's providers may be stale.
    if (event.type === "models-dev.refreshed") {
      void this.fetchAndSendProviders()
      return
    }

    // Forward relevant events to webview
    // Side effects that must happen before the webview message is sent
    if (event.type === "message.updated" && this.dollarRoute(event.properties.sessionID, directory)) {
      const info = event.properties.info
      const value = info.role === "assistant" ? info.cost : undefined
      const cost = this.updateMessageCost(event.properties.sessionID, info.id, info.role, value)
      if (cost !== undefined) this.requestCostAlert(event.properties.sessionID, cost)
    }
    if (event.type === "message.removed") {
      this.removeMessageCost(event.properties.messageID)
    }
    if (event.type === "session.created" && !this.currentSession) {
      this.setCurrentSession(event.properties.info)
      this.contextSessionID = event.properties.info.id
      this.trackedSessionIds.add(event.properties.info.id)
    }
    if (event.type === "session.updated" && this.currentSession?.id === event.properties.sessionID) {
      this.setCurrentSession(event.properties.info)
      this.contextSessionID = event.properties.sessionID
    }
    if (event.type === "session.deleted") {
      const sid = event.properties.sessionID
      this.trackedSessionIds.delete(sid)
      this.modelUsageSessionIds.delete(sid)
      this.sessionDirectories.delete(sid)
      this.connectionService.pruneSession(sid)
      this.costs.onSessionDeleted(sid)
      this.closeCostAlert(sid)
    }

    // Auto-adopt child sessions as soon as the task tool part reveals their ID.
    // This means the child's permission/question events are tracked immediately —
    // before the webview renderer has a chance to call syncSession — eliminating
    // the race where the child blocks on a prompt that the UI never sees.
    if (event.type === "message.part.updated") {
      const part = event.properties.part as {
        type?: string
        tool?: string
        metadata?: { sessionId?: string }
        state?: { metadata?: { sessionId?: string } }
        sessionID?: string
      }
      const childId = childID(part)
      if (childId && !this.trackedSessionIds.has(childId)) {
        console.log("[Kilo New] KiloProvider: 🔗 Auto-adopting child session from task tool", { childId })
        void this.adoptChildSession(childId, part.sessionID ?? sessionID).catch((err) =>
          console.error("[Kilo New] KiloProvider: Failed to adopt child session:", err),
        )
      }
    }

    // Drop the per-session caches for deleted sessions so a late
    // handleLoadMessages response (or any other guarded read) can't resurrect
    // transcript state for a session the webview just cleaned up. The
    // prefilter lets session.deleted through without re-tracking, and the
    // handleEvent guard does the same — this is the matching prune.
    if (event.type === "session.deleted" && sessionID) {
      this.pruneDeletedSession(sessionID)
    }

    if (!isLegacySyncEvent(event)) {
      const props = event.properties
      handleNetworkEvent(
        event.type,
        {
          id: "id" in props && typeof props.id === "string" ? props.id : undefined,
          sessionID: "sessionID" in props && typeof props.sessionID === "string" ? props.sessionID : undefined,
          requestID: "requestID" in props && typeof props.requestID === "string" ? props.requestID : undefined,
        },
        this.client,
        (s) => this.getWorkspaceDirectory(s),
      )
    }

    const msg = isLegacySyncEvent(event)
      ? this.mapSyncEventToWebviewMessage(event)
      : mapSSEEventToWebviewMessage(event, sessionID)
    if (!msg) return
    // Visible task cards receive compact tool summaries; hidden adopted
    // children never forward transcript events to the webview.
    if (sessionID && this.hasTaskToolSession(sessionID)) {
      const summary = this.toolSummaryEvent(
        sessionID,
        msg as { type: string; messageID?: string; partID?: string; part?: unknown },
      )
      if (summary) this.enqueueTaskToolEvent(sessionID, summary)
    }
    if (sessionID && this.isHiddenAdoptedChild(sessionID)) {
      if (
        msg.type === "partUpdated" ||
        msg.type === "partsUpdated" ||
        msg.type === "partRemoved" ||
        msg.type === "messageCreated" ||
        msg.type === "messageRemoved"
      ) {
        return
      }
    }
    if (msg.type === "partUpdated") {
      this.streams.push({ ...msg, part: this.inputs.track(this.slimPart(msg.part)) })
      return
    }
    const next =
      msg.type === "messageCreated"
        ? {
            ...msg,
            message: {
              ...this.slimInfo(msg.message),
              ...(msg.message.role === "assistant" && typeof msg.message.sessionID === "string"
                ? { costRoute: this.dollarRoute(msg.message.sessionID, directory) }
                : {}),
            },
          }
        : msg
    if (next.type === "sandboxStatus") {
      if (!sameDirectory(next.directory, this.getWorkspaceDirectory(next.sessionID))) return
      this.postMessage({ ...next, revision: ++this.sandboxRevision })
      return
    }
    this.streams.flush(sessionID)
    this.postMessage(next)
    const sid = event.type === "session.turn.close" ? event.properties.sessionID : sessionID
    if (!sid) return
    const status = this.sessionStatusMap.get(sid)
    if (!status || status === "idle") return
    if (
      event.type === "session.turn.close" ||
      (event.type === "message.updated" &&
        event.properties.info.role === "assistant" &&
        event.properties.info.finish === "stop" &&
        event.properties.info.time.completed !== undefined)
    ) {
      this.sync(sid, directory ?? this.getWorkspaceDirectory(sid))
    }
  }

  /** Wait until the webview has sent "webviewReady". Resolves immediately when already ready. */
  public waitForReady(): Promise<void> {
    if (this.isWebviewReady && this.webview) return Promise.resolve()
    const deferred = Promise.withResolvers<void>()
    this.readyResolvers.push(deferred.resolve)
    return deferred.promise
  }
  /** Post a message to the webview. Public so toolbar button commands can send messages. */
  public postMessage(message: unknown): void {
    const payload = withGlobalSpeechToTextMessage(message)
    if (!this.webview) {
      const type =
        typeof payload === "object" &&
        payload !== null &&
        "type" in payload &&
        typeof (payload as { type?: unknown }).type === "string"
          ? (payload as { type: string }).type
          : "<unknown>"
      console.warn("[Kilo New] KiloProvider: ⚠️ postMessage dropped (no webview)", { type })
      return
    }

    void this.webview.postMessage(payload).then(undefined, (error) => {
      console.error("[Kilo New] KiloProvider: ❌ postMessage failed", error)
    })
  }

  private flushPendingKiloModel(): void {
    if (!this.webview || !this.isWebviewReady || !this.client || !this.pendingKiloModel) return

    const pending = this.pendingKiloModel
    this.pendingKiloModel = null
    this.postMessage({ type: "selectKiloModel", ...pending })
  }

  public async appendReviewComments(comments: unknown[], autoSend = false, sessionID?: string): Promise<void> {
    this.pendingReviewComments.push({ comments, autoSend, ...(sessionID ? { sessionID } : {}) })

    if (!this.webview) {
      await vscode.commands.executeCommand(`${KiloProvider.viewType}.focus`)
    }

    this.flushPendingReviewComments()
  }

  public async showMemory(sessionID?: string): Promise<void> {
    await this.memory.show(sessionID ?? this.currentSession?.id)
  }

  public async toggleMemory(sessionID?: string): Promise<void> {
    try {
      const operation = await this.memory.toggle(sessionID ?? this.currentSession?.id)
      if (operation) {
        void vscode.window.showInformationMessage(`Project memory ${operation === "enable" ? "enabled" : "disabled"}.`)
      }
    } catch (error) {
      console.error("[Kilo New] KiloProvider: Failed to toggle memory:", error)
      void vscode.window.showErrorMessage(getErrorMessage(error) || "Failed to toggle memory")
    }
  }

  private flushPendingReviewComments(): void {
    if (!this.webview || !this.isWebviewReady || this.pendingReviewComments.length === 0) return

    const pending = this.pendingReviewComments
    this.pendingReviewComments = []

    for (const entry of pending) {
      this.postMessage({ type: "appendReviewComments", ...entry })
    }
  }

  /**
   * Get the git remote URL for the current workspace using VS Code's built-in Git API.
   * Returns undefined if not in a git repo or no remotes are configured.
   */
  private async getGitRemoteUrl(): Promise<string | undefined> {
    try {
      const extension = vscode.extensions.getExtension("vscode.git")
      if (!extension) return undefined
      const api = extension.isActive ? extension.exports?.getAPI(1) : (await extension.activate())?.getAPI(1)
      if (!api) return undefined
      const repo = api.repositories?.[0]
      if (!repo) return undefined
      const remote = repo.state?.remotes?.find((r: { name: string }) => r.name === "origin")
      return remote?.fetchUrl ?? remote?.pushUrl
    } catch (error) {
      console.warn("[Kilo New] KiloProvider: Failed to get git remote URL:", error)
      return undefined
    }
  }

  /**
   * Gather VS Code editor context to send alongside messages to the CLI backend.
   */
  /**
   * Return the set of relative paths for all open text-editor tabs within the
   * given directory, filtered through .kilocodeignore.
   */
  private async getOpenTabPaths(dir: string): Promise<Set<string>> {
    const controller = await this.getIgnoreController(dir)
    const result = new Set<string>()
    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) {
        const uri =
          tab.input instanceof vscode.TabInputText || tab.input instanceof vscode.TabInputNotebook
            ? tab.input.uri
            : undefined
        if (uri?.scheme !== "file") continue

        const rel = path.relative(dir, uri.fsPath)
        if (!rel.startsWith("..") && !path.isAbsolute(rel) && controller.validateAccess(uri.fsPath)) {
          result.add(rel.replaceAll("\\", "/"))
        }
      }
    }
    return result
  }

  /**
   * Every folder in the editor workspace, as candidate file-mention sources.
   *
   * File search fans out across these so files in folders added via "Add Folder
   * to Workspace..." are mentionable. Fan-out is declined downstream unless the
   * session's own directory is one of them.
   */
  private getWorkspaceRoots(): SearchRoot[] {
    return (vscode.workspace.workspaceFolders ?? []).map((folder) => ({
      path: folder.uri.fsPath,
      name: folder.name,
    }))
  }

  /**
   * Narrow a directory's files to those its own ignore rules permit.
   *
   * File search applies editor exclusions separately; this adds .kilocodeignore.
   * A controller that cannot be built lets the files through rather than
   * hiding everything, since this is a relevance filter and not a permission
   * boundary.
   */
  private async filterIgnored(dir: string, files: string[]): Promise<string[]> {
    if (!dir || !files.length) return files
    const controller = await this.getIgnoreController(dir).catch((err) => {
      console.warn("[Kilo New] Failed to read ignore rules for", dir, err)
      return undefined
    })
    if (!controller) return files
    return files.filter((file) => controller.validateAccess(file))
  }

  /**
   * Get or create a FileIgnoreController for a workspace directory.
   *
   * Keyed by directory rather than holding a single controller: multi-root file
   * search asks about several roots per keystroke, and a one-entry cache would
   * re-read .kilocodeignore from disk on every alternating lookup. Bounded by
   * insertion order because session directories, not just workspace folders,
   * reach this cache.
   *
   * A failed init is evicted rather than cached. `initialize()` lets permission
   * errors from reading .kilocodeignore propagate, and caching that rejection
   * would keep failing every later lookup for the same directory.
   */
  private async getIgnoreController(workspaceDir: string): Promise<FileIgnoreController> {
    const cached = this.ignoreControllers.get(workspaceDir)
    if (cached) return cached
    const pending = (async () => {
      const controller = new FileIgnoreController(workspaceDir)
      await controller.initialize()
      return controller
    })()
    void pending.catch(() => {
      if (this.ignoreControllers.get(workspaceDir) === pending) this.ignoreControllers.delete(workspaceDir)
    })
    this.ignoreControllers.set(workspaceDir, pending)
    while (this.ignoreControllers.size > KiloProvider.IGNORE_CONTROLLER_LIMIT) {
      const oldest = this.ignoreControllers.keys().next().value
      if (oldest === undefined || oldest === workspaceDir) break
      this.ignoreControllers.delete(oldest)
    }
    return pending
  }

  private async gatherEditorContext(dir?: string): Promise<EditorContext> {
    const workspaceDir = dir ?? this.getWorkspaceDirectory()
    const controller = await this.getIgnoreController(workspaceDir)

    const toRelative = (fsPath: string): string | undefined => {
      if (!workspaceDir) {
        return undefined
      }
      const relative = path.relative(workspaceDir, fsPath)
      if (relative.startsWith("..") || path.isAbsolute(relative)) {
        return undefined
      }
      return relative
    }

    // Visible files (capped to avoid bloating context, filtered through .kilocodeignore)
    const visibleFiles = [
      ...new Set(
        [
          ...vscode.window.visibleTextEditors.map((editor) => notebookUri(editor.document.uri)),
          ...vscode.window.visibleNotebookEditors.map((editor) => editor.notebook.uri),
        ]
          .filter((uri): uri is vscode.Uri => uri?.scheme === "file")
          .map((uri) => toRelative(uri.fsPath))
          .filter(
            (file): file is string => file !== undefined && controller.validateAccess(path.resolve(workspaceDir, file)),
          ),
      ),
    ].slice(0, 200)

    // Open tabs — text and notebook files only; exclude diffs and custom editors
    const openTabs = [...(await this.getOpenTabPaths(workspaceDir))].slice(0, 20)

    // Active file (also filtered through .kilocodeignore)
    const activeEditor = vscode.window.activeTextEditor
    const activeUri = activeEditor
      ? notebookUri(activeEditor.document.uri)
      : vscode.window.activeNotebookEditor?.notebook.uri
    const activeRel = activeUri ? toRelative(activeUri.fsPath) : undefined
    const activeFile = activeRel && activeUri && controller.validateAccess(activeUri.fsPath) ? activeRel : undefined

    // Shell
    const shell = vscode.env.shell || undefined

    return {
      ...(visibleFiles.length > 0 ? { visibleFiles } : {}),
      ...(openTabs.length > 0 ? { openTabs } : {}),
      ...(activeFile ? { activeFile } : {}),
      ...(shell ? { shell } : {}),
    }
  }

  /** Tell the webview which directory the active prompt now resolves against. */
  private postDirectory(directory = this.getWorkspaceDirectory()): void {
    this.postMessage({ type: "workspaceDirectoryChanged", directory })
  }

  /**
   * Directory a read-only or display path uses for a session.
   *
   * A session id that maps to more than one project has no single directory.
   * Display paths keep a value, so they use the workspace-root resolution with
   * a warning. Actions that change a session's state resolve through
   * {@link isAmbiguousSession} first and report the unresolved directory to the
   * webview.
   */
  private getWorkspaceDirectory(sessionId?: string): string {
    const routed = this.routeSessionDirectory(sessionId ?? undefined)
    // Ambiguous ids degrade to the legacy resolution instead of throwing: this
    // runs eagerly per webview message, where a throw would drop the message.
    if (routed === null)
      console.warn(`[Kilo New] KiloProvider: session ${sessionId} is ambiguous across projects, using workspace root`)
    if (routed) return routed
    return resolveWorkspaceDirectory({
      sessionID: sessionId,
      sessionDirectories: this.sessionDirectories,
      workspaceDirectory: this.getRootDirectory(),
    })
  }

  private getSessionDirectory(sessionId: string, session?: Session): string {
    const routed = this.routeSessionDirectory(sessionId)
    if (routed === null)
      console.warn(
        `[Kilo New] KiloProvider: session ${sessionId} is ambiguous across projects, using tracked directory`,
      )
    if (routed) return routed
    return this.sessionDirectories.get(sessionId) ?? session?.directory ?? this.getRootDirectory()
  }

  /**
   * Resolve a session directory through the Agent Manager route service.
   *
   * Returns the exact directory when the route service knows the id and it is
   * unambiguous (or a project qualifier disambiguates it). Returns `undefined`
   * when no route service is configured or the id is unknown — callers then
   * fall through to the legacy sessionDirectories/workspace-root path, which
   * preserves non-Agent-Manager behavior. Returns `null` when the id is
   * ambiguous and cannot be qualified: callers must NOT fall back to an
   * arbitrary root in that case, because doing so would silently target the
   * wrong project.
   */
  private routeSessionDirectory(sessionId: string | undefined): string | null | undefined {
    const routes = this.opts.routeService
    if (!routes || !sessionId) return undefined
    const exact = routes.trySessionDirectory(sessionId)
    if (exact) return exact
    if (routes.isSessionAmbiguous(sessionId)) {
      const qualifier = this.opts.projectQualifier?.()
      if (qualifier) {
        const ref: SessionRef = { projectId: qualifier.projectId, sessionId }
        const dir = routes.trySessionDirectoryFor(ref)
        if (dir) return dir
      }
      return null
    }
    return undefined
  }

  /**
   * Whether a raw session id resolves to no single project directory.
   *
   * Actions that change a session's state require a resolved directory, so
   * they check this first.
   */
  private isAmbiguousSession(sessionId?: string): boolean {
    return this.routeSessionDirectory(sessionId) === null
  }

  /** Report an unresolved session directory to the webview. */
  private postAmbiguousSession(sessionID: string): void {
    this.postMessage({
      type: "error",
      sessionID,
      message: SESSION_ROUTE_UNRESOLVED,
    })
  }

  private isCurrentProjectDirectory(directory: string): boolean {
    if (!this.opts.projectQualifier?.()) return true
    const dirs = [this.getRootDirectory(), ...(this.opts.worktreeDirectories?.() ?? [])]
    return dirs.some((dir) => sameDirectory(dir, directory))
  }

  private owned(sessionID: string, directory?: string): boolean {
    if (!directory || directory === "global") return false
    const route = this.routeSessionDirectory(sessionID)
    if (route === null) return false
    const owner =
      route ??
      this.owners.get(sessionID)?.dir ??
      (this.trackedSessionIds.has(sessionID) ? this.sessionDirectories.get(sessionID) : undefined)
    return owner !== undefined && sameDirectory(owner, directory)
  }

  // Activity events pass the directory gate for sessions this panel owns, so an inactive project's
  // sidebar row keeps a current state. The tracked-session check still applies to these events.
  private routed(event: ProviderEvent, directory?: string): boolean {
    if (!ACTIVITY_EVENTS.has(event.type)) return false
    const props = event.properties
    const sid = "sessionID" in props && typeof props.sessionID === "string" ? props.sessionID : undefined
    return sid !== undefined && this.owned(sid, directory)
  }

  private isCurrentProjectSession(sessionID: string): boolean {
    if (!this.opts.projectQualifier || !this.opts.routeService) return true
    if (this.isSessionRouteAmbiguous(sessionID)) return false
    const directory = this.opts.routeService.trySessionDirectory(sessionID)
    return !directory || this.isCurrentProjectDirectory(directory)
  }

  private refreshGitStatusFromPart(
    event: Extract<ProviderEvent, { type: "message.part.updated" }>,
    sessionID?: string,
  ) {
    void this.refreshGitStatusFromParts([event.properties.part], sessionID)
  }

  private async refreshGitStatusFromParts(parts: unknown[], sessionID?: string, recover = false): Promise<boolean> {
    const base = this.getWorkspaceDirectory(sessionID)
    const edits = editPaths(parts, base)
    if (!recover && edits.length === 0) return false

    const cached = sessionID ? this.sessionGitDirectories.get(sessionID) : undefined
    if (cached) {
      await this.refreshGitStatus(cached, sessionID)
      return true
    }

    const root = await this.resolveGitRoot(base)
    if (root) {
      await this.refreshGitStatus(root, sessionID)
      return true
    }

    const file = edits.find((item) => this.isCurrentProjectGitDirectory(item, sessionID))
    if (!file) return false
    await this.refreshGitStatus(path.dirname(file), sessionID)
    return sessionID ? this.sessionGitDirectories.has(sessionID) : true
  }

  private async recoverSessionGitStatus(parts: unknown[], sessionID: string, cursor?: string): Promise<void> {
    if (await this.refreshGitStatusFromParts(parts, sessionID, true)) return
    if (!cursor || !this.client || !this.trackedSessionIds.has(sessionID)) return
    if (this.sessionGitRecoveries.has(sessionID)) return
    this.sessionGitRecoveries.add(sessionID)

    const directory = this.getWorkspaceDirectory(sessionID)
    const history = await retry(() =>
      this.client!.session.messages({ sessionID, directory, limit: 0 }, { throwOnError: true }),
    ).catch((error: unknown) => {
      console.warn("[Kilo New] KiloProvider: Failed to recover session Git directory:", error)
      return undefined
    })
    if (!history) {
      this.sessionGitRecoveries.delete(sessionID)
      return
    }
    if (!this.trackedSessionIds.has(sessionID)) return
    await this.refreshGitStatusFromParts(
      history.data.flatMap((message) => message.parts),
      sessionID,
    )
  }

  private isCurrentProjectGitDirectory(directory: string, sessionID?: string): boolean {
    const roots = this.opts.projectQualifier?.()
      ? [this.getRootDirectory(), ...(this.opts.worktreeDirectories?.() ?? [])]
      : [this.getWorkspaceDirectory(sessionID)]
    return roots.some((root) => {
      const rel = path.relative(canonicalizePath(root), canonicalizePath(directory))
      return rel === "" || (!path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${path.sep}`))
    })
  }

  public async refreshGitStatus(directory = this.getWorkspaceDirectory(), sessionID?: string): Promise<void> {
    const client = this.client
    if (!client) return
    const active = !sessionID || sessionID === this.contextSessionID
    const revision = active ? ++this.gitStatusRevision : undefined
    const repo = await hasGit(client, directory)
    const root = await this.resolveGitRoot(directory)
    const found = repo || root !== undefined
    const target = root ?? directory
    if (found && sessionID && !this.sessionGitDirectories.has(sessionID)) {
      this.sessionGitDirectories.set(sessionID, target)
    }
    if (sessionID && sessionID !== this.contextSessionID) return
    if (revision === undefined || revision !== this.gitStatusRevision) return
    const changed = !this.cachedGitDirectory || !sameDirectory(this.cachedGitDirectory, target)
    if (changed) {
      this.cachedStats = null
      this.statsPoller?.stop()
      this.statsPoller = null
      this.statsGitOps?.dispose()
      this.statsGitOps = null
    }
    this.cachedGitDirectory = target
    this.cachedGitRepo = found
    this.postMessage({ type: "gitStatus", repo: found })
    if (found) {
      if (!this.statsPoller) this.startStatsPolling()
      return
    }
    this.statsPoller?.stop()
    this.statsGitOps?.dispose()
    this.statsPoller = null
    this.statsGitOps = null
  }

  private async resolveGitRoot(directory: string): Promise<string | undefined> {
    const git = this.statsGitOps ?? new GitOps({ log: () => {} })
    const root = await git.root(directory)
    if (!this.statsGitOps) git.dispose()
    return root
  }

  private getContextDirectory(): string {
    return resolveContextDirectory({
      currentSessionID: this.currentSession?.id,
      contextSessionID: this.contextSessionID,
      sessionDirectories: this.sessionDirectories,
      workspaceDirectory: this.getRootDirectory(),
    })
  }

  private getRootDirectory(): string {
    const override = this.opts.rootDirectory?.()
    if (override) return override
    const workspaceFolders = vscode.workspace.workspaceFolders
    if (workspaceFolders && workspaceFolders.length > 0) {
      return workspaceFolders[0]!.uri.fsPath
    }
    return process.cwd()
  }

  private trackDirectory(sessionId: string, dir: string) {
    // Agent Manager Local sessions must retain their explicit project root.
    // Removing same-root entries would silently retarget them after switching
    // the panel's active project.
    const route = this.dollarRoute(sessionId)
    this.sessionDirectories.set(sessionId, dir)
    this.changeDollarsRoute(sessionId, route)
  }

  private dollarRoute(sid: string, directory?: string): string | undefined {
    if (this.isAmbiguousSession(sid)) return
    const dir = this.getWorkspaceDirectory(sid)
    if (!dir) return
    if (directory && directory !== "global" && !sameDirectory(directory, dir)) return
    const route = path.resolve(dir)
    return JSON.stringify([
      this.connectionGeneration,
      this.costRouteRevision,
      this.opts.projectQualifier?.()?.projectId,
      process.platform === "win32" ? route.toLowerCase() : route,
    ])
  }

  private changeDollarsRoute(sid: string, route: string | undefined) {
    if (route === this.dollarRoute(sid)) return
    this.closeCostAlert(sid)
    this.costs.onSessionDeleted(sid)
    this.invalidateDollars(true)
  }

  private noteFollowup(answers: string[][], sessionID?: string) {
    const dir = this.getWorkspaceDirectory(sessionID)
    this.pendingFollowup = recordFollowup({ answers, dir, now: Date.now() }) ?? null
  }

  private matchesPendingFollowup(session: Session) {
    return matchFollowup({
      pending: this.pendingFollowup,
      dir: session.directory,
      now: Date.now(),
      parentID: session.parentID,
    })
  }

  private adoptPendingFollowup(session: Session) {
    const now = Date.now()
    const match = this.matchesPendingFollowup(session)
    if (!match) {
      if (
        this.pendingFollowup &&
        !matchFollowup({ pending: this.pendingFollowup, dir: this.pendingFollowup.dir, now })
      ) {
        this.pendingFollowup = null
      }
      return false
    }

    this.pendingFollowup = null
    this.trackDirectory(session.id, session.directory)
    for (const cb of this.followupListeners) cb(session, session.directory)
    this.registerSession(session, true)
    void this.handleLoadMessages(session.id)
    return true
  }

  private getProjectDirectory(sessionId?: string): string | undefined {
    return resolveProjectDirectory(this.projectDirectory, () => this.getWorkspaceDirectory(sessionId))
  }

  private _getHtmlForWebview(webview: vscode.Webview, sidebar = false): string {
    const bundle = this.opts.settingsPanel ? "settings" : "webview"
    const file = path.join(this.extensionUri.fsPath, "dist", "settings-preload.json")
    const preloads: string[] = this.opts.settingsPanel && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : []
    return buildWebviewHtml(webview, {
      // The rail follows the physical workbench edge. RTL text direction must not move it between chat and code.
      sidebar: sidebar
        ? vscode.workspace.getConfiguration("workbench").get("sideBar.location") === "right"
          ? "right"
          : "left"
        : undefined,
      scriptUri: webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "dist", `${bundle}.js`)),
      styleUri: webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "dist", `${bundle}.css`)),
      iconsBaseUri: webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "assets", "icons")),
      workerUri: webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "dist", "shiki-worker.js")),
      title: "Kilo Code",
      port: this.connectionService.getServerInfo()?.port,
      extraStyles: `.container { height: 100vh; }`,
      // Dedicated single-purpose panels (Settings, Profile, Sub-Agent Viewer)
      // never show the bar. Sidebar and "Open in Tab" only need it in Cursor —
      // VS Code's native toolbar (restored in package.json) works everywhere.
      topBar: this.opts.hideTopBar !== true && isCursorHost(),
      topBarSurface: this.opts.topBarSurface === "tab" ? "tab_title" : "sidebar_title",
      agentManagerSettings: this.opts.agentManagerSettings !== undefined,
      settings: this.opts.settingsPanel?.(),
      module: this.opts.settingsPanel !== undefined,
      preloads: preloads.map((file) => webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "dist", file))),
    })
  }

  private get migrationCtx(): MigrationContext {
    return {
      client: this.client,
      extensionContext: this.extensionContext,
      postMessage: (msg) => this.postMessage(msg),
      migrationCache: this.migrationCache,
      refreshSessions: () => this.refreshSessions(),
    }
  }

  // ── Worktree stats polling (sidebar diff badge) ──────────────────
  private setStatsVisible(visible: boolean): void {
    this.statsVisible = visible
    this.statsPoller?.setEnabled(visible)
    this.statsPoller?.setVisible(visible)
  }

  private startStatsPolling(): void {
    if (this.opts.disableStatsPolling) return
    this.statsPoller?.stop()
    this.statsGitOps?.dispose()
    const git = new GitOps({ log: () => {} })
    this.statsGitOps = git
    this.statsPoller = new GitStatsPoller({
      getWorktrees: () => [],
      getWorkspaceRoot: () => this.cachedGitDirectory ?? this.getWorkspaceDirectory(this.currentSession?.id),
      git,
      onStats: () => {},
      onLocalStats: (stats: LocalStats) => {
        const msg = {
          type: "worktreeStatsLoaded" as const,
          files: stats.files,
          additions: stats.additions,
          deletions: stats.deletions,
        }
        this.cachedStats = msg
        this.postMessage(msg)
      },
      log: () => {},
      hiddenIntervalMs: 60000,
    })
    this.setStatsVisible(this.statsVisible)
  }

  /**
   * Dispose of the provider and clean up subscriptions.
   * Does NOT kill the server — that's the connection service's job.
   */
  dispose(): void {
    // Same retirement path as Cancel: it registers any unnamed attempt so a new panel cannot overtake it.
    this.cancelLogin()
    this.opts.onHidden?.()
    if (this.opts.focusContext) {
      void vscode.commands.executeCommand("setContext", this.opts.focusContext, false)
    }
    this.setFocusTarget("other")
    this.latch?.dispose()
    this.latch = undefined
    this.catalogRetry.dispose()
    this.unsubscribeRemote?.()
    this.streams.focus(undefined)
    this.connectionService.unregisterVisible(this.instanceId)
    this.connectionService.unregisterAttached(this.instanceId)
    this.setStatsVisible(false)
    this.statsGitOps?.dispose()
    this.unsubscribeEvent?.()
    this.unsubscribeState?.()
    this.unsubscribeMcpAuth?.()
    this.unsubscribeMcpRemoval?.()
    this.unsubscribeNotificationDismiss?.()
    this.unsubscribeLanguageChange?.()
    this.unsubscribeProfileChange?.()
    this.unsubscribeProfileChange = null
    this.unsubscribeScope()
    this.unsubscribeEnrollmentChange?.()
    this.unsubscribeFavoritesChange?.()
    this.unsubscribeModelSelectorExpanded?.()
    this.unsubscribeClearPendingPrompts?.()
    this.unsubscribeDirectoryProvider?.()
    this.unsubscribeSandboxPreference?.()
    this.unsubscribeAcknowledged?.()
    this.viewStateDisposable?.dispose()
    this.visibilityDisposable?.dispose()
    this.webviewMessageDisposable?.dispose()
    this.indexingConfigDisposable?.dispose()
    this.chatConfigDisposable?.dispose()
    this.throughputConfigDisposable?.dispose()
    this.autoApprovalReasonConfigDisposable?.dispose()
    this.pushFixesConfigDisposable?.dispose()
    this.shortcutHintsConfigDisposable?.dispose()
    this.telemetryDisposable?.dispose()
    this.workspaceFoldersDisposable?.dispose()
    this.shortcutContextDisposable?.dispose()
    this.autoApproveBridge?.dispose()
    this.visibleTaskStreams.clear()
    this.inputs.dispose()
    this.streams.dispose()
    this.isWebviewReady = false
    this.webview = null
    // Release any waitForReady() awaiters so their callers don't hang after disposal.
    this.readyResolvers.splice(0).forEach((r) => r())
    this.promptRecoveryQueued = false
    clearNetworkWaits(this.trackedSessionIds)
    this.trackedSessionIds.clear()
    this.removedSessionIds.clear()
    this.openSessionIds.clear()
    this.syncedChildSessions.clear()
    this.adoptedChildSessions.clear()
    this.adoptions.clear()
    this.adoptionRequests.clear()
    this.taskToolSessions.clear()
    this.taskToolRequests.clear()
    this.taskToolPending.clear()
    this.syncRequests.clear()
    this.explicitSessionIds.clear()
    this.inspectorSessionIds.clear()
    this.draftSessions.clear()
    this.sessionDirectories.clear()
    this.owners.clear()
    this.anacondaDesktop.dispose()
    for (const controller of this.retryAbortControllers.values()) controller.abort()
    this.retryAbortControllers.clear()
    for (const controller of this.organizationSwitches.values()) controller.abort()
    this.organizationSwitches.clear()
    this.aborts.clear()
    this.requests.clear()
    this.epochs.clear()
    this.sessionStatusMap.clear()
    this.wakeupSessions.clear()
    for (const pending of this.ignoreControllers.values()) {
      void pending.then(
        (controller) => controller.dispose(),
        (err) => console.warn("[Kilo New] Failed to dispose ignore controller:", err),
      )
    }
    this.ignoreControllers.clear()
    disposeGitChangesTarget()
  }
}
