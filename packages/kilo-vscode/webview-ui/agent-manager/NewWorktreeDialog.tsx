// New Worktree dialog — prompt, versions, model, mode, import tab

/** @jsxImportSource solid-js */

import { type Component, For, Show, createSignal, createEffect, createMemo, on, onMount, onCleanup } from "solid-js"
import type {
  AgentManagerBranchesMessage,
  AgentManagerImportResultMessage,
  AgentProjectSnapshot,
  BranchInfo,
  EnhancePromptResultMessage,
  EnhancePromptErrorMessage,
} from "../src/types/messages"
import { Dialog } from "@kilocode/kilo-ui/dialog"
import { showToast } from "@kilocode/kilo-ui/toast"
import { Icon } from "@kilocode/kilo-ui/icon"
import { IconButton } from "@kilocode/kilo-ui/icon-button"
import { Button } from "@kilocode/kilo-ui/button"
import { Spinner } from "@kilocode/kilo-ui/spinner"
import { DeferredPopover } from "../src/components/shared/DeferredPopover"
import { Tooltip } from "@kilocode/kilo-ui/tooltip"
import { useVSCode } from "../src/context/vscode"
import { useServer } from "../src/context/server"
import { useSession } from "../src/context/session"
import { useProvider } from "../src/context/provider"
import { useConfig } from "../src/context/config"
import { DEFAULT_VARIANT, cycleVariant } from "../src/context/session-variant-store"
import { ModelSelectorBase } from "../src/components/shared/ModelSelector"
import { ModeSwitcherBase } from "../src/components/shared/ModeSwitcher"
import { SpeechToTextButton } from "../src/components/speech-to-text/SpeechToTextButton"
import { canUseSpeechToText, selectedSpeechToTextModel } from "../src/components/speech-to-text/availability"
import { ThinkingSelectorBase } from "../src/components/shared/ThinkingSelector"
import { PromptSelectors } from "../src/components/chat/PromptSelectors"
import { SandboxButtonBase, SandboxTooltipContent } from "../src/components/shared/SandboxButton"
import {
  MultiModelSelector,
  type ModelAllocations,
  MAX_MULTI_VERSIONS,
  totalAllocations,
  allocationsToArray,
} from "./MultiModelSelector"
import { useLanguage } from "../src/context/language"
import { useImageAttachments, type ImageAttachment } from "../src/hooks/useImageAttachments"
import { useSpeechToText } from "../src/components/speech-to-text/useSpeechToText"
import { useSpeechToTextModels } from "../src/context/speech-to-text-models"
import { createSpeechShortcut } from "../src/components/speech-to-text/shortcut"
import { convertToMentionPath, insertPathMentions } from "../src/utils/path-mentions"
import { insertSpacedText, undoKey } from "../src/components/chat/prompt-input-utils"
import { GoalHeader } from "../src/components/chat/goal/GoalHeader"
import { isEnterKeyCommitNotIme } from "../src/utils/ime-enter"
import { useSlashCommand } from "../src/hooks/useSlashCommand"
import type { MentionResult, WorktreeReference } from "../src/hooks/file-mention-utils"
import { segmentMentionText } from "../src/hooks/file-mention-utils"
import { SessionMentionPicker } from "../src/components/chat/SessionMentionPicker"
import { WorktreeMentionPicker } from "../src/components/chat/WorktreeMentionPicker"
import { formatRelativeDate } from "../src/utils/date"
import { useWorktreeMention } from "./worktree-mention"
import { BranchSelect, BranchSelectPopover } from "../src/components/shared/BranchSelect"
import { tracker } from "./telemetry"
import { cycleAgent } from "../src/context/session-agent"
import type { ModeRouter } from "./mode-router"
import { WorktreeOrigin } from "./WorktreeOrigin"
import { createDialogPreferences } from "./new-worktree-models"
import { validBranch } from "./new-worktree-branch"
import { sanitizeBranchName } from "../../src/shared/branch-slug"
import { shouldComposeGoal, submitPayload } from "./new-worktree-command"
import { createReadiness, tooltip } from "./worktree-readiness"
import { ReadinessCard } from "./ReadinessCard"
import {
  draftValues,
  readCached,
  initialProject,
  markReopen,
  writeAllocations,
  saveDraft,
  type VersionCount,
  type WorktreeDraft,
} from "./new-worktree-draft"

const VERSION_OPTIONS: VersionCount[] = [1, 2, 3, 4]
// Local dialog actions offered by the prompt slash menu. Server commands
// (custom commands, skills, MCP prompts, /goal) are always offered; the
// exclude set hides the session/global/navigation commands that do not apply
// to creating a worktree.
const WORKTREE_PROMPT_COMMANDS = new Set(["models", "agents", "variant", "sandbox", "project"])
const WORKTREE_PROMPT_HIDDEN = ["init", "review", "resume-claude", "resume-codex"]
const WORKTREE_PROMPT_SCOPE = "agent-manager-worktree-prompt"
// The `@model` entry opens the shared model selector through its programmatic
// open event, keyed to this prompt scope so the footer model selector and slash
// commands are unaffected.
const WORKTREE_MENTION_MODEL_TRIGGER = "agent-manager-worktree-mention-model"

type DialogTab = "new" | "import"
type Model = { providerID: string; modelID: string }

type DialogSelections = {
  agent?: string
  model?: Model
  variant?: string
  sandbox?: boolean
}

function readDialogSelections(value: unknown): DialogSelections {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {}
  const data = value as Record<string, unknown>
  const raw = data.model
  const model = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : undefined

  return {
    agent: typeof data.agent === "string" ? data.agent : undefined,
    model:
      typeof model?.providerID === "string" && typeof model.modelID === "string"
        ? { providerID: model.providerID, modelID: model.modelID }
        : undefined,
    variant: typeof data.variant === "string" ? data.variant : undefined,
    sandbox: typeof data.sandbox === "boolean" ? data.sandbox : undefined,
  }
}

function restoreAgent(value: string | undefined, list: Array<{ name: string }>, base: string): string {
  if (!value) return base
  if (list.length === 0) return value
  return list.some((item) => item.name === value) ? value : base
}

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent)

/**
 * One row of the dialog's `@` menu. Only the three worktree-independent
 * references plus past-chat matches can appear here.
 */
function MentionRow(props: { item: MentionResult }) {
  const { t } = useLanguage()
  const item = props.item
  if (item.type === "model")
    return (
      <>
        <Icon name="models" class="file-mention-icon" />
        <span class="file-mention-name">{item.label}</span>
        <span class="file-mention-dir">{item.description}</span>
      </>
    )
  if (item.type === "past-chats")
    return (
      <>
        <Icon name="history" class="file-mention-icon" />
        <span class="file-mention-name">{item.label}</span>
        <span class="file-mention-dir">{item.description}</span>
      </>
    )
  if (item.type === "worktrees")
    return (
      <>
        <Icon name="branch" class="file-mention-icon" />
        <span class="file-mention-name">{t("prompt.worktrees.title")}</span>
        <span class="file-mention-dir">{t("prompt.worktrees.search")}</span>
      </>
    )
  if (item.type === "session")
    return (
      <>
        <Icon name="history" class="file-mention-icon" />
        <span class="file-mention-name">{item.session.title}</span>
        <span class="file-mention-dir">
          {item.session.worktreeName ?? formatRelativeDate(new Date(item.session.updated).toISOString())}
        </span>
      </>
    )
  return null
}

/**
 * Last branch list per project. Listing branches runs git in the extension
 * host and can take a noticeable time in large repositories, so a reopened
 * dialog shows the cached list while it refreshes. Each refresh replaces the
 * entry, and only the most recently used projects are kept.
 */
const branchCache = new Map<string, { branches: BranchInfo[]; detected: string }>()
const BRANCH_CACHE_LIMIT = 4

function cacheBranches(id: string, branches: BranchInfo[], detected: string) {
  // Map keeps insertion order, so re-inserting marks the entry most recent.
  branchCache.delete(id)
  branchCache.set(id, { branches, detected })
  if (branchCache.size <= BRANCH_CACHE_LIMIT) return
  const oldest = branchCache.keys().next().value
  if (oldest !== undefined) branchCache.delete(oldest)
}

export const NewWorktreeDialog: Component<{
  onClose: () => void
  closing: () => boolean
  defaultBase?: (projectId: string) => string | undefined
  projectId?: string
  projects?: () => AgentProjectSnapshot[]
  activeProjectId?: string
  onCreate?: (projectId: string) => void
  worktrees?: () => WorktreeReference[]
  mode: ModeRouter
}> = (props) => {
  const { t } = useLanguage()
  const vscode = useVSCode()
  const server = useServer()
  const session = useSession()
  const provider = useProvider()
  const { config, globalConfig, features, settings } = useConfig()
  const metrics = tracker(vscode)
  const track = (button: string, properties?: Record<string, string | number | boolean | undefined>) =>
    metrics.track(button, "configure_worktree_dialog", properties)
  const click = metrics.click

  const [tab, setTab] = createSignal<DialogTab>("new")
  const cached = vscode.getState<Record<string, unknown>>()
  const draft = readCached(cached)
  const init = draftValues(draft)
  const projects = () => props.projects?.() ?? []
  const fallback = props.projectId ?? props.activeProjectId
  // A saved project that no longer exists falls back to today's default; never pick another one.
  const [project, setProject] = createSignal(initialProject(draft, projects(), props.projectId, props.activeProjectId))
  const [projectOpen, setProjectOpen] = createSignal(false)
  const showProject = () => projects().length > 0
  let submitted = false
  const base = () => {
    const id = project()
    return id ? props.defaultBase?.(id) : undefined
  }
  let createButton: HTMLButtonElement | undefined
  let card: HTMLDivElement | undefined
  /** Move focus to Create unless the user is already focused outside the readiness card. */
  const focusCreate = () => {
    const active = document.activeElement
    if (active && active !== document.body && !card?.contains(active)) return
    createButton?.focus()
  }
  const readiness = createReadiness({
    project,
    entry: "modal",
    onRecovered: () => queueMicrotask(focusCreate),
  })
  // A readiness fix changes the project on disk: hold the project choice still until it finishes.
  const busy = () => {
    const status = readiness.state().status
    return status === "fixing" || status === "installing"
  }
  const blockedTooltip = () => {
    const info = tooltip(readiness.state())
    return t(info.key, info.params)
  }
  // Create stays focusable while blocked so its tooltip works on hover and keyboard focus.
  const blocked = () => (readiness.blocked() ? true : undefined)
  /** Move focus to the readiness card's action, or its title when it has none. */
  const focusCard = () => {
    if (closed || props.closing()) return
    const target =
      card?.querySelector<HTMLElement>("[data-readiness-action]:not(:disabled)") ??
      card?.querySelector<HTMLElement>("[data-readiness-title]")
    target?.focus()
  }

  // --- Shared branch data (used by both New tab's base branch selector and Import tab) ---
  const [branches, setBranches] = createSignal<BranchInfo[]>([])
  const [branchesLoading, setBranchesLoading] = createSignal(false)
  const [detected, setDetected] = createSignal("main")
  // The project default follows project state, so "Set as default" updates it live.
  const defaultBranch = () => base() ?? detected()
  const [branchSearch, setBranchSearch] = createSignal("")

  // --- New tab state ---
  const [name, setName] = createSignal(init.name)
  const [prompt, setPrompt] = createSignal((cached?.advancedDialogPrompt as string) ?? "")
  const saved = readDialogSelections(cached?.advancedDialogSelections)
  const [versions, setVersions] = createSignal<VersionCount>(init.versions)
  const [compareMode, setCompareMode] = createSignal(init.compare)
  const initialAgent = restoreAgent(saved.agent, session.agents(), session.selectedAgent())
  const preferences = createDialogPreferences({
    saved,
    agent: initialAgent,
    fallback: session.modelForAgent,
    effort: session.variantPreference,
    ready: provider.ready,
    valid: provider.isModelValid,
    variants: (value) => Object.keys(provider.findModel(value)?.variants ?? {}),
  })
  const { selection, model, agent, variants, effectiveVariant, selectAgent, selectModel, selectVariant } = preferences
  const [modelAllocations, setModelAllocations] = createSignal<ModelAllocations>(init.allocations)
  const [starting, setStarting] = createSignal(false)
  const [goalMode, setGoalMode] = createSignal(init.goal)
  const [enhancing, setEnhancing] = createSignal(false)
  const [branchName, setBranchName] = createSignal(init.branch)
  const [baseBranch, setBaseBranch] = createSignal<string | null>(null)
  const [compareOpen, setCompareOpen] = createSignal(false)
  const [sandbox, setSandbox] = createSignal<boolean | undefined>(saved.sandbox)
  const [sandboxDefault, setSandboxDefault] = createSignal<boolean | undefined>()
  const [sandboxOverride, setSandboxOverride] = createSignal<boolean | undefined>()
  const [sandboxAvailable, setSandboxAvailable] = createSignal(true)
  const [sandboxReason, setSandboxReason] = createSignal<string | undefined>()
  const [sandboxRevision, setSandboxRevision] = createSignal(-1)
  const sandboxRequestID = crypto.randomUUID()
  const sandboxVisible = () => features().sandboxControls && globalConfig().sandbox?.enabled === true
  const speech = useSpeechToText(vscode, server, { t })
  const speechModels = useSpeechToTextModels()
  const canUseSpeech = () => canUseSpeechToText(config(), provider.authStates(), features().speechToText)
  const speechModel = () => selectedSpeechToTextModel(config(), speechModels.models())
  let prior: string | null = null
  let request: string | undefined
  const cancel = () => {
    prior = null
    request = undefined
    setEnhancing(false)
  }

  const cycle = (direction: 1 | -1) => {
    cycleAgent({
      agents: session.agents(),
      direction,
      selected: () => agent(),
      select: selectAgent,
    })
  }

  createEffect(() => {
    if (tab() !== "new") return
    const dispose = props.mode.register(cycle)
    onCleanup(dispose)
  })

  createEffect(() => {
    if (!sandboxVisible()) return
    if (server.connectionState() !== "connected") {
      setSandbox(undefined)
      setSandboxDefault(undefined)
      setSandboxOverride(undefined)
      return
    }
    vscode.postMessage({ type: "requestSandboxDefault", requestID: sandboxRequestID })
  })

  const unsubSandbox = vscode.onMessage((message) => {
    if (message.type !== "sandboxDefaultStatus") return
    if (message.requestID !== sandboxRequestID) return
    if (message.revision < sandboxRevision()) return

    setSandboxRevision(message.revision)
    setSandboxDefault(message.desired)
    setSandboxAvailable(message.available)
    setSandboxReason(message.reason)

    const override = sandboxOverride()
    if (override === undefined) {
      setSandbox(message.enabled)
      return
    }
    if (override === message.desired) setSandboxOverride(undefined)
  })
  onCleanup(unsubSandbox)

  const toggleSandbox = () => {
    const current = sandbox()
    if (current === undefined || !sandboxAvailable()) return
    const next = !current
    setSandbox(next)
    setSandboxOverride(next === sandboxDefault() ? undefined : next)
    vscode.postMessage({ type: "setSandboxDefault", enabled: next, requestID: sandboxRequestID })
  }

  const imageAttach = useImageAttachments()
  imageAttach.setFilePathDropHandler((paths) => {
    const cwd = server.workspaceDirectory()
    const resolved = paths.map((p) => convertToMentionPath(p, cwd))
    const ref = textareaRef
    if (!ref) return
    const result = insertPathMentions(ref.value, ref.selectionStart ?? ref.value.length, resolved)
    ref.value = result.text
    cancel()
    setPrompt(result.text)
    persistPrompt(result.text)
    ref.setSelectionRange(result.pos, result.pos)
    ref.focus()
    adjustHeight()
  })

  // Restore cached images from webview state
  const cachedImages = cached?.advancedDialogImages as ImageAttachment[] | undefined
  if (cachedImages?.length) imageAttach.replace(cachedImages)

  const persistPrompt = (value: string) => {
    const state = vscode.getState<Record<string, unknown>>() ?? {}
    vscode.setState({ ...state, advancedDialogPrompt: value || undefined })
  }

  const persistImages = (imgs: ImageAttachment[]) => {
    const state = vscode.getState<Record<string, unknown>>() ?? {}
    vscode.setState({ ...state, advancedDialogImages: imgs.length > 0 ? imgs : undefined })
  }

  // Base branch picks are draft state, like the prompt: they survive closing the
  // dialog, are kept per project, and never change the project default.
  const drafts = () =>
    (vscode.getState<Record<string, unknown>>()?.advancedDialogBase as Record<string, string> | undefined) ?? {}

  const persistBase = (id: string | undefined, value: string | null) => {
    if (!id) return
    const state = vscode.getState<Record<string, unknown>>() ?? {}
    const next = { ...drafts() }
    if (value) next[id] = value
    if (!value) delete next[id]
    vscode.setState({ ...state, advancedDialogBase: Object.keys(next).length > 0 ? next : undefined })
  }

  const pickBase = (value: string | null) => {
    const next = value === defaultBranch() ? null : value
    setBaseBranch(next)
    persistBase(project(), next)
  }

  // The rest of the draft lives in webview state too, so a Reload window (or a
  // plain close and reopen) brings back the whole form. Merge with the latest
  // state so the other persisted keys are never overwritten.
  const persistDraft = (value: WorktreeDraft) => {
    const state = vscode.getState<Record<string, unknown>>() ?? {}
    vscode.setState(saveDraft(state, value))
  }

  createEffect(() => {
    // A submitted draft must stay gone: never write it back while closing.
    if (submitted) return
    persistDraft({
      project: project() === fallback ? undefined : project(),
      name: name(),
      branch: branchName(),
      versions: versions(),
      compare: compareMode(),
      allocations: writeAllocations(modelAllocations()),
      goal: goalMode(),
    })
  })

  createEffect(() => {
    const state = vscode.getState<Record<string, unknown>>() ?? {}
    vscode.setState({
      ...state,
      advancedDialogSelections: {
        ...preferences.saved(),
        sandbox: sandbox(),
      },
    })
  })

  // Auto-persist images to webview state on any change
  createEffect(() => persistImages(imageAttach.images()))

  let textareaRef: HTMLTextAreaElement | undefined
  let containerRef: HTMLDivElement | undefined

  const setPromptValue = (value: string) => {
    setPrompt(value)
    persistPrompt(value)
    adjustHeight()
  }
  const restorePrompt = () => {
    requestAnimationFrame(() => textareaRef?.focus({ preventScroll: true }))
  }
  const slash = useSlashCommand(
    vscode,
    { action: toggleSandbox, enabled: () => sandboxVisible() && sandbox() !== undefined && sandboxAvailable() },
    () => {
      const hidden = new Set<string>(WORKTREE_PROMPT_HIDDEN)
      if (session.agents().length < 2) hidden.add("agents")
      if (variants().length === 0) hidden.add("variant")
      if (!sandboxVisible()) hidden.add("sandbox")
      if (!showProject()) hidden.add("project")
      return hidden
    },
    WORKTREE_PROMPT_COMMANDS,
    WORKTREE_PROMPT_SCOPE,
    [
      {
        name: "project",
        description: t("agentManager.dialog.project.select"),
        hints: [],
        action: () => setProjectOpen(!busy()),
      },
    ],
  )
  const onFocusPrompt = () => restorePrompt()
  window.addEventListener("focusPrompt", onFocusPrompt)
  onCleanup(() => window.removeEventListener("focusPrompt", onFocusPrompt))

  const mention = useWorktreeMention(vscode, () => props.worktrees?.() ?? [])
  let highlightRef: HTMLDivElement | undefined
  const mentionSegments = createMemo(() => segmentMentionText(prompt(), mention.highlightTokens()))
  const syncHighlight = () => {
    if (!highlightRef || !textareaRef) return
    highlightRef.scrollTop = textareaRef.scrollTop
    highlightRef.scrollLeft = textareaRef.scrollLeft
  }
  // Picking the `@` model entry opens the shared model selector, mounted hidden
  // and keyed to its own trigger. The mention latch resets first because the
  // selector owns its open state afterwards.
  createEffect(() => {
    if (!mention.modelPicker()) return
    mention.closeMention()
    window.dispatchEvent(new CustomEvent("openModelPicker", { detail: { source: WORKTREE_MENTION_MODEL_TRIGGER } }))
  })

  onMount(() => {
    // Server commands must be known before submit so a pasted `/command`
    // prompt can be routed through the command path, not only via the menu.
    vscode.postMessage({ type: "requestCommands" })
    // Resize textarea if restoring a cached prompt
    if (prompt()) adjustHeight()
    const focus = () => {
      if (closed || props.closing()) return
      textareaRef?.focus({ preventScroll: true })
      const end = textareaRef?.value.length ?? 0
      textareaRef?.setSelectionRange(end, end)
    }
    requestAnimationFrame(() => {
      focus()
      requestAnimationFrame(focus)
      setTimeout(focus, 0)
      setTimeout(focus, 50)
    })
  })

  // Branch data and base-branch defaults belong to the selected project. Other
  // dialog state deliberately survives project changes.
  createEffect(
    on(project, (id) => {
      // Show the last known list at once and refresh it in the background.
      const hit = id ? branchCache.get(id) : undefined
      setBranches(hit?.branches ?? [])
      setDetected(hit?.detected ?? "main")
      setBranchesLoading(!hit)
      setBranchSearch("")
      setBaseBranch(id ? (drafts()[id] ?? null) : null)
      vscode.postMessage({ type: "agentManager.requestBranches", projectId: id })
      void readiness.check()
    }),
  )

  // A draft pick that becomes the default (for example after "Set as default")
  // is no longer an override.
  createEffect(
    on(defaultBranch, (value) => {
      // Before branches load, the detected default is only a placeholder.
      if (!base() && branchesLoading()) return
      if (baseBranch() === value) pickBase(null)
    }),
  )

  const effectiveBaseBranch = () => baseBranch() ?? defaultBranch()
  const customBase = () => effectiveBaseBranch() !== defaultBranch()

  const filteredBranches = createMemo(() => {
    const search = branchSearch().toLowerCase()
    if (!search) return branches()
    return branches().filter((b) => b.name.toLowerCase().includes(search))
  })

  const canSubmit = () => {
    if (starting()) return false
    if (speech.active()) return false
    // In goal mode the objective replaces the prompt, so a session can only
    // start once the objective has been typed.
    if (goalMode() && !prompt().trim()) return false
    return selection.canSubmit(compareMode() ? modelAllocations() : undefined)
  }
  const total = () => (compareMode() ? totalAllocations(modelAllocations()) : versions())
  const mode = () => (compareMode() ? "compare_models" : versions() > 1 ? "multiple_versions" : "single")

  /**
   * Attachments for the new sessions. Mentions are resolved here, at creation
   * time: the new worktree does not exist yet, so nothing is read from it. Past
   * chats and worktrees travel as attachments; model references stay inline.
   */
  const resolveFiles = (text: string | undefined) => {
    const mentionFiles = text ? mention.parseAttachments(text) : []
    const imgFiles = imageAttach.images().map((img) => ({ mime: img.mime, url: img.dataUrl }))
    const files = [...mentionFiles, ...imgFiles]
    return files.length > 0 ? files : undefined
  }

  // Creation waits for the selected project's readiness (C1). A blocked project keeps the
  // dialog open with every field intact; a missed deadline or failed check creates as before.
  let gate = false
  let closed = false
  onCleanup(() => {
    closed = true
  })
  const handleSubmit = () => {
    if (closed || props.closing() || gate || !canSubmit()) return
    if (readiness.blocked()) {
      focusCard()
      return
    }
    const target = project()
    if (!target) {
      create()
      return
    }
    gate = true
    const version = readiness.revision()
    // Creation must re-probe the tools now, even when the dialog already looks ready.
    void readiness.check(false, false, true).then(() => {
      gate = false
      if (closed || props.closing() || project() !== target || readiness.revision() !== version) return
      if (readiness.blocked()) {
        focusCard()
        return
      }
      if (canSubmit()) create()
    })
  }

  /** After a fix: follow a project switch, and offer Create once the project is ready. Never submits. */
  const recover = async (pending: Promise<string | undefined>) => {
    const selected = await pending
    if (closed || props.closing()) return
    if (selected) setProject(selected)
    if (readiness.state().status === "ready") focusCreate()
  }

  const create = () => {
    const customBranch = branchName().trim() || undefined
    if (!validBranch(customBranch)) {
      showToast({
        variant: "error",
        title: t("agentManager.dialog.branchName"),
        description: t("agentManager.dialog.invalidBranch"),
      })
      return
    }
    const draft = prompt().trim()
    if (shouldComposeGoal(goalMode(), draft)) {
      // First step of the two-step goal flow: switch to goal composition and
      // start the session only after the objective is entered.
      setGoalMode(true)
      setPromptValue("")
      slash.close()
      requestAnimationFrame(() => textareaRef?.focus({ preventScroll: true }))
      return
    }
    setStarting(true)

    const payload = submitPayload(goalMode(), draft, slash.commands())
    const defaultAgent = session.agents()[0]?.name
    const selectedAgent = agent() !== defaultAgent ? agent() : undefined

    const isCompare = compareMode()
    const allocations = isCompare ? allocationsToArray(modelAllocations()) : undefined
    const count = total()
    const sel = isCompare ? null : model()
    const target = project()
    if (target) props.onCreate?.(target)

    vscode.postMessage({
      type: "agentManager.createMultiVersion",
      projectId: target,
      text: payload.text,
      command: payload.command,
      arguments: payload.arguments,
      name: name().trim() || undefined,
      versions: count,
      providerID: sel?.providerID,
      modelID: sel?.modelID,
      agent: selectedAgent,
      variant: isCompare ? undefined : (effectiveVariant() ?? (variants().length > 0 ? DEFAULT_VARIANT : undefined)),
      baseBranch: effectiveBaseBranch(),
      branchName: customBranch,
      modelAllocations: allocations,
      sandbox: sandboxVisible() ? sandboxOverride() : undefined,
      files: resolveFiles(payload.text),
    })

    // A submitted dialog starts fresh next time: keep only the agent and sandbox restore.
    submitted = true
    persistDraft({})
    preferences.clear()
    persistPrompt("")
    persistImages([])
    persistBase(target, null)
    props.onClose()
  }

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      handleSubmit()
    }
  }

  const undo = (e: KeyboardEvent) => {
    const action = undoKey(e)
    if (!action) return
    e.stopPropagation()
    e.preventDefault()
    if (action === "redo" || prior === null) {
      document.execCommand(action)
      return
    }
    const restored = prior
    cancel()
    setPrompt(restored)
    persistPrompt(restored)
    if (!textareaRef) return
    textareaRef.value = restored
    adjustHeight()
    textareaRef.focus()
  }

  const onKey = (e: KeyboardEvent) => {
    if (shortcut.down(e)) {
      e.preventDefault()
      e.stopPropagation()
      return
    }

    if (slash.onKeyDown(e, textareaRef, setPromptValue, restorePrompt)) {
      e.stopPropagation()
      return
    }

    if (mention.onKeyDown(e, textareaRef, setPromptValue, restorePrompt)) {
      e.stopPropagation()
      return
    }

    // The chat composer submits on Enter, so mirror that for the two-step goal
    // flow. Use the shared IME guard so confirming a composition does not submit.
    // Plain prompts keep Enter as a newline and still create with Cmd/Ctrl+Enter.
    if (isEnterKeyCommitNotIme(e) && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (goalMode() || prompt().trim() === "/goal") {
        e.preventDefault()
        e.stopPropagation()
        handleSubmit()
        return
      }
    }

    // Shift+Tab cycles reasoning effort variants (setting: chat.shiftTabCyclesVariant).
    // When disabled or no variants exist, fall through to default focus navigation.
    if (e.key === "Tab" && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (settings()["chat.shiftTabCyclesVariant"] === false) return
      const list = variants()
      if (list.length === 0) return
      const next = cycleVariant(effectiveVariant(), list)
      e.preventDefault()
      selectVariant(next)
      return
    }
    undo(e)
  }

  const adjustHeight = () => {
    const box = containerRef
    const area = textareaRef
    if (!box || !area) return
    // Grow the container with the prompt (same 200px auto-grow cap as the
    // sidebar prompt), never the textarea: it fills the container and is the
    // only element that scrolls. A manual container resize persists until the
    // next input re-fits the height.
    box.style.height = "auto"
    const chrome = box.offsetHeight - area.offsetHeight
    box.style.height = `${Math.min(area.scrollHeight, 200) + chrome}px`
    syncHighlight()
  }

  const insertSpeechText = (value: string) => {
    const ref = textareaRef
    const current = prompt()
    const start = ref?.selectionStart ?? current.length
    const end = ref?.selectionEnd ?? start
    const result = insertSpacedText(current, value, start, end)

    cancel()
    setPrompt(result.text)
    persistPrompt(result.text)
    if (!ref) return
    ref.value = result.text
    ref.setSelectionRange(result.pos, result.pos)
    ref.focus()
    adjustHeight()
  }

  const startSpeech = () => {
    speech.start({ model: speechModel(), insert: insertSpeechText })
  }

  const shortcut = createSpeechShortcut({
    speech,
    disabled: () => !canUseSpeech() || starting(),
    start: startSpeech,
    finish: (submit) => speech.stop(submit ? { done: handleSubmit } : undefined),
  })
  const speechUp = (e: KeyboardEvent) => {
    if (!shortcut.up(e)) return
    e.preventDefault()
    e.stopPropagation()
  }
  onCleanup(shortcut.reset)

  const canEnhance = () => !starting() && !enhancing() && !speech.active() && server.isConnected()

  const handleEnhance = () => {
    if (!canEnhance()) return
    const draft = prompt().trim()
    if (!draft) {
      const description = t("prompt.action.enhanceDescription")
      setPrompt(description)
      persistPrompt(description)
      if (textareaRef) {
        textareaRef.value = description
        adjustHeight()
        textareaRef.focus()
      }
      return
    }
    prior = prompt()
    const id = `enhance-newworktree-${crypto.randomUUID()}`
    request = id
    setEnhancing(true)
    vscode.postMessage({ type: "enhancePrompt", text: draft, requestId: id })
  }

  // --- Import tab state ---
  const [prUrl, setPrUrl] = createSignal("")
  const [prPending, setPrPending] = createSignal(false)
  const [branchOpen, setBranchOpen] = createSignal(false)
  const [importPending, setImportPending] = createSignal(false)

  const isPending = () => prPending() || importPending()

  // Listen for branch data + import results
  const importUnsub = vscode.onMessage((msg) => {
    if (msg.type === "agentManager.branches") {
      const ev = msg as AgentManagerBranchesMessage
      if (ev.projectId !== project()) return
      if (ev.projectId) cacheBranches(ev.projectId, ev.branches, ev.defaultBranch)
      setBranches(ev.branches)
      setDetected(ev.defaultBranch)
      setBranchesLoading(false)
      // Drop a draft pick whose branch was deleted since it was chosen.
      const pick = baseBranch()
      if (pick && ev.branches.length > 0 && !ev.branches.some((b) => b.name === pick)) pickBase(null)
    }
    if (msg.type === "agentManager.importResult") {
      const ev = msg as AgentManagerImportResultMessage
      if (ev.projectId !== project()) return
      setPrPending(false)
      setImportPending(false)
      if (ev.success) {
        props.onClose()
      } else {
        const description = ev.errorCode ? t(`agentManager.setup.error.${ev.errorCode}`) : ev.message
        showToast({ variant: "error", title: t("agentManager.import.failed"), description })
      }
    }
    if (msg.type === "enhancePromptResult") {
      const ev = msg as EnhancePromptResultMessage
      if (ev.requestId === request) {
        request = undefined
        setPrompt(ev.text)
        persistPrompt(ev.text)
        setEnhancing(false)
        if (textareaRef) {
          textareaRef.value = ev.text
          adjustHeight()
          textareaRef.focus()
        }
      }
    }
    if (msg.type === "enhancePromptError") {
      const ev = msg as EnhancePromptErrorMessage
      if (ev.requestId === request) cancel()
    }
  })

  onCleanup(() => {
    request = undefined
    importUnsub()
  })

  const handlePRSubmit = () => {
    const url = prUrl().trim()
    if (!url || isPending()) return
    setPrPending(true)
    const target = project()
    if (target) props.onCreate?.(target)
    vscode.postMessage({ type: "agentManager.importFromPR", projectId: target, url })
  }

  const handleBranchSelect = (name: string) => {
    if (isPending()) return
    track("import_branch")
    setImportPending(true)
    setBranchOpen(false)
    setBranchSearch("")
    const target = project()
    if (target) props.onCreate?.(target)
    vscode.postMessage({ type: "agentManager.importFromBranch", projectId: target, branch: name })
  }

  // Where the worktree starts: project (both tabs) and base branch (New tab only).
  const Origin = (local: { branch: boolean }) => (
    <WorktreeOrigin
      projects={projects()}
      project={project()}
      onProject={(id) => {
        if (closed || props.closing() || busy()) return
        track("project_select", { changed: id !== props.activeProjectId })
        setProject(id)
      }}
      projectOpen={projectOpen() && !busy()}
      onProjectOpen={(open) => setProjectOpen(open && !busy())}
      branch={local.branch}
      branches={branches()}
      loading={branchesLoading()}
      base={effectiveBaseBranch()}
      fallback={defaultBranch()}
      onBase={(name) => {
        track("base_branch_select", { custom: name !== defaultBranch() })
        pickBase(name)
      }}
      onDefault={(name) => {
        track("base_branch_set_default")
        vscode.postMessage({ type: "agentManager.setDefaultBaseBranch", projectId: project(), branch: name })
      }}
      disabled={starting() || isPending() || busy()}
    />
  )

  return (
    <Dialog
      title={t("agentManager.dialog.openWorktree")}
      fit
      transition
      action={
        <div class="am-nv-header">
          <div class="am-nv-mode" role="tablist" data-tab={tab()}>
            <button
              class="am-nv-mode-tab"
              classList={{ "am-nv-mode-tab-active": tab() === "new" }}
              role="tab"
              aria-selected={tab() === "new"}
              onClick={click("switch_dialog_tab", "configure_worktree_dialog", () => setTab("new"), { tab: "new" })}
              type="button"
            >
              {t("agentManager.dialog.tab.new")}
            </button>
            <button
              class="am-nv-mode-tab"
              classList={{ "am-nv-mode-tab-active": tab() === "import" }}
              role="tab"
              aria-selected={tab() === "import"}
              onClick={click("switch_dialog_tab", "configure_worktree_dialog", () => setTab("import"), {
                tab: "import",
              })}
              type="button"
            >
              {t("agentManager.dialog.tab.import")}
            </button>
          </div>
          <IconButton
            class="am-nv-close"
            icon="close"
            variant="ghost"
            aria-label={t("common.close")}
            onClick={() => props.onClose()}
          />
        </div>
      }
    >
      {/* New tab */}
      <Show when={tab() === "new"}>
        <div class="am-nv-dialog" onKeyDown={handleKeyDown}>
          <div class="am-nv-dialog-content">
            {/* Starting point: origin first, then the worktree name. The branch follows the name unless set. */}
            <div class="am-nv-start">
              <Origin branch />
              <div class="am-nv-name-row">
                <input
                  class="am-nv-name-input"
                  placeholder={t("agentManager.dialog.namePlaceholder")}
                  value={name()}
                  onInput={(e) => setName(e.currentTarget.value)}
                />
                <label class="am-nv-branch-field" title={t("agentManager.dialog.branchNameHint")}>
                  <Icon name="branch" size="small" />
                  <input
                    class="am-nv-branch-input"
                    type="text"
                    spellcheck={false}
                    aria-label={t("agentManager.dialog.branchName")}
                    placeholder={sanitizeBranchName(name()) || t("agentManager.dialog.branchNamePlaceholder")}
                    value={branchName()}
                    onInput={(e) => setBranchName(e.currentTarget.value)}
                  />
                </label>
              </div>
            </div>
            {/* Prompt input — reuses the sidebar chat-input base classes for consistent styling */}
            <div
              ref={containerRef}
              class="prompt-input-container am-prompt-input-container"
              classList={{ "prompt-input-container--dragging": imageAttach.dragging() }}
              onDragOver={imageAttach.handleDragOver}
              onDragLeave={imageAttach.handleDragLeave}
              onDrop={imageAttach.handleDrop}
            >
              <div class="mention-model-anchor" aria-hidden="true">
                <ModelSelectorBase
                  value={null}
                  trigger={WORKTREE_MENTION_MODEL_TRIGGER}
                  collapsed
                  placement="top-start"
                  portal={false}
                  deferDismiss
                  onSelect={(providerID, modelID) => {
                    if (providerID && modelID) mention.selectModelReference(providerID, modelID)
                  }}
                  onCancel={() => {
                    mention.closeMention()
                    restorePrompt()
                  }}
                />
              </div>
              <Show when={mention.showMention()}>
                <div class="file-mention-dropdown am-mention-dropdown" data-component="popover-content">
                  <Show
                    when={!mention.sessionPicker()}
                    fallback={
                      <SessionMentionPicker
                        sessions={mention.sessionCandidates()}
                        onSelect={(picked) => {
                          if (textareaRef) mention.selectSession(picked, textareaRef, setPromptValue, restorePrompt)
                        }}
                        onClose={() => {
                          mention.closeMention()
                          restorePrompt()
                        }}
                      />
                    }
                  >
                    <Show
                      when={!mention.worktreePicker()}
                      fallback={
                        <WorktreeMentionPicker
                          worktrees={mention.worktreeCandidates()}
                          onSelect={(picked) => {
                            if (textareaRef) mention.selectWorktree(picked, textareaRef, setPromptValue, restorePrompt)
                          }}
                          onClose={() => {
                            mention.closeMention()
                            restorePrompt()
                          }}
                        />
                      }
                    >
                      <Show
                        when={mention.mentionResults().length > 0}
                        fallback={<div class="file-mention-empty">No mentions found</div>}
                      >
                        <For each={mention.mentionResults()}>
                          {(item, index) => (
                            <div
                              class="file-mention-item"
                              data-type={item.type}
                              classList={{ "file-mention-item--active": index() === mention.mentionIndex() }}
                              onMouseDown={(e) => {
                                e.preventDefault()
                                if (textareaRef) mention.selectMention(item, textareaRef, setPromptValue, restorePrompt)
                              }}
                              onMouseEnter={() => mention.setMentionIndex(index())}
                            >
                              <MentionRow item={item} />
                            </div>
                          )}
                        </For>
                      </Show>
                    </Show>
                  </Show>
                </div>
              </Show>
              <Show when={goalMode()}>
                <GoalHeader onCancel={() => setGoalMode(false)} />
              </Show>
              <Show when={slash.show()}>
                <div class="slash-command-dropdown am-slash-command-dropdown" data-component="popover-content">
                  <Show
                    when={slash.results().length > 0}
                    fallback={<div class="slash-command-empty">No commands found</div>}
                  >
                    <For each={slash.results()}>
                      {(cmd, index) => (
                        <div
                          class="slash-command-item"
                          classList={{ "slash-command-item--active": index() === slash.index() }}
                          onMouseDown={(e) => {
                            e.preventDefault()
                            if (textareaRef) slash.select(cmd, textareaRef, setPromptValue, restorePrompt)
                          }}
                          onMouseEnter={() => slash.setIndex(index())}
                        >
                          <span class="slash-command-name">/{cmd.name}</span>
                          <Show when={cmd.description}>
                            <span class="slash-command-desc">{cmd.description}</span>
                          </Show>
                        </div>
                      )}
                    </For>
                  </Show>
                </div>
              </Show>
              <Show when={imageAttach.images().length > 0}>
                <div class="image-attachments">
                  <For each={imageAttach.images()}>
                    {(img) => (
                      <div class="image-attachment">
                        <img
                          src={img.dataUrl}
                          alt={img.filename}
                          title={img.filename}
                          onClick={() =>
                            vscode.postMessage({ type: "previewImage", dataUrl: img.dataUrl, filename: img.filename })
                          }
                        />
                        <button
                          type="button"
                          class="image-attachment-remove"
                          onClick={() => imageAttach.remove(img.id)}
                          aria-label={t("agentManager.dialog.removeImage")}
                        >
                          ×
                        </button>
                      </div>
                    )}
                  </For>
                </div>
              </Show>
              <div class="prompt-input-wrapper am-prompt-input-wrapper">
                <div class="prompt-input-overlay-wrapper am-prompt-input-overlay-wrapper">
                  <div class="prompt-input-highlight-overlay" ref={highlightRef} aria-hidden="true" dir="auto">
                    <For each={mentionSegments()}>
                      {(seg) => (
                        <Show when={seg.mention} fallback={<span>{seg.text}</span>}>
                          <span class="prompt-input-file-mention">{seg.text}</span>
                        </Show>
                      )}
                    </For>
                    <Show when={prompt().endsWith("\n")}>
                      <br />
                    </Show>
                  </div>
                  <textarea
                    ref={textareaRef}
                    class="prompt-input am-prompt-input"
                    placeholder={t(
                      isMac
                        ? "agentManager.dialog.promptPlaceholder.mac"
                        : "agentManager.dialog.promptPlaceholder.other",
                    )}
                    value={prompt()}
                    onInput={(e) => {
                      const val = e.currentTarget.value
                      cancel()
                      setPrompt(val)
                      persistPrompt(val)
                      adjustHeight()
                      if (goalMode()) slash.close()
                      else slash.onInput(val, e.currentTarget.selectionStart ?? val.length)
                      mention.onInput(val, e.currentTarget.selectionStart ?? val.length)
                    }}
                    onKeyDown={onKey}
                    onKeyUp={speechUp}
                    onPaste={(e) => imageAttach.handlePaste(e)}
                    onScroll={syncHighlight}
                    rows={3}
                    dir="auto"
                  />
                </div>
              </div>
              <div class="prompt-input-hint">
                <PromptSelectors
                  agent={
                    <Show when={session.agents().length > 1}>
                      <ModeSwitcherBase
                        agents={session.agents()}
                        value={agent()}
                        onSelect={selectAgent}
                        trigger={WORKTREE_PROMPT_SCOPE}
                        portal={false}
                        deferDismiss
                      />
                    </Show>
                  }
                  model={
                    <Show when={!compareMode()}>
                      <ModelSelectorBase
                        value={model()}
                        onSelect={selectModel}
                        onPick={restorePrompt}
                        onCancel={restorePrompt}
                        trigger={WORKTREE_PROMPT_SCOPE}
                        placement="top-start"
                        portal={false}
                        deferDismiss
                      />
                    </Show>
                  }
                  variant={
                    <Show when={!compareMode()}>
                      <ThinkingSelectorBase
                        variants={variants()}
                        value={effectiveVariant()}
                        onSelect={selectVariant}
                        onClear={() => selectVariant(DEFAULT_VARIANT)}
                        allowClear
                        clearLabel={t("common.default")}
                        heading={t("prompt.thinking.tooltip")}
                        trigger={WORKTREE_PROMPT_SCOPE}
                        portal={false}
                        deferDismiss
                        cycleHint={settings()["chat.shiftTabCyclesVariant"] !== false}
                      />
                    </Show>
                  }
                />
                <div class="prompt-input-hint-actions">
                  <Tooltip value={t("prompt.action.enhance")} placement="top">
                    <IconButton
                      icon="wand-sparkles"
                      variant="ghost"
                      size="small"
                      onClick={handleEnhance}
                      disabled={!canEnhance()}
                      loading={enhancing()}
                      aria-label={t("prompt.action.enhance")}
                    />
                  </Tooltip>
                  <Show when={sandboxVisible()}>
                    <SandboxButtonBase
                      enabled={sandbox() ?? false}
                      available={sandbox() === undefined ? undefined : sandboxAvailable()}
                      reason={sandboxReason()}
                      disabled={sandbox() === undefined}
                      tooltip={
                        <SandboxTooltipContent
                          enabled={sandbox() ?? false}
                          network={config().sandbox?.network !== "allow"}
                        />
                      }
                      tooltipClass="prompt-sandbox-tooltip-content"
                      onToggle={click("sandbox_toggle", "configure_worktree_dialog", toggleSandbox, () => ({
                        enabled: !(sandbox() ?? false),
                      }))}
                    />
                  </Show>
                  <Show when={canUseSpeech()}>
                    <SpeechToTextButton speech={speech} disabled={starting()} start={startSpeech} label={t} />
                  </Show>
                </div>
              </div>
            </div>
            <ReadinessCard
              ref={(el) => {
                card = el
              }}
              state={readiness.state()}
              onFix={(fix, identity) => void recover(readiness.fix(fix, identity ? { identity } : {}))}
              onProject={(root) => void recover(readiness.fix("useProject", { target: root }))}
              onFolder={() => void recover(readiness.fix("pickFolder"))}
              onCheck={readiness.recheck}
              onReload={() => {
                vscode.setState(markReopen(vscode.getState<Record<string, unknown>>() ?? {}))
                vscode.postMessage({ type: "agentManager.reloadWindow" })
              }}
            />
          </div>
          {/* Footer: run options on the left, the action on the right. Always visible. */}
          <div class="am-nv-dialog-footer">
            {/* Version / compare mode selector */}
            <Show
              when={compareMode()}
              fallback={
                <div class="am-nv-version-bar">
                  <span class="am-nv-config-label">{t("agentManager.dialog.versions")}</span>
                  <div
                    class="am-nv-pills"
                    title={versions() > 1 ? t("agentManager.dialog.versionHint", { count: versions() }) : undefined}
                  >
                    {VERSION_OPTIONS.map((count) => (
                      <button
                        class="am-nv-pill"
                        classList={{ "am-nv-pill-active": versions() === count }}
                        onClick={click("version_count", "configure_worktree_dialog", () => setVersions(count), {
                          count,
                        })}
                        type="button"
                      >
                        {count}
                      </button>
                    ))}
                    <Tooltip
                      value={t("agentManager.dialog.compareModels.tooltip")}
                      placement="top"
                      contentClass="am-tooltip-wrap"
                    >
                      <button
                        class="am-nv-pill am-nv-pill-compare"
                        onClick={click("compare_models", "configure_worktree_dialog", () => setCompareMode(true), {
                          action: "open",
                        })}
                        type="button"
                      >
                        <Icon name="layers" size="small" />
                        <span class="am-nv-pill-compare-label">{t("agentManager.dialog.compareModels")}</span>
                      </button>
                    </Tooltip>
                  </div>
                </div>
              }
            >
              <div class="am-nv-compare-section">
                <div class="am-nv-version-bar">
                  <span class="am-nv-config-label">
                    {t("agentManager.dialog.compareModels")}
                    <Show when={totalAllocations(modelAllocations()) > 0}>
                      <span class="am-nv-compare-count">
                        {totalAllocations(modelAllocations())}/{MAX_MULTI_VERSIONS}
                      </span>
                    </Show>
                  </span>
                  <button
                    class="am-nv-pill-back"
                    onClick={() => {
                      track("compare_models", { action: "close" })
                      setCompareMode(false)
                      setModelAllocations(new Map())
                    }}
                    type="button"
                    title={t("agentManager.dialog.versions")}
                  >
                    <Icon name="close-small" size="small" />
                  </button>
                </div>
                <DeferredPopover
                  open={compareOpen()}
                  onOpenChange={setCompareOpen}
                  placement="top-start"
                  flip={false}
                  sameWidth
                  portal={false}
                  deferDismiss
                  class="am-compare-popover"
                  trigger={
                    <button class="am-selector-trigger" type="button">
                      <span class="am-selector-left">
                        <Icon name="layers" size="small" />
                        <Show
                          when={modelAllocations().size > 0}
                          fallback={
                            <span class="am-selector-value am-selector-placeholder">
                              {t("agentManager.dialog.compareModels.selectModels")}
                            </span>
                          }
                        >
                          <span class="am-selector-value">
                            {[...modelAllocations().values()]
                              .map((e) => (e.variant ? `${e.name} (${e.variant})` : e.name))
                              .join(", ")}
                          </span>
                        </Show>
                      </span>
                      <span class="am-selector-right">
                        <Icon name="selector" size="small" />
                      </span>
                    </button>
                  }
                >
                  <MultiModelSelector allocations={modelAllocations()} onChange={setModelAllocations} />
                </DeferredPopover>
              </div>
            </Show>
            <Tooltip value={blockedTooltip()} inactive={!readiness.blocked()} placement="top">
              <Button
                ref={createButton}
                variant="primary"
                size="large"
                class="am-nv-submit"
                aria-disabled={blocked()}
                onClick={click("create_worktree", "configure_worktree_dialog", handleSubmit, () => ({
                  mode: mode(),
                  versionCount: total(),
                  customBranch: !!branchName().trim(),
                  customBase: customBase(),
                  hasPrompt: !!prompt().trim(),
                  hasAttachments: imageAttach.images().length > 0,
                }))}
                disabled={!canSubmit()}
              >
                <Show
                  when={!starting()}
                  fallback={
                    <>
                      <Spinner class="am-nv-spinner" />
                      <span>{t("agentManager.dialog.creating")}</span>
                    </>
                  }
                >
                  <span>{goalMode() ? t("prompt.goal.start") : t("agentManager.dialog.createWorktree")}</span>
                  <kbd class="am-nv-submit-kbd">{isMac ? "\u2318\u21b5" : "Ctrl+\u21b5"}</kbd>
                </Show>
              </Button>
            </Tooltip>
          </div>
        </div>
      </Show>

      {/* Import tab */}
      <Show when={tab() === "import"}>
        <div class="am-import-tab">
          <Show when={projects().length > 0}>
            <Origin branch={false} />
          </Show>
          {/* Pull Request section */}
          <div class="am-import-section">
            <span class="am-nv-config-label">{t("agentManager.import.pullRequest")}</span>
            <div class="am-pr-row">
              <div class="am-pr-input-wrapper">
                <Icon name="branch" size="small" />
                <input
                  class="am-pr-input"
                  type="text"
                  placeholder={t("agentManager.import.pastePrUrl")}
                  value={prUrl()}
                  onInput={(e) => setPrUrl(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault()
                      handlePRSubmit()
                    }
                  }}
                  disabled={isPending()}
                />
              </div>
              <Button
                variant="secondary"
                size="small"
                onClick={click("import_pull_request", "configure_worktree_dialog", handlePRSubmit)}
                disabled={!prUrl().trim() || isPending()}
              >
                <Show when={prPending()} fallback={t("agentManager.import.open")}>
                  <Spinner class="am-nv-spinner" />
                </Show>
              </Button>
            </div>
          </div>

          <div class="am-import-divider" />

          {/* Branches section */}
          <div class="am-import-section">
            <span class="am-nv-config-label">{t("agentManager.import.branches")}</span>
            <div class="am-selector-wrapper">
              <BranchSelectPopover
                open={branchOpen()}
                onOpenChange={setBranchOpen}
                trigger={
                  <button class="am-selector-trigger" disabled={isPending()} type="button">
                    <span class="am-selector-left">
                      <Icon name="branch" size="small" />
                      <span class="am-selector-value">
                        {branchesLoading() ? t("agentManager.import.loading") : t("agentManager.import.selectBranch")}
                      </span>
                    </span>
                    <span class="am-selector-right">
                      <Icon name="selector" size="small" />
                    </span>
                  </button>
                }
              >
                <BranchSelect
                  branches={filteredBranches().filter((b) => !b.isCheckedOut)}
                  loading={branchesLoading()}
                  search={branchSearch()}
                  onSearch={setBranchSearch}
                  onSelect={(b) => handleBranchSelect(b.name)}
                  searchPlaceholder={t("agentManager.dialog.searchBranches")}
                  loadingLabel={t("agentManager.import.loadingBranches")}
                  emptyLabel={t("agentManager.import.noMatchingBranches")}
                  defaultLabel={t("agentManager.dialog.branchBadge.default")}
                  remoteLabel={t("agentManager.dialog.branchBadge.remote")}
                />
              </BranchSelectPopover>
            </div>
          </div>

          {/* Empty state when no branches are available */}
          <Show when={!branchesLoading() && branches().length === 0}>
            <div class="am-import-empty">
              {t("agentManager.import.noBranchesFound")}
              <br />
              {t("agentManager.import.noBranchesHint")}
            </div>
          </Show>
        </div>
      </Show>
    </Dialog>
  )
}
