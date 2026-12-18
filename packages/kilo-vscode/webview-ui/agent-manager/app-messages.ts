/**
 * The message handlers of the Agent Manager app, one small function per message group. The app keeps the effects and
 * the JSX; these functions only apply a host message to the app state they were given.
 */
import type { Accessor } from "solid-js"
import { isPanelLaunch } from "./launch-focus"
import type {
  AgentManagerImportResultMessage,
  AgentManagerKeybindingsMessage,
  AgentManagerMultiVersionProgressMessage,
  AgentManagerRepoInfoMessage,
  AgentManagerRevealSessionMessage,
  AgentManagerSendInitialMessage,
  AgentManagerSessionAddedMessage,
  AgentManagerSessionForkedMessage,
  AgentManagerWorktreeSetupMessage,
  ManagedSessionState,
  SessionInfo,
} from "../src/types/messages/agent-manager"
import { clearMultiVersionBusy, markMultiVersionBusy, reservePending, updateSetup } from "./project/progress"
import type { QuickCreate } from "./quick-create"
import { LOCAL } from "./navigate"
import { isCurrent } from "./project/message-ownership"
import type { ProjectStore } from "./project/store"

export function applyRepoInfo(
  msg: AgentManagerRepoInfoMessage,
  setBranches: (update: (prev: Record<string, string | undefined>) => Record<string, string | undefined>) => void,
) {
  setBranches((prev) => ({ ...prev, [msg.projectId ?? "single"]: msg.defaultBranch }))
}

export function applySetupMessage(
  msg: AgentManagerWorktreeSetupMessage,
  deps: {
    showError: (msg: AgentManagerWorktreeSetupMessage) => void
    creation: { setup: (msg: AgentManagerWorktreeSetupMessage) => void }
    /** Focus guard: returns false when the user moved on or opened a dialog during checkout. */
    shouldFocus?: (requestId: string | undefined) => boolean
    /** Clear the armed launch matching `requestId` when its creation errors out. */
    onError?: (requestId: string | undefined) => void
    /** A quick create in flight, which has no dialog to explain a setup blocker. */
    quick?: QuickCreate
    /** Open the dialog for a blocker reported by a quick create from another webview. */
    openBlocked?: (projectId: string) => void
    ensure: (projectId: string) => ProjectStore
    active: () => ProjectStore
    currentProjectId: Accessor<string | undefined>
    selection: Accessor<string | null>
    isActivePayload: (projectId: string | undefined) => boolean
    setSelection: (id: string) => void
    setReviewActive: (open: boolean) => void
    selectSession: (id: string) => void
    managedSessions: () => ManagedSessionState[]
    evictLocal: (id: string) => void
    requestChatFocus: (force?: boolean) => void
    saveTabMemory: () => void
    openTerminalWorktree: (projectId: string, worktreeId: string) => void
  },
) {
  updateSetup(msg.projectId ? deps.ensure(msg.projectId) : deps.active(), msg)
  if (msg.background) return
  if (quickCreateBlocked(msg, deps.quick, deps.openBlocked, deps.currentProjectId())) {
    deps.onError?.(msg.requestId)
    return
  }
  if (msg.status === "error") {
    if (!msg.groupId) deps.onError?.(msg.requestId)
    deps.creation.setup(msg)
    if (!msg.silentError) deps.showError(msg)
    return
  }
  if (msg.status !== "ready" || (!msg.sessionId && !msg.terminalId)) return
  applySetupReady(msg, deps)
}

function applySetupReady(msg: AgentManagerWorktreeSetupMessage, deps: Parameters<typeof applySetupMessage>[1]) {
  if (deps.shouldFocus && !deps.shouldFocus(msg.requestId)) {
    deps.creation.setup({ ...msg, status: "error" })
    return
  }
  if (msg.terminalId && msg.projectId && msg.worktreeId) {
    deps.openTerminalWorktree(msg.projectId, msg.worktreeId)
    return
  }
  deps.creation.setup(msg)
  if (!msg.sessionId || !deps.isActivePayload(msg.projectId)) return
  const worktree = msg.worktreeId ?? deps.managedSessions().find((session) => session.id === msg.sessionId)?.worktreeId
  if (worktree && deps.selection() !== worktree) deps.saveTabMemory()
  deps.selectSession(msg.sessionId)
  if (worktree) deps.setSelection(worktree)
  deps.setReviewActive(false)
  deps.evictLocal(msg.sessionId)
  deps.requestChatFocus(true)
}

/** True when a quick create hit a setup blocker explained by the dialog. */
function quickCreateBlocked(
  msg: AgentManagerWorktreeSetupMessage,
  quick: QuickCreate | undefined,
  openBlocked: ((projectId: string) => void) | undefined,
  currentProjectId: string | undefined,
): boolean {
  const blocker = msg.status === "error" && (msg.errorCode === "not_git_repo" || msg.errorCode === "no_commits")
  if (blocker) {
    if (quick && msg.requestId === quick.requestId) {
      quick.blocked(quick.project)
      return true
    }
    // A quick create from another webview names a request but has no marker in this one.
    const project = msg.projectId ?? currentProjectId
    if (msg.requestId && !isPanelLaunch(msg.requestId) && openBlocked && project) {
      openBlocked(project)
      return true
    }
    return false
  }
  if (!quick) return false
  const mine = msg.requestId === quick.requestId
  // A terminal message for this request ends the marker. A ready message may come from the session
  // stage without the request ID, so its project is enough; an error never clears another request.
  if (mine && msg.status !== "creating") quick.done()
  else if (!msg.requestId && msg.status === "ready" && (msg.projectId === quick.project || msg.projectId === undefined)) quick.done()
  return false
}

export function applySessionAdded(msg: AgentManagerSessionAddedMessage, deps: {
  currentProjectId: Accessor<string | undefined>
  resume: (sessionId: string) => void
  saveTabMemory: () => void
  appendOrder: (worktreeId: string, sessionId: string) => void
  setSelection: (id: string) => void
  evictLocal: (id: string) => void
  focusLocal: (id: string) => void
  applyDraft: (worktreeId: string, sessionId: string) => void
  selectSession: (id: string) => void
  requestChatFocus: (force?: boolean) => void
  /** Whether the panel filed this session without taking the view; consumes the mark. */
  quiet: (id: string) => boolean
  placeLocal: (id: string) => void
}) {
  if (!isCurrent(msg, deps.currentProjectId())) return
  // The host filing the session opens it again, even when the user closed its tab before this message arrived.
  deps.resume(msg.sessionId)
  // A send that resolved after the user moved on files its session without pulling the user back.
  if (deps.quiet(msg.sessionId)) {
    if (msg.worktreeId === LOCAL) return deps.placeLocal(msg.sessionId)
    deps.appendOrder(msg.worktreeId, msg.sessionId)
    deps.evictLocal(msg.sessionId)
    return
  }
  deps.saveTabMemory()
  // The host files a session that runs outside every worktree under Local, where it reads from the root store.
  if (msg.worktreeId === LOCAL) {
    deps.focusLocal(msg.sessionId)
    return
  }
  deps.appendOrder(msg.worktreeId, msg.sessionId)
  deps.setSelection(msg.worktreeId)
  deps.evictLocal(msg.sessionId)
  deps.applyDraft(msg.worktreeId, msg.sessionId)
  deps.selectSession(msg.sessionId)
  deps.requestChatFocus(true)
}

export function applySessionForked(msg: AgentManagerSessionForkedMessage, deps: {
  currentProjectId: Accessor<string | undefined>
  insertAfter: (worktreeId: string | undefined, anchor: string, id: string) => void
  setLocal: (update: (prev: string[]) => string[]) => void
  persist: (sessionId: string) => void
  saveTabMemory: () => void
  setSelection: (id: string) => void
  evictLocal: (id: string) => void
  selectSession: (id: string) => void
  remember: (session: SessionInfo) => void
  requestChatFocus: (force?: boolean) => void
}) {
  if (!isCurrent(msg, deps.currentProjectId())) return
  deps.remember(msg.session)
  deps.insertAfter(msg.worktreeId, msg.forkedFromId, msg.sessionId)
  if (!msg.worktreeId) {
    deps.setLocal((prev) => {
      const index = prev.indexOf(msg.forkedFromId)
      if (index >= 0) return [...prev.slice(0, index + 1), msg.sessionId, ...prev.slice(index + 1)]
      return [...prev, msg.sessionId]
    })
    deps.persist(msg.sessionId)
  } else {
    deps.saveTabMemory()
    deps.setSelection(msg.worktreeId)
    deps.evictLocal(msg.sessionId)
  }
  deps.selectSession(msg.sessionId)
  deps.requestChatFocus(true)
}

export function applyRevealSession(msg: AgentManagerRevealSessionMessage, deps: {
  currentProjectId: Accessor<string | undefined>
  focusManaged: (worktreeId: string, sessionId: string, scroll: boolean) => void
  focusLocal: (sessionId: string, scroll: boolean) => void
}) {
  if (deps.currentProjectId() !== msg.projectId) return
  if (msg.worktreeId) deps.focusManaged(msg.worktreeId, msg.sessionId, true)
  else deps.focusLocal(msg.sessionId, true)
}

export function applyKeybindings(
  msg: AgentManagerKeybindingsMessage,
  set: (value: Record<string, string>) => void,
  chords?: (value: NonNullable<AgentManagerKeybindingsMessage["chords"]>) => void,
) {
  set(msg.bindings)
  chords?.(msg.chords ?? { main: [], side: [] })
}

export function applyMultiVersion(
  msg: AgentManagerMultiVersionProgressMessage,
  deps: {
    creation: { abandon: (projectId?: string) => void }
    onDone?: (requestId: string | undefined) => void
    ensure: (projectId: string) => ProjectStore
    active: () => ProjectStore
  },
) {
  const store = msg.projectId ? deps.ensure(msg.projectId) : deps.active()
  if (msg.status === "creating" && msg.pending?.length) {
    reservePending(store, msg.pending, msg.groupId)
    return
  }
  if (msg.status === "done") {
    deps.creation.abandon(msg.projectId)
    if (msg.requestId) deps.onDone?.(msg.requestId)
  }
  if (msg.status === "done" && msg.groupId) clearMultiVersionBusy(store, msg.groupId)
}

export function applyMultiVersionReady(
  msg: AgentManagerWorktreeSetupMessage,
  deps: { ensure: (projectId: string) => ProjectStore; active: () => ProjectStore },
) {
  if (msg.status === "ready" && msg.sessionId) {
    markMultiVersionBusy(msg.projectId ? deps.ensure(msg.projectId) : deps.active(), msg.sessionId)
  }
}

export function applySendInitial(
  ev: AgentManagerSendInitialMessage,
  deps: {
    sendInitial: (ev: AgentManagerSendInitialMessage) => Promise<void>
    clearBusy: (projectId: string | undefined, worktreeId: string) => void
  },
) {
  void deps.sendInitial(ev)
  if (ev.worktreeId) deps.clearBusy(ev.projectId, ev.worktreeId)
}

export function applyImportResult(msg: AgentManagerImportResultMessage, converge: (projectId?: string) => void) {
  if (!msg.success) converge(msg.projectId)
}

/** A failed worktree delete leaves the worktree marked busy; the failure message clears it. */
export function clearFailedDelete(
  msg: { type: string; code?: string; worktreeId?: string; projectId?: string },
  stores: { ensure: (projectId: string) => ProjectStore; active: () => ProjectStore },
): void {
  if (msg.type !== "error" || msg.code !== "agentManager.worktreeDeleteFailed" || !msg.worktreeId) return
  const store = msg.projectId ? stores.ensure(msg.projectId) : stores.active()
  store.setBusy((prev) => new Map([...prev].filter(([id]) => id !== msg.worktreeId)))
}
