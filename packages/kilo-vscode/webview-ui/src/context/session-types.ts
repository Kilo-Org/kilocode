import type { Accessor } from "solid-js"
import type { ReviewMessageData } from "../../../src/shared/review-comments"
import type { BrowserFeedbackData } from "../../../src/shared/browser-feedback"
import type {
  AgentInfo,
  ContextUsage,
  FileAttachment,
  McpAuthStatus,
  McpBundle,
  McpStatusEntry,
  Message,
  ModelSelection,
  ModelUsageMap,
  Part,
  PermissionRequest,
  QuestionRequest,
  SessionCloseReason,
  SessionInfo,
  SessionModelUsage,
  SessionStatus,
  SessionStatusInfo,
  SkillInfo,
  SendMessageRequest,
  SuggestionRequest,
  TodoItem,
  ToolPart,
} from "../types/messages"
import type { Activity } from "../utils/session-activity"
import type { Timing } from "./session-timing"
import type { MessageMutation } from "./session-utils"
import type { TransientNotice } from "./session-transient"
import type { QuestionDraft } from "./question-drafts"

export interface SessionContextValue {
  // Current session
  currentSessionID: Accessor<string | undefined>
  currentSession: Accessor<SessionInfo | undefined>
  setCurrentSessionID: (id: string | undefined) => void

  // All sessions (sorted most recent first)
  sessions: Accessor<SessionInfo[]>
  // Project whose session list is complete enough for absence-based tab cleanup.
  sessionsProject: Accessor<string | undefined>

  // Session status
  status: Accessor<SessionStatus>
  statusInfo: Accessor<SessionStatusInfo>
  closeReason: Accessor<SessionCloseReason | undefined>
  statusText: Accessor<string | undefined>
  busyTiming: Accessor<Timing | undefined>
  submitting: Accessor<boolean>
  canResume: Accessor<boolean>
  resume: () => void
  isSubmitting: (id: string) => boolean
  loading: Accessor<boolean>
  loadingOlderMessages: Accessor<boolean>
  hasOlderMessages: Accessor<boolean>
  messageMutation: Accessor<MessageMutation | undefined>

  // Messages for current session
  messages: Accessor<Message[]>

  // Transient in-chat notices for the current session (not persisted history)
  transientErrors: (sessionID?: string) => TransientNotice[]

  // Messages for current session with soft-reverted turns hidden
  visibleMessages: Accessor<Message[]>

  // User messages for current session (role === "user")
  userMessages: Accessor<Message[]>

  // All messages keyed by sessionID (includes child sessions)
  allMessages: () => Record<string, Message[]>

  // All parts keyed by messageID (includes child sessions)
  allParts: () => Record<string, Part[]>

  // All session statuses keyed by sessionID (for DataBridge)
  allStatusMap: () => Record<string, SessionStatusInfo>

  activityFor: (sessionID: string | undefined) => Activity
  acknowledge: (sessionID: string) => void
  inUseFor: (sessionID: string) => boolean

  // Parts for a specific message
  getParts: (messageID: string) => Part[]

  // Tool parts for a specific session, maintained incrementally for streaming views
  getSessionToolParts: (sessionID: string) => ToolPart[]
  getSessionToolCount: (sessionID: string) => number
  dismissedBackgroundJobs: (sessionID: string) => ReadonlySet<string>
  dismissBackgroundJobs: (sessionID: string, ids: string[]) => void

  // Hidden after model changes so switching models can clear stale provider errors
  // without removing messages and their checkpoint restore actions.
  isErrorHidden: (messageID: string) => boolean

  // Move stashed parts into the reactive store for the given message IDs.
  hydrateParts: (messageIDs: string[]) => void

  // Todos for current session
  todos: Accessor<TodoItem[]>

  // Pending permission requests (unscoped — all tracked sessions)
  permissions: Accessor<PermissionRequest[]>
  respondingPermissions: Accessor<Set<string>>

  // Pending question requests (unscoped — all tracked sessions)
  questions: Accessor<QuestionRequest[]>
  questionDraft: (request: QuestionRequest) => QuestionDraft
  questionErrors: Accessor<Set<string>>
  suggestions: Accessor<SuggestionRequest[]>
  suggestionErrors: Accessor<Set<string>>
  respondingSuggestions: Accessor<Set<string>>

  // Scoped permissions/questions — filtered to a session's family (self + subagents)
  scopedPermissions: (sessionID: string | undefined) => PermissionRequest[]
  scopedQuestions: (sessionID: string | undefined) => QuestionRequest[]
  scopedSuggestions: (sessionID: string | undefined) => SuggestionRequest[]

  // Model selection (per-scope picks over per-agent config)
  selected: (sessionID?: string) => ModelSelection | null
  modelForAgent: (agent: string) => ModelSelection | null
  selectModel: (providerID: string, modelID: string, sessionID?: string) => void
  trackScopes: (ids: Accessor<readonly string[]>) => () => void

  // Cost and context usage for the current session
  costBreakdown: Accessor<Array<{ label: string; cost: number }>>
  showsUsageCosts: Accessor<boolean>
  contextUsage: Accessor<ContextUsage | undefined>
  modelUsage: Accessor<SessionModelUsage | undefined>

  // Skills loaded from the CLI backend
  skills: Accessor<SkillInfo[]>
  refreshSkills: () => void
  removeSkill: (location: string) => void

  // Agent/mode selection (per-session)
  agents: Accessor<AgentInfo[]>
  allAgents: Accessor<AgentInfo[]>
  removeAgent: (name: string) => void
  removeMcp: (name: string) => void

  // MCP server status (runtime connect/disconnect)
  mcpStatus: Accessor<Record<string, McpStatusEntry>>
  mcpLoading: Accessor<string | null>
  connectMcp: (name: string) => void
  disconnectMcp: (name: string) => void

  // MCP OAuth sign-in state, owned by the extension host's McpAuthService and
  // shared by Settings, the chat prompt's session-issues indicator, and the
  // Marketplace install modal.
  mcpAuth: Accessor<{ needsAuth: string[]; busy: string[] }>
  mcpRemoving: Accessor<string[]>
  signInMcp: (name: string, notify?: boolean) => void
  cancelMcpSignIn: (name: string) => void
  resetMcpAuth: (name: string) => void
  mcpAuthResult: Accessor<{ name: string; status: McpAuthStatus; error?: string } | undefined>
  mcpBundles: Accessor<McpBundle[]>
  refreshMcpBundles: () => void
  selectedAgent: (sessionID?: string) => string
  /** Warns and returns nothing if the selected model is unavailable. */
  submission: (sessionID: string) => { model: ModelSelection; variant?: string; agent?: string } | undefined
  selectAgent: (name: string, sessionID?: string) => void
  getSessionAgent: (sessionID: string) => string
  setSessionModel: (sessionID: string, providerID: string, modelID: string) => void
  setSessionAgent: (sessionID: string, name: string) => void
  setSessionVariant: (sessionID: string, providerID: string, modelID: string, value: string, agent?: string) => void

  // Thinking variant for the selected model
  variantList: (sessionID?: string) => string[]
  currentVariant: (sessionID?: string) => string | undefined
  variantForAgent: (agent: string, model: ModelSelection | null) => string | undefined
  variantPreference: (agent: string, model: ModelSelection | null) => string | undefined
  selectVariant: (value: string | undefined, sessionID?: string) => void

  // Model favorites
  recentModels: Accessor<ModelSelection[]>
  modelUsageHistory: Accessor<ModelUsageMap>
  favoriteModels: Accessor<ModelSelection[]>
  toggleFavorite: (providerID: string, modelID: string) => void

  // Revert/undo state for the current session
  revert: Accessor<SessionInfo["revert"]>
  revertedCount: Accessor<number>
  summary: Accessor<SessionInfo["summary"]>

  // Live worktree diff stats (polled from CLI backend)
  worktreeStats: Accessor<{ files: number; additions: number; deletions: number } | undefined>

  // Actions
  revertSession: (messageID: string, partID?: string) => void
  unrevertSession: () => void
  deleteQueuedMessage: (sessionID: string, messageID: string) => Promise<boolean>
  submit: (input: SendMessageRequest) => void
  sendMessage: (
    text: string,
    providerID?: string,
    modelID?: string,
    files?: FileAttachment[],
    draftID?: string,
    context?: string,
    review?: ReviewMessageData,
    origin?: string | null,
    browserFeedback?: BrowserFeedbackData,
    injectedTitle?: string,
  ) => boolean
  sendCommand: (
    command: string,
    args: string,
    providerID?: string,
    modelID?: string,
    files?: FileAttachment[],
    draftID?: string,
    context?: string,
    origin?: string | null,
    overrides?: { agent?: string; model?: string; variant?: string; messageID?: string },
    projectId?: string,
  ) => boolean
  abort: () => void
  compact: () => void
  respondToPermission: (
    permissionId: string,
    response: "once" | "always" | "reject",
    approvedAlways: string[],
    deniedAlways: string[],
    removedAlways: string[],
    feedback?: string,
  ) => boolean
  replyToQuestion: (requestID: string, answers: string[][]) => boolean
  rejectQuestion: (requestID: string) => boolean
  closeQuestion: (requestID: string) => void
  acceptSuggestion: (requestID: string, index: number) => void
  dismissSuggestion: (requestID: string) => void
  createSession: () => void
  clearCurrentSession: () => void
  loadSessions: () => void
  loadMoreSessions: () => void
  sessionsHasMore: Accessor<boolean>
  /** Keep these sessions in the store when a full load lists only its first page. */
  keepSessions: (ids: Accessor<readonly string[]>) => () => void
  sessionsLoadingMore: Accessor<boolean>
  loadOlderMessages: () => boolean
  selectSession: (id: string, options?: { focus?: boolean; scrollToBottom?: boolean }) => void
  scrollBottomID: Accessor<string | undefined>
  consumeScrollBottom: (id: string) => boolean
  /**
   * Drops the cached transcript of a session (messages, their parts, tool parts,
   * paging entry and loaded marker) while keeping the session row, its todos,
   * its drafts and its status. Todos are session state, not transcript state: an
   * idle or finished child never re-emits them, so reopening the session shows
   * the checklist it had. Unlike `deleteSession` it is not permanent: reopening
   * refetches the transcript, and the session keeps its prompt and status events.
   * Transcript events are held out until the session is selected, so a session
   * that keeps running does not rebuild the dropped cache before the refetch.
   */
  releaseSession: (id: string) => void
  /** Permanently forgets the session here: drops its data, drafts and later events. */
  deleteSession: (id: string) => void
  renameSession: (id: string, title: string) => void
  exportSessionTranscript: (id: string) => void
  syncSession: (sessionID: string, parentSessionID?: string, scope?: "task" | "inspector") => void
  unsyncSession: (sessionID: string, scope?: "task" | "inspector") => void

  // Cloud session preview
  cloudPreviewId: Accessor<string | null>
  selectCloudSession: (cloudSessionId: string) => void
  draftSessionID: Accessor<string | undefined>
  setDraftSessionID: (id: string | undefined) => void
  userClearedSession: Accessor<boolean>
}
