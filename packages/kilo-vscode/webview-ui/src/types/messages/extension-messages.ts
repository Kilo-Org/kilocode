import type { ProviderAuthAuthorization, ProviderAuthMethod, ProviderFailure } from "@kilocode/sdk/v2/client"
import type { DiffSourceCapabilities, DiffSourceDescriptor } from "../../../../src/diff/sources/types"
import type { PRComment, PRReactionContent } from "../../../agent-manager/pr/pr-types"
import type { PartBatch, PartRemove, PartUpdate } from "../../../../src/shared/stream-messages"
import type { MarketplaceItem, MarketplaceInstalledMetadata, MarketplaceRelevanceMetadata } from "../marketplace"
import type { ConnectionState, ServerInfo, SessionStatus } from "./connection"
import type { FileAttachment, Part, ToolPart } from "./parts"
import type {
  CloudSessionInfo,
  Message,
  MessageLoadMode,
  ProjectSessionInfo,
  SessionCloseReason,
  SessionDollarTarget,
  SessionInfo,
  SessionModelUsage,
  SessionUpdate,
} from "./sessions"
import type { AgentManagerSidebarTarget } from "./webview-messages"
import type { PermissionRequest } from "./permissions"
import type { AnacondaDesktopExtensionMessage } from "../../../../src/shared/anaconda-desktop-messages"
import type { BrowserFeedbackData, BrowserReference } from "../../../../src/shared/browser-feedback"
import type { BrowserCursor, BrowserFrame } from "../../../../src/shared/browser-stream"
import type { CodeContext } from "../../../../src/shared/code-context"
import type { PRMergeResult, PRReviewResult } from "../../../../src/shared/pr-comment-actions"

export type { BrowserReference } from "../../../../src/shared/browser-feedback"

export interface BackgroundJobsLoadedMessage {
  type: "backgroundJobsLoaded"
  sessionID: string
  requestID: string
  jobs: BackgroundJobInfo[]
  error?: string
}

export interface BackgroundJobInfo {
  id: string
  type: string
  title?: string
  status: "running" | "completed" | "error" | "cancelled"
  started_at: number
  completed_at?: number
  error?: string
  metadata?: {
    parentSessionId?: string
    sessionId?: string
    background?: boolean
  }
}
import type { QuestionRequest, SuggestionRequest, TodoItem } from "./questions"
import type { ManagedPolicySummary, ModelSelection, ModelUsageMap, Provider, ProviderAuthState } from "./providers"
import type { SpeechToTextModelDef } from "../../../../src/speech-to-text/models"
import type { AgentInfo, SkillInfo, SlashCommandInfo } from "./agents"
import type {
  BrowserSettings,
  Config,
  ConfigCollections,
  FeatureFlags,
  IndexingStatus,
  KiloEmbeddingModelCatalog,
} from "./config"
import type { WorkStyle, WorkStyleState } from "../../../../src/shared/work-style-presets"
import type { KilocodeNotification, ProfileData } from "./profile"
import type { ProviderUsageLoadedMessage } from "./provider-usage"
import type {
  AgentManagerApplyWorktreeDiffConflict,
  AgentManagerApplyWorktreeDiffStatus,
  AgentManagerCaffeinationMessage,
  BranchInfo,
  ContinueInWorktreeStatus,
  LocalGitStats,
  ManagedSessionState,
  PRStatus,
  ReviewCommentEntry,
  RunStatus,
  SectionState,
  TerminalDestination,
  TerminalFont,
  TerminalPlacement,
  WorktreeErrorCode,
  WorktreeFileDiff,
  WorktreeGitStats,
  WorktreeState,
} from "./agent-manager"
import type {
  MigrationCompleteMessage,
  MigrationDataMessage,
  MigrationProgressMessage,
  MigrationSessionProgressMessage,
} from "./migration"
import type { MemoryEventMessage, MemoryLoadedMessage, MemoryOperationResultMessage } from "./memory"
import type { SessionBoardLoadedMessage } from "./board"

// ============================================
// Messages FROM extension TO webview
// ============================================

export interface ReadyMessage {
  type: "ready"
  serverInfo?: ServerInfo
  extensionVersion?: string
  vscodeLanguage?: string
  languageOverride?: string
  fontSize?: number
  workspaceDirectory?: string
}

export interface FontSizeChangedMessage {
  type: "fontSizeChanged"
  fontSize: number
}

export interface GitStatusMessage {
  type: "gitStatus"
  repo: boolean
}

export interface WorkspaceDirectoryChangedMessage {
  type: "workspaceDirectoryChanged"
  directory: string
}

export interface WorkspaceScopeMessage {
  type: "workspaceScope"
  folder?: { name: string; path: string }
}

export interface LanguageChangedMessage {
  type: "languageChanged"
  locale: string
}

export interface ConnectionStateMessage {
  type: "connectionState"
  state: ConnectionState
  error?: string
  userMessage?: string
  userDetails?: string
}

export interface ErrorMessage {
  type: "error"
  message: string
  code?: string
  sessionID?: string
  projectId?: string
  worktreeId?: string
}

export interface SendMessageFailedMessage {
  type: "sendMessageFailed"
  error: string
  reason?: string
  text: string
  sessionID?: string
  draftID?: string
  messageID?: string
  files?: FileAttachment[]
  review?: import("../../../../src/shared/review-comments").ReviewMessageData
  browserFeedback?: BrowserFeedbackData
}

export interface SessionResumeResultMessage {
  type: "sessionResumeResult"
  sessionID: string
  requestID: string
  error?: string
}

export interface SessionCommandCompletedMessage {
  type: "sessionCommandCompleted"
  messageID: string
}

// Wire shape lives in src/shared/stream-messages.ts; narrow `part` to the
// webview's concrete union.
export type PartUpdatedMessage = PartUpdate<Part>
export type PartsUpdatedMessage = PartBatch<Part>
export type PartRemovedMessage = PartRemove

export interface SessionStatusMessage {
  type: "sessionStatus"
  sessionID: string
  status: SessionStatus
  // Retry fields (present when status === "retry")
  attempt?: number
  message?: string
  next?: number
}

export interface SessionWakeupMessage {
  type: "sessionWakeup"
  sessionID: string
  pending: number
}

export interface SessionTurnClosedMessage {
  type: "sessionTurnClosed"
  sessionID: string
  eventID: string
  reason: SessionCloseReason
  parentID?: string
}

export interface SessionErrorMessage {
  type: "sessionError"
  eventID: string
  sessionID?: string
  error?: { name: string; data?: Record<string, unknown> }
  phase?: "admission" | "execution"
}

export interface PermissionRequestMessage {
  type: "permissionRequest"
  permission: PermissionRequest
}

export interface PermissionResolvedMessage {
  type: "permissionResolved"
  permissionID: string
}

export interface PermissionErrorMessage {
  type: "permissionError"
  permissionID: string
  stale?: boolean
  /** User-facing reason, shown in place of the generic toast title. */
  message?: string
}

export interface TodoUpdatedMessage {
  type: "todoUpdated"
  sessionID: string
  items: TodoItem[]
}

export interface SessionCreatedMessage {
  type: "sessionCreated"
  projectId?: string
  session: SessionInfo
  draftID?: string
  activate?: boolean
}

export interface SessionForkedMessage {
  type: "sessionForked"
  projectId?: string
  sessionID: string
  forkedFromID: string
}

export interface SessionUpdatedMessage {
  type: "sessionUpdated"
  session: SessionUpdate
}

export interface SessionDeletedMessage {
  type: "sessionDeleted"
  sessionID: string
}

export interface MessageRemovedMessage {
  type: "messageRemoved"
  sessionID: string
  messageID: string
}

export interface DeleteMessageResultMessage {
  type: "deleteMessageResult"
  sessionID: string
  messageID: string
  requestID?: string
  success: boolean
}

export interface MessagesLoadedMessage {
  type: "messagesLoaded"
  sessionID: string
  messages: Message[]
  mode?: Exclude<MessageLoadMode, "focus">
  cursor?: string
  hasMore?: boolean
  since?: number
}

export interface SessionToolPartsLoadedMessage {
  type: "sessionToolPartsLoaded"
  sessionID: string
  parts: ToolPart[]
}

export interface SessionToolPartUpdatedMessage {
  type: "sessionToolPartUpdated"
  sessionID: string
  messageID: string
  part: ToolPart
}

export interface SessionToolPartRemovedMessage {
  type: "sessionToolPartRemoved"
  sessionID: string
  messageID: string
  partID: string
}

export interface SessionModelUsageLoadedMessage {
  type: "sessionModelUsageLoaded"
  sessionID: string
  requestID: string
  data?: SessionModelUsage
  dollarScope?: string
}

export type SessionDollarsLoadedMessage = SessionDollarTarget & {
  type: "sessionDollarsLoaded"
  requestID: string
  scope?: string
  route?: string
  data?: import("@kilocode/sdk/v2").SessionDollarVisibility
}

export interface SessionDollarsInvalidatedMessage {
  type: "sessionDollarsInvalidated"
  local?: true
  blocked?: boolean
}

export interface SessionModelUsageChangedMessage {
  type: "sessionModelUsageChanged"
  sessionID: string
}

export interface MessageCreatedMessage {
  type: "messageCreated"
  message: Message
}

export interface SessionsLoadedMessage {
  type: "sessionsLoaded"
  projectId?: string
  sessions: SessionInfo[]
  preserveSessionIds?: string[]
  append?: boolean
  hasMore?: boolean
}

export interface CloudSessionsLoadedMessage {
  type: "cloudSessionsLoaded"
  requestID: string
  sessions: CloudSessionInfo[]
  nextCursor: string | null
}

export type CloudSessionFailure =
  | "retryable"
  | "sign_in"
  | "reconnect"
  | "organization_auth"
  | "unsupported"
  | "denied"
  | "invalid"
  | "not_found"

export interface CloudSessionsFailedMessage {
  type: "cloudSessionsFailed"
  requestID: string
  failure: CloudSessionFailure
  reset?: true
}

export interface GitRemoteUrlLoadedMessage {
  type: "gitRemoteUrlLoaded"
  gitUrl: string | null
}

export interface CloudSessionDataLoadedMessage {
  type: "cloudSessionDataLoaded"
  cloudSessionId: string
  requestID: string
  scope: string
  title: string
  messages: Message[]
}

export interface CloudSessionImportedMessage {
  type: "cloudSessionImported"
  cloudSessionId: string
  session: SessionInfo
}

export interface CloudSessionImportFailedMessage {
  type: "cloudSessionImportFailed"
  cloudSessionId: string
  requestID?: string
  error: string
}

export interface OpenCloudSessionMessage {
  type: "openCloudSession"
  sessionId: string
}

export interface OpenSessionMessage {
  type: "openSession"
  sessionID: string
}

export interface SelectKiloModelMessage {
  type: "selectKiloModel"
  modelID?: string
  agent?: string
}

export interface ActionMessage {
  type: "action"
  action: string
}

/** Image attachment carried back into the prompt input when restoring a message. */
export interface RestoredImage {
  dataUrl: string
  mime: string
  filename?: string
}

export interface SetChatBoxMessage {
  type: "setChatBoxMessage"
  text: string
  /**
   * Exact relative paths of the file attachments carried by the restored
   * message, if known (e.g. when reverting to a message that had @mentions).
   * When present, PromptInput seeds these directly instead of re-deriving
   * candidate mentions from the text via regex, which cannot tell a complete
   * mention from a truncated prefix when the real path contains a space.
   */
  paths?: string[]
  /** Past chats referenced by the restored message, seeded the same way as paths. */
  sessions?: SessionSearchItem[]
  /**
   * Images attached to the restored message. Present means authoritative:
   * PromptInput replaces its current attachments with this list (an empty
   * array clears them); absent leaves current attachments untouched.
   */
  images?: RestoredImage[]
  review?: import("../../../../src/shared/review-comments").ReviewCommentEntry[]
  browser?: BrowserReference[]
}

export interface AppendChatBoxMessage {
  type: "appendChatBoxMessage"
  text: string
  browser?: BrowserReference
}

export interface AppendChatContextMessage {
  type: "appendChatContext"
  context: CodeContext
}

export interface AppendReviewCommentsMessage {
  type: "appendReviewComments"
  comments: ReviewCommentEntry[]
  autoSend?: boolean
  sessionID?: string
}

export interface DocumentResultMessage {
  type: "document.result"
  sessionId: string
  contextKey?: string
  file: string
  requestedFile?: string
  content?: string
  kind?: "text" | "image"
  mime?: string
  data?: string
  error?: string
}

export interface DocumentOpenMessage {
  type: "document.open"
  sessionId?: string
  contextKey: string
  file: string
  line?: number
  column?: number
}

export interface AppendReviewCommentsToTerminalMessage {
  type: "appendReviewCommentsToTerminal"
  comments: ReviewCommentEntry[]
  autoSend?: boolean
  targetTerminalId: string
}

export interface TriggerTaskMessage {
  type: "triggerTask"
  text: string
  /** Label for a prompt Kilo composed, such as an editor code action. */
  injectedTitle?: string
}

export interface ProfileDataMessage {
  type: "profileData"
  data: ProfileData | null
}

/**
 * What the latest profile read means when it returned no profile: Kilo rejected
 * the stored login, or the read could not complete. A later `profileData` clears it.
 */
export interface ProfileStatusMessage {
  type: "profileStatus"
  status: "expired" | "unavailable"
}

/**
 * Outcome of one `setOrganization` request, correlated by `requestID`.
 * `data` is the profile read after the attempt, when that read succeeded.
 */
export interface OrganizationSwitchResultMessage {
  type: "organizationSwitchResult"
  requestID: string
  organizationId: string | null
  ok: boolean
  data: ProfileData | null
  cancelled?: true
  reason?:
    | "denied"
    | "expired"
    | "account_mismatch"
    | "browser_unavailable"
    | "rate_limited"
    | "account_busy"
    | "revocation_pending"
  retryAfterSeconds?: number
  error?: string
}

/**
 * The browser or device challenge an organization switch waits on, for the `setOrganization` request `requestID`.
 * The host (or CLI for local browser flow) already opened the approval page; the webview shows status, Open Browser,
 * and Cancel (plus code and countdown for device flow) until the correlated result arrives.
 */
export type OrganizationSwitchChallengeMessage =
  | {
      type: "organizationSwitchChallenge"
      requestID: string
      organizationId: string | null
      kind: "device"
      url: string
      completeUrl?: string
      code: string
      /** Epoch milliseconds after which the code no longer works. */
      expiresAt: number
    }
  | {
      type: "organizationSwitchChallenge"
      requestID: string
      organizationId: string | null
      kind: "browser"
      url: string
    }

export interface DeviceAuthStartedMessage {
  type: "deviceAuthStarted"
  attemptID?: string
  code?: string
  verificationUrl: string
  expiresIn: number
  /** Set when this card belongs to Reconnect Kilo, so its copy stays about the existing account. */
  kind?: "reconnect"
}

export interface DeviceAuthCompleteMessage {
  type: "deviceAuthComplete"
}

export type DeviceAuthFailedMessage =
  | { type: "deviceAuthFailed"; error: string; reason?: string }
  | { type: "deviceAuthFailed"; retryAfterSeconds: number; reason?: string }

/**
 * The CLI verified no prior account and holds the fresh grant. The user must
 * approve the account it shows before anything is published.
 */
export interface ReconnectConfirmRequiredMessage {
  type: "reconnectConfirmRequired"
  attemptID: string
  account?: { email: string; name?: string }
  displayName?: string
  error?: string
}

export interface DeviceAuthCancelledMessage {
  type: "deviceAuthCancelled"
}

export interface NavigateMessage {
  type: "navigate"
  view: "newTask" | "marketplace" | "history" | "profile" | "settings" | "subAgentViewer"
  tab?: string
  subtab?: string
  focus?: string
  projectId?: string
}

export interface AgentManagerSettingsProject {
  id: string
  root: string
  label: string
  pinned: boolean
  missing: boolean
  defaultBaseBranch?: string
  defaultBranch?: string
  setupScriptPath?: string
}

export interface AgentManagerSettingsLoadedMessage {
  type: "agentManagerSettingsLoaded"
  projects: AgentManagerSettingsProject[]
  projectId?: string
  requestId: string
}

export interface AgentManagerSettingsBranchesLoadedMessage {
  type: "agentManagerSettingsBranchesLoaded"
  projectId: string
  branches: BranchInfo[]
  defaultBranch: string
  requestId: string
  error?: boolean
  configuredBaseBranch?: string
  setupScriptPath?: string
}

export interface IndexingStatusLoadedMessage {
  type: "indexingStatusLoaded"
  status: IndexingStatus
  projectId?: string
}

export interface IndexingSettingsLoadedMessage {
  type: "indexingSettingsLoaded"
  settings: {
    showButtonWhenDisabled: boolean
    consent: boolean
    projects: Array<{ id: string; root: string; label: string }>
    projectId?: string
  }
}

export interface ChatSettingsLoadedMessage {
  type: "chatSettingsLoaded"
  settings: {
    shiftTabCyclesVariant: boolean
    agentManagerSplash: boolean
    browserAutomation: boolean
    agentManagerBrowserOpenLinksIn: "external" | "integrated"
    workspaceTrusted: boolean
  }
}

export interface KiloEmbeddingModelsLoadedMessage {
  type: "kiloEmbeddingModelsLoaded"
  catalog: KiloEmbeddingModelCatalog
}

export interface ImageModelsLoadedMessage {
  type: "imageModelsLoaded"
  models: Array<{ id: string; name: string; description?: string }>
}

export interface SpeechToTextModelsLoadedMessage {
  type: "speechToTextModelsLoaded"
  models: SpeechToTextModelDef[]
  source: "gateway" | "custom"
  // Producer instance id. A new epoch means a restarted host, not a stale reply.
  epoch: string
  seq: number
}

export interface ProvidersLoadedMessage {
  type: "providersLoaded"
  providers: Record<string, Provider>
  connected: string[]
  defaults: Record<string, string>
  organizationId?: string | null
  ready?: boolean
  defaultSelection: ModelSelection
  authMethods: Record<string, ProviderAuthMethod[]>
  authStates: Record<string, ProviderAuthState>
  byokRestricted?: boolean
  /** Summary of the current permission policy so transient policy errors can clear when resolved. */
  policy?: ManagedPolicySummary
  /** The organization's Kilo catalog failed to load, so Kilo has no models to pick. */
  kiloUnavailable?: boolean
  /** Typed reasons providers failed to load, so the UI can explain why instead of hiding them. */
  failures?: ProviderFailure[]
  /** The provider read for this project failed, so the payload carries no provider data. */
  loadFailed?: boolean
}

export interface AgentsLoadedMessage {
  type: "agentsLoaded"
  agents: AgentInfo[]
  allAgents: AgentInfo[]
  defaultAgent: string
}

export interface SkillsLoadedMessage {
  type: "skillsLoaded"
  skills: SkillInfo[]
}

export interface CommandsLoadedMessage {
  type: "commandsLoaded"
  commands: SlashCommandInfo[]
}

export interface SpeechToTextResultMessage {
  type: "speechToTextResult"
  text: string
  requestId: string
}

export interface SpeechToTextStartedMessage {
  type: "speechToTextStarted"
  requestId: string
}

export interface SpeechToTextCancelledMessage {
  type: "speechToTextCancelled"
  requestId: string
}

export interface SpeechToTextErrorMessage {
  type: "speechToTextError"
  error: string
  code?: string
  requestId: string
}

export interface FileSearchItem {
  path: string
  type: "file" | "folder" | "opened-file"
  /**
   * Owning workspace folder name, set only when the workspace has more than one
   * folder. Entries outside the session's own project carry an absolute path and
   * are mention-only: they are never auto-attached, so the agent must Read them
   * under the normal external-directory permission check.
   */
  root?: string
  /**
   * Path within the owning folder, set only when `path` is absolute. The `@`
   * menu is ranked again in the webview, and scoring an absolute path there
   * would let the filesystem prefix match every entry under that folder.
   */
  relative?: string
}

export interface FileSearchResultMessage {
  type: "fileSearchResult"
  paths: string[]
  items?: FileSearchItem[]
  dir: string
  requestId: string
}

export interface SessionSearchItem {
  id: string
  title: string
  updated: number
  /** Name of the worktree the session runs in, when listed across the worktree family. */
  worktreeName?: string
}

export interface SessionSearchResultMessage {
  type: "sessionSearchResult"
  sessions: SessionSearchItem[]
  requestId: string
}

export interface FilePickerResultMessage {
  type: "filePickerResult"
  path: string
  requestId: string
}

export interface TerminalContextResultMessage {
  type: "terminalContextResult"
  requestId: string
  content: string
  truncated?: boolean
}

export interface TerminalContextErrorMessage {
  type: "terminalContextError"
  requestId: string
  error: string
}

export interface GitChangesContextResultMessage {
  type: "gitChangesContextResult"
  requestId: string
  content: string
  truncated?: boolean
}

export interface GitChangesContextErrorMessage {
  type: "gitChangesContextError"
  requestId: string
  error: string
}

export interface QuestionRequestMessage {
  type: "questionRequest"
  question: QuestionRequest
}

export interface QuestionResolvedMessage {
  type: "questionResolved"
  requestID: string
}

export interface QuestionErrorMessage {
  type: "questionError"
  requestID: string
}

export interface SessionCostAlertMessage {
  type: "sessionCostAlert"
  sessionID: string
  alertID: string
  route?: string
  limit: number
  cost: string
}

export interface SessionCostAlertResolvedMessage {
  type: "sessionCostAlertResolved"
  sessionID: string
  alertID: string
}

export interface SuggestionRequestMessage {
  type: "suggestionRequest"
  suggestion: SuggestionRequest
}

export interface SuggestionResolvedMessage {
  type: "suggestionResolved"
  requestID: string
}

export interface SuggestionErrorMessage {
  type: "suggestionError"
  requestID: string
}

export interface BrowserSettingsLoadedMessage {
  type: "browserSettingsLoaded"
  settings: BrowserSettings
}

export interface ClaudeCompatSettingLoadedMessage {
  type: "claudeCompatSettingLoaded"
  enabled: boolean
}

export interface ExtensionSettings {
  maxCost?: number
  claudeMigration?: boolean
  conversationPromptHistory?: boolean
  [key: string]: unknown
}

export interface SettingsConfigBinding {
  id: string
  scope: "global" | "project"
  target: {
    scope: "global" | "project"
    path: string
    revision: string
    exists: boolean
    writable: boolean
    raw: Record<string, unknown>
  }
  project?: { id: string; root: string; generation: number; pinned: boolean }
}

export interface ConfigLoadedMessage {
  type: "configLoaded"
  config: Config
  /** Raw primary global config file — the file a settings write targets. */
  globalConfig?: Config
  /** Merged global scope: every global config file combined. */
  mergedGlobalConfig?: Config
  /** Home directory of the machine that runs the rules; a config entry may start with ~ or $HOME. */
  homeDir?: string
  projectConfig?: Config
  /** Merged workspace scope from the overlay, every project file combined. */
  workspaceConfig?: Config
  bindings?: { global?: SettingsConfigBinding; project?: SettingsConfigBinding }
  collections?: ConfigCollections
  settings?: ExtensionSettings
  features: FeatureFlags
}

export interface ConfigUpdatedMessage {
  type: "configUpdated"
  config: Config
  /** Raw primary global config file — the file a settings write targets. */
  globalConfig?: Config
  /** Merged global scope: every global config file combined. */
  mergedGlobalConfig?: Config
  /** Home directory of the machine that runs the rules; a config entry may start with ~ or $HOME. */
  homeDir?: string
  projectConfig?: Config
  /** Merged workspace scope from the overlay, every project file combined. */
  workspaceConfig?: Config
  bindings?: { global?: SettingsConfigBinding; project?: SettingsConfigBinding }
  collections?: ConfigCollections
  settings?: ExtensionSettings
  features: FeatureFlags
  /** The `requestId` of the request this answers, when the request carried one. */
  requestId?: string
}

export interface ConfigUpdateFailedMessage {
  type: "configUpdateFailed"
  message: string
  details?: string
  completedScopes?: Array<"global" | "project">
  config?: Config
  /** Raw primary global config file — the file a settings write targets. */
  globalConfig?: Config
  /** Merged global scope: every global config file combined. */
  mergedGlobalConfig?: Config
  /** Home directory of the machine that runs the rules; a config entry may start with ~ or $HOME. */
  homeDir?: string
  projectConfig?: Config
  bindings?: { global?: SettingsConfigBinding; project?: SettingsConfigBinding }
  /** The `requestId` of the request this answers, when the request carried one. */
  requestId?: string
}

export interface ConfigBindingExpiredMessage {
  type: "configBindingExpired"
  reason: "project-changed" | "reconnected"
}

export interface GlobalConfigLoadedMessage {
  type: "globalConfigLoaded"
  config: Config
}

export interface NotificationSettingsLoadedMessage {
  type: "notificationSettingsLoaded"
  settings: {
    attentionEnabled: boolean
    attentionNotifications: boolean
    attentionOSNotifications: boolean
    attentionSound: string
    osNotificationsAvailable: boolean
  }
}

export interface OSNotificationTestResultMessage {
  type: "osNotificationTestResult"
  ok: boolean
  error?: string
}

export interface TimelineSettingLoadedMessage {
  type: "timelineSettingLoaded"
  visible: boolean
}

export interface AutoCleanupLastResult {
  at: number
  scanned: number
  deleted: number
  skippedActive: number
  failed: number
  durationMs: number
  cancelled?: boolean
  reclaimedBytes?: number
}

export interface AutoCleanupStateLoadedMessage {
  type: "autoCleanupStateLoaded"
  last: AutoCleanupLastResult | null
  requestID?: string
  pending?: boolean
  error?: "status" | "timeout" | "run"
  progress?: {
    phase: "scanning" | "deleting" | "cancelling"
    total: number
    processed: number
    deleted: number
    failed: number
    skippedActive: number
  }
}

export interface ThroughputSettingLoadedMessage {
  type: "throughputSettingLoaded"
  visible: boolean
}

export interface AutoApprovalReasonSettingLoadedMessage {
  type: "autoApprovalReasonSettingLoaded"
  visible: boolean
}

export interface PushFixesSettingLoadedMessage {
  type: "pushFixesSettingLoaded"
  enabled: boolean
}

export interface ShortcutHintsSettingLoadedMessage {
  type: "shortcutHintsSettingLoaded"
  visible: boolean
}

/** Shortcut labels (user keybindings applied) and editor state for prompt hints. */
export interface ShortcutContextMessage {
  type: "shortcutContext"
  bindings: Record<string, string>
  /** The active text editor has selected text. */
  selection: boolean
}

export interface WorkStyleLoadedMessage {
  type: "workStyleLoaded"
  style: WorkStyleState
}

export interface WorkStyleAppliedMessage {
  type: "workStyleApplied"
  style: WorkStyle
}

export interface WorkStyleApplyFailedMessage {
  type: "workStyleApplyFailed"
  message: string
  rollbackFailed: boolean
}

/** The host stored a setting written with `updateSetting`. `key` is the write key as sent. */
export interface SettingUpdatedMessage {
  type: "settingUpdated"
  key: string
  value: unknown
  /** The `writeId` of the request this answers, when the request carried one. */
  writeId?: string
}

/** The host rejected a setting written with `updateSetting`. `key` is the write key as sent. */
export interface SettingUpdateFailedMessage {
  type: "settingUpdateFailed"
  key: string
  message: string
  details?: string
  /** The `writeId` of the request this answers, when the request carried one. */
  writeId?: string
}

export interface NotificationsLoadedMessage {
  type: "notificationsLoaded"
  notifications: KilocodeNotification[]
  dismissedIds: string[]
}

// Agent Manager repo info (current branch of the main workspace)
export interface AgentManagerRepoInfoMessage {
  type: "agentManager.repoInfo"
  branch: string
  defaultBranch?: string
  projectId?: string
}

// Agent Manager worktree setup progress
export interface AgentManagerWorktreeSetupMessage {
  type: "agentManager.worktreeSetup"
  /** Owning project; absent in single-project mode. */
  projectId?: string
  status: "creating" | "starting" | "ready" | "error"
  message: string
  sessionId?: string
  branch?: string
  worktreeId?: string
  errorCode?: WorktreeErrorCode
}

// Agent Manager session added to an existing worktree (no setup overlay needed)
export interface AgentManagerSessionAddedMessage {
  type: "agentManager.sessionAdded"
  projectId?: string
  sessionId: string
  worktreeId: string
}

// Agent Manager session forked from an existing session
export interface AgentManagerSessionForkedMessage {
  type: "agentManager.sessionForked"
  projectId?: string
  sessionId: string
  forkedFromId: string
  worktreeId?: string
}

export interface AgentManagerWorktreeActivityMessage {
  type: "agentManager.worktreeActivity"
  active: string[]
}

export interface AgentManagerSessionClosedMessage {
  type: "agentManager.sessionClosed"
  projectId?: string
  sessionId: string
}

export interface AgentManagerWorktreeDeletedMessage {
  type: "agentManager.worktreeDeleted"
  projectId: string
  worktreeId: string
}

// Full state push from extension to webview
export interface AgentManagerStateMessage {
  type: "agentManager.state"
  worktrees: WorktreeState[]
  sessions: ManagedSessionState[]
  sections?: SectionState[]
  staleWorktreeIds?: string[]
  /** Why each unhealthy worktree is unhealthy; healthy worktrees are omitted. */
  worktreeHealth?: Record<string, "absent-restorable" | "absent-gone" | "unregistered" | "unavailable">
  /**
   * Directories under `.kilo/worktrees/` that no worktree claims.
   *
   * `broken` still holds a git checkout, so it can contain work that exists nowhere else; `leftover`
   * is a bare directory. The notice says which, because the two do not deserve the same warning.
   *
   * `sized` is set once the size pass is done with a folder; without `bytes` it means the folder
   * could not be measured, which is how the UI knows to stop saying it is still calculating.
   */
  orphanDirectories?: { path: string; kind: "broken" | "leftover"; bytes?: number; sized?: boolean }[]
  tabOrder?: Record<string, string[]>
  pinnedTabs?: Record<string, string[]>
  worktreeOrder?: string[]
  sessionsCollapsed?: boolean
  sidebarCollapsed?: boolean
  reviewDiffStyle?: "unified" | "split"
  reviewMarkdownRender?: boolean
  isGitRepo?: boolean
  defaultBaseBranch?: string
  runStatuses?: RunStatus[]
  runScriptConfigured?: boolean
  runScriptPath?: string
  /** Owning project for this state payload. Absent in legacy single-project payloads. */
  projectId?: string
  /** Last selected sidebar target for seamless project-switch restore. */
  activeTarget?: AgentManagerSidebarTarget
  terminalDestination?: TerminalDestination
  terminalFont?: TerminalFont
  browserAutomation?: boolean
  restricted?: boolean
}

// A registered Agent Manager project as shown in the sidebar
export interface AgentProjectSnapshot {
  id: string
  root: string
  label: string
  pinned: boolean
  active: boolean
  expanded: boolean
  initialized: boolean
  missing: boolean
  avatar?: string
}

// Project catalog push from extension to webview
export interface AgentManagerProjectsMessage {
  type: "agentManager.projects"
  projects: AgentProjectSnapshot[]
}

// Default (or picked) parent folder for the new-project dialog
export interface AgentManagerProjectParentMessage {
  type: "agentManager.projectParent"
  /** Omitted when the user cancelled the native folder picker. */
  parent?: string
}

export interface AgentManagerSelectionActivatedMessage {
  type: "agentManager.selectionActivated"
  target: AgentManagerSidebarTarget
}

/** Host request to select a managed session and scroll its chat to the latest message. */
export interface AgentManagerRevealSessionMessage {
  type: "agentManager.revealSession"
  projectId: string
  /** Absent when the session lives in the project's Local tabs. */
  worktreeId?: string
  sessionId: string
}

export interface AgentManagerProjectSessionsMessage {
  type: "agentManager.projectSessions"
  projectId: string
  sessions: ProjectSessionInfo[]
}

// ---------------------------------------------------------------------------
// Agent Manager terminal messages
// ---------------------------------------------------------------------------

export interface AgentManagerTerminalCreatedMessage {
  type: "agentManager.terminal.created"
  /** Logical terminal id selected by the webview before PTY startup.
   *  Deliberately not named `requestId`: that field name is the generic
   *  webview request/response correlation channel. */
  createId: string
  placement: TerminalPlacement
  /** null for LOCAL, worktree id otherwise */
  worktreeId: string | null
  /** Project that owns the create; the webview namespaces its per-project
   *  terminal state with it (mirrors `ScriptTerminalView.projectId`). */
  projectId?: string
  terminalId: string
  title: string
  wsUrl: string
  font: TerminalFont
}

export interface AgentManagerTerminalRestartedMessage {
  type: "agentManager.terminal.restarted"
  terminalId: string
  wsUrl: string
}

export interface AgentManagerTerminalFontChangedMessage {
  type: "agentManager.terminal.fontChanged"
  font: TerminalFont
}

export interface AgentManagerTerminalClosedMessage {
  type: "agentManager.terminal.closed"
  terminalId: string
}

export interface AgentManagerTerminalErrorMessage {
  type: "agentManager.terminal.error"
  terminalId?: string
  /** Set when the error answers a specific create request. */
  createId?: string
  message: string
}

export interface AgentManagerTerminalDestinationChangedMessage {
  type: "agentManager.terminal.destinationChanged"
  destination: TerminalDestination
}

/** Provider-owned script terminal (Run/Setup). Full snapshots replace only these terminal kinds. */
export type ScriptTerminalKind = "run" | "setup"

export interface ScriptTerminalView {
  terminalId: string
  /** Owning project; absent in single-project mode. */
  projectId?: string
  /** null for LOCAL, worktree id otherwise */
  worktreeId: string | null
  kind: ScriptTerminalKind
  title: "Run" | "Setup"
  wsUrl: string
  state: "running" | "stopping" | "exited" | "failed"
  exitCode?: number
  font: TerminalFont
}

export interface AgentManagerScriptTerminalsMessage {
  type: "agentManager.scriptTerminals"
  terminals: ScriptTerminalView[]
}

export interface AgentManagerRunStatusMessage extends RunStatus {
  type: "agentManager.runStatus"
}

// Resolved keybindings for agent manager actions
export interface AgentManagerKeybindingsMessage {
  type: "agentManager.keybindings"
  bindings: Record<string, string>
}

export interface AutoApproveStateMessage {
  type: "autoApproveState"
  active: boolean
  sessionID?: string
  blocked?: "managed" | "unavailable"
  unrestricted?: boolean
}

export interface SandboxStatusMessage {
  type: "sandboxStatus"
  sessionID: string
  enabled: boolean
  available: boolean
  reason?: string
  version: number
  directory: string
  revision: number
  requestID?: string
}

export interface SandboxDefaultStatusMessage {
  type: "sandboxDefaultStatus"
  desired: boolean
  enabled: boolean
  available: boolean
  reason?: string
  revision: number
  requestID?: string
}

export interface SandboxStatusErrorMessage {
  type: "sandboxStatusError"
  sessionID: string
  directory: string
  message: string
  revision: number
  requestID?: string
}

// Multi-version creation progress (extension → webview)
export interface AgentManagerMultiVersionProgressMessage {
  type: "agentManager.multiVersionProgress"
  /** Owning project; absent in single-project mode. */
  projectId?: string
  status: "creating" | "done"
  total: number
  completed: number
  groupId?: string
}

// Stored variant selections loaded from extension globalState (extension → webview)
export interface VariantsLoadedMessage {
  type: "variantsLoaded"
  variants: Record<string, string>
}

export interface RecentsLoadedMessage {
  type: "recentsLoaded"
  recents: ModelSelection[]
}

export interface ModelUsageLoadedMessage {
  type: "modelUsageLoaded"
  usage: ModelUsageMap
}

// Persisted model-selector expand/collapse preference (extension → webview)
export interface ModelSelectorExpandedLoadedMessage {
  type: "modelSelectorExpandedLoaded"
  value: boolean
}

export interface FavoritesLoadedMessage {
  type: "favoritesLoaded"
  favorites: ModelSelection[]
}

export interface AgentManagerBranchesMessage {
  type: "agentManager.branches"
  projectId?: string
  branches: BranchInfo[]
  defaultBranch: string
}

// Agent Manager Import tab: result feedback (extension → webview)
export interface AgentManagerImportResultMessage {
  type: "agentManager.importResult"
  projectId?: string
  success: boolean
  message: string
  errorCode?: WorktreeErrorCode
}

// Agent Manager: Diff data push (extension → webview)
export interface AgentManagerWorktreeDiffMessage {
  type: "agentManager.worktreeDiff"
  projectId?: string
  sessionId: string
  diffs: WorktreeFileDiff[]
}

export interface AgentManagerWorktreeDiffFileMessage {
  type: "agentManager.worktreeDiffFile"
  projectId?: string
  sessionId: string
  file: string
  diff: WorktreeFileDiff | null
}

export interface AgentManagerDocumentMessage {
  type: "agentManager.document"
  sessionId: string
  contextKey?: string
  file: string
  requestedFile?: string
  content?: string
  kind?: "text" | "image"
  mime?: string
  data?: string
  error?: string
}

// Agent Manager: Diff loading state (extension → webview)
export interface AgentManagerWorktreeDiffLoadingMessage {
  type: "agentManager.worktreeDiffLoading"
  projectId?: string
  sessionId: string
  loading: boolean
  reset?: boolean
}

// Agent Manager: Source-level diff notice (extension → webview)
export interface AgentManagerWorktreeDiffNoticeMessage {
  type: "agentManager.worktreeDiffNotice"
  projectId?: string
  sessionId: string
  notice?: DiffViewerNotice
}

export interface AgentManagerApplyWorktreeDiffResultMessage {
  type: "agentManager.applyWorktreeDiffResult"
  projectId?: string
  worktreeId: string
  status: AgentManagerApplyWorktreeDiffStatus
  message: string
  conflicts?: AgentManagerApplyWorktreeDiffConflict[]
}

// Agent Manager: Revert single file result (extension → webview)
export interface AgentManagerRevertWorktreeFileResultMessage {
  type: "agentManager.revertWorktreeFileResult"
  projectId?: string
  sessionId: string
  file: string
  status: "success" | "error"
  message: string
}

// Agent Manager: Branch picker data for a diff context (extension → webview)
export interface AgentManagerDiffBranchesMessage {
  type: "agentManager.diffBranches"
  projectId?: string
  sessionId: string
  branches: BranchInfo[]
  defaultBranch: string
  autoBase?: string
  currentBase?: string
  isAuto: boolean
  currentBranch?: string
}

// Agent Manager: Worktree git stats push (extension → webview)
export interface AgentManagerWorktreeStatsMessage {
  type: "agentManager.worktreeStats"
  /** Owning project; absent in single-project mode. */
  projectId?: string
  stats: WorktreeGitStats[]
}

// Agent Manager: Local workspace git stats push (extension → webview)
export interface AgentManagerLocalStatsMessage {
  type: "agentManager.localStats"
  /** Owning project; absent in single-project mode. */
  projectId?: string
  stats: LocalGitStats
}

// Agent Manager: PR status push (extension → webview)
export interface AgentManagerPRStatusMessage {
  type: "agentManager.prStatus"
  /** Owning project; absent in single-project mode. */
  projectId?: string
  worktreeId: string
  pr: PRStatus | null
  error?: "gh_missing" | "gh_auth" | "fetch_failed"
}

export interface AgentManagerPRErrorMessage {
  type: "agentManager.prError"
  projectId?: string
  error: "gh_missing" | "gh_auth" | "fetch_failed"
}

export interface AgentManagerCommentReactionResultMessage {
  type: "agentManager.commentReactionResult"
  projectId?: string
  worktreeId: string
  commentId: string
  reaction: PRReactionContent
  add: boolean
  success: boolean
  error?: string
}

// Sidebar: Live worktree diff stats (extension → webview)
export interface WorktreeStatsLoadedMessage {
  type: "worktreeStatsLoaded"
  files: number
  additions: number
  deletions: number
}

// Set the model for a session (extension → webview, used during multi-version creation)
export interface AgentManagerSetSessionModelMessage {
  type: "agentManager.setSessionModel"
  /** Owning project; absent in single-project mode. */
  projectId?: string
  sessionId: string
  providerID: string
  modelID: string
}

// Request webview to send initial prompt to a newly created session (extension → webview)
export interface AgentManagerSendInitialMessage {
  type: "agentManager.sendInitialMessage"
  /** Owning project; absent in single-project mode. */
  projectId?: string
  sessionId: string
  worktreeId: string
  text?: string
  /** When set, run a slash command instead of sending the text as a prompt. */
  command?: string
  arguments?: string
  providerID?: string
  modelID?: string
  agent?: string
  variant?: string
  files?: Array<{ mime: string; url: string }>
  browserFeedback?: BrowserFeedbackData
}

// Enhance prompt result (extension → webview)
export interface EnhancePromptResultMessage {
  type: "enhancePromptResult"
  text: string
  requestId: string
}

// Enhance prompt error (extension → webview)
export interface EnhancePromptErrorMessage {
  type: "enhancePromptError"
  error: string
  requestId: string
}

// Sub-agent viewer: open a child session in read-only mode (extension → webview)
export interface ViewSubAgentSessionMessage {
  type: "viewSubAgentSession"
  sessionID: string
}

export interface DiffViewerContextMessage {
  type: "diffViewer.context"
  key: string
}

export interface DiffViewerPRCommentsMessage {
  type: "diffViewer.prComments"
  comments: PRComment[]
  target?: import("../../../../src/shared/pr-comment-actions").PRTarget
  threads?: string[]
}

export interface DiffViewerFocusCommentMessage {
  type: "diffViewer.focusComment"
  id: string
  file: string
}

export interface DiffViewerDiffsMessage {
  type: "diffViewer.diffs"
  diffs: WorktreeFileDiff[]
}

export interface DiffViewerLoadingMessage {
  type: "diffViewer.loading"
  loading: boolean
}

export interface DiffViewerRevertFileResultMessage {
  type: "diffViewer.revertFileResult"
  file: string
  status: "success" | "error"
  message: string
}

export interface DiffViewerDiffFileMessage {
  type: "diffViewer.diffFile"
  file: string
  diff: WorktreeFileDiff | null
}

export interface DiffViewerMarkdownRenderMessage {
  type: "diffViewer.markdownRender"
  render: boolean
}

export interface DiffViewerInitialDiffStyleMessage {
  type: "diffViewer.initialDiffStyle"
  style: "unified" | "split"
}

export interface DiffViewerInitialFileMessage {
  type: "diffViewer.initialFile"
  file?: string
}

export interface DiffViewerInitialMarkdownMessage {
  type: "diffViewer.initialMarkdown"
  render: boolean
}

export interface SetAvailableSourcesMessage {
  type: "setAvailableSources"
  descriptors: DiffSourceDescriptor[]
  currentId: string
}

export interface DiffViewerCapabilitiesMessage {
  type: "diffViewer.capabilities"
  capabilities: DiffSourceCapabilities
}

/**
 * Well-known notice kinds surfaced by a diff source. The webview maps these
 * to translated user-facing messages. `undefined` clears any active notice.
 */
export type DiffViewerNotice = "snapshots-disabled"

export interface DiffViewerNoticeMessage {
  type: "diffViewer.notice"
  notice: DiffViewerNotice | undefined
}

/**
 * Branch list and current base state for the workspace source's base picker.
 * Sent in response to `diffViewer.requestBranches`. `currentBase` is the
 * active base (override when set, otherwise `autoBase`); `isAuto` is true
 * when no override is active.
 */
export interface DiffViewerBranchesLoadedMessage {
  type: "diffViewer.branches"
  branches: BranchInfo[]
  defaultBranch: string
  autoBase: string | undefined
  currentBase: string | undefined
  isAuto: boolean
  currentBranch: string | undefined
}

export interface ClearPendingPromptsMessage {
  type: "clearPendingPrompts"
}

export interface ExtensionDataReadyMessage {
  type: "extensionDataReady"
}

export interface TelemetryStateMessage {
  type: "telemetryState"
  enabled: boolean
}

export interface TelemetryLevelResultMessage {
  type: "telemetryLevelResult"
  ok: boolean
  enabled?: boolean
}

// ============================================
// Marketplace Messages
// ============================================

export interface MarketplaceDataMessage {
  type: "marketplaceData"
  marketplaceItems: MarketplaceItem[]
  marketplaceInstalledMetadata: MarketplaceInstalledMetadata
  marketplaceRelevance: MarketplaceRelevanceMetadata
  errors?: string[]
  showAgentMigrationBanner?: boolean
}

export interface MarketplaceInstallResultMessage {
  type: "marketplaceInstallResult"
  success: boolean
  slug: string
  error?: string
  filePath?: string
  filePaths?: string[]
  /** True when the installed MCP server reports `needs_auth` right after install (success only). */
  needsAuth?: boolean
}

export interface OpenInstallModalMessage {
  type: "openInstallModal"
  mpItem: MarketplaceItem
}

export interface FocusMarketplaceItemMessage {
  type: "focusMarketplaceItem"
  mpItem: MarketplaceItem
}

export interface ResetMarketplaceFiltersMessage {
  type: "resetMarketplaceFilters"
}

export interface MarketplaceRemoveResultMessage {
  type: "marketplaceRemoveResult"
  success: boolean
  slug: string
  error?: string
}

export interface ProviderOAuthReadyMessage {
  type: "providerOAuthReady"
  requestId: string
  providerID: string
  authorization: ProviderAuthAuthorization
}

export interface ProviderConnectedMessage {
  type: "providerConnected"
  requestId: string
  providerID: string
}

export interface ProviderDisconnectedMessage {
  type: "providerDisconnected"
  requestId: string
  providerID: string
}

export interface ProviderActionErrorMessage {
  type: "providerActionError"
  requestId: string
  providerID: string
  action: "authorize" | "connect" | "disconnect"
  message: string
}

export interface CustomProviderModelsFetchedMessage {
  type: "customProviderModelsFetched"
  requestId: string
  models?: Array<{ id: string; name: string }>
  error?: string
  /** True when error was HTTP 401/403 — hints the user to check their API key */
  auth?: boolean
}

export interface McpStatusEntry {
  status: "connected" | "disabled" | "failed" | "needs_auth" | "needs_client_registration"
  error?: string
}

export interface McpStatusLoadedMessage {
  type: "mcpStatusLoaded"
  status: Record<string, McpStatusEntry>
}

/** The status tags an MCP sign-in attempt can resolve to: the CLI's `McpStatus` tags, plus client-synthesized `cancelled`/`timeout` and HTTP-derived `unsupported`/`not_found`. */
export type McpAuthStatus =
  | "connected"
  | "failed"
  | "cancelled"
  | "timeout"
  | "unsupported"
  | "not_found"
  | "disabled"
  | "needs_auth"
  | "needs_client_registration"

export interface McpAuthStateMessage {
  type: "mcpAuthState"
  directory: string
  needsAuth: string[]
  busy: string[]
}

export interface McpAuthResultMessage {
  type: "mcpAuthResult"
  name: string
  status: McpAuthStatus
  error?: string
}

export interface McpBundle {
  id: string
  scope: "project" | "global"
  skills: string[]
}

export interface McpBundlesMessage {
  type: "mcpBundles"
  bundles: McpBundle[]
}

export interface McpRemovedMessage {
  type: "mcpRemoved"
  name: string
}

export interface McpInstalledMessage {
  type: "mcpInstalled"
  name: string
}

export interface McpRemovalStateMessage {
  type: "mcpRemovalState"
  name: string
  removing: boolean
}

export interface AgentBehaviourInvalidatedMessage {
  type: "agentBehaviourInvalidated"
}

// Continue in Worktree: progress updates (extension → webview)
export interface ContinueInWorktreeProgressMessage {
  type: "continueInWorktreeProgress"
  status: ContinueInWorktreeStatus
  detail?: string
  error?: string
}

export interface RemoteStatusMessage {
  type: "remoteStatus"
  enabled: boolean
  connected: boolean
}

export interface ValidateFilesResultMessage {
  type: "validateFilesResult"
  id: string
  existing: string[]
}

export interface ClipboardWriteResultMessage {
  type: "clipboardWriteResult"
  id: string
  ok: boolean
  error?: string
}

export interface AgentManagerFocusContextRequestedMessage {
  type: "agentManager.focusContextRequested"
}

export interface AgentManagerBrowserStateMessage {
  type: "agentManager.browserState"
  browserId: string
  projectId?: string
  sessionId: string
  navigation?: number
  status: "starting" | "ready" | "loading" | "error" | "closed"
  inspecting?: boolean
  url?: string
  title?: string
  errors: number
  logs?: string[]
  error?: string
  missing?: "chrome" | "chromium"
  frameError?: string
  back?: boolean
  forward?: boolean
}

/** Sent once per editor-tab browser panel with its bound session and feature flag. */
export interface BrowserTabScopeMessage {
  type: "browserTab.scope"
  sessionId: string
  browserAutomation: boolean
}

export type BrowserTabStateMessage = Omit<AgentManagerBrowserStateMessage, "type"> & { type: "browserTab.state" }

export type BrowserTabInspectionMessage = Omit<AgentManagerBrowserInspectionMessage, "type"> & {
  type: "browserTab.inspection"
}

export type BrowserTabDevtoolsMessage = Omit<AgentManagerBrowserDevtoolsMessage, "type"> & {
  type: "browserTab.devtools"
}

export interface BrowserTabFrameMessage extends BrowserFrame {
  type: "browserTab.frame"
  sessionId: string
}

interface BrowserTabCursorMessage extends BrowserCursor {
  type: "browserTab.cursor"
  sessionId: string
}

export interface AgentManagerBrowserInspectionMessage {
  type: "agentManager.browserInspection"
  error?: string
  requestId: string
  projectId?: string
  sessionId: string
  url?: string
  title?: string
  element?: {
    tag: string
    id?: string
    classes?: string
    text?: string
    selector?: string
    rect?: { x: number; y: number; width: number; height: number }
    hierarchy?: string[]
    html?: string
    styles?: { color?: string; backgroundColor?: string }
    source?: { file: string; line?: number; column?: number }
  }
  logs: string[]
  hover?: boolean
}

interface AgentManagerBrowserFrameMessage extends BrowserFrame {
  type: "agentManager.browserFrame"
  projectId?: string
  sessionId: string
}

interface AgentManagerBrowserCursorMessage extends BrowserCursor {
  type: "agentManager.browserCursor"
  projectId?: string
  sessionId: string
}

export interface AgentManagerBrowserDevtoolsMessage {
  type: "agentManager.browserDevtools"
  browserId: string
  projectId?: string
  sessionId: string
  url: string
}

export type ExtensionMessage =
  | {
      type: "agentManager.resolveCommentResult" | "agentManager.unresolveCommentResult"
      projectId?: string
      worktreeId: string
      threadId: string
      success: boolean
      error?: string
    }
  | { type: "sessionAcknowledged"; sessionID: string; eventID: string }
  | { type: "webviewActiveChanged"; active: boolean }
  | DocumentResultMessage
  | DocumentOpenMessage
  | AgentManagerFocusContextRequestedMessage
  | AgentManagerBrowserStateMessage
  | AgentManagerBrowserInspectionMessage
  | AgentManagerBrowserDevtoolsMessage
  | AgentManagerBrowserFrameMessage
  | AgentManagerBrowserCursorMessage
  | BrowserTabScopeMessage
  | BrowserTabStateMessage
  | BrowserTabInspectionMessage
  | BrowserTabDevtoolsMessage
  | BrowserTabFrameMessage
  | BrowserTabCursorMessage
  | ReadyMessage
  | WorkspaceScopeMessage
  | FontSizeChangedMessage
  | GitStatusMessage
  | ConnectionStateMessage
  | ErrorMessage
  | SendMessageFailedMessage
  | SessionResumeResultMessage
  | SessionCommandCompletedMessage
  | PartUpdatedMessage
  | PartsUpdatedMessage
  | PartRemovedMessage
  | SessionStatusMessage
  | SessionWakeupMessage
  | SessionTurnClosedMessage
  | SessionErrorMessage
  | PermissionRequestMessage
  | PermissionResolvedMessage
  | PermissionErrorMessage
  | TodoUpdatedMessage
  | SessionCreatedMessage
  | SessionForkedMessage
  | SessionUpdatedMessage
  | SessionDeletedMessage
  | MessageRemovedMessage
  | DeleteMessageResultMessage
  | MessagesLoadedMessage
  | SessionToolPartsLoadedMessage
  | SessionToolPartUpdatedMessage
  | SessionToolPartRemovedMessage
  | SessionModelUsageLoadedMessage
  | SessionModelUsageChangedMessage
  | SessionDollarsLoadedMessage
  | SessionDollarsInvalidatedMessage
  | ModelUsageLoadedMessage
  | MessageCreatedMessage
  | SessionsLoadedMessage
  | CloudSessionsLoadedMessage
  | CloudSessionsFailedMessage
  | GitRemoteUrlLoadedMessage
  | ActionMessage
  | ProfileDataMessage
  | ProfileStatusMessage
  | OrganizationSwitchResultMessage
  | OrganizationSwitchChallengeMessage
  | ProviderUsageLoadedMessage
  | DeviceAuthStartedMessage
  | DeviceAuthCompleteMessage
  | DeviceAuthFailedMessage
  | DeviceAuthCancelledMessage
  | ReconnectConfirmRequiredMessage
  | NavigateMessage
  | AgentManagerSettingsLoadedMessage
  | AgentManagerSettingsBranchesLoadedMessage
  | IndexingStatusLoadedMessage
  | IndexingSettingsLoadedMessage
  | ChatSettingsLoadedMessage
  | KiloEmbeddingModelsLoadedMessage
  | ImageModelsLoadedMessage
  | SpeechToTextModelsLoadedMessage
  | ProvidersLoadedMessage
  | { type: "providersLoading" }
  | { type: "providersReset" }
  | AgentsLoadedMessage
  | SkillsLoadedMessage
  | CommandsLoadedMessage
  | SpeechToTextStartedMessage
  | SpeechToTextCancelledMessage
  | SpeechToTextResultMessage
  | SpeechToTextErrorMessage
  | FileSearchResultMessage
  | SessionSearchResultMessage
  | FilePickerResultMessage
  | TerminalContextResultMessage
  | TerminalContextErrorMessage
  | GitChangesContextResultMessage
  | GitChangesContextErrorMessage
  | QuestionRequestMessage
  | QuestionResolvedMessage
  | QuestionErrorMessage
  | SessionCostAlertMessage
  | SessionCostAlertResolvedMessage
  | SuggestionRequestMessage
  | SuggestionResolvedMessage
  | SuggestionErrorMessage
  | BrowserSettingsLoadedMessage
  | ClaudeCompatSettingLoadedMessage
  | ConfigLoadedMessage
  | ConfigUpdatedMessage
  | ConfigUpdateFailedMessage
  | ConfigBindingExpiredMessage
  | GlobalConfigLoadedMessage
  | NotificationSettingsLoadedMessage
  | OSNotificationTestResultMessage
  | TimelineSettingLoadedMessage
  | AutoCleanupStateLoadedMessage
  | ThroughputSettingLoadedMessage
  | AutoApprovalReasonSettingLoadedMessage
  | PushFixesSettingLoadedMessage
  | ShortcutHintsSettingLoadedMessage
  | ShortcutContextMessage
  | WorkStyleLoadedMessage
  | WorkStyleAppliedMessage
  | WorkStyleApplyFailedMessage
  | SettingUpdatedMessage
  | SettingUpdateFailedMessage
  | NotificationsLoadedMessage
  | AgentManagerRepoInfoMessage
  | AgentManagerWorktreeSetupMessage
  | AgentManagerSessionAddedMessage
  | AgentManagerSessionForkedMessage
  | AgentManagerSessionClosedMessage
  | AgentManagerWorktreeActivityMessage
  | AgentManagerStateMessage
  | AgentManagerWorktreeDeletedMessage
  | AgentManagerProjectsMessage
  | AgentManagerProjectParentMessage
  | AgentManagerSelectionActivatedMessage
  | AgentManagerRevealSessionMessage
  | AgentManagerProjectSessionsMessage
  | AgentManagerRunStatusMessage
  | AgentManagerCaffeinationMessage
  | AgentManagerKeybindingsMessage
  | AutoApproveStateMessage
  | SandboxStatusMessage
  | SandboxDefaultStatusMessage
  | SandboxStatusErrorMessage
  | AgentManagerMultiVersionProgressMessage
  | AgentManagerSetSessionModelMessage
  | AgentManagerSendInitialMessage
  | SetChatBoxMessage
  | AppendChatBoxMessage
  | AppendChatContextMessage
  | AppendReviewCommentsMessage
  | AppendReviewCommentsToTerminalMessage
  | TriggerTaskMessage
  | VariantsLoadedMessage
  | CloudSessionDataLoadedMessage
  | CloudSessionImportedMessage
  | CloudSessionImportFailedMessage
  | OpenCloudSessionMessage
  | OpenSessionMessage
  | SelectKiloModelMessage
  | AgentManagerBranchesMessage
  | AgentManagerImportResultMessage
  | WorkspaceDirectoryChangedMessage
  | AgentManagerWorktreeDiffMessage
  | AgentManagerWorktreeDiffFileMessage
  | AgentManagerDocumentMessage
  | AgentManagerWorktreeDiffLoadingMessage
  | AgentManagerWorktreeDiffNoticeMessage
  | AgentManagerApplyWorktreeDiffResultMessage
  | AgentManagerRevertWorktreeFileResultMessage
  | AgentManagerDiffBranchesMessage
  | AgentManagerWorktreeStatsMessage
  | AgentManagerLocalStatsMessage
  | AgentManagerPRStatusMessage
  | AgentManagerPRErrorMessage
  | AgentManagerCommentReactionResultMessage
  | PRMergeResult
  | PRReviewResult
  | AgentManagerTerminalCreatedMessage
  | AgentManagerTerminalRestartedMessage
  | AgentManagerTerminalFontChangedMessage
  | AgentManagerTerminalClosedMessage
  | AgentManagerTerminalErrorMessage
  | AgentManagerTerminalDestinationChangedMessage
  | AgentManagerScriptTerminalsMessage
  | MigrationDataMessage
  | MigrationProgressMessage
  | MigrationSessionProgressMessage
  | MigrationCompleteMessage
  | EnhancePromptResultMessage
  | EnhancePromptErrorMessage
  | ViewSubAgentSessionMessage
  | DiffViewerContextMessage
  | DiffViewerPRCommentsMessage
  | DiffViewerFocusCommentMessage
  | DiffViewerDiffsMessage
  | DiffViewerLoadingMessage
  | DiffViewerRevertFileResultMessage
  | DiffViewerDiffFileMessage
  | DiffViewerMarkdownRenderMessage
  | DiffViewerInitialDiffStyleMessage
  | DiffViewerInitialFileMessage
  | DiffViewerInitialMarkdownMessage
  | SetAvailableSourcesMessage
  | DiffViewerCapabilitiesMessage
  | DiffViewerNoticeMessage
  | DiffViewerBranchesLoadedMessage
  | MarketplaceDataMessage
  | MarketplaceInstallResultMessage
  | MarketplaceRemoveResultMessage
  | OpenInstallModalMessage
  | FocusMarketplaceItemMessage
  | ResetMarketplaceFiltersMessage
  | ProviderOAuthReadyMessage
  | ProviderConnectedMessage
  | ProviderDisconnectedMessage
  | ProviderActionErrorMessage
  | AnacondaDesktopExtensionMessage
  | CustomProviderModelsFetchedMessage
  | RecentsLoadedMessage
  | ModelSelectorExpandedLoadedMessage
  | FavoritesLoadedMessage
  | LanguageChangedMessage
  | ContinueInWorktreeProgressMessage
  | WorktreeStatsLoadedMessage
  | McpStatusLoadedMessage
  | McpAuthStateMessage
  | McpAuthResultMessage
  | McpBundlesMessage
  | McpRemovedMessage
  | McpInstalledMessage
  | McpRemovalStateMessage
  | AgentBehaviourInvalidatedMessage
  | ClearPendingPromptsMessage
  | ExtensionDataReadyMessage
  | TelemetryStateMessage
  | TelemetryLevelResultMessage
  | RemoteStatusMessage
  | ValidateFilesResultMessage
  | ClipboardWriteResultMessage
  | MemoryLoadedMessage
  | MemoryEventMessage
  | MemoryOperationResultMessage
  | BackgroundJobsLoadedMessage
  | SessionBoardLoadedMessage
