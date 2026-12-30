import {
  Component,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Match,
  onCleanup,
  onMount,
  Show,
  Switch,
  type JSX,
} from "solid-js"
import stripAnsi from "strip-ansi"
import { createResizeObserver } from "@solid-primitives/resize-observer"
import { getSharedHighlighter } from "@pierre/diffs"
import { createStore } from "solid-js/store"
import { Dynamic } from "solid-js/web"
import {
  AgentPart,
  AssistantMessage,
  FilePart,
  Message as MessageType,
  Part as PartType,
  ReasoningPart,
  TextPart,
  ToolPart,
  UserMessage,
  Todo,
  QuestionAnswer,
  QuestionInfo,
} from "@kilocode/sdk/v2"
import { useData } from "../context"
import { useBoardNavigation } from "../context/board-navigation"
import { checkFile } from "../file-link-validator"
import { useFileComponent } from "../context/file"
import { useDialog } from "../context/dialog"
import { useClipboard } from "../context/clipboard"
import { type UiI18n, useI18n } from "../context/i18n"
import { BasicTool, useToolApprovalLine } from "./basic-tool"
import { BoardMessage, BoardParticipantStack, BoardRoute } from "./board-message"
import { preview } from "./board-route"
import { AgentAvatar, taskStatus } from "./agent-avatar"
import { Accordion } from "./accordion"
import { StickyAccordionHeader } from "./sticky-accordion-header"
import { Card } from "./card"
import { Collapsible } from "./collapsible"
import { FileIcon } from "./file-icon"
import { Icon } from "./icon"
import { DiffChanges } from "./diff-changes"
import { Markdown } from "./markdown"
import { ImagePreview } from "./image-preview"
import { getDirectory as _getDirectory, getFilename } from "@opencode-ai/core/util/path"
import { checksum } from "@opencode-ai/core/util/encode"
import { Tooltip } from "./tooltip"
import { IconButton } from "./icon-button"
import { TextShimmer } from "@opencode-ai/ui/text-shimmer"
import { ToolApprovalProvider, resolveToolApproval, useToolApproval } from "./tool-approval"
export { ToolApprovalProvider, resolveToolApproval, ToolApprovalVisibilityProvider } from "./tool-approval"
import { GrowBox } from "./grow-box"
import { COLLAPSIBLE_SPRING } from "./motion"
import {
  bashLineUpdate,
  busy,
  createThrottledValue,
  STREAMING_TEXT_RENDER_THROTTLE_MS,
  TEXT_RENDER_THROTTLE_MS,
  useCollapsible,
  useContextToolPending,
} from "./tool-utils"
export { useGrowIn } from "./tool-utils"
import { readToolOpen, toolOpenKey } from "./tool-open-state"
import { ContextToolGroupHeader, ContextToolExpandedList, ContextToolRollingResults } from "./context-tool-results"
import { ShellRollingResults } from "./shell-rolling-results"
import { reasoningHeading, reasoningSummary } from "./reasoning-heading"
import { reasoningOpenState, type ReasoningDisplay } from "./reasoning-open"
export type { ReasoningDisplay } from "./reasoning-open"
import { extractFilePathFromHref } from "@opencode-ai/ui/file-path"
import { normalize } from "./session-diff"
import { deferredHighlight } from "../context/marked"
import { createAutoScroll } from "../hooks/create-auto-scroll"
import { escapeHtml } from "../util/escape-html"
import { buildHighlightedTextSegments, type HighlightSegment } from "./message-highlight"

// Windows CLI tools (e.g. winget) use \r to overwrite progress bars in-place.
// Without this, every progress frame renders as a separate visual line.
function processCarriageReturns(input: string): string {
  // Normalize \r\n to \n first so CRLF line endings aren't treated as overwrites
  const normalized = input.replace(/\r\n/g, "\n")
  return normalized
    .split("\n")
    .map((line) => {
      if (!line.includes("\r")) return line
      const parts = line.split("\r")
      // A trailing \r produces an empty last segment — preserve the previous visible frame
      const last = parts[parts.length - 1]
      if (last !== "") return last
      for (let i = parts.length - 2; i >= 0; i--) {
        if (parts[i] !== "") return parts[i]
      }
      return ""
    })
    .join("\n")
}

interface Diagnostic {
  range: {
    start: { line: number; character: number }
    end: { line: number; character: number }
  }
  message: string
  severity?: number
}

type TodoView = {
  mode?: "full" | "compact"
  todos?: TodoItem[]
  hiddenBefore?: number
  hiddenAfter?: number
}

type TodoItem = Todo & {
  changed?: boolean
  done?: boolean
  started?: boolean
}

function getDiagnostics(
  diagnosticsByFile: Record<string, Diagnostic[]> | undefined,
  filePath: string | undefined,
): Diagnostic[] {
  if (!diagnosticsByFile || !filePath) return []
  const diagnostics = diagnosticsByFile[filePath] ?? []
  return diagnostics.filter((d) => d.severity === 1).slice(0, 3)
}

/**
 * The host streams a provisional diff count while a write, edit, or
 * apply_patch runs, so the header counts up before the final diff exists. It
 * can differ from the final metadata and is replaced by it at completion.
 */
function streamedChanges(
  metadata: Record<string, any>,
  pending: boolean,
): { additions: number; deletions: number } | undefined {
  if (!pending) return undefined
  const changes = metadata?.streamChanges
  if (!changes || typeof changes.additions !== "number" || typeof changes.deletions !== "number") return undefined
  return changes
}

function DiagnosticsDisplay(props: { diagnostics: Diagnostic[] }): JSX.Element {
  const i18n = useI18n()
  return (
    <Show when={props.diagnostics.length > 0}>
      <div data-component="diagnostics">
        <For each={props.diagnostics}>
          {(diagnostic) => (
            <div data-slot="diagnostic">
              <span data-slot="diagnostic-label">{i18n.t("ui.messagePart.diagnostic.error")}</span>
              <span data-slot="diagnostic-location">
                [{diagnostic.range.start.line + 1}:{diagnostic.range.start.character + 1}]
              </span>
              <span data-slot="diagnostic-message">{diagnostic.message}</span>
            </div>
          )}
        </For>
      </div>
    </Show>
  )
}

export interface MessageFeedbackControls {
  enabled?: boolean
  rating?: "up" | "down"
  onRate?: (rating: "up" | "down" | null) => void
}

export interface MessagePartProps {
  part: PartType
  message: MessageType
  hideDetails?: boolean
  defaultOpen?: boolean
  /** True when this part contains the transcript search's current match —
   * forces a collapsed tool/reasoning block open so the user can see the
   * highlighted match without manually expanding it first. */
  forceOpen?: boolean
  /** How reasoning blocks render: expanded (open body), preview (capped
   * scrolling viewport), or headline (header only until opened). */
  reasoningDisplay?: ReasoningDisplay
  /** True when the stream has moved past this reasoning part. Encrypted
   * reasoning items hold every summary's `time.end` until the whole item
   * finishes, so the caller settles finished summaries from the part order. */
  settled?: boolean
  showAssistantCopyPartID?: string | null
  showTurnDiffSummary?: boolean
  turnDiffSummary?: () => JSX.Element
  animate?: boolean
  working?: boolean
  feedback?: MessageFeedbackControls
  throughput?: JSX.Element
  /** Finish time and duration for the turn, rendered inline in the assistant
   * copy/feedback action row rather than on its own line. */
  turnMeta?: JSX.Element
  readonly?: boolean
}

export type PartComponent = Component<MessagePartProps>

export const PART_MAPPING: Record<string, PartComponent | undefined> = {}

export function relativizeProjectPath(path: string, directory?: string) {
  if (!path) return ""
  if (!directory) return path
  if (directory === "/") return path
  if (directory === "\\") return path

  // Windows workspaces arrive with mixed separators (e.g. `C:\Sources/`), so compare with `/` only
  const target = path.replaceAll("\\", "/")
  const root = directory.replaceAll("\\", "/")
  const trim = (value: string) => value.replace(/\/+$/, "")
  if (trim(target) === trim(root)) return ""

  const prefix = root.endsWith("/") ? root : root + "/"
  if (!target.startsWith(prefix)) return path
  return path.slice(directory.length)
}

function getDirectory(path: string | undefined) {
  const data = useData()
  return relativizeProjectPath(_getDirectory(path), data.directory)
}

import type { IconProps } from "./icon"

export type ToolInfo = {
  icon: IconProps["name"]
  title: string
  subtitle?: string
}

function agentTitle(i18n: UiI18n, type?: string) {
  if (!type) return i18n.t("ui.tool.agent.default")
  return i18n.t("ui.tool.agent", { type })
}

export function getToolInfo(tool: string, input: any = {}): ToolInfo {
  const i18n = useI18n()
  switch (tool) {
    case "read":
      return {
        icon: "glasses",
        title: i18n.t("ui.tool.read"),
        subtitle: input.filePath ? getFilename(input.filePath) : undefined,
      }
    case "list":
      return {
        icon: "bullet-list",
        title: i18n.t("ui.tool.list"),
        subtitle: input.path ? getFilename(input.path) : undefined,
      }
    case "glob":
      return {
        icon: "magnifying-glass-menu",
        title: i18n.t("ui.tool.glob"),
        subtitle: input.pattern,
      }
    case "grep":
      return {
        icon: "magnifying-glass-menu",
        title: i18n.t("ui.tool.grep"),
        subtitle: input.pattern,
      }
    case "webfetch":
      return {
        icon: "window-cursor",
        title: i18n.t("ui.tool.webfetch"),
        subtitle: input.url,
      }
    case "websearch":
      return {
        icon: "window-cursor",
        title: i18n.t("ui.tool.websearch"),
        subtitle: input.query,
      }
    case "codesearch":
      return {
        icon: "code",
        title: i18n.t("ui.tool.codesearch"),
        subtitle: input.query,
      }
    case "task": {
      const type =
        typeof input.subagent_type === "string" && input.subagent_type
          ? input.subagent_type[0]!.toUpperCase() + input.subagent_type.slice(1)
          : undefined
      return {
        icon: "task",
        title: agentTitle(i18n, type),
        subtitle: input.description,
      }
    }
    case "bash":
      return {
        icon: "console",
        title: i18n.t("ui.tool.shell"),
        subtitle: input.description,
      }
    case "edit":
      return {
        icon: "code-lines",
        title: i18n.t("ui.messagePart.title.edit"),
        subtitle: input.filePath ? getFilename(input.filePath) : undefined,
      }
    case "write":
      return {
        icon: "code-lines",
        title: i18n.t("ui.messagePart.title.write"),
        subtitle: input.filePath ? getFilename(input.filePath) : undefined,
      }
    case "apply_patch":
      return {
        icon: "code-lines",
        title: i18n.t("ui.tool.patch"),
        subtitle: input.files?.length
          ? `${input.files.length} ${i18n.t(input.files.length > 1 ? "ui.common.file.other" : "ui.common.file.one")}`
          : undefined,
      }
    case "todowrite":
      return {
        icon: "checklist",
        title: i18n.t("ui.tool.todos"),
      }
    case "todoread":
      return {
        icon: "checklist",
        title: i18n.t("ui.tool.todos.read"),
      }
    case "question":
      return {
        icon: "bubble-5",
        title: i18n.t("ui.tool.questions"),
      }
    case "skill":
      return {
        icon: "brain",
        title: i18n.t("ui.tool.skill"),
        subtitle: typeof input.name === "string" ? input.name : undefined,
      }
    default:
      return {
        icon: "mcp",
        title: tool,
      }
  }
}

function urls(text: string | undefined) {
  if (!text) return []
  const seen = new Set<string>()
  return [...text.matchAll(/https?:\/\/[^\s<>"'`)\]]+/g)]
    .map((item) => item[0].replace(/[),.;:!?]+$/g, ""))
    .filter((item) => {
      if (seen.has(item)) return false
      seen.add(item)
      return true
    })
}

const CONTEXT_GROUP_TOOLS = new Set(["read", "glob", "grep", "list"])
const HIDDEN_TOOLS = new Set(["todowrite", "todoread"])

function list<T>(value: T[] | undefined | null, fallback: T[]) {
  if (Array.isArray(value)) return value
  return fallback
}

function createGroupOpenState() {
  const [state, setState] = createStore<Record<string, boolean>>({})
  const read = (key?: string, collapse?: boolean) => {
    if (!key) return true
    const value = state[key]
    if (value !== undefined) return value
    return !collapse
  }
  const controlled = (key?: string) => {
    if (!key) return false
    return state[key] !== undefined
  }
  const write = (key: string, value: boolean) => {
    setState(key, value)
  }
  return { read, controlled, write }
}

function renderable(part: PartType, showReasoningSummaries = true) {
  if (part.type === "tool") {
    if (HIDDEN_TOOLS.has(part.tool)) return false
    if (part.tool === "question") return part.state.status !== "pending" && part.state.status !== "running"
    return true
  }
  if (part.type === "text") return !!part.text?.trim()
  if (part.type === "reasoning") return showReasoningSummaries && !!part.text?.trim()
  if (part.type === "file") return viewable(part)
  return !!PART_MAPPING[part.type]
}

function toolDefaultOpen(tool: string, shell = false, edit = false, mcp?: boolean) {
  if (tool === "bash" || tool === "background_process") return shell
  if (tool === "edit" || tool === "write" || tool === "apply_patch") return edit
  if (mcp !== undefined && !ToolRegistry.render(tool)) return mcp
}

function partDefaultOpen(part: PartType, shell = false, edit = false, mcp?: boolean) {
  if (part.type !== "tool") return
  return toolDefaultOpen(part.tool, shell, edit, mcp)
}

function PartGrow(props: {
  children: JSX.Element
  animate?: boolean
  animateToggle?: boolean
  gap?: number
  fade?: boolean
  edge?: boolean
  edgeHeight?: number
  edgeOpacity?: number
  edgeIdle?: number
  edgeFade?: number
  edgeRise?: number
  grow?: boolean
  watch?: boolean
  open?: boolean
  spring?: import("./motion").SpringConfig
  toggleSpring?: import("./motion").SpringConfig
}) {
  return (
    <GrowBox
      animate={props.animate !== false}
      animateToggle={props.animateToggle}
      fade={props.fade}
      edge={props.edge}
      edgeHeight={props.edgeHeight}
      edgeOpacity={props.edgeOpacity}
      edgeIdle={props.edgeIdle}
      edgeFade={props.edgeFade}
      edgeRise={props.edgeRise}
      gap={props.gap}
      grow={props.grow}
      watch={props.watch}
      open={props.open}
      spring={props.spring}
      toggleSpring={props.toggleSpring}
      slot="assistant-part-grow"
    >
      {props.children}
    </GrowBox>
  )
}

export function AssistantParts(props: {
  messages: AssistantMessage[]
  showAssistantCopyPartID?: string | null
  showTurnDiffSummary?: boolean
  turnDiffSummary?: () => JSX.Element
  working?: boolean
  showReasoningSummaries?: boolean
  reasoningDisplay?: ReasoningDisplay
  shellToolDefaultOpen?: boolean
  editToolDefaultOpen?: boolean
  mcpToolDefaultOpen?: boolean
  animate?: boolean
}) {
  const data = useData()
  const emptyParts: PartType[] = []
  const groupState = createGroupOpenState()
  const grouped = createMemo(() => {
    const keys: string[] = []
    const items: Record<
      string,
      | {
          type: "part"
          part: PartType
          message: AssistantMessage
          context?: boolean
          groupKey?: string
          afterTool?: boolean
          groupTail?: boolean
          groupParts?: { part: ToolPart; message: AssistantMessage }[]
        }
      | {
          type: "context"
          groupKey: string
          parts: { part: ToolPart; message: AssistantMessage }[]
          tail: boolean
          afterTool: boolean
        }
    > = {}
    const push = (key: string, item: (typeof items)[string]) => {
      keys.push(key)
      items[key] = item
    }
    const id = (part: PartType) => {
      if (part.type === "tool") return part.callID || part.id
      return part.id
    }
    const parts = props.messages.flatMap((message) => {
      const filtered = list(data.store.part?.[message.id], emptyParts).filter((part) =>
        renderable(part, props.showReasoningSummaries ?? true),
      )
      // Ensure reasoning parts appear before text parts within each message.
      // During streaming the reasoning part may arrive after the text part
      // in the store (SSE order), but visually reasoning always precedes text.
      const reasoning: typeof filtered = []
      const rest: typeof filtered = []
      for (const p of filtered) {
        if (p.type === "reasoning") reasoning.push(p)
        else rest.push(p)
      }
      return [...reasoning, ...rest].map((part) => ({ message, part }))
    })

    let start = -1

    const flush = (end: number, tail: boolean, afterTool: boolean) => {
      if (start < 0) return
      const group = parts
        .slice(start, end + 1)
        .filter((entry): entry is { part: ToolPart; message: AssistantMessage } => isContextGroupTool(entry.part))
      if (!group.length) {
        start = -1
        return
      }
      const groupKey = `context:${group[0].message.id}:${id(group[0].part)}`
      push(groupKey, {
        type: "context",
        groupKey,
        parts: group,
        tail,
        afterTool,
      })
      group.forEach((entry) => {
        push(`part:${entry.message.id}:${id(entry.part)}`, {
          type: "part",
          part: entry.part,
          message: entry.message,
          context: true,
          groupKey,
          afterTool,
          groupTail: tail,
          groupParts: group,
        })
      })
      start = -1
    }
    parts.forEach((item, index) => {
      if (isContextGroupTool(item.part)) {
        if (start < 0) start = index
        return
      }

      flush(index - 1, false, (item as { part: PartType }).part.type === "tool")
      push(`part:${item.message.id}:${id(item.part)}`, { type: "part", part: item.part, message: item.message })
    })

    flush(parts.length - 1, true, false)
    return { keys, items }
  })

  const last = createMemo(() => grouped().keys.at(-1))

  return (
    <div data-component="assistant-parts">
      <For each={grouped().keys}>
        {(key) => {
          const item = createMemo(() => grouped().items[key])
          const ctx = createMemo(() => {
            const value = item()
            if (!value) return
            if (value.type !== "context") return
            return value
          })
          const part = createMemo(() => {
            const value = item()
            if (!value) return
            if (value.type !== "part") return
            return value
          })
          const tail = createMemo(() => last() === key)
          const tool = createMemo(() => {
            const value = part()
            if (!value) return false
            return value.part.type === "tool"
          })
          const context = createMemo(() => !!part()?.context)
          const contextSpring = createMemo(() => {
            const entry = part()
            if (!entry?.context) return undefined
            if (!groupState.controlled(entry.groupKey)) return undefined
            return COLLAPSIBLE_SPRING
          })
          const contextOpen = createMemo(() => {
            const value = ctx()
            if (value) return groupState.read(value.groupKey, true)
            return groupState.read(part()?.groupKey, true)
          })
          const visible = createMemo(() => {
            if (!context()) return true
            if (ctx()) return true
            return false
          })

          const turnSummary = createMemo(() => {
            const value = part()
            if (!value) return false
            if (value.part.type !== "text") return false
            if (!props.showTurnDiffSummary) return false
            return props.showAssistantCopyPartID === value.part.id
          })
          const fade = createMemo(() => {
            if (ctx()) return true
            return tool()
          })
          const edge = createMemo(() => {
            const entry = part()
            if (!entry) return false
            if (entry.part.type !== "text") return false
            if (!props.working) return false
            return tail()
          })
          const watch = createMemo(() => !context() && !tool() && tail() && !turnSummary())
          const ctxPartsCache = new Map<string, ToolPart>()
          let ctxPartsPrev: ToolPart[] = []
          const ctxParts = createMemo(() => {
            const parts = ctx()?.parts ?? []
            if (parts.length === 0 && ctxPartsPrev.length > 0) return ctxPartsPrev
            const result: ToolPart[] = []
            for (const item of parts) {
              const k = item.part.callID || item.part.id
              const cached = ctxPartsCache.get(k)
              if (cached) {
                result.push(cached)
              } else {
                ctxPartsCache.set(k, item.part)
                result.push(item.part)
              }
            }
            ctxPartsPrev = result
            return result
          })
          const ctxPending = useContextToolPending(ctxParts, () => !!(props.working && ctx()?.tail))
          const shell = createMemo(() => {
            const value = part()
            if (!value) return
            if (value.part.type !== "tool") return
            if (value.part.tool !== "bash") return
            return value.part
          })
          const kind = createMemo(() => {
            if (ctx()) return "context"
            if (shell()) return "shell"
            const value = part()
            if (!value) return "part"
            return value.part.type
          })
          const shown = createMemo(() => {
            if (ctx()) return true
            if (shell()) return true
            const entry = part()
            if (!entry) return false
            return !entry.context
          })
          const partGrowProps = () => ({
            animate: props.animate,
            gap: 0,
            fade: fade(),
            edge: edge(),
            edgeHeight: 20,
            edgeOpacity: 0.95,
            edgeIdle: 100,
            edgeFade: 0.6,
            edgeRise: 0.1,
            grow: true,
            watch: watch(),
            animateToggle: true,
            open: visible(),
            toggleSpring: contextSpring(),
          })
          return (
            <Show when={shown()}>
              <div data-component="assistant-part-item" data-kind={kind()} data-last={tail() ? "true" : "false"}>
                <Show when={ctx()}>
                  {(entry) => (
                    <>
                      <PartGrow {...partGrowProps()}>
                        <ContextToolGroupHeader
                          parts={ctxParts()}
                          pending={ctxPending()}
                          open={contextOpen()}
                          onOpenChange={(value: boolean) => groupState.write(entry().groupKey, value)}
                        />
                      </PartGrow>
                      <ContextToolExpandedList parts={ctxParts()} expanded={contextOpen() && !ctxPending()} />
                      <ContextToolRollingResults parts={ctxParts()} pending={contextOpen() && ctxPending()} />
                    </>
                  )}
                </Show>
                <Show when={shell()}>
                  {(value) => (
                    <ShellRollingResults
                      part={value()}
                      animate={props.animate}
                      defaultOpen={props.shellToolDefaultOpen}
                    />
                  )}
                </Show>
                <Show when={!shell() ? part() : undefined}>
                  {(entry) => (
                    <Show when={!entry().context}>
                      <PartGrow {...partGrowProps()}>
                        <div>
                          <Part
                            part={entry().part}
                            message={entry().message}
                            showAssistantCopyPartID={props.showAssistantCopyPartID}
                            showTurnDiffSummary={props.showTurnDiffSummary}
                            turnDiffSummary={props.turnDiffSummary}
                            defaultOpen={partDefaultOpen(
                              entry().part,
                              props.shellToolDefaultOpen,
                              props.editToolDefaultOpen,
                              props.mcpToolDefaultOpen,
                            )}
                            reasoningDisplay={props.reasoningDisplay}
                            hideDetails={false}
                            animate={props.animate}
                            working={props.working}
                          />
                        </div>
                      </PartGrow>
                    </Show>
                  )}
                </Show>
              </div>
            </Show>
          )
        }}
      </For>
    </div>
  )
}

function isContextGroupTool(part: PartType): part is ToolPart {
  return part.type === "tool" && CONTEXT_GROUP_TOOLS.has(part.tool)
}

function ExaOutput(props: { output?: string }) {
  const links = createMemo(() => urls(props.output))
  const data = useData()

  const open = (url: string, event: MouseEvent) => {
    event.stopPropagation()
    event.preventDefault()
    const handler = data.openUrl
    if (handler) return handler(url)
    window.open(url, "_blank", "noopener,noreferrer")
  }

  return (
    <Show when={links().length > 0}>
      <div data-component="exa-tool-output">
        <div data-slot="exa-tool-links">
          <For each={links()}>
            {(url) => (
              <a data-slot="exa-tool-link" href={url} target="_blank" rel="noopener noreferrer" onClick={[open, url]}>
                {url}
              </a>
            )}
          </For>
        </div>
      </div>
    </Show>
  )
}

export function registerPartComponent(type: string, component: PartComponent) {
  PART_MAPPING[type] = component
}

export function UserMessageDisplay(props: {
  message: UserMessage
  parts: PartType[]
  interrupted?: boolean
  animate?: boolean
  queued?: boolean
  text?: string
  copyText?: string
  header?: JSX.Element
  bubbleHeader?: JSX.Element
  edit?: { label: string; onClick: () => void; disabled?: boolean }
  queuedDisabled?: boolean
  onDelete?: () => void
  onFork?: () => void
  onRevert?: () => void
  revertDisabled?: boolean
  onImageClick?: (url: string, filename?: string) => boolean
}) {
  const data = useData()
  const dialog = useDialog()
  const i18n = useI18n()
  const clipboard = useClipboard()
  const [copied, setCopied] = createSignal(false)

  const textPart = createMemo(
    () => props.parts?.find((p) => p.type === "text" && !(p as TextPart).synthetic) as TextPart | undefined,
  )

  const text = createMemo(() => props.text ?? textPart()?.text ?? "")

  const files = createMemo(() => (props.parts?.filter((p) => p.type === "file") as FilePart[]) ?? [])

  const attachments = createMemo(() =>
    files()?.filter((f) => {
      const mime = f.mime
      return mime.startsWith("image/") || mime === "application/pdf"
    }),
  )

  const inlineFiles = createMemo(() =>
    files().filter((f) => {
      const mime = f.mime
      return !mime.startsWith("image/") && mime !== "application/pdf" && f.source?.text?.start !== undefined
    }),
  )

  const agents = createMemo(() => (props.parts?.filter((p) => p.type === "agent") as AgentPart[]) ?? [])

  const model = createMemo(() => {
    const providerID = props.message.model?.providerID
    const modelID = props.message.model?.modelID
    if (!providerID || !modelID) return ""
    const match = data.store.provider?.all?.get(providerID)
    return match?.models?.[modelID]?.name ?? modelID
  })

  const stamp = createMemo(() => {
    const created = props.message.time?.created
    if (typeof created !== "number") return ""
    return new Intl.DateTimeFormat(i18n.locale(), { timeStyle: "short" }).format(new Date(created))
  })

  const metaHead = createMemo(() => {
    const agent = props.message.agent
    const items = [agent ? agent[0]?.toUpperCase() + agent.slice(1) : "", model()]
    return items.filter((x) => !!x).join("\u00A0\u00B7\u00A0")
  })

  const metaTail = createMemo(() => {
    const items = [stamp(), props.interrupted ? i18n.t("ui.message.interrupted") : ""]
    return items.filter((x) => !!x).join("\u00A0\u00B7\u00A0")
  })

  const openImagePreview = (url: string, alt?: string) => {
    if (props.onImageClick?.(url, alt)) return
    dialog.show(() => <ImagePreview src={url} alt={alt} />)
  }

  const handleCopy = async () => {
    const content = props.copyText ?? text()
    if (!content) return
    await clipboard.write(content)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  const Delete = () => (
    <Show when={props.onDelete}>
      <Tooltip value={i18n.t("ui.message.deleteQueued")} placement="right" gutter={4}>
        <IconButton
          data-slot="user-message-delete"
          icon="close-small"
          size="normal"
          variant="ghost"
          disabled={props.queuedDisabled}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(event) => {
            event.stopPropagation()
            props.onDelete?.()
          }}
          aria-label={i18n.t("ui.message.deleteQueued")}
        />
      </Tooltip>
    </Show>
  )

  const Edit = () => (
    <Show when={props.edit}>
      {(edit) => (
        <Tooltip value={edit().label} placement="right" gutter={4}>
          <IconButton
            data-slot="user-message-edit"
            icon="edit"
            size="small"
            variant="ghost"
            disabled={props.queuedDisabled || edit().disabled}
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation()
              edit().onClick()
            }}
            aria-label={edit().label}
          />
        </Tooltip>
      )}
    </Show>
  )

  return (
    <GrowBox animate={!!props.animate} fade class="w-full min-w-0 self-stretch max-w-full">
      <div data-component="user-message" data-interrupted={props.interrupted ? "" : undefined}>
        <Show when={attachments().length > 0}>
          <div data-slot="user-message-attachments">
            <For each={attachments()}>
              {(file) => (
                <div
                  data-slot="user-message-attachment"
                  data-type={file.mime.startsWith("image/") ? "image" : "file"}
                  data-queued={props.queued ? "" : undefined}
                  onClick={() => {
                    if (file.mime.startsWith("image/") && file.url) {
                      openImagePreview(file.url, file.filename)
                    }
                  }}
                >
                  <Show
                    when={file.mime.startsWith("image/") && file.url}
                    fallback={
                      <div data-slot="user-message-attachment-icon">
                        <Icon name="folder" />
                      </div>
                    }
                  >
                    <img
                      data-slot="user-message-attachment-image"
                      src={file.url}
                      alt={file.filename ?? i18n.t("ui.message.attachment.alt")}
                    />
                  </Show>
                </div>
              )}
            </For>
          </div>
        </Show>
        <Show when={!text() && !props.header && !props.bubbleHeader && props.queued}>
          <div data-slot="user-message-queued-indicator">
            <TextShimmer text={i18n.t("ui.message.queued")} />
            <Edit />
            <Delete />
          </div>
        </Show>
        <Show when={text() || props.header || props.bubbleHeader}>
          <>
            <div data-slot="user-message-body">
              {props.header}
              <Show when={text() || props.bubbleHeader}>
                <div data-slot="user-message-text" dir="auto" data-queued={props.queued ? "" : undefined}>
                  {props.bubbleHeader}
                  <HighlightedText text={text()} references={inlineFiles()} agents={agents()} />
                </div>
              </Show>
            </div>

            {/* Queued controls live in the same reserved action row as the
                hover actions, so unqueueing swaps content without a height change. */}
            <div
              data-slot="user-message-copy-wrapper"
              data-interrupted={props.interrupted ? "" : undefined}
              data-queued={props.queued ? "" : undefined}
            >
              <Show when={props.queued}>
                <div data-slot="user-message-queued-indicator">
                  <TextShimmer text={i18n.t("ui.message.queued")} />
                  <Edit />
                  <Delete />
                </div>
              </Show>
              <Show when={!props.queued && (metaHead() || metaTail())}>
                <span data-slot="user-message-meta-wrap">
                  <Show when={metaHead()}>
                    <span data-slot="user-message-meta" class="text-12-regular text-text-weak cursor-default">
                      {metaHead()}
                    </span>
                  </Show>
                  <Show when={metaHead() && metaTail()}>
                    <span data-slot="user-message-meta-sep" class="text-12-regular text-text-weak cursor-default">
                      {"\u00A0\u00B7\u00A0"}
                    </span>
                  </Show>
                  <Show when={metaTail()}>
                    <span data-slot="user-message-meta-tail" class="text-12-regular text-text-weak cursor-default">
                      {metaTail()}
                    </span>
                  </Show>
                </span>
              </Show>
              <Show when={props.onFork}>
                <Tooltip value={i18n.t("ui.message.forkMessage")} placement="right" gutter={4}>
                  <IconButton
                    icon="fork"
                    size="normal"
                    variant="ghost"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(event) => {
                      event.stopPropagation()
                      props.onFork?.()
                    }}
                    aria-label={i18n.t("ui.message.forkMessage")}
                  />
                </Tooltip>
              </Show>
              <Show when={props.onRevert}>
                <Tooltip value={i18n.t("ui.message.revertMessage")} placement="right" gutter={4}>
                  <IconButton
                    icon="arrow-left"
                    size="normal"
                    variant="ghost"
                    disabled={props.revertDisabled}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(event) => {
                      event.stopPropagation()
                      props.onRevert?.()
                    }}
                    aria-label={i18n.t("ui.message.revertMessage")}
                  />
                </Tooltip>
              </Show>
              <Show when={!props.queued}>
                <Tooltip
                  value={copied() ? i18n.t("ui.message.copied") : i18n.t("ui.message.copyMessage")}
                  placement="right"
                  gutter={4}
                >
                  <IconButton
                    icon={copied() ? "check" : "copy"}
                    size="normal"
                    variant="ghost"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(event) => {
                      event.stopPropagation()
                      handleCopy()
                    }}
                    aria-label={copied() ? i18n.t("ui.message.copied") : i18n.t("ui.message.copyMessage")}
                  />
                </Tooltip>
              </Show>
            </div>
          </>
        </Show>
      </div>
    </GrowBox>
  )
}

function HighlightedText(props: { text: string; references: FilePart[]; agents: AgentPart[] }) {
  const segments = createMemo(() => {
    return buildHighlightedTextSegments(props.text, props.references, props.agents)
  })

  const data = useData()

  const session = (segment: HighlightSegment) => {
    const ref = props.references.find((ref) => ref.source?.text?.value === segment.text)
    const url = (ref as { url?: unknown } | undefined)?.url
    if (typeof url !== "string" || !url.startsWith("session:")) return
    return url.slice("session:".length)
  }

  const click = (segment: HighlightSegment, e: MouseEvent) => {
    if (segment.type !== "file") return
    e.preventDefault()
    // Past-chat mentions carry a session: URL — open that session instead of a file.
    const id = session(segment)
    if (id) {
      data.navigateToSession?.(id)
      return
    }
    if (!data.openFile) return
    const path = segment.text.replace(/^@/, "")
    if (path) data.openFile(path)
  }

  return (
    <For each={segments()}>
      {(segment) => (
        <span
          data-highlight={segment.type}
          data-clickable={
            segment.type === "file" && (session(segment) ? data.navigateToSession : data.openFile) ? "" : undefined
          }
          onClick={[click, segment]}
        >
          {segment.text}
        </span>
      )}
    </For>
  )
}

export function Part(props: MessagePartProps) {
  const component = createMemo(() => PART_MAPPING[props.part.type])
  return (
    <Show when={component()}>
      <Dynamic
        component={component()}
        part={props.part}
        message={props.message}
        hideDetails={props.hideDetails}
        defaultOpen={props.defaultOpen}
        forceOpen={props.forceOpen}
        reasoningDisplay={props.reasoningDisplay}
        settled={props.settled}
        showAssistantCopyPartID={props.showAssistantCopyPartID}
        showTurnDiffSummary={props.showTurnDiffSummary}
        turnDiffSummary={props.turnDiffSummary}
        animate={props.animate}
        working={props.working}
        feedback={props.feedback}
        throughput={props.throughput}
        turnMeta={props.turnMeta}
        readonly={props.readonly}
      />
    </Show>
  )
}

export interface ToolProps {
  input: Record<string, any>
  metadata: Record<string, any>
  partMetadata?: Record<string, any>
  tool: string
  partID?: string
  callID?: string
  sessionID?: string
  output?: string
  status?: string
  attachments?: FilePart[]
  hideDetails?: boolean
  defaultOpen?: boolean
  forceOpen?: boolean
  locked?: boolean
  animate?: boolean
  readonly?: boolean
}

export type ToolComponent = Component<ToolProps>

const state: Record<
  string,
  {
    name: string
    render?: ToolComponent
  }
> = {}

export function registerTool(input: { name: string; render?: ToolComponent }) {
  state[input.name] = input
  return input
}

export function getTool(name: string) {
  return state[name]?.render
}

export const ToolRegistry = {
  register: registerTool,
  render: getTool,
}

function ToolFileAccordion(props: { path: string; actions?: JSX.Element; children: JSX.Element }) {
  const value = createMemo(() => props.path || "tool-file")

  return (
    <Accordion
      multiple
      data-scope="apply-patch"
      style={{ "--sticky-accordion-offset": "37px" }}
      defaultValue={[value()]}
    >
      <Accordion.Item value={value()}>
        <StickyAccordionHeader>
          <Accordion.Trigger>
            <div data-slot="apply-patch-trigger-content">
              <div data-slot="apply-patch-file-info">
                <FileIcon node={{ path: props.path, type: "file" }} />
                <div data-slot="apply-patch-file-name-container">
                  <Show when={props.path.includes("/")}>
                    <span data-slot="apply-patch-directory">{`\u2066${getDirectory(props.path)}\u2069`}</span>
                  </Show>
                  <span data-slot="apply-patch-filename">{getFilename(props.path)}</span>
                </div>
              </div>
              <div data-slot="apply-patch-trigger-actions">
                {props.actions}
                <Icon name="chevron-grabber-vertical" size="small" />
              </div>
            </div>
          </Accordion.Trigger>
        </StickyAccordionHeader>
        <Accordion.Content>{props.children}</Accordion.Content>
      </Accordion.Item>
    </Accordion>
  )
}

// GenericTool (upstream) does not render output; this override does.
// When hideDetails is true, render as a row (no content), otherwise as a panel with markdown output.
function McpTool(props: ToolProps) {
  const i18n = useI18n()
  const navigate = useBoardNavigation()
  const board = () => props.tool === "board_post" || props.tool === "board_read"
  const record = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === "object" && !Array.isArray(value)
  const result = createMemo(() => {
    if (!board() || !props.output) return undefined
    try {
      const value: unknown = JSON.parse(props.output)
      return record(value) ? value : undefined
    } catch {
      return undefined
    }
  })
  const messages = createMemo(() => {
    const data = result()
    if (!data) return undefined
    const rows = props.tool === "board_post" ? [data] : data.messages
    if (!Array.isArray(rows)) return undefined
    const items = rows.filter(
      (item): item is Record<string, unknown> & { body: string; from: string; to: string } =>
        record(item) && typeof item.body === "string" && typeof item.from === "string" && typeof item.to === "string",
    )
    return items.length === rows.length ? items : undefined
  })
  // The stored route only arrives with the result. While the model still
  // streams the post, derive the sender and recipient from the session store
  // so the trigger shows the real avatars and titles from the first frame.
  const data = props.tool === "board_post" ? useData() : undefined
  const live = () => props.status === "pending" || props.status === "running"
  const guess = createMemo(() => {
    if (!data || !live() || !props.sessionID) return undefined
    return preview(data.store.session, props.sessionID, props.input.to)
  })
  const participants = createMemo(() => {
    const seen = new Set<string>()
    const ids: string[] = []
    for (const item of messages() ?? []) {
      for (const id of [item.from, item.to]) {
        if (!id || id === "ALL" || seen.has(id)) continue
        seen.add(id)
        ids.push(id)
      }
    }
    const main = ids.indexOf("main")
    if (main > 0) {
      ids.splice(main, 1)
      ids.unshift("main")
    }
    return ids
  })
  const trigger = () => {
    if (props.tool === "board_post")
      return (
        <BoardRoute
          from={props.metadata.from ?? result()?.from ?? guess()?.from}
          to={props.metadata.to ?? result()?.to ?? guess()?.to ?? props.input.to}
          fromLabel={props.metadata.fromLabel ?? result()?.fromLabel ?? guess()?.fromLabel}
          toLabel={props.metadata.toLabel ?? result()?.toLabel ?? guess()?.toLabel}
          pending={live()}
          onSessionClick={navigate}
          semantic={false}
        />
      )
    if (props.tool === "board_read") {
      const rows = messages()
      return { title: i18n.t("ui.messagePart.board.read"), subtitle: rows ? String(rows.length) : undefined }
    }
    return { title: props.tool, subtitle: subtitle(), args: inputArgs() }
  }
  const labelKeys = ["description", "query", "url", "filePath", "path", "pattern", "name"]
  const skipKeys = new Set(labelKeys)

  const subtitle = () =>
    labelKeys
      .map((key) => props.input?.[key])
      .find((value): value is string => typeof value === "string" && value.length > 0)

  const inputArgs = () => {
    if (!props.input) return []
    return Object.entries(props.input)
      .filter(([key]) => !skipKeys.has(key))
      .flatMap(([key, value]) => {
        if (typeof value === "string") return [`${key}=${value}`]
        if (typeof value === "number") return [`${key}=${value}`]
        if (typeof value === "boolean") return [`${key}=${value}`]
        return []
      })
      .slice(0, 1)
  }

  const formatted = createMemo(() => {
    if (!props.input || Object.keys(props.input).length === 0) return ""
    return "```json\n" + JSON.stringify(props.input, null, 2) + "\n```"
  })

  const formattedOutput = createMemo(() => {
    if (messages() || !props.output) return undefined
    try {
      const parsed = JSON.parse(props.output)
      return "```json\n" + JSON.stringify(parsed, null, 2) + "\n```"
    } catch {
      return props.output
    }
  })

  return (
    <Show
      when={!props.hideDetails}
      fallback={
        <BasicTool
          hideDetails
          icon={board() ? "task" : "mcp"}
          iconNode={
            props.tool === "board_read" ? (
              <BoardParticipantStack ids={participants()} onSessionClick={navigate} semantic={false} />
            ) : undefined
          }
          status={props.status}
          trigger={trigger()}
        />
      }
    >
      <BasicTool
        icon={board() ? "task" : "mcp"}
        iconNode={
          props.tool === "board_read" ? (
            <BoardParticipantStack ids={participants()} onSessionClick={navigate} semantic={false} />
          ) : undefined
        }
        defer={board()}
        status={props.status}
        tool={props.tool}
        partID={props.partID}
        callID={props.callID}
        trigger={trigger()}
        defaultOpen={props.defaultOpen}
        forceOpen={props.forceOpen}
        locked={props.locked}
      >
        <Show when={!messages() && formatted()}>
          {(text) => (
            <>
              <div data-slot="mcp-section-label">{i18n.t("ui.messagePart.mcp.input")}</div>
              <div data-component="tool-output" data-scrollable>
                <Markdown text={text()} />
              </div>
            </>
          )}
        </Show>
        <Show when={!messages() && formattedOutput()}>
          {(text) => (
            <>
              <Show when={formatted()}>
                <div data-slot="mcp-tool-divider" />
              </Show>
              <div data-slot="mcp-section-label">{i18n.t("ui.messagePart.mcp.output")}</div>
              <div data-component="tool-output" data-scrollable>
                <Markdown text={text()} />
              </div>
            </>
          )}
        </Show>
        <Show when={messages()}>
          {(rows) => (
            <div data-component="board-messages">
              <Show
                when={rows().length}
                fallback={<span data-slot="board-message-note">{i18n.t("ui.messagePart.board.empty")}</span>}
              >
                <For each={rows()}>
                  {(message) => <BoardMessage {...message} route={props.tool === "board_read"} />}
                </For>
              </Show>
              <Show when={props.tool === "board_post" && props.status === "completed"}>
                <span data-slot="board-message-note">{i18n.t("ui.messagePart.board.stored")}</span>
              </Show>
              <Show when={typeof result()?.warning === "string" && String(result()?.warning)}>
                {(warning) => <span data-slot="board-message-note">{warning()}</span>}
              </Show>
            </div>
          )}
        </Show>
      </BasicTool>
    </Show>
  )
}

PART_MAPPING["tool"] = function ToolPartDisplay(props) {
  const i18n = useI18n()
  const part = props.part as ToolPart
  const hideQuestion = createMemo(() => part.tool === "question" && busy(part.state.status))
  const isDismissedQuestionError = createMemo(() => {
    if (part.tool !== "question") return false
    if (part.state.status !== "error" || !part.state.error) return false
    const errStr = typeof part.state.error === "string" ? part.state.error : ""
    return errStr.includes("dismissed this question")
  })

  const emptyInput: Record<string, any> = {}
  const emptyMetadata: Record<string, any> = {}

  const input = () => part.state?.input ?? emptyInput
  // @ts-expect-error
  const meta = () => part.state?.metadata ?? emptyMetadata
  const top = () => part.metadata ?? emptyMetadata

  const render = createMemo(() => ToolRegistry.render(part.tool) ?? McpTool)

  return (
    <Show when={!hideQuestion()}>
      <div data-component="tool-part-wrapper" data-part-type="tool" data-tool={part.tool}>
        <Switch>
          <Match when={part.state.status === "error" && part.state.error}>
            {(error) => {
              const cleaned = error().replace("Error: ", "")
              if (isDismissedQuestionError()) {
                return (
                  <Dynamic
                    component={render()}
                    input={input()}
                    tool={part.tool}
                    partID={part.id}
                    callID={part.callID}
                    metadata={meta()}
                    partMetadata={top()}
                    // @ts-expect-error
                    output={part.state.output}
                    status={part.state.status}
                    hideDetails={props.hideDetails}
                    defaultOpen={props.defaultOpen}
                    forceOpen={props.forceOpen}
                    animate
                    readonly={props.readonly}
                  />
                )
              }
              const hint =
                cleaned.includes("before overwriting it. Use the Read tool first") ||
                cleaned.includes("has been modified since it was last read") ||
                cleaned.includes("oldString and newString are identical") ||
                cleaned.includes("must match exactly, including whitespace") ||
                cleaned.includes("Found multiple matches for oldString")
              if (hint) {
                return (
                  <div data-component="tool-hint">
                    <Icon name="arrow-right" size="small" />
                    <span data-slot="tool-hint-message">{cleaned}</span>
                  </div>
                )
              }
              const [title, ...rest] = cleaned.split(": ")
              const message = rest.join(": ")
              const status = message.match(/^(\d{3})(?:\s+|$)/)
              const code = status?.[1]
              const detail = code ? message.slice(code.length).trimStart() : message
              return (
                <Card variant="error">
                  <div data-component="tool-error">
                    <Icon name="circle-ban-sign" size="small" />
                    <Switch>
                      <Match when={title && title.length < 30}>
                        <div data-slot="message-part-tool-error-content">
                          <div data-slot="message-part-tool-error-heading">
                            <div data-slot="message-part-tool-error-title">{title}</div>
                            <Show when={code}>
                              <span data-slot="message-part-tool-error-code">{code}</span>
                            </Show>
                          </div>
                          <Show when={detail}>
                            <span data-slot="message-part-tool-error-message">{detail}</span>
                          </Show>
                        </div>
                      </Match>
                      <Match when={true}>
                        <span data-slot="message-part-tool-error-message">{cleaned}</span>
                      </Match>
                    </Switch>
                  </div>
                </Card>
              )
            }}
          </Match>
          <Match when={true}>
            <ToolApprovalProvider
              value={() =>
                resolveToolApproval(
                  meta(),
                  i18n.t as (k: string, p?: Record<string, string | number | boolean>) => string,
                )
              }
            >
              <Dynamic
                component={render()}
                input={input()}
                tool={part.tool}
                partID={part.id}
                callID={part.callID}
                sessionID={part.sessionID}
                metadata={meta()}
                partMetadata={top()}
                // @ts-expect-error
                output={part.state.output}
                status={part.state.status}
                // @ts-expect-error
                attachments={part.state.attachments}
                hideDetails={props.hideDetails}
                defaultOpen={props.defaultOpen}
                forceOpen={props.forceOpen}
                animate
                readonly={props.readonly}
              />
            </ToolApprovalProvider>
            {/* Tools without a dedicated card (generate_image, MCP tools) show returned images even when collapsed.
                send_file attachments are unnormalized mobile deliveries, so they stay out of the transcript. */}
            <Show
              when={!ToolRegistry.render(part.tool) && part.tool !== "send_file" && part.state.status === "completed"}
            >
              <ImageList files={part.state.status === "completed" ? part.state.attachments : undefined} />
            </Show>
          </Match>
        </Switch>
      </div>
    </Show>
  )
}

PART_MAPPING["file"] = function FilePartDisplay(props) {
  return <ImageList files={[props.part as FilePart]} />
}

PART_MAPPING["compaction"] = function CompactionPartDisplay() {
  const i18n = useI18n()
  return (
    <div data-component="compaction-part">
      <div data-slot="compaction-part-divider">
        <span data-slot="compaction-part-line" />
        <span data-slot="compaction-part-label" class="text-12-regular text-text-weak">
          {i18n.t("ui.messagePart.compaction")}
        </span>
        <span data-slot="compaction-part-line" />
      </div>
    </div>
  )
}

PART_MAPPING["text"] = function TextPartDisplay(props) {
  const data = useData()
  const i18n = useI18n()
  const clipboard = useClipboard()
  const part = () => props.part as TextPart

  const displayText = () => (part().text ?? "").trim()

  // Assistant message is still in-flight when `time.completed` hasn't been set.
  // Used as a render guard for synthetic status parts so stale ones don't
  // linger in the scrollback after a hard-kill of the host process.
  const streaming = createMemo(
    () => props.message.role === "assistant" && typeof (props.message as AssistantMessage).time.completed !== "number",
  )

  // Repaint at frame cadence while text is arriving, and fall back to the slow
  // throttle once the part settles so static history stays cheap.
  const throttledText = createThrottledValue(displayText, () =>
    streaming() ? STREAMING_TEXT_RENDER_THROTTLE_MS : TEXT_RENDER_THROTTLE_MS,
  )
  const summary = createMemo(() => {
    if (props.message.role !== "assistant") return
    if (!props.showTurnDiffSummary) return
    if (props.showAssistantCopyPartID !== part().id) return
    return props.turnDiffSummary
  })

  // Synthetic text parts (e.g. "Initializing snapshot…" from the slow-repo
  // guard) are transient status indicators. Hide them once the owning message
  // stops streaming so a hard-killed turn doesn't leave a stuck spinner line
  // in the chat history on the next reload.
  const showSyntheticPart = createMemo(() => !part().synthetic || streaming())

  const showCopy = createMemo(() => {
    // Synthetic text parts (e.g. "Initializing snapshot…" from the slow-repo
    // guard) are transient status indicators, not assistant output — they
    // must never carry the copy button.
    if (part().synthetic) return false
    if (props.message.role !== "assistant") return false
    if (props.showAssistantCopyPartID === null) return false
    return props.showAssistantCopyPartID === part().id
  })
  const [copied, setCopied] = createSignal(false)

  const handleCopy = async () => {
    const content = displayText()
    if (!content) return
    await clipboard.write(content)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  // Post-render: validate file-link candidates against the filesystem.
  // Candidates that exist as files get promoted to .file-link; others stay
  // plain code. Caching, in-flight de-duplication, and cross-request batching
  // all live in file-link-validator.ts's module-level singleton rather than
  // here — a per-component cache would be discarded every time virtualization
  // unmounts and remounts this row.
  let bodyRef: HTMLDivElement | undefined

  const promote = (el: HTMLElement, path: string, exists: boolean) => {
    if (!exists) {
      el.classList.remove("file-link-candidate")
      el.classList.remove("file-link")
      el.classList.remove("plan-document-link")
      el.removeAttribute("data-file-candidate")
      el.removeAttribute("data-file-path")
      el.removeAttribute("data-file-kind")
      el.removeAttribute("data-file-line")
      el.removeAttribute("data-file-col")
      el.removeAttribute("title")
      return
    }
    // Strip ./ prefix for the click handler — VS Code resolves relative
    // paths against the workspace root, so "./LICENSE" → "LICENSE".
    const clean = path.startsWith("./") ? path.slice(2) : path
    el.classList.remove("file-link-candidate")
    el.classList.add("file-link")
    el.setAttribute("data-file-path", clean)
    el.removeAttribute("data-file-candidate")
    // A plan document gets a document glyph and a localized kind hint instead of
    // an inline badge, so the reference stays readable inside a sentence.
    el.classList.remove("plan-document-link")
    el.removeAttribute("data-file-kind")
    el.removeAttribute("title")
    if (/(?:^|\/)(?:plans|\.plans?)\/.*\.md$/i.test(clean)) {
      el.classList.add("plan-document-link")
      el.setAttribute("data-file-kind", "plan")
      el.setAttribute("title", i18n.t("ui.patch.action.plan"))
    }
  }

  const dispatch = (el: HTMLElement, p: string) => {
    if (!data.validateFiles) return
    void checkFile(props.message.sessionID, p, data.validateFiles).then((exists) => {
      // `undefined` means validation could not be confirmed (e.g. every retry
      // timed out) — leave the candidate untouched so a later pass can retry it
      // instead of demoting a possibly-real file to plain text.
      if (exists === undefined) return
      // Guard against a stale response racing a newer candidate: morphdom can
      // rewrite this same <code> node in place during streaming (e.g. "src/fo"
      // -> "src/foo.ts"), so only apply the result if the element is still
      // mounted and still represents the path we validated.
      if (!el.isConnected) return
      if (!el.classList.contains("file-link-candidate")) return
      if (el.getAttribute("data-file-candidate") !== p) return
      promote(el, p, exists)
    })
  }

  // The Markdown component writes its DOM asynchronously (rAF-coalesced
  // morphdom), so scanning for candidates synchronously misses them. Drive
  // validation from a MutationObserver, coalescing bursts into one pass per
  // frame. Links are created *during* streaming, but a candidate is only probed
  // once its path has settled: because morphdom keeps the same <code> node as a
  // streamed path grows (`src/fo` -> `src/foo.ts`), we track a per-element
  // debounce and re-arm it whenever that element's path changes. Intermediate
  // partials are superseded (their timer cleared) before they ever hit the
  // filesystem, so a growing token costs one probe for its final value, not one
  // per frame — while settled paths behind the streaming frontier light up
  // without waiting for the whole message. On completion we flush immediately.
  onMount(() => {
    if (!bodyRef) return
    const SETTLE_MS = 400
    const pending = new Map<HTMLElement, { path: string; timer: ReturnType<typeof setTimeout> }>()

    // Arm (or flush) validation for one candidate. `immediate` skips the
    // settle delay — used once the message is no longer streaming, so completed
    // history and just-finished messages validate without a 400ms lag.
    const arm = (el: HTMLElement, p: string, immediate: boolean) => {
      const prior = pending.get(el)
      if (immediate) {
        if (prior) clearTimeout(prior.timer)
        pending.delete(el)
        dispatch(el, p)
        return
      }
      // Already counting down for this exact path — don't reset, or a candidate
      // behind the streaming frontier would never settle while others mutate.
      if (prior && prior.path === p) return
      if (prior) clearTimeout(prior.timer)
      pending.set(el, {
        path: p,
        timer: setTimeout(() => {
          pending.delete(el)
          dispatch(el, p)
        }, SETTLE_MS),
      })
    }

    const scan = (immediate: boolean) => {
      if (!bodyRef || !data.validateFiles) return
      for (const el of bodyRef.querySelectorAll<HTMLElement>("code.file-link-candidate")) {
        const p = el.getAttribute("data-file-candidate") ?? ""
        if (p) arm(el, p, immediate)
      }
    }

    let scheduled = false
    let frame: number | undefined
    const schedule = () => {
      if (scheduled) return
      scheduled = true
      frame = requestAnimationFrame(() => {
        scheduled = false
        frame = undefined
        scan(!streaming())
      })
    }
    // Ignore mutations promote() causes itself: a promoted/demoted node loses
    // the file-link-candidate class, so an attribute-only change on a node
    // that's no longer a candidate is our own write and must not schedule
    // another (no-op) pass. Real new/changed candidates arrive via childList
    // or characterData, or as attribute changes on still-candidate nodes.
    const observer = new MutationObserver((records) => {
      const relevant = records.some(
        (r) =>
          r.type !== "attributes" ||
          (r.target instanceof HTMLElement && r.target.classList.contains("file-link-candidate")),
      )
      if (relevant) schedule()
    })
    observer.observe(bodyRef, {
      attributes: true,
      attributeFilter: ["class", "data-file-candidate", "data-file-line", "data-file-col"],
      characterData: true,
      childList: true,
      subtree: true,
    })
    schedule()
    // When streaming stops, flush any still-pending candidate immediately (and
    // validate on mount for completed history). Also rescues a candidate left
    // "unknown" after a mid-render validation timeout once mutations stop.
    createEffect(() => {
      if (!streaming()) schedule()
    })
    onCleanup(() => {
      observer.disconnect()
      if (frame !== undefined) cancelAnimationFrame(frame)
      for (const entry of pending.values()) clearTimeout(entry.timer)
      pending.clear()
    })
  })

  const handleMarkdownClick = (e: MouseEvent) => {
    if (!data.openFile) return
    const target = e.target
    if (!(target instanceof HTMLElement)) return
    // Handle .file-link code spans (confirmed by filesystem validation)
    const fileLink = target.closest(".file-link[data-file-path]")
    if (fileLink) {
      const path = fileLink.getAttribute("data-file-path")
      if (!path) return
      const lineAttr = fileLink.getAttribute("data-file-line")
      const colAttr = fileLink.getAttribute("data-file-col")
      const line = lineAttr ? parseInt(lineAttr, 10) : undefined
      const column = colAttr ? parseInt(colAttr, 10) : undefined
      // Scope the open to the session this message was rendered for, matching
      // how the candidate was validated — see checkFile / validateFiles.
      data.openFile(path, line, column, props.message.sessionID)
      return
    }
    // Handle markdown links whose href looks like a relative file path
    const anchor = target.closest("a.external-link") as HTMLAnchorElement | null
    if (anchor) {
      const href = anchor.getAttribute("href")
      if (!href) return
      const result = extractFilePathFromHref(href)
      if (!result) return
      e.preventDefault()
      data.openFile(result.path, result.line, result.column, props.message.sessionID)
    }
  }

  return (
    <Show when={throttledText() && showSyntheticPart()}>
      <div data-component="text-part">
        <div data-slot="text-part-body" ref={bodyRef}>
          <Markdown text={throttledText()} cacheKey={part().id} streaming={streaming()} onClick={handleMarkdownClick} />
        </div>
        <Show when={showCopy()}>
          <div data-slot="assistant-copy-wrapper">
            <Tooltip
              value={copied() ? i18n.t("ui.message.copied") : i18n.t("ui.message.copyResponse")}
              placement="top"
              gutter={4}
            >
              <IconButton
                icon={copied() ? "check" : "copy"}
                size="normal"
                variant="ghost"
                onMouseDown={(e) => e.preventDefault()}
                onClick={handleCopy}
                aria-label={copied() ? i18n.t("ui.message.copied") : i18n.t("ui.message.copyResponse")}
              />
            </Tooltip>
            <Show when={props.feedback?.enabled}>
              <Tooltip
                value={
                  props.feedback?.rating === "up"
                    ? i18n.t("ui.message.feedback.clearRating")
                    : i18n.t("ui.message.feedback.helpful")
                }
                placement="top"
                gutter={4}
              >
                <IconButton
                  icon={props.feedback?.rating === "up" ? "thumbs-up-filled" : "thumbs-up"}
                  size="normal"
                  variant="ghost"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    const next = props.feedback?.rating === "up" ? null : "up"
                    props.feedback?.onRate?.(next)
                  }}
                  aria-pressed={props.feedback?.rating === "up"}
                  aria-label={i18n.t("ui.message.feedback.helpful")}
                />
              </Tooltip>
              <Tooltip
                value={
                  props.feedback?.rating === "down"
                    ? i18n.t("ui.message.feedback.clearRating")
                    : i18n.t("ui.message.feedback.notHelpful")
                }
                placement="top"
                gutter={4}
              >
                <IconButton
                  icon={props.feedback?.rating === "down" ? "thumbs-down-filled" : "thumbs-down"}
                  size="normal"
                  variant="ghost"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    const next = props.feedback?.rating === "down" ? null : "down"
                    props.feedback?.onRate?.(next)
                  }}
                  aria-pressed={props.feedback?.rating === "down"}
                  aria-label={i18n.t("ui.message.feedback.notHelpful")}
                />
              </Tooltip>
            </Show>
            <Show when={props.throughput}>{(el) => <span data-slot="assistant-throughput-inline">{el()}</span>}</Show>
            <Show when={props.turnMeta}>
              {(el) => (
                <span data-slot="assistant-turn-meta" class="cursor-default">
                  {el()}
                </span>
              )}
            </Show>
          </div>
        </Show>
        <Show when={summary()}>
          {(render) => (
            <GrowBox animate={!!props.animate} fade gap={4} class="w-full min-w-0">
              <div data-slot="text-part-turn-summary">{render()()}</div>
            </GrowBox>
          )}
        </Show>
      </div>
    </Show>
  )
}

// Both modes track explicit user collapses so reactive or virtualized
// remounts do not reopen a block the user closed.
const userCollapsed = new Set<string>()
// Auto-collapse mode: blocks that streamed in this session stay open in the
// capped viewport (nothing moves when reasoning ends), blocks loaded from
// history start collapsed, and manual opens survive later remounts.
const streamed = new Set<string>()
const userOpened = new Set<string>()
const MAX_REASONING_STATE = 1000

function rememberReasoningState(set: Set<string>, id: string) {
  // Remember the most recent manual display choices without growing forever.
  // If an old id is evicted, only its open/collapsed override is forgotten;
  // the reasoning block still renders normally if it appears again.
  if (set.has(id)) set.delete(id)
  set.add(id)
  if (set.size <= MAX_REASONING_STATE) return
  const first = set.values().next().value
  if (first !== undefined) set.delete(first)
}

// Overrides upstream flat markdown render with streaming reasoning block.
// Also filters encrypted reasoning data from OpenRouter that appears as [REDACTED].
PART_MAPPING["reasoning"] = function ReasoningPartDisplay(props: MessagePartProps) {
  const i18n = useI18n()

  const text = () => {
    const p = props.part as unknown as ReasoningPart
    return (p.text ?? "").replace("[REDACTED]", "").trim()
  }

  // time.end is set by the processor on reasoning-end. The caller marks a part
  // settled once a later part started. v1 parts lack time entirely → historical.
  const done = () => {
    if (props.settled) return true
    const t = (props.part as any).time
    return !t || !!t.end
  }

  // Throttle markdown re-renders during streaming
  const display = createThrottledValue(text, () =>
    done() ? TEXT_RENDER_THROTTLE_MS : STREAMING_TEXT_RENDER_THROTTLE_MS,
  )
  const view = createMemo(() => reasoningHeading(display(), !done()))

  const id = (props.part as any).id as string
  if (!done()) rememberReasoningState(streamed, id)

  // Three display modes. Preview streams open in a capped viewport, historical
  // blocks collapse. Headline shows only the header until the user opens it.
  // Expanded opens the full body unless the user collapsed it.
  const mode = () => props.reasoningDisplay ?? "expanded"
  const capped = () => mode() === "preview"
  const headline = () => mode() === "headline"
  const trackable = () => capped() || headline()
  const derive = () =>
    reasoningOpenState({
      mode: mode(),
      streamed: streamed.has(id),
      userOpened: userOpened.has(id),
      userCollapsed: userCollapsed.has(id),
    })
  const seed = () => derive() || !!props.forceOpen
  const [open, setOpen] = createSignal(seed())
  // Mount-time value for the inline content styles and lazy body mount, before
  // the re-derive effect can run. useCollapsible owns later transitions.
  const start = open()
  // Re-derive when the resolved mode changes (config arriving after the part
  // mounted), unless the user already made an explicit open/close choice.
  createEffect(() => {
    if (userOpened.has(id) || userCollapsed.has(id)) return
    setOpen(derive())
  })
  const [manual, setManual] = createSignal(capped() && userOpened.has(id))
  const title = createMemo(() => {
    const value = view().title
    if (value) return value
    if (headline() && !open()) return reasoningSummary(view().body)
    if (!done() || open()) return ""
    return reasoningSummary(view().body)
  })

  const Header = () => (
    <div data-slot="reasoning-header">
      <Icon name="brain" size="small" />
      <span data-slot="reasoning-label">{i18n.t("ui.reasoning.label" as never)}</span>
      <Show when={title()}>{(value) => <span data-slot="reasoning-title">{value()}</span>}</Show>
    </div>
  )

  const track = (value: boolean) => {
    if (value) userCollapsed.delete(id)
    else rememberReasoningState(userCollapsed, id)
    if (trackable()) {
      if (value) rememberReasoningState(userOpened, id)
      else userOpened.delete(id)
      setManual(value)
    }
    setOpen(value)
  }

  // Reasoning has no built-in "force open" hook (unlike BasicTool's forceOpen
  // ratchet) - mirror that one-way-open behavior here so jumping a chat
  // search match to a collapsed reasoning block reveals it, the same as it
  // does for tool calls. Recorded into userOpened/userCollapsed the same way
  // a manual open would be, so it stays open across remounts/re-renders.
  createEffect(() => {
    if (!props.forceOpen) return
    userCollapsed.delete(id)
    if (trackable()) {
      rememberReasoningState(userOpened, id)
      setManual(true)
    }
    if (!open()) setOpen(true)
  })

  // Auto-scroll the content container while streaming.
  // Use a plain mutable flag rather than checking dist inside the reactive
  // effect: by the time the effect runs the DOM has already grown, so reading
  // scrollHeight post-update incorrectly reports the user as scrolled away
  // whenever a streaming chunk is > 10px tall.
  let content: HTMLDivElement | undefined
  let frame: HTMLDivElement | undefined
  let ref: HTMLDivElement | undefined
  let body: HTMLDivElement | undefined
  let scrolled = false
  let last = 0
  let follow: number | undefined

  const stop = () => {
    if (follow === undefined) return
    cancelAnimationFrame(follow)
    follow = undefined
  }

  const [mounted, setMounted] = createSignal(start)
  createEffect(() => {
    if (open()) setMounted(true)
  })

  // The content mounts in its initial state without an animation so streaming
  // blocks are not clipped at a stale measured height and historical blocks
  // do not animate in on every virtualized remount. The measured close runs
  // from the live (capped) height, so the auto-collapse never jumps.
  useCollapsible({
    content: () => content,
    body: () => frame,
    open,
    defer: true,
  })

  const onScroll = (e: Event) => {
    const el = e.currentTarget as HTMLDivElement
    const top = el.scrollTop
    if (el.scrollHeight - el.clientHeight - top < 10) scrolled = false
    else if (top < last - 1) scrolled = true
    last = top
  }

  const onWheel = (e: WheelEvent) => {
    if (e.deltaY < 0) {
      scrolled = true
      stop()
    }
  }

  const bottom = () => (ref ? Math.max(0, ref.scrollHeight - ref.clientHeight) : 0)

  const tick = () => {
    follow = undefined
    if (done() || scrolled || !ref) return
    const target = bottom()
    const rest = target - ref.scrollTop
    if (Math.abs(rest) < 0.5) {
      ref.scrollTop = target
      return
    }
    ref.scrollTop += rest * 0.25
    follow = requestAnimationFrame(tick)
  }

  // Streaming follows the growing text with a short animation. Once the block
  // is done nothing resumes that loop, so a Markdown rebuild on the streaming
  // flip, or a fresh remount, would leave the capped viewport resting at the
  // top. Snap the finished block synchronously here instead: ResizeObserver
  // runs after layout and before paint, so no top frame is ever painted. The
  // expanded body has no overflow and a manual open removes the cap, where the
  // snap is a harmless no-op.
  createResizeObserver(
    () => body,
    () => {
      if (!capped() || scrolled || !ref) return
      if (!done()) {
        if (follow !== undefined) return
        follow = requestAnimationFrame(tick)
        return
      }
      ref.scrollTop = bottom()
    },
  )

  onCleanup(() => {
    stop()
  })

  return (
    <Show when={view().title || view().body}>
      <div
        data-component="reasoning-part"
        data-streaming={!done() ? "" : undefined}
        data-auto-collapse={capped() ? "" : undefined}
        data-headline={headline() ? "" : undefined}
        data-manual={manual() ? "" : undefined}
      >
        <Show
          when={view().body || !done()}
          fallback={
            <div data-slot="collapsible-trigger" data-static="">
              <Header />
            </div>
          }
        >
          {/* forceMount keeps the content mounted so useCollapsible can measure
              the live height on close instead of Kobalte presence unmounting it. */}
          <Collapsible open={open()} onOpenChange={track} forceMount class="tool-collapsible">
            <Collapsible.Trigger>
              <Header />
              <Collapsible.Arrow />
            </Collapsible.Trigger>
            <Collapsible.Content>
              <div
                ref={content}
                style={{ overflow: "clip", height: start ? "auto" : "0px", display: start ? "" : "none" }}
              >
                <div ref={frame} data-slot="reasoning-details">
                  <div data-slot="reasoning-content" ref={ref} onScroll={onScroll} onWheel={onWheel}>
                    <div data-slot="reasoning-body" ref={body}>
                      <Show when={mounted()}>
                        <Markdown text={view().body} cacheKey={id} streaming={!done()} />
                      </Show>
                    </div>
                  </div>
                </div>
              </div>
            </Collapsible.Content>
          </Collapsible>
        </Show>
      </div>
    </Show>
  )
}

// Trigger details reveal themselves with CSS when the transcript marks the row
// as live (see tool-motion.css), so these components render plain markup.
function WebfetchMeta(props: { url: string }) {
  const data = useData()

  const open = (event: MouseEvent) => {
    event.stopPropagation()
    event.preventDefault()
    const handler = data.openUrl
    if (handler) return handler(props.url)
    window.open(props.url, "_blank", "noopener,noreferrer")
  }

  return (
    <span data-slot="webfetch-meta">
      <a
        data-slot="basic-tool-tool-subtitle"
        class="clickable subagent-link"
        title={props.url}
        href={props.url}
        target="_blank"
        rel="noopener noreferrer"
        onClick={open}
      >
        {props.url}
      </a>
      <div data-component="tool-action" onClick={open} style={{ cursor: "pointer" }}>
        <Icon name="square-arrow-top-right" size="small" />
      </div>
    </span>
  )
}

function TaskLink(props: { href: string; text: string; onClick: (e: MouseEvent) => void }) {
  return (
    <a data-slot="basic-tool-tool-subtitle" class="clickable subagent-link" href={props.href} onClick={props.onClick}>
      {props.text}
    </a>
  )
}

function ToolText(props: { text: string; onClick?: (event: MouseEvent) => void }) {
  return (
    <span data-slot="basic-tool-tool-subtitle" classList={{ clickable: !!props.onClick }} onClick={props.onClick}>
      {props.text}
    </span>
  )
}

function ToolLoadedFile(props: { text: string; onClick?: () => void }) {
  return (
    <div class="w-full min-w-0">
      <div data-component="tool-loaded-file" classList={{ clickable: !!props.onClick }} onClick={props.onClick}>
        <Icon name="enter" size="small" />
        <span>{props.text}</span>
      </div>
    </div>
  )
}

function ToolTriggerRow(props: {
  title: string
  pending: boolean
  subtitle?: string
  args?: string[]
  action?: JSX.Element
  onClick?: (event: MouseEvent) => void
}) {
  const detail = createMemo(() => [props.subtitle, ...(props.args ?? [])].filter((x): x is string => !!x).join(" "))

  return (
    <div data-slot="basic-tool-tool-info-structured">
      <div data-slot="basic-tool-tool-info-main">
        <span data-slot="basic-tool-tool-title">
          <TextShimmer text={props.title} active={props.pending} />
        </span>
        <Show when={detail()}>{(text) => <ToolText text={text()} onClick={props.onClick} />}</Show>
      </div>
      <Show when={props.action}>{props.action}</Show>
    </div>
  )
}

type DiffValue = { additions: number; deletions: number } | { additions: number; deletions: number }[]

function ToolMetaLine(props: {
  filename: string
  path?: string
  changes?: DiffValue
  soft?: boolean
  onClick?: (e: MouseEvent) => void
}) {
  return (
    <span
      title={props.path ? `${props.filename} ${props.path}` : props.filename}
      data-slot={props.soft ? "basic-tool-tool-subtitle" : "message-part-meta-line"}
      classList={{
        "message-part-meta-line": !!props.soft,
        soft: !!props.soft,
        clickable: !!props.onClick,
      }}
      onClick={props.onClick}
    >
      <span data-slot="message-part-title-filename">{props.filename}</span>
      <Show when={props.path}>
        <span data-slot="message-part-directory-inline">{`\u2066${props.path}\u2069`}</span>
      </Show>
      <Show when={props.changes}>{(changes) => <DiffChanges changes={changes()} />}</Show>
    </span>
  )
}

function ToolCopyPathButton(props: { text?: string }) {
  const clipboard = useClipboard()
  const i18n = useI18n()
  const [copied, setCopied] = createSignal(false)
  let timer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => clearTimeout(timer))
  const copy = async (event: MouseEvent) => {
    event.stopPropagation()
    const path = props.text
    if (!path) return
    try {
      await Promise.resolve(clipboard.write(path))
    } catch {
      return
    }
    setCopied(true)
    clearTimeout(timer)
    timer = setTimeout(() => setCopied(false), 2000)
  }
  return (
    <Tooltip value={i18n.t(copied() ? "ui.message.copied" : "ui.message.copy")} placement="top" gutter={4}>
      <IconButton
        icon={copied() ? "check" : "copy"}
        size="small"
        variant="ghost"
        onMouseDown={(event) => event.preventDefault()}
        onClick={copy}
        aria-label={i18n.t("ui.message.copy")}
      />
    </Tooltip>
  )
}

// A drag selection ending over the path fires `click` on mouseup; do not
// treat that as an open request.
function isSelecting(): boolean {
  return (window.getSelection()?.toString().length ?? 0) > 0
}

function ToolFileMeta(props: { filePath?: string; changes?: DiffValue; fallback?: JSX.Element }) {
  const data = useData()
  const filename = () => getFilename(props.filePath ?? "")
  const open = data.openFile
    ? (event: MouseEvent) => {
        event.stopPropagation()
        if (isSelecting()) return
        if (props.filePath) data.openFile!(props.filePath)
      }
    : undefined
  return (
    <Show when={filename()} fallback={props.fallback}>
      {(name) => (
        <>
          <ToolMetaLine
            filename={name()}
            path={props.filePath?.includes("/") ? getDirectory(props.filePath!) : undefined}
            changes={props.changes}
            onClick={open}
          />
          <ToolCopyPathButton text={props.filePath} />
        </>
      )}
    </Show>
  )
}

function ToolChanges(props: { changes: DiffValue; slot?: string }) {
  return (
    <div data-slot={props.slot}>
      <DiffChanges changes={props.changes} />
    </div>
  )
}

function ToolDiffAction(props: { when: boolean; onClick: (e: MouseEvent) => void }) {
  const i18n = useI18n()
  return (
    <Show when={props.when}>
      <span data-slot="tool-trigger-actions">
        <Tooltip value={i18n.t("ui.messagePart.openInDiffViewer")} placement="top" gutter={4}>
          <IconButton
            icon="square-arrow-top-right"
            size="small"
            variant="ghost"
            onMouseDown={(e) => e.preventDefault()}
            onClick={props.onClick}
            aria-label={i18n.t("ui.messagePart.openInDiffViewer")}
          />
        </Tooltip>
      </span>
    </Show>
  )
}

// Webviews only load inline and https images; older generate_image parts carry blocked file:// URLs.
export function viewable(file: FilePart) {
  // MIME types and URL schemes are case-insensitive.
  const url = file.url.slice(0, 11).toLowerCase()
  return file.mime.toLowerCase().startsWith("image/") && (url.startsWith("data:image/") || url.startsWith("https://"))
}

/** Image thumbnails for tool attachments and model-generated images; click opens a preview. */
function ImageList(props: { files?: FilePart[] }) {
  const images = createMemo(() => (props.files ?? []).filter(viewable))
  return (
    <Show when={images().length > 0}>
      <ImageThumbs files={images()} />
    </Show>
  )
}

// Split from ImageList so the dialog context is only required when there is an image to preview.
function ImageThumbs(props: { files: FilePart[] }) {
  const i18n = useI18n()
  const dialog = useDialog()
  const preview = (url: string, alt?: string) => dialog.show(() => <ImagePreview src={url} alt={alt} />)
  return (
    <div data-slot="tool-read-images">
      <For each={props.files}>
        {(file) => (
          <div data-slot="tool-read-image" onClick={() => preview(file.url, file.filename)}>
            <img
              data-slot="tool-read-image-img"
              src={file.url}
              alt={file.filename ?? i18n.t("ui.message.attachment.alt")}
              loading="lazy"
              decoding="async"
            />
          </div>
        )}
      </For>
    </div>
  )
}

function ShellText(props: { text: string }) {
  return (
    <span data-component="shell-submessage">
      <span data-slot="basic-tool-tool-subtitle">
        <span data-slot="shell-submessage-value">{props.text}</span>
      </span>
    </span>
  )
}

ToolRegistry.register({
  name: "read",
  render(props) {
    const data = useData()
    const i18n = useI18n()
    const args: string[] = []
    if (props.input.offset) args.push("offset=" + props.input.offset)
    if (props.input.limit) args.push("limit=" + props.input.limit)
    const loaded = createMemo(() => {
      const value = props.metadata.loaded
      if (!value || !Array.isArray(value)) return []
      return value.filter((p): p is string => typeof p === "string")
    })
    const pending = createMemo(() => busy(props.status))
    // Read is high-frequency and low-risk, so details stay hidden unless the target was outside
    // the workspace, in which case the approval reason explains what looks like an "agent escape".
    const approval = useToolApproval()
    return (
      <>
        <BasicTool
          hideDetails={!approval()?.approval.outsideWorkspace}
          {...props}
          icon="glasses"
          trigger={
            <ToolTriggerRow
              title={i18n.t("ui.tool.read")}
              pending={pending()}
              subtitle={props.input.filePath ? getFilename(props.input.filePath) : ""}
              args={args}
              action={props.input.filePath ? <ToolCopyPathButton text={props.input.filePath} /> : undefined}
              onClick={
                data.openFile && props.input.filePath
                  ? (event) => {
                      event.stopPropagation()
                      if (isSelecting()) return
                      data.openFile!(props.input.filePath)
                    }
                  : undefined
              }
            />
          }
        />
        <For each={loaded()}>
          {(filepath) => (
            <ToolLoadedFile
              text={`${i18n.t("ui.tool.loaded")} ${relativizeProjectPath(filepath, data.directory)}`}
              onClick={data.openFile ? () => data.openFile!(filepath) : undefined}
            />
          )}
        </For>
        <ImageList files={props.attachments} />
      </>
    )
  },
})

ToolRegistry.register({
  name: "list",
  render(props) {
    const i18n = useI18n()
    const pending = createMemo(() => busy(props.status))
    return (
      <BasicTool
        {...props}
        icon="bullet-list"
        trigger={
          <ToolTriggerRow
            title={i18n.t("ui.tool.list")}
            pending={pending()}
            subtitle={getDirectory(props.input.path)}
          />
        }
      >
        <Show when={props.output}>
          {(output) => (
            <div data-component="tool-output" data-variant="preview" data-scrollable>
              <Markdown text={output()} />
            </div>
          )}
        </Show>
      </BasicTool>
    )
  },
})

ToolRegistry.register({
  name: "glob",
  render(props) {
    const i18n = useI18n()
    const pending = createMemo(() => busy(props.status))
    return (
      <BasicTool
        {...props}
        icon="magnifying-glass-menu"
        trigger={
          <ToolTriggerRow
            title={i18n.t("ui.tool.glob")}
            pending={pending()}
            subtitle={getDirectory(props.input.path)}
            args={props.input.pattern ? ["pattern=" + props.input.pattern] : []}
          />
        }
      >
        <Show when={props.output}>
          {(output) => (
            <div data-component="tool-output" data-variant="preview" data-scrollable>
              <Markdown text={output()} />
            </div>
          )}
        </Show>
      </BasicTool>
    )
  },
})

ToolRegistry.register({
  name: "grep",
  render(props) {
    const i18n = useI18n()
    const data = useData()
    const args: string[] = []
    if (props.input.pattern) args.push("pattern=" + props.input.pattern)
    if (props.input.include) args.push("include=" + props.input.include)
    const pending = createMemo(() => busy(props.status))
    return (
      <BasicTool
        {...props}
        icon="magnifying-glass-menu"
        trigger={
          <ToolTriggerRow
            title={i18n.t("ui.tool.grep")}
            pending={pending()}
            subtitle={relativizeProjectPath(props.input.path, data.directory)}
            args={args}
          />
        }
      >
        <Show when={props.output}>
          {(output) => (
            <div data-component="tool-output" data-variant="preview" data-scrollable>
              <Markdown text={output()} />
            </div>
          )}
        </Show>
      </BasicTool>
    )
  },
})

ToolRegistry.register({
  name: "webfetch",
  render(props) {
    const i18n = useI18n()
    const pending = createMemo(() => busy(props.status))
    const url = createMemo(() => {
      const value = props.input.url
      if (typeof value !== "string") return ""
      return value
    })
    return (
      <BasicTool
        hideDetails
        {...props}
        icon="window-cursor"
        trigger={
          <div data-slot="basic-tool-tool-info-structured">
            <div data-slot="basic-tool-tool-info-main">
              <span data-slot="basic-tool-tool-title">
                <TextShimmer text={i18n.t("ui.tool.webfetch")} active={pending()} />
              </span>
              <Show when={url()}>{(value) => <WebfetchMeta url={value()} />}</Show>
            </div>
          </div>
        }
      />
    )
  },
})

ToolRegistry.register({
  name: "websearch",
  render(props) {
    const i18n = useI18n()
    const query = createMemo(() => {
      const value = props.input.query
      if (typeof value !== "string") return ""
      return value
    })

    return (
      <BasicTool
        {...props}
        icon="window-cursor"
        trigger={{
          title: i18n.t("ui.tool.websearch"),
          subtitle: query(),
          subtitleClass: "exa-tool-query",
        }}
      >
        <ExaOutput output={props.output} />
      </BasicTool>
    )
  },
})

ToolRegistry.register({
  name: "codesearch",
  render(props) {
    const i18n = useI18n()
    const query = createMemo(() => {
      const value = props.input.query
      if (typeof value !== "string") return ""
      return value
    })

    return (
      <BasicTool
        {...props}
        icon="code"
        trigger={{
          title: i18n.t("ui.tool.codesearch"),
          subtitle: query(),
          subtitleClass: "exa-tool-query",
        }}
      >
        <ExaOutput output={props.output} />
      </BasicTool>
    )
  },
})

ToolRegistry.register({
  name: "task",
  render(props) {
    const data = useData()
    const i18n = useI18n()
    const childSessionId = () => props.metadata.sessionId as string | undefined
    const type = createMemo(() => {
      const raw = props.input.subagent_type
      if (typeof raw !== "string" || !raw) return undefined
      return raw[0]!.toUpperCase() + raw.slice(1)
    })
    const title = createMemo(() => agentTitle(i18n, type()))
    const description = createMemo(() => {
      const value = props.input.description
      if (typeof value === "string") return value
      return undefined
    })
    const running = createMemo(() => busy(props.status))

    const href = createMemo(() => {
      const sessionId = childSessionId()
      if (!sessionId) return

      const direct = data.sessionHref?.(sessionId)
      if (direct) return direct

      if (typeof window === "undefined") return
      const path = window.location.pathname
      const idx = path.indexOf("/session")
      if (idx === -1) return
      return `${path.slice(0, idx)}/session/${sessionId}`
    })

    const handleLinkClick = (e: MouseEvent) => {
      const sessionId = childSessionId()
      const url = href()
      if (!sessionId || !url) return

      e.stopPropagation()

      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return

      const nav = data.navigateToSession
      if (!nav || typeof window === "undefined") return

      e.preventDefault()
      const before = window.location.pathname + window.location.search + window.location.hash
      nav(sessionId)
      setTimeout(() => {
        const after = window.location.pathname + window.location.search + window.location.hash
        if (after === before) window.location.assign(url)
      }, 50)
    }

    const approvalLine = useToolApprovalLine()

    const trigger = () => (
      <div data-slot="basic-tool-tool-info-structured">
        <div data-slot="basic-tool-tool-info-main">
          <span data-slot="basic-tool-tool-title">
            <TextShimmer text={title()} active={running()} />
          </span>
          <Show when={description()}>
            <Switch>
              <Match when={href()}>
                {(url) => <TaskLink href={url()} text={description() ?? ""} onClick={handleLinkClick} />}
              </Match>
              <Match when={true}>
                <ToolText text={description() ?? ""} />
              </Match>
            </Switch>
          </Show>
          {/* Keep the auto-approve line attached to the subagent card instead of forcing a collapsible body. */}
          {approvalLine()}
        </div>
      </div>
    )

    return (
      <BasicTool
        hideDetails
        approvalPlacement="hidden"
        icon="task"
        iconNode={<AgentAvatar id={childSessionId() ?? ""} status={taskStatus(props.status)} />}
        status={props.status}
        trigger={trigger()}
        animated
      />
    )
  },
})

function BashCopyButton(props: { value: () => string; label: string }) {
  const i18n = useI18n()
  const [copied, setCopied] = createSignal(false)
  const handler = async () => {
    const text = props.value()
    if (!text) return
    await navigator.clipboard.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }
  return (
    <Tooltip value={copied() ? i18n.t("ui.message.copied") : i18n.t("ui.message.copy")} placement="bottom" gutter={4}>
      <IconButton
        icon={copied() ? "check" : "copy"}
        size="small"
        variant="ghost"
        onClick={handler}
        aria-label={props.label}
      />
    </Tooltip>
  )
}

// Streaming bash output is highlighted incrementally. Only the trailing lines
// that changed since the previous chunk are tokenized and patched into the
// existing highlighted block. Rebuilding the whole block on every chunk forced a
// full transcript re-layout per chunk, which dominated streaming cost.
const BASH_OUTPUT_LANG = "log"

let bashHighlighter: ReturnType<typeof getSharedHighlighter> | undefined

const loadBashHighlighter = () => {
  // Drop a rejected promise so a later chunk can retry instead of caching the failure.
  bashHighlighter ??= getSharedHighlighter({ themes: ["Kilo"], langs: [] }).catch((err) => {
    bashHighlighter = undefined
    throw err
  })
  return bashHighlighter
}

async function highlightBashFragment(text: string): Promise<string | undefined> {
  try {
    const highlighter = await loadBashHighlighter()
    if (!highlighter.getLoadedLanguages().includes(BASH_OUTPUT_LANG)) {
      await highlighter.loadLanguage(BASH_OUTPUT_LANG)
    }
    const html = highlighter.codeToHtml(text, { lang: BASH_OUTPUT_LANG, theme: "Kilo", tabindex: false })
    const probe = document.createElement("div")
    probe.innerHTML = html
    return probe.querySelector("code")?.innerHTML
  } catch (err) {
    console.warn("Bash output highlight failed", err)
    return undefined
  }
}

// A processed block is identified by the absence of `code[data-lang]`, the same
// way deferredHighlight's replacement drops it. This block is highlighted in
// place, so drop the marker once its spans are in.
function markBashHighlighted(container: HTMLElement) {
  container.querySelector("code")?.removeAttribute("data-lang")
}

function BashHighlightedOutput(props: {
  cmd: string
  output: string
  outputPath?: string
  active?: boolean
  running?: boolean
}) {
  const data = useData()
  const i18n = useI18n()
  const cmdState = { signal: { aborted: false } }
  let cmdRef: HTMLDivElement | undefined
  let outRef: HTMLDivElement | undefined
  let renderedLines: string[] = []
  let version = 0

  // Follow new output inside the box while the command runs. The box scrolls
  // independently of the transcript, so pinning it does not move the transcript.
  const autoScroll = createAutoScroll({ working: () => !!props.running })

  const bindOutput = (el: HTMLDivElement) => {
    outRef = el
    autoScroll.scrollRef(el)
    autoScroll.contentRef(el)
  }

  // Drop the first `count` line nodes with their trailing separators.
  const dropLeading = (code: Element, count: number) => {
    const first = code.children.item(count)
    const range = document.createRange()
    range.setStart(code, 0)
    if (first) range.setEndBefore(first)
    else if (code.lastChild) range.setEndAfter(code.lastChild)
    range.deleteContents()
  }

  // Drop line nodes from `start` to the end, each with its trailing separator.
  const dropTail = (code: Element, start: number) => {
    const first = code.children.item(start)
    if (!first || !code.lastChild) return
    const range = document.createRange()
    range.setStartBefore(first)
    range.setEndAfter(code.lastChild)
    range.deleteContents()
  }

  const paintOutput = async (container: HTMLDivElement, out: string, id: number) => {
    const lines = out.split("\n")
    // Without an existing block there is nothing to patch into, so highlight the
    // whole output instead of a tail fragment. `renderedLines` may still hold
    // lines from a block that was unmounted, and diffing against them would drop
    // the prefix.
    const plan = container.querySelector("code")
      ? bashLineUpdate(renderedLines, lines)
      : { start: 0, skip: false, shift: 0 }
    if (plan.skip) return
    const inner = await highlightBashFragment(lines.slice(plan.start).join("\n"))
    if (id !== version || !container.isConnected) return
    if (inner === undefined) {
      renderedLines = []
      container.innerHTML = `<pre data-slot="bash-pre"><code data-lang="log">${escapeHtml(out)}</code></pre>`
      markBashHighlighted(container)
      return
    }
    const code = container.querySelector("code")
    if (!code) {
      container.innerHTML = `<pre data-slot="bash-pre"><code data-lang="log">${inner}</code></pre>`
      markBashHighlighted(container)
      // Record only what was actually rendered. A later chunk then rebuilds the
      // missing prefix instead of patching lines that are not in the DOM.
      renderedLines = lines.slice(plan.start)
      return
    }
    if (plan.start === 0) {
      // Full render: drop everything, including a plain-text fallback block.
      code.textContent = ""
    } else {
      // A sliding tail window drops whole leading lines in one DOM operation.
      if (plan.shift > 0) dropLeading(code, plan.shift)
      if (code.children.length > plan.start) dropTail(code, plan.start)
    }
    const tail = code.lastChild
    const separator =
      code.childNodes.length > 0 && !(tail?.nodeType === Node.TEXT_NODE && tail.textContent === "\n") ? "\n" : ""
    code.insertAdjacentHTML("beforeend", separator + inner)
    renderedLines = lines
  }

  createEffect(() => {
    cmdState.signal.aborted = true
    if (!props.active) return
    const cmd = props.cmd
    if (!cmdRef || !cmd) return
    const signal = { aborted: false }
    cmdState.signal = signal
    cmdRef.innerHTML = `<pre data-slot="bash-pre"><code data-lang="shellscript">${escapeHtml(cmd)}</code></pre>`
    void deferredHighlight(cmdRef, undefined, signal)
  })

  createEffect(() => {
    const active = props.active
    const out = props.output
    const container = outRef
    if (!container) return
    if (!active || !out) {
      version++
      renderedLines = []
      if (!out) container.innerHTML = ""
      return
    }
    void paintOutput(container, out, ++version)
  })

  onCleanup(() => {
    cmdState.signal.aborted = true
    version++
  })

  const openInEditor = () => {
    // When output was truncated, open the full output file on disk
    if (props.outputPath && data.openFile) {
      data.openFile(props.outputPath)
      return
    }
    if (!data.openContent) return
    data.openContent(props.output, "log")
  }

  return (
    <div data-component="bash-output">
      <Show when={props.cmd}>
        <div data-slot="bash-terminal" data-kind="command">
          <div data-slot="bash-section" data-kind="command">
            <span data-slot="bash-prompt" aria-hidden="true">
              $
            </span>
            <div data-slot="bash-section-code" data-scrollable ref={cmdRef} />
            <div data-slot="bash-section-actions">
              <BashCopyButton value={() => props.cmd} label={i18n.t("ui.message.copy")} />
            </div>
          </div>
        </div>
      </Show>
      <Show when={props.output}>
        <div data-slot="bash-terminal" data-kind="output">
          <div data-slot="bash-section" data-kind="output">
            <div data-slot="bash-section-code" data-scrollable ref={bindOutput} />
            <div data-slot="bash-section-actions">
              <Show when={data.openContent || (props.outputPath && data.openFile)}>
                <Tooltip value={i18n.t("ui.messagePart.openInEditor")} placement="bottom" gutter={4}>
                  <IconButton
                    icon="square-arrow-top-right"
                    size="small"
                    variant="ghost"
                    onClick={openInEditor}
                    aria-label={i18n.t("ui.messagePart.openInEditor")}
                  />
                </Tooltip>
              </Show>
              <BashCopyButton value={() => props.output} label={i18n.t("ui.message.copy")} />
            </div>
          </div>
        </div>
      </Show>
    </div>
  )
}

ToolRegistry.register({
  name: "bash",
  render(props) {
    const i18n = useI18n()
    const pending = () => busy(props.status)
    const subtitle = () => props.input.description ?? props.metadata.description
    const key = () => toolOpenKey(props)
    const [open, setOpen] = createSignal(readToolOpen(key(), props.defaultOpen ?? true) ?? true)
    const [mounted, setMounted] = createSignal(open())

    // BasicTool's `initialOpen()` forces its own open state to true whenever
    // forceOpen is set, but that's an initial value, not a transition — if
    // it's already mounted open (e.g. after a virtualized remount), there's
    // no open/close change for `onOpenChange={setOpen}` below to fire, so
    // this local `open`/`mounted` pair (seeded independently from
    // readToolOpen) can stay stale and out of sync, leaving the accordion
    // visibly expanded with no output mounted inside it.
    createEffect(() => {
      if (open() || pending() || props.forceOpen) setMounted(true)
    })

    // also apply processCarriageReturns for Windows CLI tools
    const cmd = createMemo(() => {
      const value = props.input.command ?? props.metadata.command
      if (typeof value === "string") return value
      return ""
    })
    const rawOutput = createMemo(() => {
      if (typeof props.output === "string") return props.output
      if (typeof props.metadata.output === "string") return props.metadata.output
      return ""
    })
    const out = createMemo(() => processCarriageReturns(stripAnsi(rawOutput())))

    return (
      <BasicTool
        {...props}
        icon="console"
        hasDetails
        defaultOpen={props.defaultOpen ?? true}
        onOpenChange={setOpen}
        allowPendingToggle
        trigger={
          <div data-slot="basic-tool-tool-info-structured">
            <div data-slot="basic-tool-tool-info-main">
              <span data-slot="basic-tool-tool-title">
                <TextShimmer text={i18n.t("ui.tool.shell")} active={pending()} />
              </span>
              <Show when={subtitle()}>{(text) => <ShellText text={text()} />}</Show>
            </div>
          </div>
        }
      >
        <Show when={mounted()}>
          <BashHighlightedOutput
            cmd={cmd()}
            output={out()}
            outputPath={props.metadata.outputPath}
            active={open() || !!props.forceOpen}
            running={pending()}
          />
        </Show>
      </BasicTool>
    )
  },
})

ToolRegistry.register({
  name: "edit",
  render(props) {
    const data = useData()
    const i18n = useI18n()
    const fileComponent = useFileComponent()
    const diagnostics = createMemo(() => getDiagnostics(props.metadata.diagnostics, props.input.filePath))
    const path = createMemo(() => props.metadata?.filediff?.file || props.input.filePath || "")
    const pending = () => busy(props.status)
    // The host streams a provisional count from oldString/newString until the
    // permission ask returns the real filediff.
    const streamed = () => streamedChanges(props.metadata, pending())
    // A plain function, not `createMemo`: Solid evaluates a memo eagerly on
    // render, which parsed the patch with Pierre even while the card stayed
    // collapsed. This is only read when the deferred body mounts or the user
    // opens the diff viewer, so collapsed cards do no parse work.
    const view = () => {
      const diff = props.metadata?.filediff
      if (diff?.patch) return normalize(diff)
      // Pending state: tool-part metadata.filediff is written only after the
      // permission ask completes, so render from the tool input in the meantime.
      const before = props.input.oldString ?? ""
      const after = props.input.newString ?? ""
      if (!before && !after) return
      return normalize({
        file: diff?.file ?? path(),
        before,
        after,
        additions: diff?.additions ?? 0,
        deletions: diff?.deletions ?? 0,
      })
    }
    const canOpenDiff = () => {
      if (!data.openDiff || !path()) return false
      // Presence check instead of `view()` so the always-rendered trigger does
      // not parse the patch while the card stays collapsed.
      const diff = props.metadata?.filediff
      if (diff?.patch) return true
      return !!(props.input.oldString || props.input.newString)
    }
    const openDiff = () => {
      const v = view()
      if (!canOpenDiff() || !v) return
      data.openDiff!({
        file: path(),
        patch: v.patch,
        additions: v.additions,
        deletions: v.deletions,
      })
    }

    const handleOpenDiffClick = (e: MouseEvent) => {
      e.stopPropagation()
      openDiff()
    }

    return (
      <div data-component="edit-tool">
        <BasicTool
          {...props}
          revision={props.metadata?.filediff?.patch ?? props.input.newString}
          icon="code-lines"
          defer
          hasDetails
          trigger={
            <div data-component="edit-trigger">
              <div data-slot="message-part-title-area">
                <div data-slot="message-part-title">
                  <span data-slot="message-part-title-text">
                    <TextShimmer text={i18n.t("ui.messagePart.title.edit")} active={pending()} />
                  </span>
                  <ToolFileMeta filePath={props.input.filePath} changes={props.metadata.filediff ?? streamed()} />
                </div>
              </div>
              <ToolDiffAction when={canOpenDiff()} onClick={handleOpenDiffClick} />
            </div>
          }
        >
          <Show when={path()}>
            <ToolFileAccordion
              path={path()}
              actions={
                <Show when={!pending() && props.metadata.filediff}>{(diff) => <ToolChanges changes={diff()} />}</Show>
              }
            >
              <div data-component="edit-content">
                <Show when={view()}>
                  {(v) => (
                    <Dynamic component={fileComponent} mode="diff" hunkSeparators="simple" fileDiff={v().fileDiff} />
                  )}
                </Show>
              </div>
            </ToolFileAccordion>
          </Show>
          <DiagnosticsDisplay diagnostics={diagnostics()} />
        </BasicTool>
      </div>
    )
  },
})

ToolRegistry.register({
  name: "write",
  render(props) {
    const data = useData()
    const i18n = useI18n()
    const fileComponent = useFileComponent()
    const diagnostics = createMemo(() => getDiagnostics(props.metadata.diagnostics, props.input.filePath))
    const path = createMemo(() => props.input.filePath || "")
    const pending = () => busy(props.status)
    // While the model streams the file, the host sends a provisional count as
    // `metadata.streamChanges`, so the header counts up before the diff exists.
    const streamed = () => streamedChanges(props.metadata, pending())
    // A write that leaves the file as it was has an empty diff: show only the header.
    const unchanged = () => {
      const diff = props.metadata?.filediff
      return !pending() && !!diff && !diff.additions && !diff.deletions
    }
    // Lazy like the edit card: only parsed when the deferred body mounts or the
    // user opens the diff viewer, never while the card is collapsed.
    const view = () => {
      const diff = props.metadata?.filediff
      if (!diff?.patch) return
      return normalize(diff)
    }
    // Cheap presence check instead of `view()` so a collapsed card never
    // parses its patch with Pierre just to decide whether to show the button.
    const canOpenDiff = () => !!data.openDiff && !!props.input.filePath && !!props.metadata?.filediff?.patch
    const openDiff = () => {
      const v = view()
      if (!data.openDiff || !props.input.filePath || !v) return
      data.openDiff({
        file: props.metadata?.filediff?.file || props.input.filePath,
        patch: v.patch,
        additions: v.additions,
        deletions: v.deletions,
      })
    }

    const handleOpenDiffClick = (e: MouseEvent) => {
      e.stopPropagation()
      openDiff()
    }

    return (
      <div data-component="write-tool">
        <BasicTool
          {...props}
          revision={props.metadata?.filediff?.patch ?? props.input.content}
          icon="code-lines"
          defer
          hasDetails
          hideDetails={props.hideDetails || (unchanged() && !diagnostics().length)}
          trigger={
            <div data-component="write-trigger">
              <div data-slot="message-part-title-area">
                <div data-slot="message-part-title">
                  <span data-slot="message-part-title-text">
                    <TextShimmer text={i18n.t("ui.messagePart.title.write")} active={pending()} />
                  </span>
                  <ToolFileMeta
                    filePath={props.input.filePath}
                    changes={props.metadata.filediff ?? streamed()}
                    fallback={
                      // Some models stream the content before the file path.
                      <Show when={streamed()}>{(changes) => <ToolChanges changes={changes()} />}</Show>
                    }
                  />
                </div>
              </div>
              <ToolDiffAction when={canOpenDiff()} onClick={handleOpenDiffClick} />
            </div>
          }
        >
          <Show when={(props.input.content || view()) && path()}>
            <ToolFileAccordion
              path={path()}
              actions={
                <Show when={!pending() && props.metadata.filediff}>{(diff) => <ToolChanges changes={diff()} />}</Show>
              }
            >
              <div data-component="write-content">
                <Show
                  when={view()}
                  fallback={
                    <Dynamic
                      component={fileComponent}
                      mode="text"
                      file={{
                        name: props.input.filePath,
                        contents: props.input.content,
                        cacheKey: checksum(props.input.content),
                      }}
                      overflow="scroll"
                    />
                  }
                >
                  {(diff) => (
                    <Dynamic component={fileComponent} mode="diff" hunkSeparators="simple" fileDiff={diff().fileDiff} />
                  )}
                </Show>
              </div>
            </ToolFileAccordion>
          </Show>
          <DiagnosticsDisplay diagnostics={diagnostics()} />
        </BasicTool>
      </div>
    )
  },
})

interface ApplyPatchFile {
  filePath: string
  relativePath: string
  type: "add" | "update" | "delete" | "move"
  patch?: string
  diff: string
  additions: number
  deletions: number
  movePath?: string
}

const HUNK_MARKER = /^\s*@@/m

ToolRegistry.register({
  name: "apply_patch",
  render(props) {
    const data = useData()
    const i18n = useI18n()
    const fileComponent = useFileComponent()
    const files = createMemo(() => (props.metadata.files ?? []) as ApplyPatchFile[])
    const view = (file: ApplyPatchFile) => {
      const patch = file.patch ?? file.diff
      if (!patch) return
      const value = normalize({
        file: file.relativePath,
        patch,
        additions: file.additions,
        deletions: file.deletions,
      })
      // apply_patch can report a file whose payload is not a parsable unified
      // diff. Rendering it yields an empty "+0 -0" pane, so treat such a file
      // as having no preview instead of showing a blank diff.
      if (!value.fileDiff.hunks.length) return
      return value
    }
    const openAllDiff = () => {
      const diffs = files().flatMap((file) => {
        const diff = view(file)
        return diff
          ? [
              {
                file: file.relativePath,
                patch: diff.patch,
                status:
                  file.type === "add"
                    ? ("added" as const)
                    : file.type === "delete"
                      ? ("deleted" as const)
                      : ("modified" as const),
                additions:
                  file.type === "add" && diff.additions === 0
                    ? diff.fileDiff.hunks.reduce((sum, hunk) => sum + hunk.additionLines, 0)
                    : diff.additions,
                deletions:
                  file.type === "delete" && diff.deletions === 0
                    ? diff.fileDiff.hunks.reduce((sum, hunk) => sum + hunk.deletionLines, 0)
                    : diff.deletions,
              },
            ]
          : []
      })
      const first = diffs[0]
      if (!data.openDiff || !first) return
      data.openDiff(diffs.length === 1 ? first : { ...first, files: diffs })
    }
    // Cheap `@@` marker check: keeps the trigger hidden for unparsable patches
    // like the `view` guard did, without parsing every file while collapsed.
    const hasHunk = (file: ApplyPatchFile) => HUNK_MARKER.test(file.patch ?? file.diff ?? "")
    const allDiffAction = () => (
      <ToolDiffAction
        when={!!data.openDiff && files().some(hasHunk)}
        onClick={(e) => {
          e.stopPropagation()
          openAllDiff()
        }}
      />
    )
    const pending = createMemo(() => busy(props.status))
    // The host streams a provisional count from patchText until the parsed
    // files metadata arrives at completion.
    const streamed = () => streamedChanges(props.metadata, pending())
    // The aggregate count shows the parsed files once they exist, and the
    // provisional streamed count while the patch is still being generated.
    const triggerChanges = () => {
      const list = files()
      if (list.some((file) => file.additions > 0 || file.deletions > 0)) return list
      return streamed()
    }
    const single = createMemo(() => {
      const list = files()
      if (list.length !== 1) return
      return list[0]
    })
    const [expanded, setExpanded] = createSignal<string[]>([])
    let seeded = false
    createEffect(() => {
      const list = files()
      if (list.length === 0) return
      if (seeded) return
      seeded = true
      setExpanded(list.filter((f) => f.type !== "delete").map((f) => f.filePath))
    })
    // Deleted files start collapsed above. A generic forceOpen (still part of
    // this component's API) expands everything rather than nothing.
    createEffect(() => {
      if (!props.forceOpen) return
      setExpanded(files().map((f) => f.filePath))
    })
    const subtitle = createMemo(() => {
      const count = files().length
      if (count === 0) return ""
      return `${count} ${i18n.t(count > 1 ? "ui.common.file.other" : "ui.common.file.one")}`
    })

    return (
      <div data-component="apply-patch-tool">
        <BasicTool
          {...props}
          revision={props.input.patchText}
          icon="code-lines"
          defer
          hasDetails
          trigger={
            <div data-component={single() ? "edit-trigger" : "write-trigger"}>
              <div data-slot="message-part-title-area">
                <div data-slot="message-part-title">
                  <span data-slot="message-part-title-text">
                    <TextShimmer text={i18n.t("ui.tool.patch")} active={pending()} />
                  </span>
                  <Show when={single()}>
                    {(file) => (
                      <ToolFileMeta
                        filePath={file().relativePath}
                        changes={{ additions: file().additions, deletions: file().deletions }}
                      />
                    )}
                  </Show>
                  <Show when={!single() && subtitle()}>{(text) => <ToolText text={text()} />}</Show>
                  <Show when={!single() && triggerChanges()}>
                    {(changes) => <ToolChanges changes={changes()} slot="message-part-tool-changes" />}
                  </Show>
                </div>
              </div>
              {allDiffAction()}
            </div>
          }
        >
          <Show
            when={single()}
            fallback={
              <Show when={files().length > 0}>
                <Accordion
                  multiple
                  data-scope="apply-patch"
                  style={{ "--sticky-accordion-offset": "37px" }}
                  value={expanded()}
                  onChange={(value) => {
                    const next = Array.isArray(value) ? value : value ? [value] : []
                    setExpanded(next)
                  }}
                >
                  <For each={files()}>
                    {(file) => {
                      // Diff defers its own expensive render; mounting the container
                      // here avoids dropping the last item during batch expansion.
                      const active = createMemo(() => expanded().includes(file.filePath))

                      return (
                        <Accordion.Item value={file.filePath} data-type={file.type}>
                          <StickyAccordionHeader>
                            <Accordion.Trigger>
                              <div data-slot="apply-patch-trigger-content">
                                <div data-slot="apply-patch-file-info">
                                  <FileIcon node={{ path: file.relativePath, type: "file" }} />
                                  <div data-slot="apply-patch-file-name-container">
                                    <Show when={file.relativePath.includes("/")}>
                                      <span data-slot="apply-patch-directory">{`\u2066${getDirectory(file.relativePath)}\u2069`}</span>
                                    </Show>

                                    <span data-slot="apply-patch-filename">{getFilename(file.relativePath)}</span>
                                  </div>
                                </div>
                                <div data-slot="apply-patch-trigger-actions">
                                  <Switch>
                                    <Match when={file.type === "add"}>
                                      <span data-slot="apply-patch-change" data-type="added">
                                        {i18n.t("ui.patch.action.created")}
                                      </span>
                                    </Match>
                                    <Match when={file.type === "delete"}>
                                      <span data-slot="apply-patch-change" data-type="removed">
                                        {i18n.t("ui.patch.action.deleted")}
                                      </span>
                                    </Match>
                                    <Match when={file.type === "move"}>
                                      <span data-slot="apply-patch-change" data-type="modified">
                                        {i18n.t("ui.patch.action.moved")}
                                      </span>
                                    </Match>
                                    <Match when={true}>
                                      <DiffChanges changes={{ additions: file.additions, deletions: file.deletions }} />
                                    </Match>
                                  </Switch>
                                  <Icon name="chevron-grabber-vertical" size="small" />
                                </div>
                              </div>
                            </Accordion.Trigger>
                          </StickyAccordionHeader>
                          <Accordion.Content>
                            <Show when={active() && view(file)}>
                              {(diff) => (
                                <div data-component="apply-patch-file-diff">
                                  <Dynamic
                                    component={fileComponent}
                                    mode="diff"
                                    hunkSeparators="simple"
                                    fileDiff={diff().fileDiff}
                                  />
                                </div>
                              )}
                            </Show>
                          </Accordion.Content>
                        </Accordion.Item>
                      )
                    }}
                  </For>
                </Accordion>
              </Show>
            }
          >
            {(file) => (
              <ToolFileAccordion
                path={file().relativePath}
                actions={
                  <Switch>
                    <Match when={file().type === "add"}>
                      <span data-slot="apply-patch-change" data-type="added">
                        {i18n.t("ui.patch.action.created")}
                      </span>
                    </Match>
                    <Match when={file().type === "delete"}>
                      <span data-slot="apply-patch-change" data-type="removed">
                        {i18n.t("ui.patch.action.deleted")}
                      </span>
                    </Match>
                    <Match when={file().type === "move"}>
                      <span data-slot="apply-patch-change" data-type="modified">
                        {i18n.t("ui.patch.action.moved")}
                      </span>
                    </Match>
                    <Match when={true}>
                      <ToolChanges changes={{ additions: file().additions, deletions: file().deletions }} />
                    </Match>
                  </Switch>
                }
              >
                <Show when={view(file())}>
                  {(diff) => (
                    <div data-component="apply-patch-file-diff">
                      <Dynamic
                        component={fileComponent}
                        mode="diff"
                        hunkSeparators="simple"
                        fileDiff={diff().fileDiff}
                      />
                    </div>
                  )}
                </Show>
              </ToolFileAccordion>
            )}
          </Show>
        </BasicTool>
      </div>
    )
  },
})

function TodoCheckbox(props: { checked: boolean; done?: boolean; started?: boolean; children: JSX.Element }) {
  const id = createUniqueId()
  const state = () => (props.checked ? "" : undefined)
  return (
    <div
      role="group"
      data-component="checkbox"
      data-readonly=""
      data-checked={state()}
      data-done={props.done ? "" : undefined}
      data-started={props.started ? "" : undefined}
    >
      <input
        type="checkbox"
        id={`${id}-input`}
        data-slot="checkbox-checkbox-input"
        data-readonly=""
        data-checked={state()}
        checked={props.checked}
        readOnly
        aria-readonly="true"
        aria-labelledby={`${id}-label`}
        onChange={(event) => {
          event.currentTarget.checked = props.checked
        }}
      />
      <div data-slot="checkbox-checkbox-control" data-readonly="" data-checked={state()}>
        <Show when={props.checked}>
          <div data-slot="checkbox-checkbox-indicator" data-readonly="" data-checked="">
            <svg viewBox="0 0 12 12" fill="none" width="10" height="10" xmlns="http://www.w3.org/2000/svg">
              <path
                d="M3 7.17905L5.02703 8.85135L9 3.5"
                pathLength="1"
                stroke="currentColor"
                stroke-width="1.5"
                stroke-linecap="square"
              />
            </svg>
          </div>
        </Show>
      </div>
      <div data-slot="checkbox-checkbox-content">
        <label
          id={`${id}-label`}
          for={`${id}-input`}
          data-slot="checkbox-checkbox-label"
          data-readonly=""
          data-checked={state()}
        >
          {props.children}
        </label>
      </div>
    </div>
  )
}

ToolRegistry.register({
  name: "todowrite",
  render(props) {
    const i18n = useI18n()
    const view = createMemo(() => (isTodoView(props.metadata?.view) ? props.metadata.view : undefined))
    const todos = createMemo(() => {
      const meta = props.metadata?.todos
      if (Array.isArray(meta)) return meta

      const input = props.input.todos
      if (Array.isArray(input)) return input

      return []
    })
    const shown = createMemo(() => view()?.todos ?? todos())
    const pending = createMemo(() => busy(props.status))

    const subtitle = createMemo(() => {
      const list = todos()
      if (list.length === 0) return ""
      return `${list.filter((t: Todo) => t.status === "completed").length}/${list.length}`
    })

    return (
      <BasicTool
        {...props}
        defaultOpen
        approvalPlacement="hidden"
        icon="checklist"
        trigger={<ToolTriggerRow title={i18n.t("ui.tool.todos")} pending={pending()} subtitle={subtitle()} />}
      >
        <Show when={shown().length}>
          <div data-component="todos">
            <Show when={view()?.mode === "compact" && (view()?.hiddenBefore ?? 0) > 0}>
              <div data-slot="message-part-todo-hidden">{hiddenText("earlier", view()?.hiddenBefore ?? 0)}</div>
            </Show>
            <For each={shown()}>
              {(todo: TodoItem) => (
                <TodoCheckbox checked={todo.status === "completed"} done={todo.done} started={todo.started}>
                  <span
                    data-slot="message-part-todo-content"
                    data-completed={todo.status === "completed" ? "completed" : undefined}
                    data-changed={todo.changed ? "changed" : undefined}
                  >
                    {todo.content}
                  </span>
                </TodoCheckbox>
              )}
            </For>
            <Show when={view()?.mode === "compact" && (view()?.hiddenAfter ?? 0) > 0}>
              <div data-slot="message-part-todo-hidden">{hiddenText("later", view()?.hiddenAfter ?? 0)}</div>
            </Show>
          </div>
        </Show>
      </BasicTool>
    )
  },
})

function isTodoView(value: unknown): value is TodoView {
  if (!value || typeof value !== "object") return false
  const view = value as TodoView
  return Array.isArray(view.todos)
}

function hiddenText(dir: "earlier" | "later", count: number) {
  const noun = count === 1 ? "to-do" : "to-dos"
  return `${count} ${dir} ${noun} hidden`
}

ToolRegistry.register({
  name: "question",
  render(props) {
    const i18n = useI18n()
    const questions = createMemo(() => (props.input.questions ?? []) as QuestionInfo[])
    const answers = createMemo(() => (props.metadata.answers ?? []) as QuestionAnswer[])
    const dismissed = createMemo(() => props.metadata.dismissed === true || props.status === "error")
    const completed = createMemo(() => answers().length > 0)
    const pending = createMemo(() => busy(props.status))
    const hasContent = createMemo(() => completed() || dismissed())

    const subtitle = createMemo(() => {
      const count = questions().length
      if (count === 0) return ""
      if (dismissed()) return i18n.t("ui.question.subtitle.dismissed", { count })
      if (completed()) return i18n.t("ui.question.subtitle.answered", { count })
      return `${count} ${i18n.t(count > 1 ? "ui.common.question.other" : "ui.common.question.one")}`
    })

    return (
      <BasicTool
        {...props}
        defaultOpen={completed() && !dismissed()}
        icon="bubble-5"
        trigger={<ToolTriggerRow title={i18n.t("ui.tool.questions")} pending={pending()} subtitle={subtitle()} />}
      >
        <Show when={hasContent()}>
          <div data-component="question-answers" data-dismissed={dismissed() ? "" : undefined}>
            <For each={questions()}>
              {(q, i) => {
                const answer = () => answers()[i()] ?? []
                const answerText = () => {
                  if (dismissed()) return i18n.t("ui.question.answer.dismissed")
                  return answer().join(", ") || i18n.t("ui.question.answer.none")
                }
                return (
                  <div data-slot="question-answer-item">
                    <div data-slot="question-text">{q.question}</div>
                    <div data-slot="answer-text">{answerText()}</div>
                  </div>
                )
              }}
            </For>
          </div>
        </Show>
      </BasicTool>
    )
  },
})

ToolRegistry.register({
  name: "skill",
  render(props) {
    const i18n = useI18n()
    const pending = createMemo(() => busy(props.status))
    const name = createMemo(() => {
      const value = props.input.name || props.metadata.name
      if (typeof value === "string") return value
    })
    return (
      <BasicTool
        hideDetails
        icon="brain"
        status={props.status}
        trigger={<ToolTriggerRow title={i18n.t("ui.tool.skill")} pending={pending()} subtitle={name()} />}
        animated
      />
    )
  },
})

import { ChartTool } from "./chart"
ToolRegistry.register({
  name: "chart",
  render: ChartTool,
})
