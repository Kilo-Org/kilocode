export * as RecapGenerate from "./generate"

import type { Session } from "@opencode/schema/session"
import type { KiloRecapRpc } from "@opencode/schema/kilocode/recap"
import type { Model } from "@opencode/schema/model"
import type { SessionMessage } from "@opencode/schema/session-message"
import { Cause, Duration, Effect, Option } from "effect"

export const DEFAULT_AWAY_MS = 30 * 60_000
export const DEFAULT_MIN_TURNS = 3
export const MAX_CHARS = 160
export const MAX_TRANSCRIPT_CHARS = 14_000
const MAX_ANCHOR_CHARS = 3_500
const MAX_COMPACTION_CHARS = 3_000
const MAX_RECENT_MESSAGES = 30
const MAX_USER_CHARS = 1_500
const MAX_ASSISTANT_TEXT_CHARS = 1_500
const MAX_TOOL_CHARS = 220
const MAX_TOOLS_PER_MESSAGE = 6
const TIMEOUT = Duration.seconds(20)
const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" })

export const PROMPT = [
  "Write a brief orientation recap for a user returning to this session after stepping away (do not continue the conversation or ask the user questions).",
  `Write one complete, plain sentence of about 10–14 words, at most ${MAX_CHARS} characters. End with sentence punctuation, never an ellipsis.`,
  "No markdown, bullets, headings, or introductory phrases.",
  "Start by stating the high-level task — what the user is building, fixing, or investigating, not low-level implementation details.",
  "Then state the concrete next step or where things paused. Skip status reports, file lists, and commit recaps.",
].join(" ")

export interface Settings extends KiloRecapRpc.Settings {
  readonly awayMs: number
  readonly minTurns: number
}

export interface Runtime {
  readonly model: (sessionModel?: Model.Ref) => Effect.Effect<Model.Ref | undefined>
  readonly text: (input: {
    readonly prompt: string
    readonly system: string
    readonly sessionID: Session.ID
    readonly model?: Model.Ref
  }) => Effect.Effect<string, unknown>
}

export function resolveSettings(
  config: KiloRecapRpc.ConfigObject & { source?: KiloRecapRpc.Settings["source"] },
  env: Readonly<Record<string, string | undefined>> = {},
): Settings {
  const raw = env.KILO_SESSION_RECAP?.trim().toLowerCase()
  const override =
    raw === "0" || raw === "false"
      ? false
      : raw === "1" || raw === "true"
        ? true
        : undefined
  const awayMs =
    typeof config.away_minutes === "number" && Number.isFinite(config.away_minutes) && config.away_minutes > 0
      ? Math.round(config.away_minutes * 60_000)
      : DEFAULT_AWAY_MS
  const minTurns =
    typeof config.min_turns === "number" && Number.isFinite(config.min_turns) && config.min_turns >= 1
      ? Math.floor(config.min_turns)
      : DEFAULT_MIN_TURNS
  return {
    enabled: override ?? config.enabled ?? true,
    source: override === undefined ? (config.source ?? "default") : "environment",
    awayMs,
    minTurns,
  }
}

function isCompletedCompaction(
  message: SessionMessage.Info,
): message is SessionMessage.CompactionCompleted {
  return message.type === "compaction" && message.status === "completed"
}

/** A session with an assistant reply or a completed compaction has something worth recapping. */
export function hasConversation(messages: ReadonlyArray<SessionMessage.Info>) {
  return messages.some((message) => message.type === "assistant" || isCompletedCompaction(message))
}

/** Count completed user prompts in the active session context (excluding synthetic/system markers). */
export function turnCount(messages: ReadonlyArray<SessionMessage.Info>) {
  return messages.filter((message) => message.type === "user").length
}

/** A compacted session already has substantial history even if few turns occurred since compaction. */
export function hasEnoughHistory(messages: ReadonlyArray<SessionMessage.Info>, minTurns: number) {
  return messages.some(isCompletedCompaction) || turnCount(messages) >= minTurns
}

/** Latest conversation or compaction message ID, so non-conversation markers do not invalidate a recap. */
export function cursor(messages: ReadonlyArray<SessionMessage.Info>): string | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (!message) continue
    if (message.type === "user" || message.type === "assistant" || isCompletedCompaction(message)) return message.id
  }
  return undefined
}

/**
 * Renders a strictly bounded transcript for short, very long, tool-heavy, and compacted sessions:
 * preserves earlier context (compaction summary and earlier user goals) at the top, and packs
 * complete recent turns newest-first within MAX_TRANSCRIPT_CHARS.
 */
export function renderTranscript(messages: ReadonlyArray<SessionMessage.Info>) {
  const conversation = messages.filter((message) => message.type === "user" || message.type === "assistant")
  const recentStart = Math.max(0, conversation.length - MAX_RECENT_MESSAGES)
  const anchor = buildAnchor(messages, conversation, recentStart)
  const tailBudget = Math.max(2_000, MAX_TRANSCRIPT_CHARS - (anchor ? anchor.length + 2 : 0))
  const tail = buildTail(conversation.slice(recentStart), tailBudget)
  const joined = [anchor, tail].filter(Boolean).join("\n\n").trim()
  return joined.length > MAX_TRANSCRIPT_CHARS ? clip(joined, MAX_TRANSCRIPT_CHARS) : joined
}

function buildAnchor(
  messages: ReadonlyArray<SessionMessage.Info>,
  conversation: ReadonlyArray<SessionMessage.Info>,
  recentStart: number,
) {
  const parts: string[] = []
  const compaction = messages.findLast(isCompletedCompaction)
  const summary = compaction?.summary.trim()
  if (summary) parts.push(`Earlier session summary (compacted): ${clip(summary, MAX_COMPACTION_CHARS)}`)

  const earlierUsers = conversation
    .slice(0, recentStart)
    .filter((message): message is SessionMessage.User => message.type === "user")
    .map((message) => message.text.trim())
    .filter(Boolean)

  if (earlierUsers.length > 0 && !summary) {
    parts.push(`Original user request: ${clip(earlierUsers[0]!, 800)}`)
    const pivots = earlierUsers.slice(1).slice(-2)
    for (const pivot of pivots) parts.push(`Earlier user update: ${clip(pivot, 300)}`)
  }

  return clip(parts.join("\n\n"), MAX_ANCHOR_CHARS)
}

function buildTail(recent: ReadonlyArray<SessionMessage.Info>, budget: number) {
  const formatted = recent.flatMap(formatMessage)
  if (formatted.length === 0) return ""
  const kept: string[] = []
  let used = 0
  for (let index = formatted.length - 1; index >= 0; index--) {
    const entry = formatted[index]!
    const separator = kept.length > 0 ? 2 : 0
    if (used + separator + entry.length > budget) {
      if (kept.length === 0) kept.push(clip(entry, budget))
      break
    }
    kept.push(entry)
    used += separator + entry.length
  }
  return kept.reverse().join("\n\n")
}

function formatMessage(message: SessionMessage.Info): string[] {
  if (message.type === "user") {
    const text = message.text.trim()
    return text ? [`User: ${clip(text, MAX_USER_CHARS)}`] : []
  }
  if (message.type !== "assistant") return []
  const texts = message.content.flatMap((part) => {
    if (part.type !== "text") return []
    const text = part.text.trim()
    return text ? [clipBalanced(text, MAX_ASSISTANT_TEXT_CHARS)] : []
  })
  const tools = message.content.filter((part): part is SessionMessage.AssistantTool => part.type === "tool")
  const toolLines = tools.slice(-MAX_TOOLS_PER_MESSAGE).map(formatTool)
  if (tools.length > MAX_TOOLS_PER_MESSAGE) {
    toolLines.unshift(`[… ${tools.length - MAX_TOOLS_PER_MESSAGE} earlier tool calls omitted]`)
  }
  const combined = [...texts, ...toolLines]
  return combined.length ? [`Assistant: ${combined.join("\n")}`] : []
}

function formatTool(part: SessionMessage.AssistantTool) {
  const input = summarizeToolInput(part.state.input)
  const output = summarizeToolOutput(part.state)
  const summary = output ? `[tool ${part.name}] ${input} -> ${output}` : `[tool ${part.name}] ${input}`
  return clip(summary, MAX_TOOL_CHARS)
}

function summarizeToolInput(input: unknown) {
  if (typeof input === "string") return clip(input.replace(/\s+/g, " "), 100)
  if (!input || typeof input !== "object") return ""
  const record = input as Record<string, unknown>
  const hintKeys = ["path", "filePath", "command", "pattern", "query", "url", "description"]
  const hints = hintKeys.flatMap((key) => {
    const value = record[key]
    return typeof value === "string" && value.trim() ? [`${key}=${clip(value.replace(/\s+/g, " "), 80)}`] : []
  })
  if (hints.length > 0) return hints.slice(0, 2).join(" ")
  return Object.keys(record).slice(0, 4).join(", ")
}

function summarizeToolOutput(state: SessionMessage.AssistantTool["state"]) {
  if (state.status !== "completed" && state.status !== "error") return ""
  const first = (state.content ?? []).find((content) => content.type === "text")
  if (!first || first.type !== "text") return state.status === "error" ? state.error.message : ""
  return clip(first.text.replace(/\s+/g, " ").trim(), 120)
}

function clip(text: string, max: number) {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** Keeps both the opening summary and closing conclusion of very long assistant responses. */
function clipBalanced(text: string, max: number) {
  if (text.length <= max) return text
  const head = Math.floor(max * 0.45)
  const tail = max - head - 5
  return `${text.slice(0, head)} … ${text.slice(-tail)}`
}

/** Keep the opening sentence only when it fits in full. */
export function clean(raw: string) {
  const stripped = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:recap|summary)\s*:\s*/i, "")
    .trim()
  const sentence = sentences.segment(stripped).containing(0)?.segment.trim()
  if (!sentence || sentence.length > MAX_CHARS || /…|\.{3}/u.test(sentence)) return null
  return /\p{Sentence_Terminal}[\p{Pe}\p{Pf}"']*$/u.test(sentence) ? sentence : null
}

export const generate = Effect.fn("RecapGenerate.generate")(function* (
  input: {
    readonly sessionID: Session.ID
    readonly messages: ReadonlyArray<SessionMessage.Info>
    readonly sessionModel?: Model.Ref
    readonly timeout?: Duration.Duration
  },
  runtime: Runtime,
) {
  const transcript = renderTranscript(input.messages)
  if (!transcript) return null
  const model = yield* runtime.model(input.sessionModel).pipe(Effect.orElseSucceed(() => undefined))
  const text = yield* runtime
    .text({
      system: PROMPT,
      sessionID: input.sessionID,
      prompt: `Recent session conversation (oldest to newest):\n\n${transcript}`,
      ...(model ? { model } : {}),
    })
    .pipe(
      Effect.map(Option.some),
      Effect.timeoutOrElse({
        duration: input.timeout ?? TIMEOUT,
        orElse: () => Effect.succeed(Option.none<string>()),
      }),
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.logWarning("session recap generation failed", { cause }).pipe(
              Effect.as(Option.none<string>()),
            ),
      ),
    )
  if (Option.isNone(text)) return null
  return clean(text.value)
})
