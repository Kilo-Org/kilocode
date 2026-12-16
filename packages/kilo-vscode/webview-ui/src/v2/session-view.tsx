// One session laid out like main's ChatView: task header, transcript, docks and prompt. The sidebar shows one at a
// time; the Agent Manager shows one per selected tab, each in the store of its directory.
import { mediaHashFromUri, type FileDiffInfo, type JsonValue, type ModelRef } from "@opencode/client"
import type { ToolActions } from "@kilocode/kilo-ui/message-part"
import { showToast } from "@kilocode/kilo-ui/toast"
import { AgentAvatarPalette } from "@kilocode/kilo-ui/agent-avatar"
import { BoardSessionsProvider } from "@kilocode/kilo-ui/context/board-navigation"
import { ToolChildSessionProvider, type ToolChildSession } from "@kilocode/kilo-ui/tool-child-session"
import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show, type Accessor, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import type { PromptAttachment, ToHost } from "../../../src/protocol"
import { bindSurface, PLATFORM_METADATA } from "../../../src/agent-manager/session-create"
import { REVERT_ERROR_CODE } from "../../../src/shared/revert-error"
import type { MentionFile } from "../hooks/context-mention-utils"
import type { GitChangesTarget } from "../hooks/useGitChangesContext"
import type { WorktreeReference } from "../utils/prompt-mention-drop"
import { parseCommandModel } from "../components/settings/agent-behaviour/command-model"
import { useLanguage } from "../context/language"
import { focusPrompt } from "../utils/tab-navigation"
import { useModelPreferences } from "../context/model-preferences"
import { useWorkStyleOptional } from "../context/work-style"
import { getVSCodeAPI } from "../context/vscode"
import { movePromptHistory } from "../hooks/usePromptHistory"
import { chatMaxWidth, kiloSettings } from "./kilo-settings"
import { TaskHeader } from "../components/chat/TaskHeader"
import { SessionDock } from "../components/chat/SessionDockWorking"
import {
  registerAppend,
  type AppendHandler,
  type ModelHandler,
  type ReferenceHandler,
  type ReplyHandler,
  type ReviewAppendHandler,
} from "./append-ready"
import type { ComposerHandle } from "./composer"
import { promptFiles } from "./prompt-attachments"
import { transcriptChildren } from "../components/chat/background-agents"
import { swarmParent } from "../components/chat/swarm-board"
import { useV2 } from "./client"
import { useDisplaySettings } from "./display-settings"
import { createBannerState, ErrorBanner } from "./error-banner"
import { createRecap } from "./recap"
import { RecapBanner } from "./recap-banner"
import { createBtw } from "./btw"
import { BtwBanner } from "./btw-banner"
import { createInboxRefresh } from "./inbox-refresh"
import { sessionMissing } from "./scope"
import { childTools, createChildSessions } from "./child-session"
import { MessageList } from "./messages"
import { PermissionDock } from "./permission"
import { createPermissionPresentation } from "./permission-presentation"
import { PromptInput, setPromptDraft, type SendTarget } from "./prompt"
import { QuestionDock } from "./question"
import { answerQuestion } from "./question-answer"
import { createRevertQueue, EMPTY_DRAFT, redoTarget, restoredDraft, type ComposerDraft } from "./revert"
import { sendBinding } from "./send-binding"
import { createSelection, Selectors } from "./selectors"
import type { ManagerContext } from "./shortcut-hint"
import { settledLoader, startingLoader } from "./session-loading"
import { createAutoApprove } from "./auto-approve"
import { createSandbox } from "./sandbox"
import { createBackgroundJobs } from "./background-jobs"
import { createWorking } from "./working"
import { retryInput, retryTarget } from "./model-retry"
import { createGoal } from "./goal"
import { createPending } from "./pending"
import { promptInterrupt, type SendMode } from "./pending-actions"
import { mergeCatalog, type SlashEntry } from "./slash"
import { reviewScopes, slashActions, worktreeAction, type SlashHandlers } from "./slash-actions"
import { createSlashCatalog } from "./slash-catalog"
import { dispatchSlash } from "./slash-dispatch"
import { TranscriptSearchProvider } from "./transcript-search"
import { freezeMemo, sameArray, useViewActive } from "./view-active"

export function SessionView(props: {
  session: string | undefined
  /** Draft identity for the composer when the session is not enough, for example a pending Agent Manager tab. */
  draftKey?: string
  /**
   * Receives the session ID a first prompt creates and the draft key that prompted it, or undefined when the open
   * session is gone.
   */
  onSession: (id: string | undefined, draftKey?: string) => void
  actions: ToolActions
  onShowHistory: () => void
  /** True for a session in an Agent Manager worktree, which can run /review worktree and /update-from-base. */
  worktree?: boolean
  /** Opens a new session draft; the /new slash action is listed only when set. */
  onNewSession?: () => void
  /** Asks the host to merge the worktree's saved base branch; the /update-from-base action is listed only with it. */
  onUpdateBase?: () => void
  /**
   * The row above the dock; receives whether the session has messages, the todo element it trails and the background
   * agent stack it leads.
   */
  row?: (hasMessages: boolean, todos: JSX.Element, agents: JSX.Element) => JSX.Element
  /** Shows the row before the first message too. */
  rowWhenEmpty?: boolean
  /** Replaces the welcome screen of an empty session. */
  empty?: () => JSX.Element
  /** Read-only sessions show the transcript without docks and prompt. */
  readOnly?: boolean
  /** Whether the Command Palette search toggle targets this view; the Agent Manager's sub-agent inspector turns it off. */
  searchCommand?: boolean
  /** Rendered above the task header, for the sidebar's session tab strip. */
  tabStrip?: JSX.Element
  /** Opens the proposed changes of an edit permission request. */
  onPreviewEdit?: (files: FileDiffInfo[], sessionID: string) => void
  /** Receives the composer append function for review comments, and undefined when that composer unmounts. */
  onAppendReady?: (append: AppendHandler | undefined) => void
  /** Receives the composer review-comment function, and undefined when that composer unmounts. */
  onReviewAppendReady?: (append: ReviewAppendHandler | undefined) => void
  /** Receives the composer function that adds an Integrated Browser element reference. */
  onReferenceReady?: (add: ReferenceHandler | undefined) => void
  /** Receives the composer for editor and terminal context actions, and undefined when that composer unmounts. */
  onComposerReady?: (composer: ComposerHandle | undefined) => void
  /** Receives a reader for the model the composer shows for the active session, and undefined on unmount. */
  onModelReady?: (model: ModelHandler | undefined) => void
  /** Receives each prompt the server admitted, with the model it runs on. */
  onPrompted?: (sessionID: string, text: string, model: ModelRef | undefined) => void
  /** Forks the session before a user message; each message shows the action when set. */
  onForkMessage?: (sessionID: string, messageID: string) => void
  /** Receives a session the server does not have (deleted, or from another database) instead of an error card. */
  onMissing?: (sessionID: string) => void
  /** Opens the files changed by one turn. */
  onViewTurnChanges?: (sessionID: string, turnID: string) => void
  /** Agent Manager worktrees the composer's `@` menu can reference. */
  worktrees?: Accessor<WorktreeReference[]>
  /** Whether the composer's `@` menu offers Git changes. */
  git?: () => boolean
  /** What `@git-changes` diffs in this view. */
  gitTarget?: () => GitChangesTarget | undefined
  /** The Agent Manager worktree, or `local`, whose terminal `@terminal` reads. */
  terminalContext?: () => string | undefined
  /** Reads the focused Agent Manager terminal for `@terminal`. */
  resolveEmbeddedTerminal?: (context?: string) => Promise<string | undefined>
  /** Another session tab is open, so the prompt suggests switching tabs. */
  tabs?: boolean
  /** Agent Manager state for the prompt shortcut hint; the sidebar passes nothing. */
  manager?: () => ManagerContext | undefined
  /** Whether a composer mounted for a switched draft takes focus, as v1's draft-change effect did. */
  focusOnDraftChange?: () => boolean
  /** Receives each focus and blur of the composer, so the Agent Manager restores the prompt on return. */
  onFocusChange?: (focused: boolean) => void
  /** True when the host panel already requests display settings once for all views. */
  displayManaged?: boolean
}) {
  const v2 = useV2()
  const viewActive = useViewActive()
  const language = useLanguage()
  const session = () => props.session
  const work = useWorkStyleOptional()
  // Display layouts and the reasoning mode are Kilo-only config keys, so the host reads them. Every surface that
  // renders a transcript asks on connect and after each config change, unless the host panel already manages it.
  if (!props.displayManaged) {
    const display = useDisplaySettings()
    createEffect(
      on(v2.connection.status, (status) => {
        if (status === "connected") display.request()
      }),
    )
    onCleanup(v2.data.on("config.updated", () => display.request()))
  }
  // Each session and pending tab has its own composer draft. The keyed mount below discards the previous composer
  // state and the draft store restores the text of the target one.
  const draftKey = () => props.draftKey ?? session() ?? "new"

  // Subagent cards read the child session's tools from the same store as the open session. Load a child's message
  // history when its card first asks for it; later tool events update the loaded messages in place. Leaving a view
  // releases the session it showed and the children it loaded, so a long-lived view keeps no expanded child transcript.
  const children = createChildSessions({ data: v2.data, report: v2.report })
  const childSessions: ToolChildSession = {
    tools: (sessionID) => childTools(v2.data.session.message.list(sessionID)),
    running: (sessionID) => v2.data.session.status(sessionID) === "running",
    load: children.load,
  }
  // A board post shows its route from the first frame, so the card resolves member titles in the same store.
  const boardSessions = (id: string) =>
    [id, ...v2.data.session.family(id)].flatMap((item) => {
      const info = v2.data.session.get(item)
      if (!info) return []
      const parent = swarmParent(info)
      const node = { id: info.id, parentID: info.parentID ?? parent, title: info.title }
      return parent ? [node, { id: parent, title: v2.data.session.get(parent)?.title }] : [node]
    })
  createEffect(on(session, (id, previous) => children.switchTo(id, previous), { defer: true }))
  createEffect(
    on(
      v2.connection.status,
      (status) => {
        if (status === "connected") void children.resync()
      },
      { defer: true },
    ),
  )
  onCleanup(() => children.release(session()))
  createEffect(
    on([session, viewActive] as const, ([id, active]) => {
      if (id && active) getVSCodeAPI().postMessage({ type: "trackCostSession", sessionID: id } satisfies ToHost as never)
    }),
  )

  // The open session and its subagents. Subagent permissions and forms carry the subagent's session ID.
  const family = createMemo(() => {
    const id = session()
    if (!id) return []
    return [id, ...v2.data.session.family(id).filter((item) => item !== id)]
  })
  // Sibling-aware identicons for the subagents this session spawned. The shared transcript helper reads the child
  // IDs from the session's subagent tool parts, matching the palette the open session's transcript had.
  const siblings = freezeMemo(
    viewActive,
    () => {
      const id = session()
      return id ? transcriptChildren(v2.data.session.message.list(id)) : []
    },
    sameArray,
  )
  const permissions = createMemo(() => family().flatMap((id) => v2.data.session.permission.list(id) ?? []))
  const forms = createMemo(() => family().flatMap((id) => v2.data.session.form.list(id) ?? []))

  const inbox = createInboxRefresh(v2.data.session.pending.sync)
  const banner = createBannerState({
    handshake: v2.handshake,
    failure: v2.failure,
    clearError: v2.clearError,
    inbox: inbox.failure,
    dismissInbox: inbox.dismiss,
    kiloFailure: v2.kiloFailure,
    signInLabel: () => language.t("common.signIn"),
    onSignIn: () => getVSCodeAPI().postMessage({ type: "openProfile", login: true } satisfies ToHost as never),
  })
  // The session-start loader lasts until the first transcript page lands. createData reports loading only for pages it
  // adds, and an already loaded transcript must stay instant, so the view that starts the first request tracks it. A
  // newer request owns the loader, so the settle of a superseded one cannot clear it.
  const [starting, setStarting] = createSignal<string>()
  let attempt = 0
  // Load again after a reconnect too: createData drops its loaded state while disconnected. Same as the TUI session
  // route (packages/tui/src/routes/session/index.tsx).
  createEffect(
    on([session, v2.connection.status] as const, ([id, status]) => {
      if (!id || status !== "connected") return
      const run = ++attempt
      const loaded = v2.data.session.message.startLoaded(id)
      const messages = v2.data.session.message.sync(id)
      setStarting((value) => startingLoader(value, { session: id, loaded }))
      const settle = () => setStarting((value) => settledLoader(value, { session: id, run, attempt }))
      void messages.then(settle, settle)
      void Promise.all([v2.data.session.sync(id, { children: true }), messages, inbox.sync(id)]).catch(
        (err: unknown) => {
          // A session created here is known before the server has it; only a session nobody created is missing.
          if (props.onMissing && sessionMissing(err) && !v2.data.session.get(id)) return props.onMissing(id)
          v2.report(err)
        },
      )
    }),
  )
  // A new session is not on the server until its create request settles, so these reads can fail. Events add
  // requests that arrive later.
  createEffect(
    on([family, v2.connection.status] as const, ([ids, status]) => {
      if (status !== "connected") return
      void Promise.allSettled(ids.flatMap((id) => [v2.data.session.permission.sync(id), v2.data.session.form.sync(id)]))
    }),
  )
  // Deletion and a failed create remove the session from createData. Do not send to it again.
  createEffect(
    on(
      () => {
        const id = session()
        return [id, !!id && !!v2.data.session.get(id)] as const
      },
      ([id, known], previous) => {
        if (id && !known && previous?.[0] === id && previous[1]) props.onSession(undefined, id)
      },
    ),
  )

  const runningOf = (id: string | undefined) => !!id && v2.data.session.status(id) === "running"
  const running = () => runningOf(session())

  // Plain text answers the pending question; a send with attachments or references still steers. Only
  // a permission blocks sending.
  const blocked = () => permissions().length > 0
  const dockBlocked = () => blocked() || forms().length > 0
  // Only a pending permission changes the Send label. A pending question leaves Send in place instead of Stop.
  const questioning = () => !blocked() && forms().length > 0
  const selection = createSelection(session, draftKey)
  registerAppend(props.onModelReady, (id) => (!props.readOnly && session() === id ? selection.model() : undefined))
  // Emit one-shot startup marks when the composer becomes connected and its agent catalog lands
  // so performance profiles capture exact time-to-interactive without polling jitter.
  let markedInteractive = false
  createEffect(() => {
    if (markedInteractive) return
    if (v2.connection.status() !== "connected" || v2.handshake()) return
    if (selection.agents().length === 0) return
    markedInteractive = true
    if (typeof performance !== "undefined") performance.mark("kilo.startup.interactive")
  })
  const preferences = useModelPreferences()
  const autoApprove = createAutoApprove()
  const visiblePermission = createPermissionPresentation({
    session,
    requests: permissions,
    autoApprove: autoApprove.enabled,
    failed: autoApprove.failed,
  })
  const sandbox = createSandbox({ session, gate: selection.created })
  const sandboxControl = {
    visible: sandbox.visible,
    ready: sandbox.ready,
    enabled: sandbox.enabled,
    available: sandbox.available,
    reason: sandbox.reason,
    network: sandbox.network,
    disabled: sandbox.disabled,
    onToggle: sandbox.toggle,
  }
  // The host sends the cycle action for the cycleAgentMode/cyclePreviousAgentMode commands, as in main.
  // Check props.readOnly dynamically so a cached slot promoted from read-only to editable starts responding.
  v2.onCommand((name) => {
    if (!viewActive() || props.readOnly) return
    if (name === "cycleAgentMode") selection.cycleAgent(1)
    if (name === "cyclePreviousAgentMode") selection.cycleAgent(-1)
  })
  const working = createWorking(session)
  const goal = createGoal(session, (id) => selection.commit(id, selection.draft(id)))
  const recap = createRecap({ session, draftKey, readOnly: () => !!props.readOnly })
  const btw = createBtw({ session })
  // Subagent jobs feed the dock's agent stack and the stop and "continue in background" actions of subagent cards. A
  // read-only view has no dock and offers neither action.
  const jobs = createBackgroundJobs({ session })
  const actions = createMemo<ToolActions>(() =>
    props.readOnly ? props.actions : { ...props.actions, stopSession: jobs.cancel, backgroundSession: jobs.promote },
  )
  let scrollToBottom: (() => void) | undefined
  // The open composer's append function. Edit takes a pending prompt back into it.
  let composer: AppendHandler | undefined
  let composerHandle: ComposerHandle | undefined
  // The sidebar and the Agent Manager reuse this view across tabs, so revert state is kept per session: a prompt,
  // command or compaction waits for the latest revert of its own session, as v1 waited for its checkpoint chain.
  const reverts = createRevertQueue()
  const applyDraft = (key: string, next: ComposerDraft) => {
    setPromptDraft(key, next)
    if (draftKey() === key) composerHandle?.set?.(next)
  }
  const reportRevertError = () =>
    showToast({
      variant: "error",
      title: language.t("common.requestFailed"),
      description: language.t(REVERT_ERROR_CODE),
    })
  // Revert and redo stay out of the way of live work: a running or admitted turn, a pending permission or question,
  // and a background subagent that can still write files would all race the workspace restore.
  const revertBlocked = () => {
    const id = session()
    return (
      running() ||
      reverts.busy(id) ||
      working.submitting() ||
      dockBlocked() ||
      jobs.active() ||
      (!!id && v2.data.session.pending.list(id).length > 0)
    )
  }
  // The restored prompt goes to the reverted session's own draft, which is keyed by its ID, so switching tabs while
  // the revert runs keeps it for that tab instead of dropping it.
  const mutateRevert = (sessionID: string, run: () => Promise<ComposerDraft | undefined>) => {
    if (props.readOnly || revertBlocked()) return
    void reverts
      .run(
        sessionID,
        () =>
          run().then((draft) => {
            getVSCodeAPI().postMessage({ type: "requestGitChangesStats" } satisfies ToHost as never)
            return draft
          }),
        (draft) => {
          if (draft) applyDraft(sessionID, draft)
        },
      )
      ?.catch(reportRevertError)
  }
  const revertMessage = (sessionID: string, messageID: string) =>
    mutateRevert(sessionID, async () => {
      const target = v2.data.session.message
        .list(sessionID)
        .find((item) => item.type === "user" && item.id === messageID)
      const draft =
        target?.type === "user"
          ? await restoredDraft(target, (uri) => {
              const hash = mediaHashFromUri(uri)
              if (!hash) return Promise.resolve(undefined)
              return v2.api.experimental.media.get({ hash }).catch(() => undefined)
            })
          : undefined
      const staged = await v2.api.session.revert.stage({ sessionID, messageID })
      const current = v2.data.session.get(sessionID)
      if (current) v2.data.session.remember({ ...current, revert: staged })
      return draft
    })
  const redoAll = () => {
    const id = session()
    if (!id) return
    mutateRevert(id, async () => {
      await v2.api.session.revert.clear({ sessionID: id })
      const current = v2.data.session.get(id)
      if (current) v2.data.session.remember({ ...current, revert: undefined })
      return EMPTY_DRAFT
    })
  }
  const redo = () => {
    const id = session()
    if (!id) return
    const target = redoTarget(v2.data.session.message.list(id), v2.data.session.get(id)?.revert)
    // No target means the transcript has not loaded yet, so Redo must not fall through to Redo All and drop the revert.
    if (!target) return
    if (target === "all") return redoAll()
    revertMessage(id, target.next)
  }
  // The transcript quotes and comments through the composer, so it exists only while the composer does.
  const [reply, setReply] = createSignal<ReplyHandler>()
  const pending = createPending({
    session,
    readOnly: () => !!props.readOnly,
    running,
    edit: (text) => composer?.(text, false),
  })
  // Counts the in-flight first message too, so the dock reserves the same row on the very first send, as on main.
  // A memo, so the actions row rebuilds only when this flips.
  const hasMessages = createMemo(() => {
    const id = session()
    return !!id && (v2.data.session.message.list(id).length > 0 || working.submitting())
  })

  // Answering a dock resumes the existing run without sending a prompt. Bind the open root even for a child's ask.
  const beforeReply = () => {
    const id = session()
    if (id && kiloSettings()["experimental.swarmWorktrees"] === true) return bindSurface(v2.api, id, !!props.manager)
  }

  // Prompts and slash commands share the same session binding and delivery rules.
  const begin = async (mode: SendMode, target?: SendTarget) => {
    // A workspace restore can take a while and the composer stays enabled, so the send is bound to the session and
    // draft it was pressed in. Reading them after the wait would send this text into the tab the user switched to.
    // The composer passes the tab it captured on submit, before it resolved its mentions.
    const existing = target ? target.session : session()
    const key = target ? (target.key ?? existing ?? "new") : draftKey()
    const choice = existing ? undefined : (target?.choice ?? selection.choice())
    reverts.sent(existing)
    await reverts.settled(existing)
    // The first prompt is a task start too; skip an unset work style so the picker does not return later.
    work?.skip()
    // A created session is seeded with the resolved sandbox default before the first prompt.
    const manager = !!props.manager
    const id = existing ?? selection.create({ ...(await sandbox.metadata()), ...(manager && PLATFORM_METADATA) }, choice)
    // The composer's model describes this session only while its tab is still the one shown.
    if (existing && existing === session()) selection.ensure(id)
    // createData waits for session.create, but the platform and sandbox metadata are written just after it.
    const gate = Promise.all([selection.created(id), selection.gate(id)]).then(() => {
      if (existing && kiloSettings()["experimental.swarmWorktrees"] === true)
        return bindSurface(v2.api, id, manager, v2.data.session.get(id))
    })
    // The prompt runs on what the composer shows: its draft, which the send commits, or the session's own model.
    // Read both before onSession changes the session identity. The active selection belongs to the active tab, so it
    // only describes this send while that tab is still open; otherwise the pinned session's own selection applies.
    const binding = sendBinding({
      pinned: existing,
      active: session(),
      running: runningOf(id),
      mode,
    })
    const model = choice ? choice.model : binding.same ? selection.model() : selection.selected(id)
    const draft = selection.draft(id)
    props.onSession(id, key)
    // The first prompt settles the draft tab into a session key. Carry the history a late append still targets.
    const scopedHistory = kiloSettings()["experimental.conversationPromptHistory"] === true
    if (key !== id && scopedHistory) movePromptHistory(key, id)
    // Force stops before admission so it cannot interrupt the answer to the new prompt. The runner cleans up its
    // interrupted tools, including questions; sending must not dismiss an unrelated child session's form.
    if (binding.interrupt) await v2.api.session.interrupt(promptInterrupt(id)).catch((err: unknown) => v2.report(err))
    return { id, gate, model, draft, delivery: binding.delivery }
  }

  // The prompt is admitted on the server; the Most used group counts sent prompts per model, as v1.
  const prompted = (id: string, text: string, used: ModelRef | undefined) => {
    if (used) preferences?.recordUsage(used.providerID, used.id)
    props.onPrompted?.(id, text, used)
    return true
  }

  const send = async (
    text: string,
    mode: SendMode = "steer",
    input?: {
      items?: PromptAttachment[]
      files?: MentionFile[]
      metadata?: { [key: string]: JsonValue }
      target?: SendTarget
    },
  ) => {
    // The question dock owns the question on screen, so typed composer text is its custom answer,
    // as v1. Attachments and references are a prompt, not an answer. A dock that cannot take the
    // text (the review step, a field that is not text) returns undefined and the send continues.
    const answered = await answerQuestion(forms()[0], text, input)
    if (answered !== undefined) return answered
    const { id, gate, model, draft, delivery } = await begin(mode, input?.target)
    const files = promptFiles(input?.items ?? [], input?.files ?? [])
    return v2.data.session
      .prompt({
        sessionID: id,
        text,
        // A pending switch, such as an agent change, fails the prompt instead of running under another agent.
        gate,
        // The draft commits after earlier prompts are admitted, as the TUI; a failed switch fails the prompt.
        prepare: () => selection.commit(id, draft),
        metadata: input?.metadata,
        files,
        delivery,
      })
      .then(() => prompted(id, text, model))
      .catch((err: unknown) => {
        v2.report(err)
        return false
      })
  }

  // Server commands and skills of the slash menu, from the cache of this location.
  const catalog = createSlashCatalog({
    command: v2.data.location.command,
    skill: v2.data.location.skill,
    on: v2.data.on,
    report: v2.report,
  })
  onCleanup(catalog.dispose)
  createEffect(
    on(v2.connection.status, (status) => {
      if (status === "connected" && !props.readOnly) void catalog.load()
    }),
  )
  // The selectors listen for these events, so a slash action opens the same picker as a click.
  const picker = (name: string) => () => window.dispatchEvent(new CustomEvent(name))
  const [retrying, setRetrying] = createStore<Record<string, boolean | undefined>>({})
  const recovery = createMemo(() => {
    const id = session()
    if (!id || props.readOnly || running() || working.submitting() || dockBlocked() || reverts.busy(id)) return
    if (v2.data.session.get(id)?.revert || v2.data.session.pending.list(id).length) return
    const failure = retryTarget(v2.data.session.message.list(id))
    if (!failure) return
    return {
      failure,
      get busy() {
        return !!retrying[failure]
      },
      switchModel: picker("openModelPicker"),
      async retry() {
        if (recovery()?.failure !== failure || retrying[failure]) return
        setRetrying(failure, true)
        try {
          await selection.commit(id, selection.draft(id))
          await v2.api.session.synthetic(retryInput(id, failure))
        } catch (error) {
          v2.report(error)
        } finally {
          setRetrying(failure, undefined)
        }
      },
    }
  })
  // Compaction runs on the composer's selection, as the TUI: an uncommitted draft switches the session first.
  // Compaction commits a staged revert, so it waits for the revert of that session to settle first.
  const compact = (id: string) =>
    void reverts
      .settled(id)
      .then(() => v2.data.session.compact({ sessionID: id, model: selection.draft(id) }))
      .catch(v2.report)
  const handlers = (): SlashHandlers => {
    const id = session()
    const start = props.onNewSession
    return {
      // The new tab remounts the composer that had focus, so the focus moves to the new composer after it mounts.
      new: start
        ? () => {
            start()
            requestAnimationFrame(focusPrompt)
          }
        : undefined,
      sessions: props.onShowHistory,
      models: picker("openModelPicker"),
      agents: selection.agents().length > 1 ? picker("openModePicker") : undefined,
      variant: selection.variants().length > 0 ? picker("openVariantPicker") : undefined,
      compact: id ? () => compact(id) : undefined,
      // A side question needs a conversation to read, so a draft without a session does not list it, as the TUI.
      btw: id ? btw.ask : undefined,
      // Keep export a local action even in a draft, so submitting it cannot start a session.
      export: () => {
        if (!id || v2.connection.status() !== "connected") return
        getVSCodeAPI().postMessage({ type: "exportSessionTranscript", sessionID: id })
      },
      "update-from-base": worktreeAction(props.worktree, props.onUpdateBase),
      caffeinate: () =>
        getVSCodeAPI().postMessage({ type: "agentManager.toggleCaffeination" } satisfies ToHost as never),
      help: () => v2.open("https://kilo.ai/docs"),
      marketplace: () => getVSCodeAPI().postMessage({ type: "openMarketplace" } satisfies ToHost as never),
      settings: () => getVSCodeAPI().postMessage({ type: "openSettingsTab" } satisfies ToHost as never),
    }
  }
  const slashEntries = createMemo(() =>
    mergeCatalog({
      actions: slashActions(handlers(), language.t),
      commands: catalog.commands(),
      nested: reviewScopes(catalog.commands(), props.worktree === true),
      skills: catalog.skills().filter((skill) => props.manager || skill.path !== "/builtin/swarm-worktrees.md"),
    }),
  )

  const runSlash = async (
    entry: SlashEntry,
    args: string,
    mode: SendMode,
    items: PromptAttachment[],
    mentions: MentionFile[] = [],
    target?: SendTarget,
  ) => {
    const { id, gate, model, delivery } = await begin(mode, target)
    const text = args ? `/${entry.name} ${args}` : `/${entry.name}`
    // A command with its own model runs on that model, which the server switches the session to.
    const own = entry.kind === "command" ? parseCommandModel(entry.command.model) : undefined
    return dispatchSlash(
      {
        entry,
        args,
        files: promptFiles(items, mentions),
        delivery,
      },
      {
        session: async () => {
          await gate
          return id
        },
        selected: (sessionID) => selection.selected(sessionID),
        switchModel: (input) => v2.api.session.switchModel(input),
        command: (input) => v2.api.session.command(input),
        prompt: (input) => v2.data.session.prompt(input),
      },
    )
      .then(() => prompted(id, text, own ? { providerID: own.providerID, id: own.modelID } : model))
      .catch((err: unknown) => {
        v2.report(err)
        return false
      })
  }

  // The goal plugin pauses an active goal when the user interrupts its run. Between runs, for example while it waits on
  // background work, there is no run to interrupt, so Stop pauses the goal itself.
  const stop = () => {
    const id = session()
    if (!id) return
    if (!running() && !working.submitting() && goal.active()) return goal.control("pause")
    void v2.api.session.interrupt({ sessionID: id }).catch(v2.report)
  }

  // Escape interrupts the running turn, as v1's ChatView did. A question dock, popover or selector that handles
  // Escape first consumes the event, so this only fires for a press nothing else used. A read-only view has no
  // composer, so it also has nothing to interrupt.
  onMount(() => {
    const handler = (event: KeyboardEvent) => {
      if (!viewActive() || props.readOnly) return
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return
      if (!running() && !working.submitting() && !goal.active()) return
      event.preventDefault()
      stop()
    }
    document.addEventListener("keydown", handler)
    onCleanup(() => document.removeEventListener("keydown", handler))
  })

  return (
    <TranscriptSearchProvider>
      <AgentAvatarPalette ids={siblings()}>
        <div class="chat-view" data-session-id={session()} style={{ "--chat-readable-width": chatMaxWidth() }}>
          {props.tabStrip}
          <Show when={session()} keyed>
            {(id) => (
              <TaskHeader
                sessionID={id}
                readonly={props.readOnly}
                searchCommand={props.searchCommand}
                onCompact={() => compact(id)}
              />
            )}
          </Show>
          <div class="chat-messages-wrapper">
            <BoardSessionsProvider sessions={boardSessions}>
              <ToolChildSessionProvider value={childSessions}>
                <div class="chat-messages">
                  <MessageList
                    session={session()}
                    starting={starting()}
                    actions={actions()}
                    selection={selection}
                    recovery={recovery()}
                    onSelectSession={(id) => props.actions.openSession?.(id)}
                    onShowHistory={props.onShowHistory}
                    onForkMessage={running() ? undefined : props.onForkMessage}
                    onRevertMessage={props.readOnly ? undefined : revertMessage}
                    revertDisabled={revertBlocked()}
                    onRedo={redo}
                    onRedoAll={redoAll}
                    empty={props.empty}
                    onScrollToBottomReady={(fn) => (scrollToBottom = fn)}
                    onViewTurnChanges={props.onViewTurnChanges}
                    pending={pending}
                    recap={
                      <Show when={!props.readOnly && !visiblePermission() ? recap.state() : undefined}>
                        {(item) => <RecapBanner recap={item()} onDismiss={recap.dismiss} />}
                      </Show>
                    }
                    reply={props.readOnly ? undefined : reply()}
                    permission={
                      <Show when={props.readOnly ? undefined : visiblePermission()} keyed>
                        {(request) => (
                          <PermissionDock request={request} onPreview={props.onPreviewEdit} beforeReply={beforeReply} />
                        )}
                      </Show>
                    }
                    btw={
                      <Show when={!props.readOnly && !visiblePermission() ? btw.state() : undefined}>
                        {(item) => <BtwBanner btw={item()} onDismiss={btw.dismiss} />}
                      </Show>
                    }
                    tail={() => !props.readOnly && (!!visiblePermission() || !!btw.state() || !!forms()[0])}
                    question={
                      <Show when={props.readOnly ? undefined : forms()[0]} keyed>
                        {(form) => <QuestionDock form={form} beforeReply={beforeReply} />}
                      </Show>
                    }
                  />
                </div>
              </ToolChildSessionProvider>
            </BoardSessionsProvider>
          </div>
          <Show when={!props.readOnly}>
            <div class="chat-input">
              <Show when={banner()}>
                {(item) => (
                  <ErrorBanner failure={item().failure} action={item().action} onDismiss={item().onDismiss} />
                )}
              </Show>
              <SessionDock
                session={session()}
                jobs={jobs}
                onOpenSession={(id, title) =>
                  props.actions.openSubagent ? props.actions.openSubagent(id, title) : props.actions.openSession?.(id)
                }
                blocked={!!visiblePermission() || forms().length > 0}
                actions={(todos, agents) => props.row?.(hasMessages(), todos, agents)}
                hasActions={!!props.row && (hasMessages() || !!props.rowWhenEmpty)}
                status={working.status()}
                submitting={working.submitting()}
                timing={working.timing()}
                text={working.text()}
                retry={working.retry()}
                onCancel={stop}
                onScrollToBottom={() => scrollToBottom?.()}
                goal={goal}
                connected={v2.connection.status() === "connected"}
              />
              <Show when={draftKey()} keyed>
                {(key) => (
                  <PromptInput
                    draftKey={key}
                    session={session()}
                    // An active goal keeps working between its runs, so the composer offers Stop as main did.
                    running={running() || goal.active()}
                    disabled={v2.connection.status() !== "connected" || !!v2.handshake()}
                    blocked={blocked()}
                    questioning={questioning()}
                    onSend={send}
                    choice={selection.choice}
                    onStop={stop}
                    onAppendReady={(append) => {
                      composer = append
                      props.onAppendReady?.(append)
                    }}
                    onReviewAppendReady={props.onReviewAppendReady}
                    onReplyReady={setReply}
                    onReferenceReady={props.onReferenceReady}
                    onComposerReady={(handle) => {
                      composerHandle = handle
                      props.onComposerReady?.(handle)
                    }}
                    slash={{ entries: slashEntries, run: runSlash }}
                    tabs={props.tabs}
                    manager={props.manager}
                    focusOnDraftChange={props.focusOnDraftChange}
                    onFocusChange={props.onFocusChange}
                    selectors={<Selectors selection={selection} blocked={blocked()} />}
                    autoApprove={{ enabled: autoApprove.enabled(), onToggle: autoApprove.toggle }}
                    sandbox={sandboxControl}
                    worktrees={props.worktrees}
                    git={props.git}
                    gitTarget={props.gitTarget}
                    terminalContext={props.terminalContext}
                    resolveEmbeddedTerminal={props.resolveEmbeddedTerminal}
                    onOpenFile={(path) => props.actions.openFile?.(path, undefined, undefined, session())}
                  />
                )}
              </Show>
            </div>
          </Show>
        </div>
      </AgentAvatarPalette>
    </TranscriptSearchProvider>
  )
}
