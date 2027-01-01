import type { InstallMarketplaceItemOptions, MarketplaceItem } from "../marketplace"
import type { FileAttachment } from "./parts"
import type { MessageLoadMode, SessionDollarTarget } from "./sessions"
import type { PermissionFileDiff } from "./permissions"
import type { ModelSelection, ProviderConfig } from "./providers"
import type { Config } from "./config"
import type { ModelAllocation, ReviewCommentEntry, TerminalDestination, TerminalPlacement } from "./agent-manager"
import type { PRReviewCommentData, ReviewMessageData } from "../../../../src/shared/review-comments"
import type { BrowserFeedbackData, BrowserReference } from "../../../../src/shared/browser-feedback"
import type { BrowserInteraction, BrowserViewport, BrowserViewIdentity } from "../../../../src/shared/browser-stream"
import type { WorkStyle, WorkStyleState } from "../../../../src/shared/work-style-presets"
import type { RefreshProviderUsageMessage, RequestProviderUsageMessage } from "./provider-usage"
import type { AnacondaDesktopWebviewMessage } from "../../../../src/shared/anaconda-desktop-messages"
import type { RequestMigrationDataMessage, StartMigrationMessage } from "./migration"
import type { MemoryShowMessage, MemoryOperationMessage, RequestMemoryMessage } from "./memory"
import type { RequestSessionBoardMessage, ResetSessionBoardMessage } from "./board"
import type { Activity } from "../../utils/session-activity"
import type { PRReactionContent } from "../../../agent-manager/pr/pr-types"
import type { PRMergeRequest } from "../../../../src/shared/pr-comment-actions"

// ============================================
// Messages FROM webview TO extension
// ============================================

export interface SendMessageRequest {
  type: "sendMessage"
  projectId?: string
  text: string
  messageID?: string
  sessionID?: string
  draftID?: string
  providerID?: string
  modelID?: string
  agent?: string
  variant?: string
  files?: FileAttachment[]
  review?: ReviewMessageData
  browserFeedback?: BrowserFeedbackData
  agentManagerContext?: string
  contextDirectory?: string
  /** Label for a prompt Kilo composed, such as an editor code action. */
  injectedTitle?: string
}

export interface ResumeSessionRequest {
  type: "resumeSession"
  sessionID: string
  messageID: string
  requestID: string
}

export interface AbortRequest {
  type: "abort"
  sessionID: string
  scope?: "session" | "tree"
}

export interface RequestBackgroundJobsMessage {
  type: "requestBackgroundJobs"
  sessionID: string
  requestID: string
}

export interface CancelBackgroundJobMessage {
  type: "cancelBackgroundJob"
  jobID: string
  sessionID: string
  requestID: string
}

export interface PromoteBackgroundJobMessage {
  type: "promoteBackgroundJob"
  jobID: string
  sessionID: string
}

export interface RevertSessionRequest {
  type: "revertSession"
  sessionID: string
  messageID: string
  partID?: string
}

export interface UnrevertSessionRequest {
  type: "unrevertSession"
  sessionID: string
}

export interface DeleteMessageRequest {
  type: "deleteMessage"
  sessionID: string
  messageID: string
  requestID?: string
}

export interface PermissionResponseRequest {
  type: "permissionResponse"
  permissionId: string
  sessionID: string
  response: "once" | "always" | "reject"
  approvedAlways: string[]
  deniedAlways: string[]
  /** Patterns whose saved rule the user cleared; the host deletes them. */
  removedAlways?: string[]
  feedback?: string
}

export interface CreateSessionRequest {
  type: "createSession"
}

export interface ClearSessionRequest {
  type: "clearSession"
}

export interface LoadMessagesRequest {
  type: "loadMessages"
  sessionID: string
  mode?: MessageLoadMode
  focus?: boolean
  before?: string
  limit?: number
}

export interface LoadSessionsRequest {
  type: "loadSessions"
  more?: boolean
}

export interface RequestSessionModelUsageMessage {
  type: "requestSessionModelUsage"
  sessionID: string
  requestID: string
}

export type RequestSessionDollarsMessage = SessionDollarTarget & {
  type: "requestSessionDollars"
  requestID: string
}

export interface RequestCloudSessionsMessage {
  type: "requestCloudSessions"
  requestID: string
  cursor?: string
  limit?: number
  gitUrl?: string
}

export interface RequestGitRemoteUrlMessage {
  type: "requestGitRemoteUrl"
}

export interface RequestCloudSessionDataMessage {
  type: "requestCloudSessionData"
  sessionId: string
  requestID: string
}

export interface ImportAndSendMessage {
  type: "importAndSend"
  cloudSessionId: string
  text: string
  messageID?: string
  providerID?: string
  modelID?: string
  agent?: string
  variant?: string
  files?: FileAttachment[]
  review?: ReviewMessageData
  browserFeedback?: BrowserFeedbackData
  command?: string
  commandArgs?: string
  /** Label for a prompt Kilo composed, such as an editor code action. */
  injectedTitle?: string
}

export interface LoginRequest {
  type: "login"
}

export interface LogoutRequest {
  type: "logout"
}

export interface RefreshProfileRequest {
  type: "refreshProfile"
}

export interface OpenExternalRequest {
  type: "openExternal"
  url: string
}

export interface OpenWebLinkRequest {
  type: "openWebLink"
  url: string
}

export interface OpenFileRequest {
  type: "openFile"
  filePath: string
  line?: number
  column?: number
  // Optional session id the file reference was rendered for. When present the
  // extension resolves the workspace directory from this instead of its live
  // `currentSession`, so a session switch can't open the wrong worktree's file.
  sessionID?: string
}

export interface OpenContentRequest {
  type: "openContent"
  content: string
  language?: string
}

export interface ValidateFilesRequest {
  type: "validateFiles"
  id: string
  // Explicit session id the candidates were rendered for — the extension
  // resolves the workspace directory from this instead of its own live
  // `currentSession`, so a session switch mid-request can't validate paths
  // against the wrong worktree.
  sessionID: string
  paths: string[]
}

export interface CancelLoginRequest {
  type: "cancelLogin"
  /** The exact reconnect attempt to cancel, when the card or chooser being cancelled names one. */
  attemptID?: string
}

export interface ReconnectKiloRequest {
  type: "reconnectKilo"
}

/** Approve the account the CLI verified for exactly the held reconnect attempt the chooser displayed. */
export interface ConfirmReconnectRequest {
  type: "confirmReconnect"
  attemptID: string
}

export interface SetOrganizationRequest {
  type: "setOrganization"
  organizationId: string | null
  /**
   * Correlates the `organizationSwitchResult` reply with this request. The host
   * supplies one when a caller omits it, so every dispatched request is answered.
   */
  requestID?: string
}

/** Cancel the organization switch started by the `setOrganization` request `requestID`. */
export interface CancelOrganizationSwitchRequest {
  type: "cancelOrganizationSwitch"
  requestID: string
}

export interface WebviewReadyRequest {
  type: "webviewReady"
}

export interface WebviewFocusChangedRequest {
  type: "webviewFocusChanged"
  focused: boolean
}

export interface AgentManagerFocusChangedRequest {
  type: "agentManagerFocusChanged"
  target: "prompt" | "mainTerminal" | "sideTerminal" | "other"
}

export interface SelectSourceRequest {
  type: "selectSource"
  id: string
}

export interface RequestProvidersMessage {
  type: "requestProviders"
}

export interface ModelSelectedMessage {
  type: "modelSelected"
  providerID: string
  modelID: string
}

export interface CompactRequest {
  type: "compact"
  sessionID: string
  providerID?: string
  modelID?: string
}

export interface OpenSettingsPanelRequest {
  type: "openSettingsPanel"
  tab?: string
  projectId?: string
}

export interface RequestAgentManagerSettingsMessage {
  type: "requestAgentManagerSettings"
  projectId?: string
  requestId: string
}

export interface RequestAgentManagerSettingsBranchesMessage {
  type: "requestAgentManagerSettingsBranches"
  projectId: string
  requestId: string
}

export interface SetAgentManagerDefaultBaseBranchMessage {
  type: "setAgentManagerDefaultBaseBranch"
  projectId: string
  branch?: string
  requestId: string
}

export interface ConfigureAgentManagerSetupScriptMessage {
  type: "configureAgentManagerSetupScript"
  projectId: string
  requestId: string
}

export interface OpenProfilePanelRequest {
  type: "openProfilePanel"
  /** Start the device login once the Profile panel is open. */
  login?: boolean
}

export interface OpenConfigFileRequest {
  type: "openConfigFile"
  scope: "local" | "global"
  labels: {
    scope: string
    statusLoaded: string
    statusLoadedLegacy: string
    statusNotLoaded: string
    statusCreate: string
    title: string
    placeholder: string
    noWorkspace: string
    openFailed: string
    sourceXdg: string
    sourceHomeKilo: string
    sourceHomeKilocode: string
    sourceHomeOpencode: string
    sourceEnvFile: string
    sourceEnvDir: string
    sourceEnvContent: string
    sourceProjectKilo: string
    sourceProjectRoot: string
    sourceProjectKilocode: string
    sourceProjectOpencode: string
  }
}

export interface OpenMarketplacePanelRequest {
  type: "openMarketplacePanel"
  directory?: string
}

export interface OpenAgentManagerRequest {
  type: "openAgentManager"
}

export interface OpenAdvancedWorktreeRequest {
  type: "openAdvancedWorktree"
}

export interface RequestAgentsMessage {
  type: "requestAgents"
}

export interface RequestSkillsMessage {
  type: "requestSkills"
}

export interface RequestCommandsMessage {
  type: "requestCommands"
}

export interface SendCommandRequest {
  type: "sendCommand"
  projectId?: string
  command: string
  arguments: string
  messageID?: string
  sessionID?: string
  draftID?: string
  providerID?: string
  modelID?: string
  agent?: string
  variant?: string
  files?: FileAttachment[]
  agentManagerContext?: string
  contextDirectory?: string
}

export interface RemoveSkillMessage {
  type: "removeSkill"
  location: string
}

export interface RemoveModeMessage {
  type: "removeAgent"
  name: string
}

export interface RemoveMcpMessage {
  type: "removeMcp"
  name: string
}

export interface RequestMcpStatusMessage {
  type: "requestMcpStatus"
}

export interface ConnectMcpMessage {
  type: "connectMcp"
  name: string
}

export interface DisconnectMcpMessage {
  type: "disconnectMcp"
  name: string
}

export interface RequestMcpAuthStateMessage {
  type: "requestMcpAuthState"
}

export interface SignInMcpMessage {
  type: "signInMcp"
  name: string
  /** When false, suppress the host's native sign-in outcome notification (the caller renders its own, e.g. the Marketplace install modal). Defaults to true. */
  notify?: boolean
}

export interface CancelMcpSignInMessage {
  type: "cancelMcpSignIn"
  name: string
}

export interface ResetMcpAuthMessage {
  type: "resetMcpAuth"
  name: string
}

export interface RequestMcpBundlesMessage {
  type: "requestMcpBundles"
}

export interface SetLanguageRequest {
  type: "setLanguage"
  locale: string
}

export interface QuestionReplyRequest {
  type: "questionReply"
  requestID: string
  sessionID?: string
  answers: string[][]
}

export interface QuestionRejectRequest {
  type: "questionReject"
  requestID: string
  sessionID?: string
}

export interface SessionCostAlertResponseRequest {
  type: "sessionCostAlertResponse"
  sessionID: string
  alertID: string
  response: "continue" | "stop"
}

export interface SuggestionAcceptRequest {
  type: "suggestionAccept"
  requestID: string
  sessionID: string
  index: number
}

export interface SuggestionDismissRequest {
  type: "suggestionDismiss"
  requestID: string
  sessionID: string
}

export interface DeleteSessionRequest {
  type: "deleteSession"
  sessionID: string
}

export interface RenameSessionRequest {
  type: "renameSession"
  sessionID: string
  title: string
}

export interface ExportSessionTranscriptRequest {
  type: "exportSessionTranscript"
  sessionID: string
}

export interface SpeechToTextPrewarmMessage {
  type: "speechToTextPrewarm"
}

export interface SpeechToTextStartMessage {
  type: "speechToTextStart"
  requestId: string
  model: string
  language?: string
}

export interface SpeechToTextStopMessage {
  type: "speechToTextStop"
  requestId: string
}

export interface SpeechToTextCancelMessage {
  type: "speechToTextCancel"
  requestId: string
}

export interface RequestFileSearchMessage {
  type: "requestFileSearch"
  query: string
  requestId: string
  sessionID?: string
}

export interface RequestSessionSearchMessage {
  type: "requestSessionSearch"
  requestId: string
  sessionID?: string
}

export interface RequestFilePickerMessage {
  type: "requestFilePicker"
  requestId: string
}

export interface RequestTerminalContextMessage {
  type: "requestTerminalContext"
  requestId: string
  sessionID?: string
  agentManagerContext?: string
}

export interface RequestGitChangesContextMessage {
  type: "requestGitChangesContext"
  requestId: string
  sessionID?: string
  agentManagerContext?: string
}

export interface UpdateSettingRequest {
  type: "updateSetting"
  key: string
  value: unknown
  /** Echoed unchanged on the outcome message so the sender can match it to this write. */
  writeId?: string
}

export interface RequestTimelineSettingMessage {
  type: "requestTimelineSetting"
}

export interface RequestAutoCleanupStateMessage {
  type: "requestAutoCleanupState"
  requestID: string
}

export interface RunAutoCleanupNowMessage {
  type: "runAutoCleanupNow"
  requestID: string
}

export interface StopAutoCleanupNowMessage {
  type: "stopAutoCleanupNow"
  requestID: string
}

export interface RequestThroughputSettingMessage {
  type: "requestThroughputSetting"
}

export interface RequestAutoApprovalReasonSettingMessage {
  type: "requestAutoApprovalReasonSetting"
}

export interface RequestWorkStyleMessage {
  type: "requestWorkStyle"
}

export interface SetWorkStyleMessage {
  type: "setWorkStyle"
  style: WorkStyleState
}

export interface ApplyWorkStyleMessage {
  type: "applyWorkStyle"
  style: WorkStyle
}

export interface StreamSessionVisibleMessage {
  type: "streamSessionVisible"
  sessionID: string
  visible: boolean
}

export interface RequestBrowserSettingsMessage {
  type: "requestBrowserSettings"
}

export interface RequestClaudeCompatSettingMessage {
  type: "requestClaudeCompatSetting"
}

export interface RequestConfigMessage {
  type: "requestConfig"
}

export interface RequestGlobalConfigMessage {
  type: "requestGlobalConfig"
}

export interface RequestIndexingStatusMessage {
  type: "requestIndexingStatus"
}

export interface RequestIndexingSettingsMessage {
  type: "requestIndexingSettings"
  projectId?: string
}

export interface SetIndexingConsentMessage {
  type: "setIndexingConsent"
  projectId: string
  enabled: boolean
}

export interface RequestChatSettingsMessage {
  type: "requestChatSettings"
}

export interface RequestKiloEmbeddingModelsMessage {
  type: "requestKiloEmbeddingModels"
}

export interface RequestImageModelsMessage {
  type: "requestImageModels"
}

export interface RequestSpeechToTextModelsMessage {
  type: "requestSpeechToTextModels"
}

export interface OpenSettingsTabRequest {
  type: "openSettingsTab"
  tab: string
  subtab?: string
  focus?: string
}

export interface UpdateConfigMessage {
  type: "updateConfig"
  /** Global config patch written to ~/.config/kilo/kilo.json. */
  config: Partial<Config>
  globalUnset?: string[][]
  /** Project config patch written to the workspace's .kilo/kilo.jsonc or existing project config. */
  projectConfig?: Partial<Config>
  projectUnset?: string[][]
  globalBindingId?: string
  projectBindingId?: string
  /**
   * Identifies this write so the host can echo it on the one message that answers it.
   * A `configUpdated` or `configUpdateFailed` carrying this id is the answer to this write;
   * one without it came from somewhere else.
   */
  requestId?: string
}

export interface RequestNotificationSettingsMessage {
  type: "requestNotificationSettings"
}

export interface TestNotificationMessage {
  type: "testNotification"
  sound: string
}

export interface TestOSNotificationMessage {
  type: "testOSNotification"
}

export interface ResetAllSettingsRequest {
  type: "resetAllSettings"
}

export interface ResetReadNotificationsRequest {
  type: "resetReadNotifications"
}

export interface SettingsTabChangedMessage {
  type: "settingsTabChanged"
  tab: string
}

export interface RequestNotificationsMessage {
  type: "requestNotifications"
}

export interface DismissNotificationMessage {
  type: "dismissNotification"
  notificationId: string
}

export interface SyncSessionRequest {
  type: "syncSession"
  sessionID: string
  parentSessionID?: string
  scope?: "task" | "inspector"
}

export interface UnsyncSessionRequest {
  type: "unsyncSession"
  sessionID: string
  scope?: "task" | "inspector"
}

export interface TelemetryRequest {
  type: "telemetry"
  event: string
  properties?: Record<string, unknown>
  target?: { sessionID: string; messageID?: string }
}

export interface SetTelemetryLevelRequest {
  type: "setTelemetryLevel"
  enabled: boolean
}

// Create a new worktree (with auto-created first session)
export interface CreateWorktreeRequest {
  type: "agentManager.createWorktree"
  projectId?: string
  baseBranch?: string
  branchName?: string
  variant?: string
}

// Delete a worktree and dissociate its sessions
export interface DeleteWorktreeRequest {
  type: "agentManager.deleteWorktree"
  projectId?: string
  worktreeId: string
}

// Remove a stale worktree entry from state without touching disk
export interface RemoveStaleWorktreeRequest {
  type: "agentManager.removeStaleWorktree"
  projectId?: string
  worktreeId: string
  /** Move the worktree's sessions to Local instead of dropping them with the entry. */
  keepSessions?: boolean
}

// Re-create a worktree folder that was deleted outside Agent Manager, from its branch
export interface RestoreWorktreeRequest {
  type: "agentManager.restoreWorktree"
  projectId?: string
  worktreeId: string
}

// Delete folders under .kilo/worktrees that no worktree claims
export interface CleanOrphanDirectoriesRequest {
  type: "agentManager.cleanOrphanDirectories"
  projectId?: string
  paths: string[]
}

// Reveal an orphaned directory in the OS file manager
export interface RevealPathRequest {
  type: "agentManager.revealPath"
  projectId?: string
  path: string
}

// Promote a session: create a worktree and move the session into it
export interface PromoteSessionRequest {
  type: "agentManager.promoteSession"
  projectId?: string
  sessionId: string
}

// Open an unassigned session locally (clear any worktree directory override)
export interface OpenLocallyRequest {
  type: "agentManager.openLocally"
  projectId?: string
  sessionId: string
}

// Move a worktree-bound session back to the project root and open it in the local tabs
export interface OpenSessionLocallyRequest {
  type: "agentManager.openSessionLocally"
  projectId?: string
  sessionId: string
}

// Add a new session to an existing worktree
export interface AddSessionToWorktreeRequest {
  type: "agentManager.addSessionToWorktree"
  worktreeId: string
  sessionId?: string
}

// Fork an existing session (copies conversation history)
export interface ForkSessionRequest {
  type: "agentManager.forkSession"
  sessionId: string
  worktreeId?: string
  messageId?: string
}

export interface SidebarForkSessionRequest {
  type: "forkSession"
  sessionId: string
  messageId?: string
}

// Stop and remove a Local or worktree session from Agent Manager
export interface CloseSessionRequest {
  type: "agentManager.closeSession"
  sessionId: string
}

/** Persist a non-worktree session to agent-manager.json (worktreeId = null). */
export interface PersistSessionRequest {
  type: "agentManager.persistSession"
  projectId?: string
  sessionId: string
  draftID?: string
}

/** Remove a non-worktree session from agent-manager.json. */
export interface ForgetSessionRequest {
  type: "agentManager.forgetSession"
  sessionId: string
}

// Rename a worktree's display label
export interface RenameWorktreeRequest {
  type: "agentManager.renameWorktree"
  projectId?: string
  worktreeId: string
  label: string
}

export interface RequestRepoInfoMessage {
  type: "agentManager.requestRepoInfo"
}

export interface RequestStateMessage {
  type: "agentManager.requestState"
}

// Request the current project catalog
export interface RequestProjectsMessage {
  type: "agentManager.requestProjects"
}

// Add a repository as a project via the host folder picker
export interface AddProjectMessage {
  type: "agentManager.addProject"
}

// Create a local project in the given parent folder
export interface CreateProjectMessage {
  type: "agentManager.createProject"
  parent: string
  name: string
}

// Clone a repository into the given parent folder
export interface CloneProjectMessage {
  type: "agentManager.cloneProject"
  url: string
  parent: string
}

// Request the default parent folder for a new project
export interface RequestProjectParentMessage {
  type: "agentManager.requestProjectParent"
}

// Pick a parent folder through the native folder picker
export interface PickProjectParentMessage {
  type: "agentManager.pickProjectParent"
  defaultPath?: string
}

// Remove a project from the catalog (never deletes repository data)
export interface RemoveProjectMessage {
  type: "agentManager.removeProject"
  projectId: string
}

// Make a project the active context
export interface SelectProjectMessage {
  type: "agentManager.selectProject"
  projectId: string
}

export type AgentManagerSidebarTarget =
  | { projectId: string; kind: "local" }
  | { projectId: string; kind: "worktree"; worktreeId: string }
  | { projectId: string; kind: "session"; sessionId: string }

export interface ActivateSelectionMessage {
  type: "agentManager.activateSelection"
  target: AgentManagerSidebarTarget
  /** Resolve the project's persisted target instead of using `target` verbatim. */
  restore?: boolean
}

// Persist the current selection for seamless restore after switching back
export interface RememberTargetMessage {
  type: "agentManager.rememberTarget"
  projectId: string
  target: AgentManagerSidebarTarget
}

// Expand or collapse a project accordion without changing the active project
export interface SetProjectExpandedMessage {
  type: "agentManager.setProjectExpanded"
  projectId: string
  expanded: boolean
}

// Persist the sidebar order of the additional (not pinned) projects
export interface SetProjectOrderMessage {
  type: "agentManager.setProjectOrder"
  order: string[]
}

// Configure worktree setup script
export interface ConfigureSetupScriptRequest {
  type: "agentManager.configureSetupScript"
  projectId?: string
}

export interface ConfigureRunScriptRequest {
  type: "agentManager.configureRunScript"
  projectId?: string
}

export interface RunScriptRequest {
  type: "agentManager.runScript"
  projectId?: string
  worktreeId: string
  destination: TerminalDestination
}

export interface StopRunScriptRequest {
  type: "agentManager.stopRunScript"
  worktreeId: string
}

// Show terminal for a session
export interface ShowTerminalRequest {
  type: "agentManager.showTerminal"
  sessionId: string
}

// Show terminal for the local workspace (when no session is active)
export interface ShowLocalTerminalRequest {
  type: "agentManager.showLocalTerminal"
}

// Show a terminal rooted at a worktree directory (worktree has no session)
export interface ShowWorktreeTerminalRequest {
  type: "agentManager.showWorktreeTerminal"
  worktreeId: string
}

// Open a worktree directory in VS Code
export interface OpenWorktreeRequest {
  type: "agentManager.openWorktree"
  projectId?: string
  worktreeId: string
}

// Copy one worktree's sessions into a new hosted workspace in Cloud. The
// extension host owns the open session selection and the active session.
export interface ContinueInCloudRequest {
  type: "agentManager.continueInCloud"
  projectId?: string
  worktreeId: string
}

export interface AgentManagerCopyToClipboardRequest {
  type: "agentManager.copyToClipboard"
  text: string
}

export interface AgentManagerSetIntroDismissedRequest {
  type: "agentManager.setIntroDismissed"
  dismissed: boolean
}

export interface AgentManagerSetSplashFoldedRequest {
  type: "agentManager.setSplashFolded"
  folded: boolean
}

// Copy text to the system clipboard via the extension host
export interface CopyToClipboardRequest {
  type: "copyToClipboard"
  id: string
  text: string
}

// Show existing local terminal when switching to local context (no-op if none exists)
export interface ShowExistingLocalTerminalRequest {
  type: "agentManager.showExistingLocalTerminal"
}

// Create a new xterm terminal in the given worktree context (null = workspace root)
export interface AgentManagerTerminalCreateRequest {
  type: "agentManager.terminal.create"
  /** Webview-generated logical terminal id, echoed back in created/error. */
  createId: string
  placement: TerminalPlacement
  worktreeId: string | null
  cols?: number
  rows?: number
}

// Close a terminal tab
export interface AgentManagerTerminalCloseRequest {
  type: "agentManager.terminal.close"
  terminalId: string
}

// Deliberately stop a running script terminal (kills its process tree)
export interface AgentManagerTerminalStopRequest {
  type: "agentManager.terminal.stop"
  terminalId: string
}

export interface AgentManagerTerminalDestinationSelectedRequest {
  type: "agentManager.terminal.destinationSelected"
  destination: TerminalDestination
}

// Notify the extension of an xterm resize so it can update the backend PTY dimensions
export interface AgentManagerTerminalResizeRequest {
  type: "agentManager.terminal.resize"
  terminalId: string
  cols: number
  rows: number
}

export interface AgentManagerTerminalRestartRequest {
  type: "agentManager.terminal.restart"
  terminalId: string
  cols?: number
  rows?: number
}

// Open a file in the selected worktree for a specific session
export interface AgentManagerOpenFileRequest {
  type: "agentManager.openFile"
  sessionId: string
  filePath: string
  line?: number
  column?: number
}

// Copy a file's absolute path to the clipboard for a specific session
export interface AgentManagerCopyFilePathRequest {
  type: "agentManager.copyFilePath"
  sessionId: string
  filePath: string
}

export interface AgentManagerRequestDocumentMessage {
  type: "agentManager.requestDocument"
  sessionId: string
  file: string
  contextKey?: string
}

export interface DocumentRequestMessage {
  type: "document.request"
  sessionId?: string
  file: string
  contextKey?: string
}

export interface DocumentOpenFileMessage {
  type: "document.openFile"
  file: string
  line?: number
  column?: number
}

export interface DocumentCloseMessage {
  type: "document.close"
}

export interface DocumentCopyPathMessage {
  type: "document.copyPath"
  file: string
}

export interface DocumentSendCommentsMessage {
  type: "document.sendComments"
  comments: ReviewCommentEntry[]
  autoSend?: boolean
}

// Create multiple worktree sessions for the same prompt (multi-version mode)
export interface CreateMultiVersionRequest {
  type: "agentManager.createMultiVersion"
  projectId?: string
  text?: string
  // When set, the first prompt runs this server command instead of `text`.
  command?: string
  arguments?: string
  name?: string
  versions: number
  providerID?: string
  modelID?: string
  agent?: string
  files?: FileAttachment[]
  baseBranch?: string
  branchName?: string
  // Per-version model allocations for multi-model comparison mode.
  // When set, each entry expands to `count` versions with that model.
  // Overrides `versions`, `providerID`, and `modelID`.
  variant?: string
  modelAllocations?: ModelAllocation[]
  // When set, start each created worktree session with the sandbox override
  // reconciled to this state. Only sent when sandbox controls are available.
  sandbox?: boolean
}

// Persist tab order for a context (worktree ID or "local")
export interface SetTabOrderRequest {
  type: "agentManager.setTabOrder"
  key: string
  order: string[]
}

// Persist pinned session tabs for a context (worktree ID or "local"), in pin order
export interface SetPinnedTabsRequest {
  type: "agentManager.setPinnedTabs"
  key: string
  ids: string[]
}

// Persist sidebar worktree order
export interface SetWorktreeOrderRequest {
  type: "agentManager.setWorktreeOrder"
  projectId?: string
  order: string[]
}

// Persist sessions collapsed state
export interface SetSessionsCollapsedRequest {
  type: "agentManager.setSessionsCollapsed"
  projectId?: string
  collapsed: boolean
}

// Persist sidebar collapsed state
export interface SetSidebarCollapsedRequest {
  type: "agentManager.setSidebarCollapsed"
  collapsed: boolean
}

export interface RequestCaffeinationMessage {
  type: "agentManager.requestCaffeination"
}

export interface SetCaffeinationRequest {
  type: "agentManager.setCaffeination"
  enabled: boolean
}

// Persist review diff style preference
export interface SetReviewDiffStyleRequest {
  type: "agentManager.setReviewDiffStyle"
  style: "unified" | "split"
}

// Persist Markdown render preference in diff viewers
export interface SetReviewMarkdownRenderRequest {
  type: "agentManager.setReviewMarkdownRender"
  render: boolean
}

export interface RequestBranchesMessage {
  type: "agentManager.requestBranches"
  projectId?: string
}

export interface ImportFromBranchRequest {
  type: "agentManager.importFromBranch"
  projectId?: string
  branch: string
}

export interface ImportFromPRRequest {
  type: "agentManager.importFromPR"
  projectId?: string
  url: string
}

// Agent Manager: Request one-shot diff fetch (webview → extension)
export interface RequestWorktreeDiffMessage {
  type: "agentManager.requestWorktreeDiff"
  projectId?: string
  sessionId: string
  scope?: string
}

export interface RequestWorktreeDiffFileMessage {
  type: "agentManager.requestWorktreeDiffFile"
  projectId?: string
  sessionId: string
  file: string
  scope?: string
}

// Agent Manager: Start polling for live diff updates (webview → extension)
export interface StartDiffWatchMessage {
  type: "agentManager.startDiffWatch"
  projectId?: string
  sessionId: string
  scope?: string
}

// Agent Manager: Stop polling for diff updates (webview → extension)
export interface StopDiffWatchMessage {
  type: "agentManager.stopDiffWatch"
  projectId?: string
}

// Agent Manager: Request branch picker data for a diff context (webview → extension)
export interface RequestDiffBranchesMessage {
  type: "agentManager.requestDiffBranches"
  projectId?: string
  sessionId: string
  scope?: string
}

// Agent Manager: Set or clear the base branch override for a diff context (webview → extension)
export interface SetDiffBaseBranchMessage {
  type: "agentManager.setDiffBaseBranch"
  projectId?: string
  sessionId: string
  scope?: string
  branch?: string
}

// Agent Manager: PR messages (webview → extension)
export interface RefreshPRMessage {
  type: "agentManager.refreshPR"
  projectId?: string
  worktreeId: string
}

export interface OpenPRMessage {
  type: "agentManager.openPR"
  projectId?: string
  worktreeId: string
  url?: string
}

export interface CommentActionMessage {
  type: "agentManager.resolveComment" | "agentManager.unresolveComment"
  projectId?: string
  worktreeId: string
  threadId: string
}

export interface CommentReactionMessage {
  type: "agentManager.commentReaction"
  projectId?: string
  worktreeId: string
  commentId: string
  reaction: PRReactionContent
  add: boolean
}

export interface ApplyWorktreeDiffMessage {
  type: "agentManager.applyWorktreeDiff"
  projectId?: string
  worktreeId: string
  selectedFiles?: string[]
}

// Agent Manager: Revert a single file in a worktree (webview → extension)
export interface RevertWorktreeFileMessage {
  type: "agentManager.revertWorktreeFile"
  sessionId: string
  file: string
  scope?: string
}

// Variant persistence (webview → extension)
export interface PersistVariantRequest {
  type: "persistVariant"
  key: string
  value: string
}

// Request stored variants from extension (webview → extension)
export interface RequestVariantsMessage {
  type: "requestVariants"
}

// Enhance prompt request (webview → extension)
export interface EnhancePromptRequest {
  type: "enhancePrompt"
  text: string
  requestId: string
}

// Stop an in-flight enhance prompt request (webview → extension)
export interface CancelEnhancePromptRequest {
  type: "cancelEnhancePrompt"
  requestId: string
}

// Open the standalone changes viewer tab from the sidebar
export interface OpenChangesRequest {
  type: "openChanges"
  /**
   * When set, opens the viewer scoped to a single turn (identified by the
   * user message ID). The source picker is hidden and polling is disabled
   * for this mode.
   */
  turnId?: string
}

// Open diff virtual (permission diff) in the lightweight diff virtual panel
export interface OpenDiffVirtualRequest {
  type: "openDiffVirtual"
  diff: PermissionFileDiff
  initialDiffStyle: "unified" | "split"
}

export interface OpenPRCommentRequest {
  type: "openPRComment"
  comment: PRReviewCommentData
  content: string
  sessionID?: string
}

export interface DiffViewerSendCommentsRequest {
  type: "diffViewer.sendComments"
  comments: ReviewCommentEntry[]
  autoSend: boolean
}

export interface DiffViewerSetDiffStyleRequest {
  type: "diffViewer.setDiffStyle"
  style: "unified" | "split"
}

export interface DiffViewerSetMarkdownRenderRequest {
  type: "diffViewer.setMarkdownRender"
  render: boolean
}

export interface DiffViewerRevertFileRequest {
  type: "diffViewer.revertFile"
  file: string
}

export interface DiffViewerRequestFileRequest {
  type: "diffViewer.requestFile"
  file: string
}

export interface DiffViewerCloseRequest {
  type: "diffViewer.close"
}

export interface DiffViewerRequestBranchesRequest {
  type: "diffViewer.requestBranches"
}

/**
 * Override the workspace source's base branch. Pass `branch: undefined` to
 * clear the override and fall back to the auto-resolved base.
 */
export interface DiffViewerSetBaseBranchRequest {
  type: "diffViewer.setBaseBranch"
  branch: string | undefined
}

export interface DiffVirtualSetMarkdownRenderRequest {
  type: "diffVirtual.setMarkdownRender"
  render: boolean
}

export interface DiffVirtualSetDiffStyleRequest {
  type: "diffVirtual.setDiffStyle"
  style: "unified" | "split"
}

export interface RetryConnectionRequest {
  type: "retryConnection"
}

export interface ReloadRequest {
  type: "reload"
}

// Open a sub-agent session in a read-only editor panel
export interface OpenSubAgentViewerRequest {
  type: "openSubAgentViewer"
  sessionID: string
  title?: string
  parentSessionID?: string
}

// Preview an image attachment in VS Code's built-in image viewer
export interface PreviewImageRequest {
  type: "previewImage"
  dataUrl: string
  filename: string
}

export interface SaveImageRequest {
  type: "saveImage"
  dataUrl: string
  filename: string
}

// Set default base branch (webview → extension)
export interface SetDefaultBaseBranchRequest {
  type: "agentManager.setDefaultBaseBranch"
  projectId?: string
  branch?: string
}

// Report all open session IDs to extension for heartbeat (webview → extension)
export interface AgentManagerOpenSessionsMessage {
  type: "agentManager.openSessions"
  sessionIDs: string[]
}

// Report open local sidebar/editor-tab session IDs without creating new provider connections.
export interface SidebarOpenSessionsMessage {
  type: "sidebar.openSessions"
  sessionIDs: string[]
}

export interface AgentManagerVisibleSessionMessage {
  type: "agentManager.visibleSession"
  sessionID: string | null
}

export interface AgentManagerBrowserRequestMessage {
  type:
    | "agentManager.browser.open"
    | "agentManager.browser.refresh"
    | "agentManager.browser.back"
    | "agentManager.browser.forward"
    | "agentManager.browser.close"
    | "agentManager.browser.state"
    | "agentManager.browser.inspect"
    | "agentManager.browser.input"
    | "agentManager.browser.devtools"
    | "agentManager.browser.viewport"
    | "agentManager.browser.interact"
    | "agentManager.browser.acknowledge"
  sessionId: string
  projectId?: string
  browserId?: string
  navigation?: number
  viewport?: BrowserViewport
  identity?: BrowserViewIdentity
  event?: BrowserInteraction
  sequence?: number
  url?: string
  requestId?: string
  x?: number
  y?: number
  width?: number
  height?: number
  hover?: boolean
  click?: boolean
  theme?: "dark" | "light"
}

/**
 * Editor-tab Integrated Browser. Mirrors the Agent Manager browser request
 * shape, but belongs to a sidebar/editor-tab session instead of an Agent
 * Manager project.
 */
export interface BrowserTabRequestMessage {
  type:
    | "browserTab.open"
    | "browserTab.refresh"
    | "browserTab.back"
    | "browserTab.forward"
    | "browserTab.close"
    | "browserTab.state"
    | "browserTab.inspect"
    | "browserTab.input"
    | "browserTab.devtools"
    | "browserTab.viewport"
    | "browserTab.interact"
    | "browserTab.acknowledge"
  sessionId: string
  projectId?: string
  browserId?: string
  navigation?: number
  viewport?: BrowserViewport
  identity?: BrowserViewIdentity
  event?: BrowserInteraction
  sequence?: number
  url?: string
  requestId?: string
  x?: number
  y?: number
  width?: number
  height?: number
  hover?: boolean
  click?: boolean
  theme?: "dark" | "light"
}

export interface BrowserTabReferenceMessage {
  type: "browserTab.reference"
  sessionId: string
  reference: BrowserReference
}

export interface BrowserTabReadyMessage {
  type: "browserTab.ready"
}

export interface BrowserTabOpenSettingsMessage {
  type: "browserTab.openSettings"
}

export interface BrowserTabOpenExternalMessage {
  type: "browserTab.openExternal"
  url: string
}

export interface RequestAutoApproveStateMessage {
  type: "requestAutoApproveState"
  sessionID?: string
}

export interface ToggleAutoApproveMessage {
  type: "toggleAutoApprove"
  sessionID?: string
}

export interface RequestSandboxStatusMessage {
  type: "requestSandboxStatus"
  sessionID: string
}

export interface RequestSandboxDefaultMessage {
  type: "requestSandboxDefault"
  requestID?: string
  agentManagerContext?: string
  contextDirectory?: string
}

export interface SetSandboxDefaultMessage {
  type: "setSandboxDefault"
  enabled: boolean
  requestID: string
  agentManagerContext?: string
  contextDirectory?: string
}

export interface ToggleSandboxMessage {
  type: "toggleSandbox"
  sessionID: string
  requestID: string
  agentManagerContext?: string
  contextDirectory?: string
}

export interface ToggleRemoteMessage {
  type: "toggleRemote"
}

export interface ToggleCaffeinationMessage {
  type: "toggleCaffeination"
}

export interface SetRemoteEnabledMessage {
  type: "setRemoteEnabled"
  enabled: boolean
}

export interface RequestRemoteStatusMessage {
  type: "requestRemoteStatus"
}

export interface ConnectProviderMessage {
  type: "connectProvider"
  requestId: string
  providerID: string
  apiKey: string
  metadata?: Record<string, string>
}

export interface AuthorizeProviderOAuthMessage {
  type: "authorizeProviderOAuth"
  requestId: string
  providerID: string
  method: number
  inputs?: Record<string, string>
}

export interface CompleteProviderOAuthMessage {
  type: "completeProviderOAuth"
  requestId: string
  providerID: string
  method: number
  code?: string
}

export interface DisconnectProviderMessage {
  type: "disconnectProvider"
  requestId: string
  providerID: string
}

export interface SaveCustomProviderMessage {
  type: "saveCustomProvider"
  requestId: string
  providerID: string
  config: ProviderConfig
  apiKey?: string
  apiKeyChanged?: boolean
}

export interface FetchCustomProviderModelsMessage {
  type: "fetchCustomProviderModels"
  requestId: string
  baseURL: string
  apiKey?: string
  /**
   * When editing an existing provider and the key field is untouched, the
   * webview has no key to send (keys are stripped before they reach it).
   * It sends the providerID instead so the extension can authenticate the
   * fetch with the stored key — which never crosses into the webview.
   */
  providerID?: string
  headers?: Record<string, string>
}

export interface PersistRecentsRequest {
  type: "persistRecents"
  recents: ModelSelection[]
}

export interface RequestRecentsMessage {
  type: "requestRecents"
}

export interface RecordModelUsageMessage {
  type: "recordModelUsage"
  providerID: string
  modelID: string
}

export interface RequestModelUsageMessage {
  type: "requestModelUsage"
}

export interface PersistModelSelectorExpandedRequest {
  type: "persistModelSelectorExpanded"
  value: boolean
}

export interface RequestModelSelectorExpandedMessage {
  type: "requestModelSelectorExpanded"
}

export interface ToggleFavoriteRequest {
  type: "toggleFavorite"
  action: "add" | "remove"
  providerID: string
  modelID: string
}

export interface RequestFavoritesMessage {
  type: "requestFavorites"
}

// Continue in Worktree: transfer sidebar session + git state to an isolated worktree
export interface ContinueInWorktreeRequest {
  type: "continueInWorktree"
  sessionId: string
}

// Section CRUD messages (webview → extension)
export interface CreateSectionRequest {
  type: "agentManager.createSection"
  projectId?: string
  name: string
  color?: string
  worktreeIds?: string[]
}

export interface RenameSectionRequest {
  type: "agentManager.renameSection"
  projectId?: string
  sectionId: string
  name: string
}

export interface DeleteSectionRequest {
  type: "agentManager.deleteSection"
  projectId?: string
  sectionId: string
}

export interface SetSectionColorRequest {
  type: "agentManager.setSectionColor"
  projectId?: string
  sectionId: string
  color: string | null
}

export interface ToggleSectionCollapsedRequest {
  type: "agentManager.toggleSectionCollapsed"
  projectId?: string
  sectionId: string
}

export interface MoveToSectionRequest {
  type: "agentManager.moveToSection"
  projectId?: string
  worktreeIds: string[]
  sectionId: string | null
}

export interface SetWorktreePinnedRequest {
  type: "agentManager.setWorktreePinned"
  projectId?: string
  worktreeId: string
  pinned: boolean
}

export interface MoveSectionRequest {
  type: "agentManager.moveSection"
  projectId?: string
  sectionId: string
  dir: -1 | 1
}

export interface FetchMarketplaceDataMessage {
  type: "fetchMarketplaceData"
}

export interface InstallMarketplaceItemMessage {
  type: "installMarketplaceItem"
  mpItem: MarketplaceItem
  mpInstallOptions: InstallMarketplaceItemOptions
}

export interface RemoveInstalledMarketplaceItemMessage {
  type: "removeInstalledMarketplaceItem"
  mpItem: MarketplaceItem
  mpInstallOptions: InstallMarketplaceItemOptions
}

export interface DismissAgentMigrationBannerMessage {
  type: "dismissAgentMigrationBanner"
}

export type WebviewMessage =
  | import("./agent-manager").BaseUpdateRequest
  | PRMergeRequest
  | { type: "sessionActivity"; state: Activity }
  | { type: "acknowledgeSession"; sessionID: string; eventID: string }
  | { type: "requestWorkspaceScope" }
  | DocumentRequestMessage
  | DocumentOpenFileMessage
  | DocumentCopyPathMessage
  | DocumentCloseMessage
  | DocumentSendCommentsMessage
  | SendMessageRequest
  | ResumeSessionRequest
  | AbortRequest
  | RequestBackgroundJobsMessage
  | RequestSessionBoardMessage
  | ResetSessionBoardMessage
  | CancelBackgroundJobMessage
  | PromoteBackgroundJobMessage
  | RevertSessionRequest
  | UnrevertSessionRequest
  | DeleteMessageRequest
  | PermissionResponseRequest
  | CreateSessionRequest
  | ClearSessionRequest
  | LoadMessagesRequest
  | LoadSessionsRequest
  | RequestSessionModelUsageMessage
  | RequestSessionDollarsMessage
  | RequestCloudSessionsMessage
  | RequestGitRemoteUrlMessage
  | LoginRequest
  | LogoutRequest
  | RefreshProfileRequest
  | RequestProviderUsageMessage
  | RefreshProviderUsageMessage
  | OpenExternalRequest
  | OpenWebLinkRequest
  | OpenSettingsPanelRequest
  | RequestAgentManagerSettingsMessage
  | RequestAgentManagerSettingsBranchesMessage
  | SetAgentManagerDefaultBaseBranchMessage
  | ConfigureAgentManagerSetupScriptMessage
  | OpenProfilePanelRequest
  | OpenConfigFileRequest
  | OpenMarketplacePanelRequest
  | OpenAgentManagerRequest
  | OpenAdvancedWorktreeRequest
  | OpenFileRequest
  | ValidateFilesRequest
  | CancelLoginRequest
  | ReconnectKiloRequest
  | ConfirmReconnectRequest
  | SetOrganizationRequest
  | CancelOrganizationSwitchRequest
  | WebviewReadyRequest
  | WebviewFocusChangedRequest
  | AgentManagerFocusChangedRequest
  | SelectSourceRequest
  | RequestProvidersMessage
  | ModelSelectedMessage
  | CompactRequest
  | RequestAgentsMessage
  | RequestSkillsMessage
  | RequestCommandsMessage
  | SendCommandRequest
  | RemoveSkillMessage
  | RemoveModeMessage
  | RemoveMcpMessage
  | RequestMcpStatusMessage
  | ConnectMcpMessage
  | DisconnectMcpMessage
  | RequestMcpAuthStateMessage
  | SignInMcpMessage
  | CancelMcpSignInMessage
  | ResetMcpAuthMessage
  | RequestMcpBundlesMessage
  | SetLanguageRequest
  | QuestionReplyRequest
  | QuestionRejectRequest
  | SessionCostAlertResponseRequest
  | SuggestionAcceptRequest
  | SuggestionDismissRequest
  | DeleteSessionRequest
  | RenameSessionRequest
  | ExportSessionTranscriptRequest
  | SpeechToTextPrewarmMessage
  | SpeechToTextStartMessage
  | SpeechToTextStopMessage
  | SpeechToTextCancelMessage
  | RequestFileSearchMessage
  | RequestSessionSearchMessage
  | RequestFilePickerMessage
  | RequestTerminalContextMessage
  | RequestGitChangesContextMessage
  | UpdateSettingRequest
  | RequestTimelineSettingMessage
  | RequestAutoCleanupStateMessage
  | RunAutoCleanupNowMessage
  | StopAutoCleanupNowMessage
  | RequestThroughputSettingMessage
  | RequestAutoApprovalReasonSettingMessage
  | RequestWorkStyleMessage
  | SetWorkStyleMessage
  | ApplyWorkStyleMessage
  | StreamSessionVisibleMessage
  | RequestBrowserSettingsMessage
  | RequestClaudeCompatSettingMessage
  | RequestConfigMessage
  | RequestGlobalConfigMessage
  | RequestIndexingStatusMessage
  | RequestIndexingSettingsMessage
  | SetIndexingConsentMessage
  | RequestChatSettingsMessage
  | RequestKiloEmbeddingModelsMessage
  | UpdateConfigMessage
  | OpenSettingsTabRequest
  | RequestNotificationSettingsMessage
  | TestNotificationMessage
  | TestOSNotificationMessage
  | ResetAllSettingsRequest
  | ResetReadNotificationsRequest
  | SettingsTabChangedMessage
  | SyncSessionRequest
  | UnsyncSessionRequest
  | RequestNotificationsMessage
  | DismissNotificationMessage
  | CreateWorktreeRequest
  | DeleteWorktreeRequest
  | RemoveStaleWorktreeRequest
  | RestoreWorktreeRequest
  | CleanOrphanDirectoriesRequest
  | RevealPathRequest
  | PromoteSessionRequest
  | OpenLocallyRequest
  | OpenSessionLocallyRequest
  | AddSessionToWorktreeRequest
  | ForkSessionRequest
  | SidebarForkSessionRequest
  | CloseSessionRequest
  | PersistSessionRequest
  | ForgetSessionRequest
  | RenameWorktreeRequest
  | TelemetryRequest
  | SetTelemetryLevelRequest
  | RequestRepoInfoMessage
  | RequestStateMessage
  | RequestProjectsMessage
  | AddProjectMessage
  | CreateProjectMessage
  | CloneProjectMessage
  | RequestProjectParentMessage
  | PickProjectParentMessage
  | RemoveProjectMessage
  | SelectProjectMessage
  | ActivateSelectionMessage
  | RememberTargetMessage
  | SetProjectExpandedMessage
  | SetProjectOrderMessage
  | ConfigureSetupScriptRequest
  | ConfigureRunScriptRequest
  | RunScriptRequest
  | StopRunScriptRequest
  | ShowTerminalRequest
  | ShowLocalTerminalRequest
  | ShowWorktreeTerminalRequest
  | OpenWorktreeRequest
  | ContinueInCloudRequest
  | AgentManagerCopyToClipboardRequest
  | AgentManagerSetIntroDismissedRequest
  | AgentManagerSetSplashFoldedRequest
  | CopyToClipboardRequest
  | ShowExistingLocalTerminalRequest
  | AgentManagerOpenFileRequest
  | AgentManagerCopyFilePathRequest
  | AgentManagerRequestDocumentMessage
  | CreateMultiVersionRequest
  | SetTabOrderRequest
  | SetPinnedTabsRequest
  | SetWorktreeOrderRequest
  | SetSessionsCollapsedRequest
  | SetSidebarCollapsedRequest
  | RequestCaffeinationMessage
  | SetCaffeinationRequest
  | SetReviewDiffStyleRequest
  | SetReviewMarkdownRenderRequest
  | PersistVariantRequest
  | RequestVariantsMessage
  | RequestCloudSessionDataMessage
  | ImportAndSendMessage
  | RequestBranchesMessage
  | ImportFromBranchRequest
  | ImportFromPRRequest
  | RequestWorktreeDiffMessage
  | RequestWorktreeDiffFileMessage
  | StartDiffWatchMessage
  | StopDiffWatchMessage
  | RequestDiffBranchesMessage
  | SetDiffBaseBranchMessage
  | RefreshPRMessage
  | OpenPRMessage
  | CommentActionMessage
  | CommentReactionMessage
  | RequestMigrationDataMessage
  | StartMigrationMessage
  | ApplyWorktreeDiffMessage
  | RevertWorktreeFileMessage
  | EnhancePromptRequest
  | CancelEnhancePromptRequest
  | OpenChangesRequest
  | OpenDiffVirtualRequest
  | OpenPRCommentRequest
  | DiffViewerSendCommentsRequest
  | DiffViewerSetDiffStyleRequest
  | DiffViewerSetMarkdownRenderRequest
  | DiffViewerRevertFileRequest
  | DiffViewerRequestFileRequest
  | DiffViewerCloseRequest
  | DiffViewerRequestBranchesRequest
  | DiffViewerSetBaseBranchRequest
  | DiffVirtualSetMarkdownRenderRequest
  | DiffVirtualSetDiffStyleRequest
  | RetryConnectionRequest
  | ReloadRequest
  | OpenSubAgentViewerRequest
  | PreviewImageRequest
  | SaveImageRequest
  | SetDefaultBaseBranchRequest
  | AgentManagerOpenSessionsMessage
  | SidebarOpenSessionsMessage
  | AgentManagerVisibleSessionMessage
  | AgentManagerBrowserRequestMessage
  | BrowserTabRequestMessage
  | BrowserTabReferenceMessage
  | BrowserTabReadyMessage
  | BrowserTabOpenSettingsMessage
  | BrowserTabOpenExternalMessage
  | RequestAutoApproveStateMessage
  | ToggleAutoApproveMessage
  | RequestSandboxStatusMessage
  | RequestSandboxDefaultMessage
  | SetSandboxDefaultMessage
  | ToggleSandboxMessage
  | FetchMarketplaceDataMessage
  | InstallMarketplaceItemMessage
  | RemoveInstalledMarketplaceItemMessage
  | DismissAgentMigrationBannerMessage
  | ConnectProviderMessage
  | AuthorizeProviderOAuthMessage
  | CompleteProviderOAuthMessage
  | DisconnectProviderMessage
  | AnacondaDesktopWebviewMessage
  | SaveCustomProviderMessage
  | FetchCustomProviderModelsMessage
  | PersistRecentsRequest
  | RequestRecentsMessage
  | RecordModelUsageMessage
  | RequestModelUsageMessage
  | PersistModelSelectorExpandedRequest
  | RequestModelSelectorExpandedMessage
  | ToggleFavoriteRequest
  | RequestFavoritesMessage
  | ToggleRemoteMessage
  | ToggleCaffeinationMessage
  | SetRemoteEnabledMessage
  | RequestRemoteStatusMessage
  | ContinueInWorktreeRequest
  | RequestMemoryMessage
  | MemoryShowMessage
  | MemoryOperationMessage
  | CreateSectionRequest
  | RenameSectionRequest
  | DeleteSectionRequest
  | SetSectionColorRequest
  | ToggleSectionCollapsedRequest
  | MoveToSectionRequest
  | SetWorktreePinnedRequest
  | MoveSectionRequest
  | OpenContentRequest
  | AgentManagerTerminalCreateRequest
  | AgentManagerTerminalCloseRequest
  | AgentManagerTerminalStopRequest
  | AgentManagerTerminalRestartRequest
  | AgentManagerTerminalDestinationSelectedRequest
  | AgentManagerTerminalResizeRequest
  | RequestImageModelsMessage
  | RequestSpeechToTextModelsMessage

// ============================================
// VS Code API type
// ============================================

export interface VSCodeAPI {
  postMessage(message: WebviewMessage): void
  getState(): unknown
  setState(state: unknown): void
}

declare global {
  function acquireVsCodeApi(): VSCodeAPI
}
