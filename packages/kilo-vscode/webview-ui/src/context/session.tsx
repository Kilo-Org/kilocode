/**
 * Session context
 * Manages session state, messages, and handles SSE events from the extension.
 * Also owns global (extension-lifetime) model selection (provider context is catalog-only).
 */

import {
  createContext,
  useContext,
  createSignal,
  createMemo,
  createComputed,
  createEffect,
  on,
  onMount,
  onCleanup,
  batch,
  untrack,
} from "solid-js"
import type { Accessor, ParentComponent } from "solid-js"
import { createStore, produce, reconcile } from "solid-js/store"
import { useVSCode } from "./vscode"
import { useServer } from "./server"
import { useProvider } from "./provider"
import { useConfig } from "./config"
import { useLanguage } from "./language"
import { createCostAlertHandler } from "./cost-alert"
import { createMcpAuth } from "./mcp-auth"
import { showToast } from "@kilocode/kilo-ui/toast"
import { touch } from "@kilocode/kilo-ui/tool-motion"
import type {
  SessionInfo,
  SessionModelUsage,
  SessionUpdate,
  Message,
  Part,
  PartDelta,
  SessionStatus,
  SessionStatusInfo,
  SessionCloseReason,
  PermissionRequest,
  QuestionRequest,
  SuggestionRequest,
  TodoItem,
  ModelSelection,
  ModelUsageMap,
  ContextUsage,
  CloudSessionImportFailedMessage,
  AgentInfo,
  SkillInfo,
  ExtensionMessage,
  FileAttachment,
  SendMessageFailedMessage,
  SendMessageRequest,
  McpStatusEntry,
  MessageLoadMode,
  ToolPart,
} from "../types/messages"
import { agentProject, isStaleAgentSession } from "./session-project"
import { createSessionPaging, mergeSessionsLoaded } from "./session-paging"
import { removeSessionPermissions, upsertPermission } from "./permission-queue"
import { handleCompactToolsMessage } from "./session-compact-tools"
import {
  computeStatus,
  calcContextUsage,
  buildSessionToolParts,
  ancestry,
  inUse,
  dropSet,
  emptyPageState,
  messageParts,
  optimistic,
  reconcileSessionToolParts,
  removeSessionToolPart,
  removeSessionToolPartsForMessage,
  revertPromptState,
  upsertSessionToolPart,
  type MessagePageState,
} from "./session-utils"
import { Identifier } from "../utils/id"
import { resolveModelSelection, unavailableModelToast } from "./model-selection"
import { COMPOSER, getAgentModel, getSelected } from "./session-model-store"
import { isModelValid } from "./provider-utils"
import { createSessionRecovery } from "./session-recovery"
import { errorIDs, isPolicyRefusal, preserveSessionErrors, withoutResolvedSessionErrors } from "./session-errors"
import { createTransientErrors, type TransientNotice } from "./session-transient"
import { PartStash } from "./part-stash"
import { isolate, mergeOptimisticPart, mergeOptimisticParts, mergeParts } from "./session-parts"
import { mergeMessages, sameReconcileShape } from "./session-merge"
import { createFrameQueue, streamMessage } from "./frame-queue"
import { handleWakeupMessage, wakeups } from "./session-wakeup"
import { state as todoState } from "./todo-revert"
import { preserveVariant, sessionVariantKeys, transferVariants, variantKey } from "./session-variant-store"
import { createSessionVariants } from "./session-variants"
import { KILO_AUTO, KILO_PROVIDER_ID, parseModelString } from "../../../src/shared/provider-model"
import { type ReviewMessageData } from "../../../src/shared/review-comments"
import { REVERT_ERROR_CODE } from "../../../src/shared/revert-error"
import type { BrowserFeedbackData } from "../../../src/shared/browser-feedback"
import { activeUserMessageID, removeQueuedMessage, visibleMessages as filterVisibleMessages } from "./session-queue"
import { clearSessionDraftDiscarded, deleteDraftsForSession } from "../utils/draft-store"
import { createAbortState } from "./abort-state"
import { goalControl } from "../../../src/kilo-provider/command-completion"
import { continuation } from "./session-continuation"
import { clearIfOn, createCloudPrune } from "./session-cloud-prune"
import { isSameSessionTree } from "./model-usage"
import { createSessionDollars, dollarBreakdown, visibleFamily } from "./session-dollars"
import { createDraftAgentSeed, resolvePromptAgent, resolveScopeAgent } from "./session-agent"
import { createModelSelector } from "./session-model-selector"
import { createModelPreferences } from "./session-model-preferences"
import { activities, blockedSessionIds, type Activity } from "../utils/session-activity"
import { createTiming, running, type Timing } from "./session-timing"
import type { SessionContextValue } from "./session-types"

const RECENT_LIMIT = 5
const MESSAGE_PAGE_LIMIT = 80
// Store structure for messages and parts
interface SessionStore {
  sessions: Record<string, SessionInfo>
  messages: Record<string, Message[]> // sessionID -> messages
  parts: Record<string, Part[]> // messageID -> parts
  toolParts: Record<string, ToolPart[]> // sessionID -> compact per-session tool index
  todos: Record<string, TodoItem[]> // sessionID -> todos
  sessionOverrides: Record<string, Record<string, ModelSelection>> // scope -> agent -> explicit model pick
  agentSelections: Record<string, string> // sessionID -> agent name
  variantSelections: Record<string, string> // session/agent scoped variant key -> variant name
  recentModels: ModelSelection[]
  favoriteModels: ModelSelection[]
  modelUsageHistory: ModelUsageMap
  modelUsage: Record<string, { requestID: string; data?: SessionModelUsage; dollarScope?: string }>
}

interface CloseState {
  reason: SessionCloseReason
  parentID?: string
  eventID?: string
  seen?: boolean
}

export const SessionContext = createContext<SessionContextValue>()

export const SessionProvider: ParentComponent = (props) => {
  const vscode = useVSCode()
  const server = useServer()
  const provider = useProvider()
  const { config } = useConfig()
  const language = useLanguage()
  // The Agent Manager nests a second provider for the subagent inspector; the outer one owns the toasts.
  const nested = useContext(SessionContext) !== undefined

  // Current session ID
  const [currentSessionID, setCurrentSessionID] = createSignal<string | undefined>()
  // Pending "jump to latest" request from a notification-driven session open.
  // Consumed once by MessageList's restore effect, then cleared.
  const [scrollBottomID, setScrollBottomID] = createSignal<string>()
  const [agentProjectId, setAgentProjectId] = createSignal<string | undefined>()
  const [sessionsProject, setSessionsProject] = createSignal<string | undefined>()

  const trackAgentProject = (message: ExtensionMessage): boolean => {
    if (message.type !== "agentManager.projects" && message.type !== "agentManager.selectionActivated") return false
    setAgentProjectId(agentProject(message))
    return true
  }
  const [draftSessionID, setDraftSessionID] = createSignal<string | undefined>()
  const [userClearedSession, setUserClearedSession] = createSignal(false)

  // Per-session status map — keyed by sessionID
  const [statusMap, setStatusMap] = createStore<Record<string, SessionStatusInfo>>({})
  const [notices, setNotices] = createStore<Record<string, TransientNotice[]>>({})
  const [closeMap, setCloseMap] = createStore<Record<string, CloseState | undefined>>({})
  const [timingMap, setTimingMap] = createStore<Record<string, Timing>>({})
  const [submissionMap, setSubmissionMap] = createStore<Record<string, number>>({})
  const pendingSubmissions = new Map<string, string>()
  const recoveries = new Map<string, Set<string>>()
  const removedSessions = new Set<string>()
  // Sessions whose cached transcript a closed panel released. Transcript events
  // are dropped for them until the session is selected, so a child that keeps
  // running cannot refill the cache that release dropped.
  // Status, permission, question and suggestion events still arrive.
  const releasedTranscripts = new Set<string>()
  const wantedTranscripts = new Set<string>()
  // Transcript arrival for a released session stays out of the store until the
  // session is selected: a running child keeps streaming after its panel closes.
  const transcriptDropped = (sessionID: string | undefined) => sessionID != null && releasedTranscripts.has(sessionID)
  const terminalPermissions = new Map<string, undefined>()
  const aborts = createAbortState()

  const idle: SessionStatusInfo = { type: "idle" }

  function permissionKey(permissionID: string, sessionID?: string) {
    return sessionID == null ? permissionID : `${permissionID}\u0000${sessionID}`
  }

  function isTerminalPermission(permissionID: string, sessionID: string) {
    return (
      terminalPermissions.has(permissionKey(permissionID, sessionID)) ||
      terminalPermissions.has(permissionKey(permissionID))
    )
  }

  function markTerminalPermission(permissionID: string, sessionID?: string) {
    const key = permissionKey(permissionID, sessionID)
    terminalPermissions.delete(key)
    terminalPermissions.set(key, undefined)
    while (terminalPermissions.size > 256) {
      const id = terminalPermissions.keys().next().value
      if (id == null) return
      terminalPermissions.delete(id)
    }
  }

  // Derived accessors for the current session (backwards compatible)
  const statusInfo = () => {
    const id = currentSessionID()
    return id ? (statusMap[id] ?? idle) : idle
  }
  const status = () => statusInfo().type as SessionStatus
  const closeReason = () => {
    const id = currentSessionID()
    return id ? closeMap[id]?.reason : undefined
  }
  const clearClose = (id: string) => {
    recoveries.delete(id)
    if (!closeMap[id]) return
    setCloseMap(
      produce((map) => {
        delete map[id]
      }),
    )
  }
  const busyTiming = () => {
    const id = currentSessionID() ?? draftSessionID()
    return id ? timingMap[id] : undefined
  }
  const submitting = () => {
    const id = currentSessionID() ?? draftSessionID()
    return id ? isSubmitting(id) : false
  }
  const isSubmitting = (id: string) => (submissionMap[id] ?? 0) > 0
  const goal = (id: string) => running(store.sessions[id]?.goal, statusMap[id]?.type, closeMap[id]?.reason)

  const [loading, setLoading] = createSignal(false)
  const [loaded, setLoaded] = createSignal<Set<string>>(new Set())
  const paging = createSessionPaging(
    (msg) => vscode.postMessage(msg),
    () => server.isConnected(),
  )
  const [pages, setPages] = createStore<Record<string, MessagePageState>>({})

  // Parts stash: holds parts from messagesLoaded outside the reactive store
  // until a TranscriptRowView is rendered by the virtualizer and calls
  // hydrateParts(). This avoids writing parts for off-screen messages into
  // the store, which would trigger expensive DOM work for invisible content.
  const stash = new PartStash()

  // Pending permissions
  const [permissions, setPermissions] = createSignal<PermissionRequest[]>([])

  // Permission IDs that have been responded to but not yet confirmed by the server
  const [respondingPermissions, setRespondingPermissions] = createSignal<Set<string>>(new Set())

  // Pending questions
  const [pendingQuestions, setQuestions] = createSignal<QuestionRequest[]>([])

  // Tracks question IDs that failed so the UI can reset sending state
  const [questionErrors, setQuestionErrors] = createSignal<Set<string>>(new Set())
  const [suggestions, setSuggestions] = createSignal<SuggestionRequest[]>([])
  const [suggestionErrors, setSuggestionErrors] = createSignal<Set<string>>(new Set())
  const [respondingSuggestions, setRespondingSuggestions] = createSignal<Set<string>>(new Set())

  // Agents (modes) loaded from the CLI backend
  const [agents, setAgents] = createSignal<AgentInfo[]>([])
  const [allAgents, setAllAgents] = createSignal<AgentInfo[]>([])
  const [defaultAgent, setDefaultAgent] = createSignal("code")
  const [pendingKiloModel, setPendingKiloModel] = createSignal<{
    modelID?: string
    agent?: string
    after: number
  } | null>(null)
  const [catalog, setCatalog] = createSignal(0)

  // Skills loaded from the CLI backend
  const [skills, setSkills] = createSignal<SkillInfo[]>([])

  const removeAgent = (name: string) => {
    setAgents((prev) => prev.filter((a) => a.name !== name))

    // Clear stale selections so agentForScope() falls back to the default
    if (pendingAgentSelection() === name) {
      setPendingAgentSelection(null)
    }
    setStore(
      "agentSelections",
      produce((selections) => {
        for (const sid of Object.keys(selections)) {
          if (selections[sid] === name) delete selections[sid]
        }
      }),
    )

    vscode.postMessage({ type: "removeAgent", name })
  }

  // MCP runtime status and OAuth sign-in state, owned by the extension host.
  const mcp = createMcpAuth({
    post: (message) => vscode.postMessage(message as never),
    connected: () => server.isConnected(),
  })

  // Pending agent selection for before a session exists
  const [pendingAgentSelection, setPendingAgentSelection] = createSignal<string | null>(null)

  // Cloud session preview state
  const [cloudPreviewId, setCloudPreviewId] = createSignal<string | null>(null)
  const [hiddenErrors, setHiddenErrors] = createSignal<Set<string>>(new Set())
  const [dismissals, setDismissals] = createStore<Record<string, ReadonlySet<string>>>({})
  const dismissedBackgroundJobs = (id: string): ReadonlySet<string> => dismissals[id] ?? new Set<string>()
  const dismissBackgroundJobs = (id: string, ids: string[]) => {
    if (!ids.length) return
    setDismissals(id, (current) => new Set([...(current ?? []), ...ids]))
  }

  // Live worktree diff stats from extension polling
  const [worktreeStats, setWorktreeStats] = createSignal<
    { files: number; additions: number; deletions: number } | undefined
  >()

  // Tracks optimistic messageIDs that haven't been confirmed by the server yet.
  // Prevents handleMessagesLoaded from wiping them when it replaces the array.
  const pendingOptimistic = new Map<string, Set<string>>()
  // Keeps optimistic parts visible between message.updated and their canonical
  // message.part.updated events.
  const optimisticParts = new Map<string, Set<string>>()
  // Sessions can be created/imported while an older list request is still in flight.
  // Keep them until a later list payload confirms them or deletion arrives.
  const freshSessions = new Set<string>()

  const startSubmission = (sid: string, messageID: string) => {
    wantedTranscripts.add(sid)
    pendingSubmissions.set(messageID, sid)
    setSubmissionMap(sid, (count = 0) => count + 1)
    startTiming(sid)
  }
  const finishSubmission = (messageID: string) => {
    aborts.finish(messageID)
    const sid = pendingSubmissions.get(messageID)
    if (!sid) return
    pendingSubmissions.delete(messageID)
    const count = submissionMap[sid] ?? 0
    if (count > 1) {
      setSubmissionMap(sid, count - 1)
      return
    }
    setSubmissionMap(
      produce((map) => {
        delete map[sid]
      }),
    )
    if ((statusMap[sid] ?? idle).type !== "idle" || goal(sid)) return
    setTimingMap(
      produce((map) => {
        delete map[sid]
      }),
    )
  }
  const confirmSubmissions = (sid: string) => {
    for (const [id, scope] of pendingSubmissions) {
      if (scope !== sid) continue
      pendingSubmissions.delete(id)
    }
    setSubmissionMap(
      produce((map) => {
        delete map[sid]
      }),
    )
  }

  const [store, setStore] = createStore<SessionStore>({
    sessions: {},
    messages: {},
    parts: {},
    toolParts: {},
    todos: {},
    sessionOverrides: {},
    agentSelections: {},
    variantSelections: {},
    recentModels: [],
    favoriteModels: [],
    modelUsageHistory: {},
    modelUsage: {},
  })
  const transcriptWanted = (id?: string) =>
    id != null && (wantedTranscripts.has(id) || id === currentSessionID() || !store.sessions[id]?.parentID)
  const dollars = createSessionDollars({
    session: currentSessionID,
    cloud: cloudPreviewId,
    connected: server.isConnected,
    project: agentProjectId,
    directory: server.workspaceDirectory,
    active: vscode.active,
    refreshUsage: refreshModelUsage,
    post: vscode.postMessage,
    listen: vscode.onMessage,
  })
  const cah = createCostAlertHandler(vscode.postMessage, language.t, (alert) => {
    const route = dollars.current()?.route
    return !!route && route === alert.route && alert.sessionID === currentSessionID()
  })
  const questions = createMemo(() => [...pendingQuestions(), ...cah.questions()])
  let modelUsageQueued = false

  function refreshModelUsage() {
    const sessionID = currentSessionID()
    if (!sessionID || sessionID.startsWith("cloud:")) return
    const requestID = crypto.randomUUID()
    setStore("modelUsage", sessionID, { ...store.modelUsage[sessionID], requestID })
    vscode.postMessage({ type: "requestSessionModelUsage", sessionID, requestID })
  }

  function queueModelUsageRefresh() {
    if (modelUsageQueued) return
    modelUsageQueued = true
    queueMicrotask(() => {
      modelUsageQueued = false
      refreshModelUsage()
    })
  }

  // One rule decides the agent for every scope, and the model, effort, picks
  // and sent prompt all read it. With no scope it means the current view: the
  // open session, otherwise the composer, which follows the pending agent.
  function agentForScope(sessionID?: string) {
    return resolveScopeAgent({
      id: sessionID ?? currentSessionID() ?? COMPOSER,
      selections: store.agentSelections,
      pending: pendingAgentSelection(),
      fallback: defaultAgent(),
    })
  }
  // Draft scopes keep per-agent picks that transfer on promotion and remember effort.
  const isDraftScope = (id: string) => id === COMPOSER || /^(?:sidebar-)?pending:/.test(id)
  const agentDrafts = createDraftAgentSeed({
    selections: () => store.agentSelections,
    pending: pendingAgentSelection,
    active: (draft) => !!submissionMap[draft],
    set: (draft, agent) => setStore("agentSelections", draft, agent),
    drop: (draft) =>
      setStore(
        "agentSelections",
        produce((agents) => void delete agents[draft]),
      ),
  })
  const agentNames = createMemo(() => new Set(agents().map((agent) => agent.name)))

  const { pendingCloudPrune, prune: pruneCloudOrphans } = createCloudPrune((m) => setStore("parts", produce(m)), stash)

  /** Per-mode model from config (e.g. config.agent.code.model). */
  function getModeModel(agentName: string): ModelSelection | null {
    return parseModelString(config().agent?.[agentName]?.model)
  }

  /** Global default model from config (config.model). */
  function getGlobalModel(): ModelSelection | null {
    return parseModelString(config().model)
  }

  function environment() {
    return {
      providers: provider.providers(),
      connected: provider.connected(),
      ready: provider.ready(),
      organizationId: provider.organizationId(),
      defaults: provider.defaults(),
      getModeModel,
      getGlobalModel,
      fallback: KILO_AUTO,
    }
  }

  function preferences() {
    return {
      sessionOverrides: store.sessionOverrides,
      agentSelections: store.agentSelections,
      recentModels: store.recentModels,
    }
  }

  // Warn once per (agent, model) when a configured model is unavailable, so a
  // config edit that silently falls through to defaults stays visible.
  const warnedModels = new Set<string>()
  createEffect(() => {
    const env = environment()
    if (env.ready !== true) return
    for (const agent of agents()) {
      const model = env.getModeModel(agent.name)
      if (!model) continue
      const key = `${agent.name}/${model.providerID}/${model.modelID}`
      if (warnedModels.has(key)) continue
      if (isModelValid(env.providers, env.connected, model)) continue
      warnedModels.add(key)
      console.warn(`[Kilo New] Configured model for ${agent.name} is unavailable: ${model.providerID}/${model.modelID}`)
    }
  })

  // Precedence: Pick(scope, agent) > agent config > global config > org/recents > fallback.
  // The no-session composer keeps its own picks under the reserved COMPOSER scope.
  function selected(sessionID?: string): ModelSelection | null {
    const id = sessionID ?? currentSessionID() ?? COMPOSER
    return getSelected(preferences(), environment(), id, agentForScope(id))
  }

  let published = ""
  createEffect(() => {
    const model = selected()
    if (!model) return
    const key = `${model.providerID}/${model.modelID}`
    if (key === published) return
    published = key
    vscode.postMessage({ type: "modelSelected", providerID: model.providerID, modelID: model.modelID })
  })

  function pushRecent(selection: ModelSelection) {
    const key = `${selection.providerID}/${selection.modelID}`
    const filtered = store.recentModels.filter((r) => `${r.providerID}/${r.modelID}` !== key)
    const updated = [selection, ...filtered].slice(0, RECENT_LIMIT)
    setStore("recentModels", updated)
    vscode.postMessage({ type: "persistRecents", recents: updated })
  }

  function recordModelUsage(providerID?: string, modelID?: string) {
    if (!providerID || !modelID) return
    const key = `${providerID}/${modelID}`
    const current = store.modelUsageHistory[key] ?? { count: 0, lastUsed: 0 }
    setStore("modelUsageHistory", key, { count: current.count + 1, lastUsed: Date.now() })
    vscode.postMessage({ type: "recordModelUsage", providerID, modelID })
  }

  // Pick(scope, agent) writer: sessionOverrides[scope] may not exist yet.
  function setPick(id: string, agent: string, model: ModelSelection) {
    setStore(
      produce((store) => {
        store.sessionOverrides[id] = { ...store.sessionOverrides[id], [agent]: model }
      }),
    )
  }

  const recovery = createSessionRecovery({
    store,
    select: (id, agent) => setStore("agentSelections", id, agent),
    pick: setPick,
    variant: (key, value) => setStore("variantSelections", key, value),
    agent: agentForScope,
    names: agentNames,
  })
  const recoverPrefs = recovery.messages
  const recoverInfo = recovery.info

  const memory = createModelPreferences({
    store,
    model: setPick,
    set: (key, value) => setStore("variantSelections", key, value),
    clear: (update) => setStore(produce((store) => update(store))),
    scopes: () => [currentSessionID(), draftSessionID(), ...Object.keys(submissionMap)],
    initialized: (id) => /^(?:sidebar-)?pending:/.test(id) || isSubmitting(id) || store.messages[id] !== undefined,
    selected,
    agent: agentForScope,
    variant: (id) => variants.current(id),
    recent: pushRecent,
  })

  // Draft and no-session picks remember their effort for (agent, model) so the
  // next draft starts where the last one left off.
  function rememberEffort(agent: string, model: ModelSelection, variant: string) {
    memory.retain()
    const key = variantKey(model, agent)
    setStore("variantSelections", key, variant)
    vscode.postMessage({ type: "persistVariant", key, value: variant })
  }

  const variants = createSessionVariants({
    selections: () => store.variantSelections,
    set: (key, value) => setStore("variantSelections", key, value),
    selected,
    session: () => currentSessionID() ?? COMPOSER,
    agent: agentForScope,
    config: (agent) => config().agent?.[agent],
    find: provider.findModel,
    post: vscode.postMessage,
    listen: vscode.onMessage,
    draft: isDraftScope,
    remember: rememberEffort,
  })
  const { carry: carryVariant, list: variantList, agent: variantForAgent, current: currentVariant } = variants
  const selectVariant = variants.select
  const models = createModelSelector({
    current: () => currentSessionID() ?? COMPOSER,
    agent: agentForScope,
    selected,
    variant: variants.choice,
    apply: memory.apply,
    set: setPick,
    carry: carryVariant,
    hide: hideErrors,
  })
  function selectModel(providerID: string, modelID: string, sessionID?: string) {
    const id = sessionID ?? currentSessionID() ?? COMPOSER
    transient.clear(id, ["model"])
    batch(() => {
      models.select(providerID, modelID, id)
      if (isDraftScope(id)) {
        const model = { providerID, modelID }
        const agent = agentForScope(id)
        const value = store.variantSelections[variantKey(model, agent, id)] ?? variantForAgent(agent, model)
        const list = Object.keys(provider.findModel(model)?.variants ?? {})
        rememberEffort(agent, model, value === "" ? "" : (preserveVariant(value, list) ?? ""))
      }
    })
  }

  function selectKiloModel(modelID?: string, agent?: string) {
    if (!modelID && !agent) return
    setPendingKiloModel({ ...(modelID && { modelID }), ...(agent && { agent }), after: catalog() })
    if (modelID) vscode.postMessage({ type: "requestProviders" })
  }

  const unsubKiloModel = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type === "providersLoaded") {
      setCatalog((value) => value + 1)
      transient.applyPolicy(message.policy)
      return
    }
    if (message.type === "selectKiloModel") selectKiloModel(message.modelID, message.agent)
  })
  onCleanup(unsubKiloModel)

  createEffect(() => {
    const pending = pendingKiloModel()
    if (!pending || agents().length === 0 || (pending.modelID && catalog() <= pending.after)) return
    setPendingKiloModel(null)
    if (pending.modelID && !provider.providers()[KILO_PROVIDER_ID]?.models[pending.modelID]) {
      console.warn("[Kilo New] Ignoring unavailable Kilo catalog model:", pending.modelID)
      return
    }
    if (pending.agent && !agentNames().has(pending.agent)) {
      console.warn("[Kilo New] Ignoring unavailable Kilo agent:", pending.agent)
      return
    }
    if (pending.agent) selectAgent(pending.agent)
    if (pending.modelID) selectModel(KILO_PROVIDER_ID, pending.modelID)
  })

  function submission(sessionID: string | undefined, model: ModelSelection) {
    return {
      model: { providerID: model.providerID, modelID: model.modelID },
      variant: variants.request(sessionID),
      agent: resolvePromptAgent({
        sessionID,
        selections: store.agentSelections,
        pending: pendingAgentSelection(),
      }),
    }
  }

  function hideErrors(sid?: string) {
    const ids = errorIDs(store.messages[sid ?? ""] ?? [])
    if (ids.length === 0) return
    setHiddenErrors((prev) => {
      const next = new Set(prev)
      for (const id of ids) next.add(id)
      return next
    })
  }

  function clearHiddenErrors(ids: string[]) {
    if (ids.length === 0) return
    setHiddenErrors((prev) => {
      const next = new Set(prev)
      for (const id of ids) next.delete(id)
      if (next.size === prev.size) return prev
      return next
    })
  }

  function modelForAgent(agentName: string): ModelSelection | null {
    return getAgentModel(preferences(), environment(), agentName)
  }

  // Handle agentsLoaded immediately (not in onMount) so we never miss
  // the initial push that arrives before the DOM mounts. This mirrors the
  // pattern used by ProviderProvider for providersLoaded.
  const unsubAgents = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type !== "agentsLoaded") {
      return
    }
    setAgents(message.agents)
    setAllAgents(message.allAgents ?? message.agents)
    setDefaultAgent(message.defaultAgent)

    const names = new Set(message.agents.map((a) => a.name))

    // Reset pending selection if the agent no longer exists (e.g. after org switch)
    const pending = pendingAgentSelection()
    if (!pending || !names.has(pending)) {
      setPendingAgentSelection(message.defaultAgent)
    }

    // Clear per-session selections that reference a mode no longer available
    setStore(
      "agentSelections",
      produce((selections) => {
        for (const sid of Object.keys(selections)) {
          if (selections[sid] && !names.has(selections[sid]!)) delete selections[sid]
        }
      }),
    )

    // Rescan already-loaded session info and message history so sessions that
    // arrived before agentsLoaded (and therefore got no agent selection) are
    // backfilled now that we know the valid agent names.
    batch(() => {
      for (const info of Object.values(store.sessions)) recoverInfo(info, names)
      for (const [sid, msgs] of Object.entries(store.messages)) {
        recoverPrefs(sid, msgs, names)
      }
    })
  })

  // Request agents immediately; if the extension's httpClient is not yet ready,
  // extensionDataReady will fire once initialization completes and we retry once.
  vscode.postMessage({ type: "requestAgents" })

  // Skills loaded from the CLI backend
  const unsubSkills = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type === "skillsLoaded") {
      setSkills(message.skills)
    }
  })

  const refreshSkills = () => {
    vscode.postMessage({ type: "requestSkills" })
  }

  const removeSkill = (location: string) => {
    setSkills((prev) => prev.filter((s) => s.location !== location))
    vscode.postMessage({ type: "removeSkill", location })
  }

  // Handle permission events immediately (not in onMount) so we never miss
  // the first permission request that may arrive before the DOM mounts.
  // This matches the pattern already used for agentsLoaded and skillsLoaded.
  const unsubPermissions = vscode.onMessage((message: ExtensionMessage) => {
    switch (message.type) {
      case "permissionRequest":
        handlePermissionRequest(message.permission)
        break
      case "permissionResolved":
        handlePermissionResolved(message.permissionID)
        break
      case "permissionError":
        handlePermissionError(message.permissionID, message.stale, message.message)
        break
    }
  })
  onCleanup(unsubPermissions)

  // MCP runtime status from the CLI backend, plus OAuth sign-in state and
  // per-attempt outcomes owned by the host's McpAuthService.
  const unsubMcpStatus = vscode.onMessage((message: ExtensionMessage) => {
    mcp.accept(message)
  })

  // Request MCP data immediately; retry once on extensionDataReady if still missing.
  mcp.requestStatus()
  mcp.request()

  const retryMcp = () => {
    if (agents().length === 0) vscode.postMessage({ type: "requestAgents" })
    if (Object.keys(mcp.status()).length === 0) mcp.requestStatus()
    if (mcp.state().needsAuth.length === 0) mcp.request()
  }

  const fallback = setTimeout(retryMcp, 3000)

  const unsubReady = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type !== "extensionDataReady") return
    unsubReady()
    clearTimeout(fallback)
    retryMcp()
  })

  onCleanup(() => {
    unsubAgents()
    unsubSkills()
    unsubMcpStatus()
    unsubReady()
    clearTimeout(fallback)
  })

  onCleanup(variants.load())

  // Load persisted recent models from extension globalState
  const unsubRecents = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type !== "recentsLoaded") return
    setStore("recentModels", message.recents)
  })
  vscode.postMessage({ type: "requestRecents" })
  onCleanup(unsubRecents)

  const unsubModelUsage = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type !== "modelUsageLoaded") return
    setStore("modelUsageHistory", message.usage)
  })
  vscode.postMessage({ type: "requestModelUsage" })
  onCleanup(unsubModelUsage)
  // Load persisted favorite models from extension globalState
  const unsubFavorites = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type !== "favoritesLoaded") return
    setStore("favoriteModels", message.favorites)
  })
  vscode.postMessage({ type: "requestFavorites" })
  onCleanup(unsubFavorites)

  function handleError(message: Extract<ExtensionMessage, { type: "error" }>) {
    if (!message.sessionID || message.sessionID === currentSessionID()) setLoading(false)
    if (message.sessionID) patchPage(message.sessionID, { loadingInitial: false, loadingOlder: false })
    if (message.code !== REVERT_ERROR_CODE || nested) return
    showToast({
      variant: "error",
      title: language.t("common.requestFailed"),
      description: language.t(REVERT_ERROR_CODE),
    })
  }

  function closed(message: Extract<ExtensionMessage, { type: "sessionTurnClosed" }>) {
    if (message.eventID && closeMap[message.sessionID]?.eventID === message.eventID) return
    if (message.reason === "completed" && closeMap[message.sessionID]?.reason === "error") return
    const ids = recoveries.get(message.sessionID)
    if (message.reason === "completed" && ids) {
      setStore("messages", message.sessionID, (msgs = []) => msgs.filter((msg) => !ids.has(msg.id)))
    }
    recoveries.delete(message.sessionID)
    setCloseMap(message.sessionID, {
      reason: message.reason,
      parentID: message.parentID,
      eventID: message.eventID,
      seen: false,
    })
  }

  function failed(id: string, message: Message, phase?: "admission" | "execution") {
    if (phase === "admission") return
    if (message.error?.name === "ContextOverflowError" && closeMap[id]?.reason !== "error") {
      const ids = recoveries.get(id) ?? new Set<string>()
      ids.add(message.id)
      recoveries.set(id, ids)
      return
    }
    recoveries.delete(id)
    setCloseMap(id, { reason: "error", parentID: store.sessions[id]?.parentID ?? undefined })
  }

  function toggleFavorite(providerID: string, modelID: string) {
    const key = `${providerID}/${modelID}`
    const idx = store.favoriteModels.findIndex((f) => `${f.providerID}/${f.modelID}` === key)
    const updated =
      idx >= 0 ? store.favoriteModels.filter((_, i) => i !== idx) : [...store.favoriteModels, { providerID, modelID }]
    const action = idx >= 0 ? "remove" : "add"
    setStore("favoriteModels", updated)
    vscode.postMessage({ type: "toggleFavorite", action, providerID, modelID })
  }

  function handleStreamMessage(message: ExtensionMessage): boolean {
    if (handleWakeupMessage(message)) return true
    if (!streamMessage(message)) return false
    if (message.type === "partUpdated") {
      handlePartUpdated(message.sessionID, message.messageID, message.part, message.delta)
      return true
    }

    if (message.type === "partsUpdated") {
      message.updates.forEach((u) => handlePartUpdated(u.sessionID, u.messageID, u.part, u.delta))
      return true
    }

    if (message.type === "partRemoved") {
      handlePartRemoved(message.sessionID, message.messageID, message.partID)
      return true
    }

    return false
  }

  function handleModelUsageMessage(message: ExtensionMessage): boolean {
    if (message.type !== "sessionModelUsageLoaded") return false
    const state = store.modelUsage[message.sessionID]
    if (state?.requestID === message.requestID) {
      setStore("modelUsage", message.sessionID, {
        requestID: message.requestID,
        data: message.data,
        dollarScope: message.dollarScope,
      })
    }
    return true
  }

  function refreshModelUsageForMessage(message: ExtensionMessage) {
    if (message.type === "sessionModelUsageChanged") {
      if (modelUsageRelated(message.sessionID)) queueModelUsageRefresh()
      return
    }
    if (message.type === "partUpdated") {
      if (message.part.type === "step-finish" && modelUsageRelated(message.sessionID)) queueModelUsageRefresh()
      return
    }
    if (message.type === "partsUpdated") {
      if (message.updates.some((item) => item.part.type === "step-finish" && modelUsageRelated(item.sessionID))) {
        queueModelUsageRefresh()
      }
      return
    }
    if (message.type === "partRemoved" || message.type === "messageRemoved" || message.type === "sessionDeleted") {
      if (modelUsageRelated(message.sessionID, store.sessions[message.sessionID]?.parentID)) queueModelUsageRefresh()
      return
    }
    if (message.type === "sessionCreated" && modelUsageRelated(message.session.id, message.session.parentID)) {
      queueModelUsageRefresh()
      return
    }
    if (message.type === "extensionDataReady") queueModelUsageRefresh()
  }

  function handleCloudMessage(message: ExtensionMessage) {
    if (message.type === "cloudSessionDataLoaded") {
      batch(() => {
        if (!dollars.acceptPreview(message)) return
        handleCloudSessionDataLoaded(message.cloudSessionId, message.title, message.messages)
      })
    }
    if (message.type === "cloudSessionImportFailed") {
      if (!message.requestID || dollars.previewCurrent(message.cloudSessionId, message.requestID)) cloudFailed(message)
    }
  }

  function handleExtensionMessage(message: ExtensionMessage): void {
    // Route suggestion messages (extracted to stay within complexity limit)
    routeSuggestionMessage(message)
    if (handleModelUsageMessage(message)) return
    refreshModelUsageForMessage(message)
    if (handleStreamMessage(message)) return
    handleCommandCompletion(message)
    handleResumeResult(message)
    cah.handleMessage(message)
    handleCloudMessage(message)
    handleCompactToolsMessage(message, transcriptDropped, removedSessions, setTools, patchToolPart, dropToolPart)
    switch (message.type) {
      case "sessionCreated":
        handleSessionCreated(message.session, message.draftID)
        break

      case "messagesLoaded":
        handleMessagesLoaded(message.sessionID, message.messages, {
          mode: message.mode,
          cursor: message.cursor,
          hasMore: message.hasMore,
          since: message.since,
        })
        break

      case "messageCreated":
        handleMessageCreated(message.message)
        break

      case "sessionStatus":
        handleSessionStatus(message.sessionID, message.status, message.attempt, message.message, message.next)
        break

      case "sessionTurnClosed":
        closed(message)
        break

      case "todoUpdated":
        handleTodoUpdated(message.sessionID, message.items)
        break

      case "questionRequest":
        handleQuestionRequest(message.question)
        break

      case "questionResolved":
        handleQuestionResolved(message.requestID)
        break

      case "questionError":
        handleQuestionError(message.requestID)
        break

      case "clearPendingPrompts":
        setPermissions([])
        setQuestions([])
        setSuggestions([])
        setRespondingPermissions(new Set<string>())
        terminalPermissions.clear()
        setSuggestionErrors(new Set<string>())
        setRespondingSuggestions(new Set<string>())
        break

      case "sessionsLoaded":
        handleSessionsLoaded(
          message.sessions,
          message.preserveSessionIds,
          message.append,
          message.hasMore,
          message.projectId,
        )
        break

      case "sessionUpdated":
        handleSessionUpdated(message.session)
        break

      case "sessionDeleted":
        handleSessionDeleted(message.sessionID)
        setDismissals(
          produce((map) => {
            delete map[message.sessionID]
          }),
        )
        break

      case "messageRemoved":
        handleMessageRemoved(message.sessionID, message.messageID)
        break

      case "sessionError": {
        if (!message.error || message.error.name === "MessageAbortedError") break
        const sid = message.sessionID ?? currentSessionID()
        if (!sid) break
        // Find the last user message in this session to use as parentID
        const msgs = store.messages[sid] ?? []
        const parent = [...msgs].reverse().find((m) => m.role === "user")
        const errorMsg: Message = {
          id: Identifier.ascending("message"),
          sessionID: sid,
          role: "assistant",
          createdAt: new Date().toISOString(),
          parentID: parent?.id,
          error: message.error,
          sessionErrorID: message.eventID,
        }
        failed(sid, errorMsg, message.phase)
        handleMessageCreated(errorMsg)
        break
      }
      case "error":
        handleError(message)
        break

      case "sendMessageFailed":
        handleSendMessageFailed(message as unknown as SendMessageFailedMessage)
        break

      case "cloudSessionImported":
        handleCloudSessionImported(message.cloudSessionId, message.session)
        break

      case "worktreeStatsLoaded":
        setWorktreeStats({ files: message.files, additions: message.additions, deletions: message.deletions })
        break
    }
  }

  function cloudFailed(message: CloudSessionImportFailedMessage) {
    const failedKey = `cloud:${message.cloudSessionId}`
    pruneCloudOrphans(failedKey)
    setStore(
      produce((s) => {
        delete s.sessions[failedKey]
        delete s.messages[failedKey]
        delete s.toolParts[failedKey]
      }),
    )
    // The preview uses the raw id; the session and draft use the synthetic key.
    clearIfOn(cloudPreviewId, () => setLoading(false), message.cloudSessionId)
    clearIfOn(cloudPreviewId, () => setCloudPreviewId(null), message.cloudSessionId)
    clearIfOn(currentSessionID, () => setCurrentSessionID(undefined), failedKey)
    clearIfOn(draftSessionID, () => setDraftSessionID(undefined), failedKey)
    showToast({
      variant: "error",
      title: language.t("session.cloud.import.failed") ?? "Failed to import cloud session",
      description: message.error,
    })
    console.error("[Kilo New] Cloud session import failed:", message.error)
  }

  onMount(() => {
    const unsubscribeProject = vscode.onMessage(trackAgentProject)
    const unsubscribeAck = vscode.onMessage((message) => {
      if (message.type !== "sessionAcknowledged") return
      if (closeMap[message.sessionID]?.eventID === message.eventID) setCloseMap(message.sessionID, "seen", true)
    })
    const apply = (items: ExtensionMessage[]) => batch(() => items.forEach(handleExtensionMessage))
    const frames = createFrameQueue(apply, streamMessage)
    const unsubscribe = vscode.onMessage((message) => {
      if (!isStaleAgentSession(message, agentProjectId())) frames.push(message)
    })
    onCleanup(() => {
      unsubscribeProject()
      unsubscribeAck()
      unsubscribe()
      frames.cancel()
    })
  })

  // Event handlers
  function handleSessionCreated(session: SessionInfo, draftID?: string) {
    removedSessions.delete(session.id)
    releasedTranscripts.delete(session.id)
    if (draftID) wantedTranscripts.add(session.id)
    freshSessions.add(session.id)
    if (draftID) aborts.move(draftID, session.id)
    batch(() => {
      setStore("sessions", session.id, session)

      if (draftID && submissionMap[draftID]) {
        const submissions = submissionMap[draftID]
        for (const [id, scope] of pendingSubmissions) {
          if (scope === draftID) pendingSubmissions.set(id, session.id)
        }
        setSubmissionMap(session.id, (count = 0) => count + submissions)
        setSubmissionMap(
          produce((map) => {
            delete map[draftID]
          }),
        )
        if (timingMap[draftID] && !timingMap[session.id]) {
          setTimingMap(session.id, timingMap[draftID])
        }
        setTimingMap(
          produce((map) => {
            delete map[draftID]
          }),
        )
      }

      const drafts = draftID ? store.messages[draftID] : undefined
      if (draftID && drafts?.length) {
        const current = store.messages[session.id] ?? []
        const ids = new Set(current.map((message) => message.id))
        const promoted = drafts
          .filter((message) => !ids.has(message.id))
          .map((message) => ({ ...message, sessionID: session.id }))
        setStore("messages", session.id, [...current, ...promoted])

        const pending = pendingOptimistic.get(draftID)
        if (pending) {
          const merged = pendingOptimistic.get(session.id) ?? new Set<string>()
          for (const id of pending) merged.add(id)
          pendingOptimistic.set(session.id, merged)
          pendingOptimistic.delete(draftID)
        }
        setLoaded((prev) => {
          if (prev.has(session.id)) return prev
          const next = new Set(prev)
          next.add(session.id)
          return next
        })
        patchPage(session.id, { lastMutation: "append" })
        setPages(
          produce((state) => {
            delete state[draftID]
          }),
        )
      }

      // Only initialize messages if none exist yet — a cloud session import
      // (handleCloudSessionImported) may have already populated messages for
      // this session ID. The SSE session.created event can race with the
      // cloudSessionImported message, and wiping to [] causes a flash of
      // the empty/welcome screen.
      if (!store.messages[session.id]?.length) {
        setStore("messages", session.id, [])
      }
      if (!store.toolParts[session.id]) setStore("toolParts", session.id, [])

      const pendingAgent = draftID ? store.agentSelections[draftID] : pendingAgentSelection()
      const pendingPicks = draftID ? store.sessionOverrides[draftID] : undefined
      if (draftID) {
        // Goal commands have no optimistic messages, but their empty draft cache must also be removed.
        setStore(
          "messages",
          produce((messages) => {
            delete messages[draftID]
          }),
        )
        const entries = transferVariants(store.variantSelections, draftID, session.id)
        for (const [key, value] of Object.entries(entries)) {
          setStore("variantSelections", key, value)
          vscode.postMessage({ type: "persistVariant", key, value })
        }
        if (pendingAgent) setStore("agentSelections", session.id, pendingAgent)
        // Move the draft's whole per-agent pick map, so each agent keeps its model.
        if (pendingPicks) setStore("sessionOverrides", session.id, pendingPicks)
        memory.forget(draftID)
        agentDrafts.promote(draftID)
      } else if (pendingAgent && !store.agentSelections[session.id]) {
        setStore("agentSelections", session.id, pendingAgent)
        setPendingAgentSelection(null)
        memory.forget(COMPOSER)
      }
      // After the draft and pending agent, so local choices win.
      recoverInfo(session)

      const active = currentSessionID()
      const draft = draftSessionID()
      if (draftID && (draft === draftID || active === draftID)) {
        setCurrentSessionID(session.id)
        setDraftSessionID(session.id)
        setUserClearedSession(false)
      }
    })
  }

  function patchPage(sessionID: string, patch: Partial<MessagePageState>) {
    setPages(sessionID, { ...(pages[sessionID] ?? emptyPageState), ...patch })
  }

  function withPending(sessionID: string, messages: Message[]) {
    const current = store.messages[sessionID] ?? []
    const merged = preserveSessionErrors(current, messages)
    const pending = pendingOptimistic.get(sessionID)
    if (!pending || pending.size === 0) return merged
    const ids = new Set(merged.map((msg) => msg.id))
    const orphans = current.filter((msg) => pending.has(msg.id) && !ids.has(msg.id))
    return [...merged, ...orphans]
  }

  function setTools(sessionID: string, tools: ToolPart[], mode?: MessageLoadMode) {
    setStore("toolParts", sessionID, mode === "replace" ? tools : reconcileSessionToolParts(tools))
  }

  function rebuildToolParts(
    sessionID: string,
    messages: Message[],
    parts?: Record<string, Part[]>,
    mode?: MessageLoadMode,
  ) {
    const tools = buildSessionToolParts(
      messages,
      (msg) => parts?.[msg.id] ?? stash.peek(msg.id) ?? untrack(() => store.parts[msg.id]) ?? msg.parts,
    )
    setTools(sessionID, tools, mode)
  }

  function patchToolPart(sessionID: string | undefined, messageID: string, part: Part) {
    const sid = sessionID ?? part.sessionID
    if (!sid) return
    if (part.type !== "tool") return
    const tools = upsertSessionToolPart(store.toolParts[sid] ?? [], part, { id: messageID, sessionID: sid })
    setTools(sid, tools)
  }

  function dropToolPart(sessionID: string | undefined, partID: string) {
    if (!sessionID) return
    setTools(sessionID, removeSessionToolPart(store.toolParts[sessionID] ?? [], partID))
  }

  function dropMessageTools(sessionID: string, messageID: string) {
    setTools(sessionID, removeSessionToolPartsForMessage(store.toolParts[sessionID] ?? [], messageID))
  }

  function handleMessagesLoaded(
    sessionID: string,
    messages: Message[],
    input: { mode?: Exclude<MessageLoadMode, "focus">; cursor?: string; hasMore?: boolean; since?: number } = {},
  ) {
    const mode = input.mode ?? "replace"
    const reset = mode === "prepend"
    // A released session's rows come back only when the user asks for it: a
    // selection clears the marker before it posts its fetch, so a snapshot that
    // arrives on its own, such as the host re-syncing a still-running child,
    // cannot rebuild the transcript behind a closed panel.
    if (transcriptDropped(sessionID) || !transcriptWanted(sessionID)) return

    if (submissionMap[sessionID]) {
      for (const message of messages) {
        if (message.role !== "assistant" || !message.parentID) continue
        if (pendingSubmissions.get(message.parentID) !== sessionID) continue
        if (
          !message.error &&
          (typeof message.time?.completed !== "number" ||
            !message.finish ||
            message.finish === "tool-calls" ||
            message.finish === "unknown")
        )
          continue
        finishSubmission(message.parentID)
      }
    }

    // Reconcile fast-path: if the tail matches local state shape-wise, every
    // message+part-count already agrees with the server. Skip the reactive
    // store churn entirely — virtualizer and rendering stay untouched.
    if (
      mode === "reconcile" &&
      sameReconcileShape(store.messages[sessionID] ?? [], messages, (id) => store.parts[id])
    ) {
      const parts = messageParts(messages)
      for (const msg of messages) {
        if (store.parts[msg.id]) delete parts[msg.id]
      }
      rebuildToolParts(sessionID, messages, parts)
      patchPage(sessionID, { lastMutation: "update" })
      return
    }

    batch(() => {
      setLoaded((prev) => {
        if (prev.has(sessionID)) return prev
        const next = new Set(prev)
        next.add(sessionID)
        return next
      })
      if (sessionID === currentSessionID()) setLoading(false)

      const current = store.messages[sessionID] ?? []
      const merged =
        mode === "prepend" || mode === "reconcile"
          ? mergeMessages(current, messages, mode)
          : withPending(sessionID, messages)
      const loadedParts: Record<string, Part[]> = {}
      // "replace" mode (session switch): assign directly — reconcile's O(n)
      // diff is unnecessary when the entire list is new, and its reactive
      // proxy creation for each message object dominated the trace (~900ms).
      // "prepend" / "reconcile": reconcile to preserve existing proxies.
      if (mode === "replace") {
        const keep = new Set(merged.map((message) => message.id))
        const removed = current.filter((message) => !keep.has(message.id)).map((message) => message.id)
        clearHiddenErrors(removed)
        setStore(
          "parts",
          produce((parts) => {
            for (const id of removed) {
              stash.remove(id)
              optimisticParts.delete(id)
              delete parts[id]
            }
          }),
        )
        setStore("messages", sessionID, merged)
      } else {
        setStore("messages", sessionID, reconcile(merged, { key: "id" }))
      }

      const cutoff = Math.max(0, messages.length - 15)
      for (let i = 0; i < messages.length; i++) {
        const msg = messages[i]!
        const parts = msg.parts?.map(isolate) ?? []
        if (mode === "reconcile" && store.parts[msg.id] && !optimisticParts.has(msg.id)) {
          const merged = mergeParts(store.parts[msg.id], parts, input.since ?? Number.POSITIVE_INFINITY)
          setStore("parts", msg.id, reconcile(merged, { key: "id" }))
          stash.remove(msg.id)
          continue
        }
        if (parts.length > 0) {
          const pending = optimisticParts.get(msg.id)
          const next = pending
            ? mergeOptimisticParts(store.parts[msg.id] ?? stash.peek(msg.id) ?? [], pending, parts)
            : { parts, pending: undefined }
          if (next.pending?.size) optimisticParts.set(msg.id, next.pending)
          if (next.pending?.size === 0) optimisticParts.delete(msg.id)
          loadedParts[msg.id] = next.parts
          if (i >= cutoff) {
            setStore("parts", msg.id, next.parts)
            stash.remove(msg.id)
          } else {
            stash.put(msg.id, next.parts)
          }
          continue
        }
        if (mode === "reconcile") stash.remove(msg.id)
      }

      rebuildToolParts(sessionID, merged, loadedParts, mode)

      // "reconcile" is a background tail refresh, not a page navigation —
      // preserve the existing pagination cursor/hasMore so "load earlier"
      // keeps working.
      if (mode === "reconcile") {
        patchPage(sessionID, { lastMutation: "update" })
      } else {
        setPages(sessionID, {
          loadingInitial: false,
          loadingOlder: false,
          before: input.cursor,
          hasMore: input.hasMore ?? Boolean(input.cursor),
          lastMutation: mode,
        })
      }

      const revert = store.sessions[sessionID]?.revert ?? undefined
      if (revert) resetTodos(sessionID, revert)
      recoverPrefs(sessionID, merged)

      const cloudIDs = pendingCloudPrune.get(sessionID)
      if (cloudIDs?.size) {
        const live = new Set(messages.map((m) => m.id))
        setStore(
          "parts",
          produce((p) => {
            for (const id of cloudIDs) if (!live.has(id)) delete p[id]
          }),
        )
        for (const id of cloudIDs) stash.remove(id)
        pendingCloudPrune.delete(sessionID)
      }
    })
    if (reset) requestAnimationFrame(() => patchPage(sessionID, { lastMutation: undefined }))
  }

  function handleMessageCreated(message: Message) {
    const wanted = transcriptWanted(message.sessionID)
    if (transcriptDropped(message.sessionID) || (!message.sessionErrorID && !wanted)) return
    if (message.role === "assistant") clearSessionDraftDiscarded(message.sessionID)
    // Message confirmed by server — no longer optimistic.
    // Keep placeholder parts until their canonical part.updated events arrive.
    // The message.updated SSE event does not include parts, so clearing them
    // here makes a queued prompt render only its status during that gap.
    const pending = pendingOptimistic.get(message.sessionID)
    const confirmed = pending?.delete(message.id) === true
    const exists = (store.messages[message.sessionID] ?? []).some((msg) => msg.id === message.id)
    if (!message.sessionErrorID && (!exists || confirmed)) transient.clear(message.sessionID)
    setStore("messages", message.sessionID, (msgs = []) => {
      if (message.sessionErrorID && msgs.some((msg) => msg.sessionErrorID === message.sessionErrorID)) return msgs
      const current = withoutResolvedSessionErrors(msgs, [message])
      // Check if message already exists (optimistic or update case).
      // Since we now use the same messageID for optimistic and server messages,
      // this naturally handles the optimistic→real transition.
      const idx = current.findIndex((m) => m.id === message.id)
      if (idx >= 0) {
        const updated = [...current]
        updated[idx] = { ...current[idx], ...message }
        return updated
      }
      return [...current, message]
    })
    patchPage(message.sessionID, { lastMutation: exists ? "update" : "append" })

    recoverPrefs(message.sessionID, [message])

    if (message.parts && message.parts.length > 0) {
      optimisticParts.delete(message.id)
      stash.remove(message.id)
      setStore("parts", message.id, message.parts.map(isolate))
    }
    if (!message.sessionErrorID && wanted) {
      rebuildToolParts(message.sessionID, store.messages[message.sessionID] ?? [])
    }
  }

  function handleResumeResult(message: ExtensionMessage): void {
    if (message.type !== "sessionResumeResult" || !message.error) return
    finishSubmission(message.requestID)
    showToast({ variant: "error", title: language.t("prompt.action.continue"), description: message.error })
  }

  function handleCommandCompletion(message: ExtensionMessage): void {
    if (message.type === "sessionCommandCompleted") finishSubmission(message.messageID)
  }

  function handlePartUpdated(
    sessionID: string | undefined,
    messageID: string | undefined,
    part: Part,
    delta?: PartDelta,
  ) {
    // Get messageID from the part itself if not provided in the message
    const effectiveMessageID = messageID || part.messageID

    if (!effectiveMessageID) {
      console.warn("[Kilo New] Part updated without messageID:", part.id, part.type)
      return
    }

    if (transcriptDropped(sessionID ?? part.sessionID) || !transcriptWanted(sessionID ?? part.sessionID)) return

    if (sessionID) patchPage(sessionID, { lastMutation: "update" })
    patchToolPart(sessionID, effectiveMessageID, part)
    // Tool rows animate only when they mount right after a streamed update.
    if (part.type === "tool") touch(part.id)

    // If the stash has parts for this message, hydrate them first so the
    // SSE update merges into the full part list rather than an empty array.
    const stashed = stash.peek(effectiveMessageID)
    if (stashed) {
      stash.remove(effectiveMessageID)
      setStore("parts", effectiveMessageID, stashed)
    }

    const current = store.parts[effectiveMessageID] ?? []
    const index = current.findIndex((item) => item.id === part.id)
    const pending = optimisticParts.get(effectiveMessageID)
    if (index < 0 && pending) {
      const merged = mergeOptimisticPart(current, pending, part)
      setStore("parts", effectiveMessageID, merged.parts)
      if (merged.replaced) {
        pending.delete(merged.replaced)
        if (pending.size === 0) optimisticParts.delete(effectiveMessageID)
      }
      return
    }

    setStore(
      "parts",
      produce((parts) => {
        if (!parts[effectiveMessageID]) {
          parts[effectiveMessageID] = []
        }

        const list = parts[effectiveMessageID]
        const existingIndex = list.findIndex((p) => p.id === part.id)

        if (existingIndex >= 0) {
          // Update existing part
          const existing = list[existingIndex]
          if (
            delta?.type === "text-delta" &&
            delta.textDelta &&
            (existing.type === "text" || existing.type === "reasoning")
          ) {
            // Append text delta to text or reasoning parts
            ;(existing as { text: string }).text += delta.textDelta
          } else {
            // Preserve the proxy identity so Solid does not remount tool UI
            // during streaming updates and restart pending animations.
            const target = existing as unknown as Record<string, unknown>
            for (const key of Object.keys(target)) {
              if (!(key in part)) delete target[key]
            }
            Object.assign(existing, part)
          }
        } else {
          // Add new part
          list.push(isolate(part))
        }
      }),
    )
  }

  function handlePartRemoved(sessionID: string | undefined, messageID: string, partID: string) {
    if (transcriptDropped(sessionID) || !transcriptWanted(sessionID)) return
    if (sessionID) patchPage(sessionID, { lastMutation: "update" })
    dropToolPart(sessionID, partID)
    stash.removePart(messageID, partID)

    setStore(
      "parts",
      produce((parts) => {
        const list = parts[messageID]
        if (!list) return
        const idx = list.findIndex((p) => p.id === partID)
        if (idx < 0) return
        list.splice(idx, 1)
      }),
    )
  }

  function handleSessionStatus(
    sessionID: string,
    newStatus: SessionStatus,
    attempt?: number,
    message?: string,
    next?: number,
  ) {
    if (removedSessions.has(sessionID)) return
    const shouldAbort = aborts.update(sessionID, newStatus)
    confirmSubmissions(sessionID)
    const prev = statusMap[sessionID]?.type ?? "idle"
    const info: SessionStatusInfo =
      newStatus === "retry"
        ? { type: "retry", attempt: attempt ?? 0, message: message ?? "", next: next ?? 0 }
        : newStatus === "offline"
          ? { type: "offline", message: message ?? "" }
          : { type: newStatus }
    setStatusMap(sessionID, info)
    if (newStatus === "busy" || newStatus === "retry") clearClose(sessionID)
    if (prev === "idle" && newStatus !== "idle") startTiming(sessionID)
    if (newStatus === "idle") {
      if (!goal(sessionID))
        setTimingMap(
          produce((map) => {
            delete map[sessionID]
          }),
        )
      for (const msg of store.messages[sessionID] ?? []) optimisticParts.delete(msg.id)
      // Session is idle - any remaining pending optimistic IDs are either
      // already confirmed (messageCreated removed them) or orphaned (queued
      // callbacks were dropped on abort). Clean up the tracking set; the
      // messages themselves will be reconciled on the next messagesLoaded.
      pendingOptimistic.delete(sessionID)
    }
    if (shouldAbort) vscode.postMessage({ type: "abort", sessionID, scope: "session" })
  }

  function handlePermissionRequest(permission: PermissionRequest) {
    if (removedSessions.has(permission.sessionID)) return
    if (isTerminalPermission(permission.id, permission.sessionID)) return
    setPermissions((prev) => upsertPermission(prev, permission))
  }

  function handlePermissionResolved(permissionID: string) {
    markTerminalPermission(permissionID, permissions().find((p) => p.id === permissionID)?.sessionID)
    setPermissions((prev) => prev.filter((p) => p.id !== permissionID))
    setRespondingPermissions((prev) => {
      if (!prev.has(permissionID)) return prev
      const next = new Set(prev)
      next.delete(permissionID)
      return next
    })
  }

  function handlePermissionError(permissionID: string, stale?: boolean, message?: string) {
    setRespondingPermissions((prev) => {
      if (!prev.has(permissionID)) return prev
      const next = new Set(prev)
      next.delete(permissionID)
      return next
    })
    if (stale) {
      markTerminalPermission(permissionID, permissions().find((p) => p.id === permissionID)?.sessionID)
      setPermissions((prev) => prev.filter((p) => p.id !== permissionID))
      return
    }
    showToast({ variant: "error", title: message ?? language.t("settings.permissions.toast.updateFailed.title") })
  }

  function handleQuestionRequest(question: QuestionRequest) {
    if (removedSessions.has(question.sessionID)) return
    setQuestions((prev) => {
      const idx = prev.findIndex((q) => q.id === question.id)
      if (idx === -1) return [...prev, question]
      const next = prev.slice()
      next[idx] = question
      return next
    })
  }

  function handleQuestionResolved(requestID: string) {
    setQuestions((prev) => prev.filter((q) => q.id !== requestID))
    setQuestionErrors((prev) => {
      const next = new Set(prev)
      next.delete(requestID)
      return next
    })
  }

  function handleQuestionError(requestID: string) {
    setQuestionErrors((prev) => new Set(prev).add(requestID))
  }

  function handleSuggestionRequest(suggestion: SuggestionRequest) {
    if (removedSessions.has(suggestion.sessionID)) return
    setSuggestions((prev) => {
      const idx = prev.findIndex((item) => item.id === suggestion.id)
      if (idx === -1) return [...prev, suggestion]
      const next = prev.slice()
      next[idx] = suggestion
      return next
    })
  }

  function handleSuggestionResolved(requestID: string) {
    setSuggestions((prev) => prev.filter((item) => item.id !== requestID))
    setRespondingSuggestions((prev) => {
      if (!prev.has(requestID)) return prev
      const next = new Set(prev)
      next.delete(requestID)
      return next
    })
    setSuggestionErrors((prev) => {
      if (!prev.has(requestID)) return prev
      const next = new Set(prev)
      next.delete(requestID)
      return next
    })
  }

  function handleSuggestionError(requestID: string) {
    setRespondingSuggestions((prev) => {
      if (!prev.has(requestID)) return prev
      const next = new Set(prev)
      next.delete(requestID)
      return next
    })
    setSuggestionErrors((prev) => new Set(prev).add(requestID))
  }

  /**
   * Route suggestion-related extension messages.
   * Extracted from the main message handler to stay within the complexity limit.
   */
  function routeSuggestionMessage(message: ExtensionMessage) {
    switch (message.type) {
      case "suggestionRequest":
        handleSuggestionRequest(message.suggestion)
        break
      case "suggestionResolved":
        handleSuggestionResolved(message.requestID)
        break
      case "suggestionError":
        handleSuggestionError(message.requestID)
        break
    }
  }

  const transient = createTransientErrors({
    notices: () => notices,
    set: (sessionID, list) => setNotices(sessionID, list),
  })

  /**
   * Handle a failed send: remove the optimistic message and show policy/model
   * failures as transient in-chat errors, leaving other failures as toasts.
   */
  function handleSendMessageFailed(message: SendMessageFailedMessage) {
    const sid = message.sessionID ?? message.draftID
    if (message.messageID) finishSubmission(message.messageID)
    if (!message.messageID && sid) aborts.clear(sid)
    if (sid && message.messageID) {
      pendingOptimistic.get(sid)?.delete(message.messageID)
      optimisticParts.delete(message.messageID)
      stash.remove(message.messageID)
      batch(() => {
        setStore("messages", sid, (msgs = []) => msgs.filter((m) => m.id !== message.messageID))
        dropMessageTools(sid, message.messageID!)
        setStore(
          "parts",
          produce((parts) => {
            delete parts[message.messageID!]
          }),
        )
      })
    }

    const reason = isPolicyRefusal(message.reason) ? message.reason : undefined
    if (reason && sid && transient.add(sid, "policy", { message: message.error, reason })) {
      if (!message.sessionID && message.draftID && draftSessionID() !== message.draftID)
        agentDrafts.prune(message.draftID)
      return
    }

    showToast({
      variant: "error",
      title: language.t("prompt.toast.promptSendFailed.title") ?? "Failed to send message",
      description: message.error,
    })

    if (!message.sessionID && message.draftID) {
      if (draftSessionID() !== message.draftID) agentDrafts.prune(message.draftID)
    }
  }

  function visibleToolParts(sessionID: string, messages: Message[]): ToolPart[] {
    const tools = store.toolParts[sessionID]
    if (!tools || tools.length === 0 || messages.length === 0) return []
    const ids = new Set(messages.map((msg) => msg.id))
    return tools.filter((part) => !part.messageID || ids.has(part.messageID))
  }

  const lineage = createMemo(() => ancestry(store.sessions, store.toolParts, closeMap))

  function sessionFamily(rootID: string): Set<string> {
    const ids = new Set([rootID])
    for (const id of ids) {
      for (const child of lineage().children.get(id) ?? []) ids.add(child)
    }
    return ids
  }

  function modelUsageRelated(sessionID: string, parentID?: string | null): boolean {
    const current = currentSessionID()
    if (!current) return false
    const ids = store.modelUsage[current]?.data?.sessionIDs
    if (ids?.includes(sessionID) || (!!parentID && ids?.includes(parentID))) return true
    const family = sessionFamily(current)
    if (family.has(sessionID) || (!!parentID && family.has(parentID))) return true
    return isSameSessionTree(current, sessionID, (id) => store.sessions[id], parentID)
  }

  /** Return permissions scoped to the given session's family (self + subagents). */
  function scopedPermissions(sessionID: string | undefined): PermissionRequest[] {
    if (!sessionID) return []
    const family = sessionFamily(sessionID)
    return permissions().filter((p) => family.has(p.sessionID))
  }

  /** Return questions scoped to the given session's family (self + subagents). */
  function scopedQuestions(sessionID: string | undefined): QuestionRequest[] {
    if (!sessionID) return []
    const family = sessionFamily(sessionID)
    return questions().filter((q) => family.has(q.sessionID))
  }

  function scopedSuggestions(sessionID: string | undefined): SuggestionRequest[] {
    if (!sessionID) return []
    const family = sessionFamily(sessionID)
    return suggestions().filter((item) => family.has(item.sessionID))
  }

  /** Session IDs directly holding a permission or blocking question. */
  const parkedIds = createMemo(() => {
    const ids = new Set<string>()
    for (const p of permissions()) ids.add(p.sessionID)
    for (const q of questions()) if (q.blocking !== false) ids.add(q.sessionID)
    return ids
  })

  /** Whether sid's family is parked on a user prompt or a transient offline state,
   *  so the working timer holds for as long as this is true. */
  const parked = (sid: string) => {
    const family = sessionFamily(sid)
    for (const id of parkedIds()) if (family.has(id)) return true
    return store.sessions[sid]?.goal?.active === true && statusMap[sid]?.type === "offline"
  }

  /** Ensure sid has a timing entry and, unless parked, start (or continue) its clock. */
  const startTiming = (sid: string) => {
    if (!timingMap[sid]) setTimingMap(sid, { active: 0 })
    if (parked(sid)) return
    setTimingMap(sid, "since", (v) => v ?? Date.now())
  }

  createTiming({
    sessions: () => Object.keys(store.sessions),
    timing: timingMap,
    running: goal,
    parked,
    start: startTiming,
    set: setTimingMap,
  })

  const disconnected = createMemo<boolean>((previous) => {
    const state = server.connectionState()
    return state === "connecting" ? previous : state !== "connected"
  }, false)
  const [activityMap, setActivityMap] = createStore<Record<string, Activity>>({})
  createComputed(() => {
    setActivityMap(
      reconcile(
        activities({
          parents: lineage().parents,
          statuses: statusMap,
          outcomes: closeMap,
          blocked: blockedSessionIds(permissions(), questions()),
          submitting: Object.keys(submissionMap),
          suggested: suggestions().map((item) => item.sessionID),
          scheduled: Object.keys(wakeups()),
          disconnected: disconnected(),
        }),
      ),
    )
  })
  const activityFor = (id: string | undefined): Activity => (id ? (activityMap[id] ?? "idle") : "idle")
  const acknowledge = (id: string) => {
    const outcome = closeMap[id]
    if (activityFor(id) !== "done" || !outcome?.eventID) return
    setCloseMap(id, "seen", true)
    vscode.postMessage({ type: "acknowledgeSession", sessionID: id, eventID: outcome.eventID })
  }
  const inUseFor = (id: string) => inUse(sessionFamily(id), statusMap, [...permissions(), ...questions()])

  function handleTodoUpdated(sessionID: string, items: TodoItem[]) {
    setStore("todos", sessionID, items)
  }

  function resetTodos(sessionID: string, revert?: NonNullable<SessionInfo["revert"]>) {
    const items = todoState({
      messages: store.messages[sessionID] ?? [],
      parts: (messageID) => store.parts[messageID] ?? stash.peek(messageID),
      revert,
    })
    setStore("todos", sessionID, items)
  }

  function handleSessionUpdated(session: SessionUpdate) {
    const changed = session.revert !== undefined
    const prev = store.sessions[session.id]?.revert
    const next = session.revert ?? undefined
    setStore("sessions", session.id, session)
    const info = store.sessions[session.id]
    if (info) recoverInfo(info)
    if (!changed || (prev?.messageID === next?.messageID && prev?.partID === next?.partID)) return
    clearClose(session.id)
    resetTodos(session.id, next)
  }

  function handleSessionsLoaded(
    loaded: SessionInfo[],
    preserve?: string[],
    append?: boolean,
    hasMore?: boolean,
    projectId?: string,
  ) {
    mergeSessionsLoaded({
      loaded,
      preserve,
      append,
      hasMore,
      open: paging.open(),
      fresh: freshSessions,
      setSessions: (updater) => setStore("sessions", produce(updater)),
    })
    batch(() => {
      for (const info of loaded) removedSessions.delete(info.id)
      for (const info of loaded) if (store.sessions[info.id]) recoverInfo(info)
    })
    paging.finish(hasMore ?? false)
    setSessionsProject(hasMore ? undefined : projectId)
  }

  // Drops the cached transcript. Todos are session state, not transcript state:
  // a release keeps them and only the delete path clears them. The session row,
  // drafts and event suppression also belong to the delete path.
  function dropTranscript(sessionID: string) {
    const ids = (store.messages[sessionID] ?? []).map((m) => m.id)
    for (const id of ids) optimisticParts.delete(id)
    for (const id of ids) stash.remove(id)
    clearHiddenErrors(ids)
    setStore(
      produce((s) => {
        delete s.messages[sessionID]
        for (const id of ids) delete s.parts[id]
        delete s.toolParts[sessionID]
      }),
    )
    // prettier-ignore
    setPages(produce((map) => { delete map[sessionID] }))
    // prettier-ignore
    setLoaded((prev) => { if (!prev.has(sessionID)) return prev; const next = new Set(prev); next.delete(sessionID); return next })
    pendingOptimistic.delete(sessionID)
  }

  // Release drops only the cached transcript: drafts, todos and the session's
  // events stay. It is still current, so clear its latched loading signal.
  function releaseSession(sessionID: string) {
    releasedTranscripts.add(sessionID)
    wantedTranscripts.delete(sessionID)
    dropTranscript(sessionID)
    if (sessionID === currentSessionID()) setLoading(false)
  }

  function handleSessionDeleted(sessionID: string) {
    removedSessions.add(sessionID)
    releasedTranscripts.delete(sessionID)
    wantedTranscripts.delete(sessionID)
    freshSessions.delete(sessionID)
    aborts.clear(sessionID)
    confirmSubmissions(sessionID)
    batch(() => {
      dropTranscript(sessionID)
      setStore(
        produce((s) => {
          delete s.sessions[sessionID]
          delete s.todos[sessionID] // session state, unlike the transcript
          for (const [id, state] of Object.entries(s.modelUsage)) {
            if (id === sessionID || state.data?.sessionIDs.includes(sessionID)) delete s.modelUsage[id]
          }
          delete s.agentSelections[sessionID]
          delete s.sessionOverrides[sessionID]
          for (const key of sessionVariantKeys(s.variantSelections, sessionID)) delete s.variantSelections[key]
        }),
      )
      // Clean up pending questions/errors for the deleted session
      const deleted = questions()
        .filter((q) => q.sessionID === sessionID)
        .map((q) => q.id)
      if (deleted.length > 0) {
        setQuestions((prev) => prev.filter((q) => q.sessionID !== sessionID))
        setQuestionErrors((prev) => dropSet(prev, deleted))
      }
      const gone = suggestions()
        .filter((item) => item.sessionID === sessionID)
        .map((item) => item.id)
      if (gone.length > 0) {
        setSuggestions((prev) => prev.filter((item) => item.sessionID !== sessionID))
        setSuggestionErrors((prev) => dropSet(prev, gone))
        setRespondingSuggestions((prev) => dropSet(prev, gone))
      }
      const staleResponding = permissions()
        .filter((p) => p.sessionID === sessionID)
        .map((p) => ({ id: p.id, sessionID: p.sessionID }))
      setPermissions((prev) => removeSessionPermissions(prev, sessionID))
      if (staleResponding.length > 0) {
        setRespondingPermissions((prev) =>
          dropSet(
            prev,
            staleResponding.map((p) => p.id),
          ),
        )
        for (const permission of staleResponding) {
          terminalPermissions.delete(permissionKey(permission.id, permission.sessionID))
        }
      }
      const suffix = `\u0000${sessionID}`
      for (const id of terminalPermissions.keys()) {
        if (id.endsWith(suffix)) terminalPermissions.delete(id)
      }
      // prettier-ignore
      setStatusMap(produce((map) => { delete map[sessionID] }))
      // prettier-ignore
      setNotices(produce((map) => { delete map[sessionID] }))
      clearClose(sessionID)
      // prettier-ignore
      setTimingMap(produce((map) => { delete map[sessionID] }))
      if (currentSessionID() === sessionID) {
        setCurrentSessionID(undefined)
        setLoading(false)
      }
      // prettier-ignore
      if (draftSessionID() === sessionID) { setDraftSessionID(undefined) }
    })
    deleteDraftsForSession(sessionID)
    pruneCloudOrphans(sessionID)
  }

  // Splices the message from the store and deletes its parts.
  function handleMessageRemoved(sessionID: string, messageID: string) {
    if (transcriptDropped(sessionID) || !transcriptWanted(sessionID)) return
    pendingOptimistic.get(sessionID)?.delete(messageID)
    finishSubmission(messageID)
    optimisticParts.delete(messageID)
    setStore("messages", sessionID, (msgs = []) => msgs.filter((m) => m.id !== messageID))
    dropMessageTools(sessionID, messageID)
    clearHiddenErrors([messageID])
    setStore(
      "parts",
      produce((parts) => {
        delete parts[messageID]
      }),
    )
    // Also clear any stashed parts for this message. Without this, a
    // removed-before-hydrated message leaks parts in the stash and can
    // resurface them via getParts() after the message is gone.
    stash.remove(messageID)
  }

  function handleCloudSessionDataLoaded(cloudSessionId: string, title: string, messages: Message[]) {
    if (cloudPreviewId() !== cloudSessionId) return
    const key = `cloud:${cloudSessionId}`
    pendingCloudPrune.set(key, new Set(messages.map((m) => m.id)))
    batch(() => {
      setLoaded((prev) => {
        if (prev.has(key)) return prev
        const next = new Set(prev)
        next.add(key)
        return next
      })
      setStore("sessions", key, {
        id: key,
        title,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })
      patchPage(key, { hasMore: false, lastMutation: "replace" })
      setStore("messages", key, messages)
      for (const msg of messages) {
        if (msg.parts && msg.parts.length > 0) {
          setStore("parts", msg.id, msg.parts.map(isolate))
        }
      }
      rebuildToolParts(key, messages)
      setCurrentSessionID(key)
      setLoading(false)
    })
  }

  function handleCloudSessionImported(cloudSessionId: string, session: SessionInfo) {
    freshSessions.add(session.id)
    const cloudKey = `cloud:${cloudSessionId}`
    const cloudMessages = store.messages[cloudKey] ?? []
    const active = cloudPreviewId() === cloudSessionId && currentSessionID() === cloudKey
    batch(() => {
      setLoaded((prev) => {
        const next = new Set(prev)
        next.add(session.id)
        next.delete(cloudKey)
        return next
      })
      setStore("sessions", session.id, session)

      const pendingAgent = pendingAgentSelection()
      if (pendingAgent && !store.agentSelections[session.id]) {
        setStore("agentSelections", session.id, pendingAgent)
      }

      // Carry over cloud messages so there's no loading flash
      setStore("messages", session.id, cloudMessages)
      rebuildToolParts(session.id, cloudMessages)

      if (active) {
        setCloudPreviewId(null)
        setCurrentSessionID(session.id)
        setDraftSessionID(session.id)
        setUserClearedSession(false)
      }

      setStore(
        "sessions",
        produce((sessions) => {
          delete sessions[cloudKey]
        }),
      )
      setStore(
        "messages",
        produce((messages) => {
          delete messages[cloudKey]
        }),
      )
      setStore(
        "toolParts",
        produce((parts) => {
          delete parts[cloudKey]
        }),
      )
    })
    const cloudPruneIDs = pendingCloudPrune.get(cloudKey)
    if (cloudPruneIDs) {
      pendingCloudPrune.set(session.id, cloudPruneIDs)
      pendingCloudPrune.delete(cloudKey)
    }
    // Load real messages in the background (picks up server-assigned IDs
    // and the new user message once the send completes via SSE)
    patchPage(session.id, { loadingInitial: true, before: undefined, hasMore: false })
    wantedTranscripts.add(session.id)
    vscode.postMessage({ type: "loadMessages", sessionID: session.id, mode: "replace", limit: MESSAGE_PAGE_LIMIT })
  }

  // Actions
  function selectAgent(name: string, sessionID?: string) {
    const id = sessionID ?? currentSessionID()
    if (id && id !== COMPOSER) {
      setStore("agentSelections", id, name)
      return
    }
    setPendingAgentSelection(name)
  }

  // A fresh draft continues the no-session composer's picks and effort.
  function adoptComposer(draft: string) {
    const picks = store.sessionOverrides[COMPOSER]
    if (picks) setStore("sessionOverrides", draft, picks)
    for (const [key, value] of Object.entries(transferVariants(store.variantSelections, COMPOSER, draft))) {
      setStore("variantSelections", key, value)
    }
    memory.forget(COMPOSER)
  }

  // A no-session send mints a known-new draft and continues the composer in it.
  // Goal commands pass init so their empty draft cache exists before promotion.
  function mintDraft(sid: string | undefined, draftID: string | undefined, init: boolean) {
    if (sid || draftID) return draftID
    const id = crypto.randomUUID()
    agentDrafts.seed(id)
    adoptComposer(id)
    if (init) setStore("messages", id, [])
    return id
  }

  // Switch the agent first so a mode-only command resolves the target agent's
  // config model and effort instead of carrying the outgoing one.
  function applyOverrides(
    overrides: { agent?: string; model?: string; variant?: string } | undefined,
    scope: string | undefined,
    selection: ModelSelection,
  ) {
    if (overrides?.agent) {
      selectAgent(overrides.agent, scope)
    }
    if (overrides?.model) {
      selectModel(selection.providerID, selection.modelID, scope)
    }
    if (overrides?.variant !== undefined) {
      selectVariant(overrides.variant, scope)
    }
    recordModelUsage(selection.providerID, selection.modelID)
  }

  /** Create an optimistic user message + parts in the store so the UI updates instantly. */
  function addOptimistic(
    sid: string,
    messageID: string,
    text: string,
    files?: FileAttachment[],
    review?: ReviewMessageData,
    browserFeedback?: BrowserFeedbackData,
  ) {
    const now = Date.now()
    const temp: Message = {
      id: messageID,
      sessionID: sid,
      role: "user",
      createdAt: new Date(now).toISOString(),
      time: { created: now },
    }
    const pending = pendingOptimistic.get(sid) ?? new Set()
    pending.add(messageID)
    pendingOptimistic.set(sid, pending)

    const parts = optimistic(messageID, text, files, review, browserFeedback)
    setStore("messages", sid, (msgs = []) => [...msgs, temp])
    setStore("parts", messageID, parts)
    if (parts.length > 0) optimisticParts.set(messageID, new Set(parts.map((part) => part.id)))
    patchPage(sid, { lastMutation: "append" })
    queueMicrotask(() => window.dispatchEvent(new CustomEvent("resumeAutoScroll")))
  }

  function dismiss(sid?: string) {
    const suggestion = scopedSuggestions(sid)[0]
    if (suggestion) dismissSuggestion(suggestion.id)
    for (const q of scopedQuestions(sid)) {
      dismissQuestion(q.id)
    }
  }

  function submit(input: SendMessageRequest) {
    const messageID = input.messageID ?? Identifier.ascending("message")
    const scope = input.draftID ?? input.sessionID
    if (scope) {
      batch(() => {
        clearClose(scope)
        addOptimistic(scope, messageID, input.text, input.files, input.review, input.browserFeedback)
        startSubmission(scope, messageID)
      })
    }
    vscode.postMessage({ ...input, messageID })
  }

  function available(selection: ModelSelection | null, scope?: string): selection is ModelSelection {
    const env = environment()
    const resolved = resolveModelSelection({ ...env, session: selection })
    const target = scope ?? currentSessionID() ?? draftSessionID()
    if (selection && resolved?.providerID === selection.providerID && resolved.modelID === selection.modelID) {
      if (target) transient.clear(target, ["model"])
      return true
    }
    const toast = unavailableModelToast(selection, env.providers, provider.kiloUnavailable(), language.t)
    const notice = [toast.title, toast.description].filter(Boolean).join(": ")
    if (target && notice && transient.add(target, "model", { message: notice, reason: "model_unavailable" }))
      return false
    showToast(toast)
    return false
  }

  function sendMessage(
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
  ): boolean {
    if (!server.isConnected()) {
      console.warn("[Kilo New] Cannot send message: not connected")
      return false
    }

    const messageID = Identifier.ascending("message")

    const sid = origin === undefined ? currentSessionID() : (origin ?? undefined)
    const selection = providerID && modelID ? { providerID, modelID } : selected(draftID ?? sid)
    if (!available(selection, draftID ?? sid ?? draftSessionID())) return false
    recordModelUsage(selection.providerID, selection.modelID)
    const preview = sid?.startsWith("cloud:")
      ? sid.slice("cloud:".length)
      : origin === undefined
        ? cloudPreviewId()
        : null
    if (preview) {
      const scope = draftID ?? sid
      const settings = submission(scope, selection)
      vscode.postMessage({
        type: "importAndSend",
        cloudSessionId: preview,
        text,
        messageID,
        providerID: settings.model?.providerID,
        modelID: settings.model?.modelID,
        agent: settings.agent,
        variant: settings.variant,
        files,
        review,
        browserFeedback,
        injectedTitle,
      })
      return true
    }

    dismiss(sid)

    const effectiveDraftID = mintDraft(sid, draftID, false)
    const scope = effectiveDraftID ?? sid
    if (scope) {
      if (!sid && (!draftID || draftSessionID() === scope)) {
        setUserClearedSession(false)
        setDraftSessionID(scope)
      }
    }
    const settings = submission(scope, selection)

    submit({
      type: "sendMessage",
      text,
      messageID,
      sessionID: sid,
      draftID: effectiveDraftID,
      providerID: settings.model?.providerID,
      modelID: settings.model?.modelID,
      agent: settings.agent,
      variant: settings.variant,
      files,
      review,
      browserFeedback,
      agentManagerContext: context,
      injectedTitle,
    })
    return true
  }

  function sendCommand(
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
  ): boolean {
    if (!server.isConnected()) {
      console.warn("[Kilo New] Cannot send command: not connected")
      return false
    }

    const sid = origin === undefined ? currentSessionID() : (origin ?? undefined)
    const control = goalControl(command, args)
    // Resolve against the scope the user currently sees; the fresh-UUID draft
    // below does not exist yet, so the no-session composer stands in for it.
    const view = draftID ?? sid ?? COMPOSER
    const target = overrides?.agent ?? agentForScope(view)
    const effectiveSelection = (() => {
      if (control) return null
      if (overrides?.model) return parseModelString(overrides.model)
      const model = getSelected(preferences(), environment(), view, target)
      return model ?? (providerID && modelID ? { providerID, modelID } : null)
    })()
    if (!control && !available(effectiveSelection, draftID ?? sid ?? draftSessionID())) return false

    const effectiveDraftID = mintDraft(sid, draftID, true)
    const scope = effectiveDraftID ?? sid

    if (effectiveSelection) applyOverrides(overrides, scope, effectiveSelection)

    const settings = (() => {
      if (!effectiveSelection) return
      const { model, ...settings } = submission(scope, effectiveSelection)
      return { ...model, ...settings }
    })()
    const messageID = overrides?.messageID ?? Identifier.ascending("message")

    // Cloud previews need import-then-command; post importAndSend with command metadata
    const preview = sid?.startsWith("cloud:")
      ? sid.slice("cloud:".length)
      : origin === undefined
        ? cloudPreviewId()
        : null
    if (preview) {
      vscode.postMessage({
        type: "importAndSend",
        cloudSessionId: preview,
        text: `/${command} ${args}`.trim(),
        messageID,
        ...settings,
        files,
        command,
        commandArgs: args,
      })
      return true
    }

    if (command !== "goal") dismiss(sid)

    if (scope) {
      if (command !== "goal") {
        clearClose(scope)
        addOptimistic(scope, messageID, `/${command} ${args}`.trim(), files)
      }
      startSubmission(scope, messageID)
      if (!sid && (!draftID || draftSessionID() === scope)) {
        setUserClearedSession(false)
        setDraftSessionID(scope)
      }
    }
    vscode.postMessage({
      type: "sendCommand",
      command,
      arguments: args,
      messageID,
      sessionID: sid,
      draftID: effectiveDraftID,
      projectId,
      ...settings,
      files,
      agentManagerContext: context,
    })
    return true
  }

  const resumable = () =>
    continuation({
      id: currentSessionID(),
      status: status(),
      messages: messages(),
      parts: getParts,
      submitting: submitting(),
      loading: loading(),
      reverted: !!revert(),
      blocked:
        scopedPermissions(currentSessionID()).length > 0 ||
        scopedQuestions(currentSessionID()).length > 0 ||
        scopedSuggestions(currentSessionID()).length > 0,
    })

  function resume() {
    const sessionID = currentSessionID()
    const messageID = resumable()
    if (!server.isConnected() || !sessionID || !messageID) return
    const requestID = crypto.randomUUID()
    clearClose(sessionID)
    startSubmission(sessionID, requestID)
    vscode.postMessage({ type: "resumeSession", sessionID, messageID, requestID })
    queueMicrotask(() => window.dispatchEvent(new CustomEvent("resumeAutoScroll")))
  }

  function abort() {
    const sessionID = currentSessionID()
    const scope = sessionID ?? draftSessionID()
    if (!scope) {
      console.warn("[Kilo New] Cannot abort: no current or pending session")
      return
    }
    const messageID = [...pendingSubmissions].reverse().find(([, sid]) => sid === scope)?.[0]
    const goal = currentSession()?.goal?.active === true
    const requested = aborts.request(scope, status(), messageID, goal)
    if ((!goal && !requested) || !sessionID) return

    vscode.postMessage({
      type: "abort",
      sessionID,
      scope: "session",
    })
  }

  function compact() {
    if (!server.isConnected()) {
      console.warn("[Kilo New] Cannot compact: not connected")
      return
    }

    const sessionID = currentSessionID()
    if (!sessionID) {
      console.warn("[Kilo New] Cannot compact: no current session")
      return
    }

    const sel = selected()
    if (!available(sel)) return
    vscode.postMessage({
      type: "compact",
      sessionID,
      providerID: sel.providerID,
      modelID: sel.modelID,
    })
  }

  function respondToPermission(
    permissionId: string,
    response: "once" | "always" | "reject",
    approvedAlways: string[],
    deniedAlways: string[],
    removedAlways: string[],
    feedback?: string,
  ): boolean {
    // The rendered request must still exist in this provider. Never fall back to
    // the currently selected session for a stale callback.
    const permission = permissions().find((p) => p.id === permissionId)
    if (!permission) return false
    if (isTerminalPermission(permissionId, permission.sessionID)) return false
    if (respondingPermissions().has(permissionId)) return false

    // Disable the buttons until the server confirms via the permission.replied event.
    setRespondingPermissions((prev) => new Set(prev).add(permissionId))
    const message = feedback?.trim()
    vscode.postMessage({
      type: "permissionResponse",
      permissionId,
      sessionID: permission.sessionID,
      response,
      approvedAlways,
      deniedAlways,
      removedAlways,
      ...(message ? { feedback: message } : {}),
    })
    return true
  }

  function clearQuestionError(requestID: string) {
    setQuestionErrors((prev) => {
      if (!prev.has(requestID)) return prev
      const next = new Set(prev)
      next.delete(requestID)
      return next
    })
  }

  function clearSuggestionError(requestID: string) {
    setSuggestionErrors((prev) => {
      if (!prev.has(requestID)) return prev
      const next = new Set(prev)
      next.delete(requestID)
      return next
    })
  }

  // A request must still exist in this provider, and its owning session is the
  // only attribution: never fall back to the currently selected session. The
  // boolean lets a still-mounted dock drop its sending state on a no-op.
  function replyToQuestion(requestID: string, answers: string[][]): boolean {
    clearQuestionError(requestID)
    if (cah.reply(requestID, "continue")) return true
    const question = questions().find((item) => item.id === requestID)
    if (!question) return false
    vscode.postMessage({ type: "questionReply", requestID, sessionID: question.sessionID, answers })
    return true
  }

  function dismissQuestion(requestID: string) {
    questions().find((item) => item.id === requestID)?.dismissResponse === "continue"
      ? replyToQuestion(requestID, [])
      : rejectQuestion(requestID)
  }

  function closeQuestion(id: string) {
    cah.close(id, dismissQuestion)
  }
  function rejectQuestion(requestID: string): boolean {
    clearQuestionError(requestID)
    if (cah.reply(requestID, "stop")) return true
    const question = questions().find((item) => item.id === requestID)
    if (!question) return false
    vscode.postMessage({ type: "questionReject", requestID, sessionID: question.sessionID })
    return true
  }

  // Same rule as the replies above: look the record up, and use only its session.
  function acceptSuggestion(requestID: string, index: number) {
    clearSuggestionError(requestID)
    const suggestion = suggestions().find((s) => s.id === requestID)
    if (!suggestion) return
    setRespondingSuggestions((prev) => new Set(prev).add(requestID))
    vscode.postMessage({ type: "suggestionAccept", requestID, sessionID: suggestion.sessionID, index })
  }

  function dismissSuggestion(requestID: string) {
    clearSuggestionError(requestID)
    const suggestion = suggestions().find((s) => s.id === requestID)
    if (!suggestion) return
    setRespondingSuggestions((prev) => new Set(prev).add(requestID))
    vscode.postMessage({ type: "suggestionDismiss", requestID, sessionID: suggestion.sessionID })
  }

  function createSession() {
    if (!server.isConnected()) {
      console.warn("[Kilo New] Cannot create session: not connected")
      return
    }

    // Clear the pending agent so the picker shows the default and send omits it
    agentDrafts.prune(draftSessionID())
    setPendingAgentSelection(null)
    memory.forget(COMPOSER)
    vscode.postMessage({ type: "createSession" })
  }

  function clearCurrentSession() {
    agentDrafts.prune(draftSessionID())
    setUserClearedSession(true)
    setCurrentSessionID(undefined)
    setDraftSessionID(undefined)
    setCloudPreviewId(null)
    setLoading(false)
    setPendingAgentSelection(null)
    memory.forget(COMPOSER)
    vscode.postMessage({ type: "clearSession" })
  }

  function loadSessions() {
    if (!server.isConnected()) {
      console.warn("[Kilo New] Cannot load sessions: not connected")
      return
    }
    vscode.postMessage({ type: "loadSessions" })
  }

  function loadOlderMessages() {
    const id = currentSessionID()
    if (!id || !server.isConnected()) return false
    const page = pages[id] ?? emptyPageState
    if (!page.hasMore || page.loadingOlder || page.loadingInitial || !page.before) return false
    patchPage(id, { loadingOlder: true })
    wantedTranscripts.add(id)
    vscode.postMessage({
      type: "loadMessages",
      sessionID: id,
      mode: "prepend",
      before: page.before,
      limit: MESSAGE_PAGE_LIMIT,
    })
    return true
  }

  // Session whose message fetch was deferred because the backend was offline at
  // selection time. Replayed by the reconnect effect below.
  let deferredFetch: { id: string; focus: boolean } | undefined

  function selectSession(id: string, options: { focus?: boolean; scrollToBottom?: boolean } = {}) {
    // Cloud preview sessions use a separate keyed path (selectCloudSession).
    if (id.startsWith("cloud:")) {
      console.warn("[Kilo New] Cannot select cloud preview session via selectSession")
      return
    }
    // Always reassign: a later plain selection must clear a request that
    // MessageList never got to consume, or it would fire on a future switch.
    setScrollBottomID(options.scrollToBottom ? id : undefined)
    releasedTranscripts.delete(id)
    wantedTranscripts.add(id)
    const ready = loaded().has(id)
    batch(() => {
      agentDrafts.prune(draftSessionID())
      setCloudPreviewId(null)
      setCurrentSessionID(id)
      setDraftSessionID(id)
      setUserClearedSession(false)
      setLoading(!ready)
      if (!ready) patchPage(id, { loadingInitial: true, loadingOlder: false, before: undefined, hasMore: false })
    })
    // Only the message fetch needs the backend. Defer it while offline and let
    // the reconnect effect replay it. We defer even for cached sessions: the
    // load message is what re-focuses the backend (focusSession, contextSessionID,
    // SSE tracking, active worktree) and runs the reconcile self-heal, so skipping
    // it would leave the extension focused on the previously selected session.
    const focus = options.focus !== false
    if (!server.isConnected()) {
      deferredFetch = { id, focus }
      return
    }
    deferredFetch = undefined
    loadFocusedMessages(id, ready, focus)
  }

  /** One-shot consume: true only the first time it's checked for the pending id. */
  function consumeScrollBottom(id: string): boolean {
    if (scrollBottomID() !== id) return false
    setScrollBottomID(undefined)
    return true
  }

  function loadFocusedMessages(id: string, ready: boolean, focus = true) {
    wantedTranscripts.add(id)
    if (!focus) {
      vscode.postMessage({
        type: "loadMessages",
        sessionID: id,
        mode: ready ? "reconcile" : "replace",
        focus: false,
        limit: MESSAGE_PAGE_LIMIT,
      })
      return
    }
    vscode.postMessage(
      ready
        ? { type: "loadMessages", sessionID: id, mode: "focus" }
        : { type: "loadMessages", sessionID: id, mode: "replace", limit: MESSAGE_PAGE_LIMIT },
    )
  }

  // Replay a fetch deferred while offline once the backend reconnects. Scoped to
  // the still-current session so the normal connected path never double-fetches.
  // Uses the same focus/replace choice as a live selection so a reconnect after
  // a cached-session switch still re-focuses the backend and reconciles.
  createEffect(
    on(server.isConnected, (connected) => {
      if (!connected) return
      const pending = deferredFetch
      deferredFetch = undefined
      if (!pending || pending.id !== currentSessionID()) return
      loadFocusedMessages(pending.id, loaded().has(pending.id), pending.focus)
    }),
  )

  function selectCloudSession(cloudSessionId: string) {
    if (!server.isConnected()) {
      console.warn("[Kilo New] Cannot select cloud session: not connected")
      return
    }
    const key = `cloud:${cloudSessionId}`
    agentDrafts.prune(draftSessionID())
    batch(() => {
      setCloudPreviewId(cloudSessionId)
      setCurrentSessionID(key)
      setDraftSessionID(key)
      setUserClearedSession(false)
      setLoading(true)
      dollars.reloadPreview()
    })
  }

  function deleteSession(id: string) {
    if (!server.isConnected()) {
      console.warn("[Kilo New] Cannot delete session: not connected")
      return
    }
    // Optimistically remove from the list so the UI updates immediately
    setStore(
      "sessions",
      produce((sessions) => {
        delete sessions[id]
      }),
    )
    setLoaded((prev) => {
      if (!prev.has(id)) return prev
      const next = new Set(prev)
      next.delete(id)
      return next
    })
    if (id === currentSessionID() || id === draftSessionID()) setUserClearedSession(true)
    vscode.postMessage({ type: "deleteSession", sessionID: id })
  }

  function renameSession(id: string, title: string) {
    if (!server.isConnected()) {
      console.warn("[Kilo New] Cannot rename session: not connected")
      return
    }
    vscode.postMessage({ type: "renameSession", sessionID: id, title })
  }

  function exportSessionTranscript(id: string) {
    if (!server.isConnected()) {
      console.warn("[Kilo New] Cannot export session transcript: not connected")
      return
    }
    if (id.startsWith("cloud:")) {
      console.warn("[Kilo New] Cannot export cloud session transcript")
      return
    }
    vscode.postMessage({ type: "exportSessionTranscript", sessionID: id })
  }

  // Computed values
  const currentSession = () => {
    const id = currentSessionID()
    return id ? store.sessions[id] : undefined
  }

  const pageState = () => {
    const id = currentSessionID() ?? draftSessionID()
    return id ? (pages[id] ?? emptyPageState) : emptyPageState
  }

  const loadingOlderMessages = () => pageState().loadingOlder
  const hasOlderMessages = () => pageState().hasMore
  const messageMutation = () => pageState().lastMutation

  const messages = () => {
    const id = currentSessionID() ?? draftSessionID()
    return id ? store.messages[id] || [] : []
  }

  const transientErrors = (sessionID?: string) => {
    const id = sessionID ?? currentSessionID() ?? draftSessionID()
    return id ? (notices[id] ?? []) : []
  }

  // Keep off-screen history in the non-reactive stash, but track live parts so
  // newly streamed messages invalidate the transcript.
  const getParts = (messageID: string) => stash.read(messageID, store.parts)

  const getSessionToolParts = (sessionID: string) => store.toolParts[sessionID] ?? []

  const getSessionToolCount = (sessionID: string) => store.toolParts[sessionID]?.length ?? 0

  function hydrateParts(ids: string[]) {
    const pending = stash.take(ids, (id) => Boolean(store.parts[id]))
    if (Object.keys(pending).length === 0) return
    setStore(
      "parts",
      produce((p) => {
        for (const [id, parts] of Object.entries(pending)) p[id] = parts
      }),
    )
  }

  const allMessages = () => store.messages

  const allParts = () => store.parts

  const allStatusMap = () => statusMap as Record<string, SessionStatusInfo>

  const userMessages = createMemo(() => messages().filter((m) => m.role === "user"))

  function visible(sessionID: string) {
    return filterVisibleMessages(
      store.messages[sessionID] ?? [],
      store.sessions[sessionID]?.revert ?? undefined,
      (msg) => getParts(msg.id),
    )
  }

  const revert = createMemo(() => {
    const id = currentSessionID()
    // revert can be null (cleared by unrevert) or undefined (never set) — treat both as "no revert"
    return id ? (store.sessions[id]?.revert ?? undefined) : undefined
  })

  const visibleMessages = createMemo(() => {
    const id = currentSessionID() ?? draftSessionID()
    return id ? visible(id) : []
  })

  const revertedCount = createMemo(() => {
    const boundary = revert()?.messageID
    if (!boundary) return 0
    return userMessages().filter((m) => m.id >= boundary).length
  })

  const summary = createMemo(() => {
    const id = currentSessionID()
    return id ? (store.sessions[id]?.summary ?? undefined) : undefined
  })

  function revertSession(messageID: string, partID?: string) {
    const id = currentSessionID()
    if (!id) return
    clearClose(id)
    // Restore the reverted user message's prompt text and attachments into the
    // input. Dispatch as a window message so PromptInput picks it up via onMessage.
    const state = revertPromptState(getParts(messageID))
    const { text, paths, sessions, images, review, browser } = state
    // Paths carry the attachments' exact locations so PromptInput can seed them
    // directly rather than re-deriving mentions from the text via regex, which
    // truncates at the first space in a filename (see PromptInput's
    // setChatBoxMessage handler).
    window.postMessage({ type: "setChatBoxMessage", text, paths, sessions, images, review, browser }, window.origin)
    vscode.postMessage({ type: "revertSession", sessionID: id, messageID, partID })
  }

  function unrevertSession() {
    const id = currentSessionID()
    if (!id) return
    // Clear the prompt input on full redo (matching TUI/desktop behavior)
    window.postMessage({ type: "setChatBoxMessage", text: "", images: [], review: [], browser: [] }, window.origin)
    vscode.postMessage({ type: "unrevertSession", sessionID: id })
  }

  async function deleteQueuedMessage(sessionID: string, messageID: string) {
    if (!server.isConnected()) return false
    const removed = await removeQueuedMessage(vscode, sessionID, messageID)
    if (removed) handleMessageRemoved(sessionID, messageID)
    return removed
  }

  function syncSession(sessionID: string, parentSessionID = currentSessionID(), scope: "task" | "inspector" = "task") {
    vscode.postMessage({ type: "syncSession", sessionID, parentSessionID, scope })
  }

  function unsyncSession(sessionID: string, scope: "task" | "inspector" = "task") {
    vscode.postMessage({ type: "unsyncSession", sessionID, scope })
  }

  const todos = () => {
    const id = currentSessionID()
    return id ? store.todos[id] || [] : []
  }

  const sessions = createMemo(() =>
    Object.values(store.sessions)
      .filter((s) => !s.id.startsWith("cloud:"))
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()),
  )

  const usage = () => store.modelUsage[currentSessionID() ?? ""]
  const showsUsageCosts = () => {
    const scope = dollars.current()?.scope
    return !!scope && scope === usage()?.dollarScope
  }
  const costBreakdown = dollarBreakdown({
    grant: dollars.current,
    session: currentSessionID,
    family: (id) => visibleFamily(id, (sid) => visibleToolParts(sid, visible(sid))),
    members: () => (showsUsageCosts() ? usage()?.data?.sessionIDs : undefined),
    messages: visible,
    tools: visibleToolParts,
    sessions: store.sessions,
    label: () => language.t("context.stats.thisSession"),
  })

  // Status text derived from current turn's assistant message parts
  const statusText = createMemo<string | undefined>(() => {
    if (status() === "idle") return undefined
    const thinking = language.t("ui.sessionTurn.status.thinking")
    const fallback = language.t("ui.sessionTurn.status.consideringNextSteps")
    const id = currentSessionID()
    const msgs = messages()
    const activeID = activeUserMessageID(msgs, statusInfo(), (msg) => getParts(msg.id), submitting())
    const activeIdx = activeID
      ? msgs.findIndex((msg) => msg.id === activeID)
      : msgs.findLastIndex((m) => m.role === "user")
    if (activeIdx < 0) return thinking

    for (let i = msgs.length - 1; i > activeIdx; i--) {
      if (msgs[i].role !== "assistant") continue
      const parts = getParts(msgs[i].id)
      if (parts.length === 0) return thinking
      const raw = computeStatus(parts[parts.length - 1], language.t) ?? fallback
      // When delegating to a subagent and that subagent is blocked on a prompt,
      // replace the generic "Delegating work" label with a more informative one
      // so the user understands why nothing appears to be happening.
      if (raw === language.t("ui.sessionTurn.status.delegating")) {
        const scoped = scopedPermissions(id)
        if (scoped.length > 0) return language.t("ui.sessionTurn.status.delegatingWaitingPermission")
        const scopedQ = scopedQuestions(id)
        if (scopedQ.length > 0) return language.t("ui.sessionTurn.status.delegatingWaitingQuestion")
      }
      return raw
    }
    return thinking
  })

  const modelUsage = createMemo<SessionModelUsage | undefined>(() => {
    const id = currentSessionID()
    return id ? store.modelUsage[id]?.data : undefined
  })

  const contextUsage = createMemo<ContextUsage | undefined>(() => {
    const msgs = visibleMessages()
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i]
      if (m.role !== "assistant" || !m.tokens) continue
      const usage = calcContextUsage(m.tokens, undefined)
      if (usage.tokens === 0) continue
      const sel = selected()
      const model = sel ? provider.findModel(sel) : undefined
      const limit = model?.limit?.context ?? model?.contextLength
      return calcContextUsage(m.tokens, limit)
    }
    return undefined
  })

  const value: SessionContextValue = {
    sessionsProject,
    currentSessionID,
    currentSession,
    setCurrentSessionID,
    sessions,
    status,
    statusInfo,
    closeReason,
    statusText,
    busyTiming,
    submitting,
    canResume: () => !!resumable(),
    resume,
    isSubmitting,
    loading,
    loadingOlderMessages,
    hasOlderMessages,
    messageMutation,
    messages,
    transientErrors,
    visibleMessages,
    userMessages,
    getParts,
    getSessionToolParts,
    getSessionToolCount,
    dismissedBackgroundJobs,
    dismissBackgroundJobs,
    isErrorHidden: (messageID: string) => hiddenErrors().has(messageID),
    hydrateParts,
    todos,
    permissions,
    respondingPermissions,
    questions,
    questionErrors,
    suggestions,
    suggestionErrors,
    respondingSuggestions,
    scopedPermissions,
    scopedQuestions,
    scopedSuggestions,
    selected,
    modelForAgent,
    selectModel,
    trackScopes: memory.track,
    costBreakdown,
    showsUsageCosts,
    contextUsage,
    modelUsage,
    agents,
    allAgents,
    skills,
    refreshSkills,
    removeSkill,
    removeAgent,
    removeMcp: mcp.remove,
    mcpStatus: mcp.status,
    mcpLoading: mcp.loading,
    connectMcp: mcp.connect,
    disconnectMcp: mcp.disconnect,
    mcpAuth: mcp.state,
    mcpRemoving: mcp.removing,
    signInMcp: mcp.signIn,
    cancelMcpSignIn: mcp.cancel,
    resetMcpAuth: mcp.reset,
    mcpAuthResult: mcp.result,
    mcpBundles: mcp.bundles,
    refreshMcpBundles: mcp.refreshBundles,
    selectedAgent: agentForScope,
    submission(id: string) {
      const model = selected(id)
      if (available(model)) return submission(id, model)
    },
    selectAgent,
    getSessionAgent: (sessionID: string) => agentForScope(sessionID),
    setSessionModel: models.session,
    setSessionAgent: (sessionID: string, name: string) => {
      setStore("agentSelections", sessionID, name)
    },
    setSessionVariant: (sessionID: string, providerID: string, modelID: string, value: string, agent?: string) => {
      const name = agent ?? agentForScope(sessionID)
      const key = variantKey({ providerID, modelID }, name, sessionID)
      setStore("variantSelections", key, value)
    },
    allMessages,
    allParts,
    allStatusMap,
    activityFor,
    acknowledge,
    inUseFor,
    recentModels: () => store.recentModels,
    modelUsageHistory: () => store.modelUsageHistory,
    favoriteModels: () => store.favoriteModels,
    toggleFavorite,
    variantList,
    currentVariant,
    variantForAgent,
    variantPreference: (agent, model) => (model ? variants.saved(model, agent) : undefined),
    selectVariant,
    revert,
    revertedCount,
    summary,
    worktreeStats,
    revertSession,
    unrevertSession,
    deleteQueuedMessage,
    submit,
    sendMessage,
    sendCommand,
    abort,
    compact,
    respondToPermission,
    replyToQuestion,
    rejectQuestion,
    closeQuestion,
    acceptSuggestion,
    dismissSuggestion,
    createSession,
    clearCurrentSession,
    loadSessions,
    loadMoreSessions: paging.loadMore,
    sessionsHasMore: paging.hasMore,
    keepSessions: paging.keep,
    sessionsLoadingMore: paging.loadingMore,
    loadOlderMessages,
    selectSession,
    scrollBottomID,
    consumeScrollBottom,
    releaseSession,
    deleteSession,
    renameSession,
    exportSessionTranscript,
    syncSession,
    unsyncSession,
    cloudPreviewId,
    selectCloudSession,
    draftSessionID,
    setDraftSessionID,
    userClearedSession,
  }

  return <SessionContext.Provider value={value}>{props.children}</SessionContext.Provider>
}

export function useSessionVisibility(visible: Accessor<string | null | undefined>) {
  const session = useSession()
  const vscode = useVSCode()
  const current = createMemo(() => (vscode.active() ? visible() : undefined))
  // Mark the visible session as a visible stream so the host lifts it out of the throttled background lane.
  const mark = (id: string, visible: boolean) =>
    vscode.postMessage({ type: "streamSessionVisible", sessionID: id, visible })
  createEffect(
    on(current, (id, prev) => {
      if (prev && prev !== id) mark(prev, false)
      if (id && id !== prev) mark(id, true)
      if (id) session.acknowledge(id)
    }),
  )
  onCleanup(() => current() && mark(current()!, false))
}

export function useSession(): SessionContextValue {
  const context = useContext(SessionContext)
  if (!context) {
    throw new Error("useSession must be used within a SessionProvider")
  }
  return context
}
