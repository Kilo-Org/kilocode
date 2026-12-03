import type { SessionMessage } from "@opencode/schema/session-message"
import { Option, Schema } from "effect"
import path from "node:path"

const MAX_PROMPT_SUMMARY_CHARS = 120

const SessionHunkProvenance = Schema.Struct({
  kind: Schema.Literal("session"),
  promptIndex: Schema.Int,
  promptId: Schema.String,
  promptSummary: Schema.String,
  tool: Schema.String,
  matchedLines: Schema.Int,
}).annotate({ identifier: "ChangeGraph.SessionHunkProvenance" })

const ManualHunkProvenance = Schema.Struct({
  kind: Schema.Literal("manual"),
}).annotate({ identifier: "ChangeGraph.ManualHunkProvenance" })

export const HunkProvenance = Schema.Union([SessionHunkProvenance, ManualHunkProvenance]).pipe(
  Schema.toTaggedUnion("kind"),
  Schema.annotate({ identifier: "ChangeGraph.HunkProvenance" }),
)
export type HunkProvenance = typeof HunkProvenance.Type

const FileToolCall = Schema.Union([
  Schema.Struct({
    name: Schema.Literal("edit"),
    input: Schema.Struct({ filePath: Schema.String, newString: Schema.String }),
  }),
  Schema.Struct({
    name: Schema.Literal("write"),
    input: Schema.Struct({ filePath: Schema.String, content: Schema.String }),
  }),
  Schema.Struct({
    name: Schema.Literal("multiedit"),
    input: Schema.Struct({ filePath: Schema.String, edits: Schema.Array(Schema.Struct({ newString: Schema.String })) }),
  }),
  Schema.Struct({
    name: Schema.Literal("apply_patch"),
    input: Schema.Struct({ patchText: Schema.String }),
  }),
]).pipe(Schema.toTaggedUnion("name"))

const decodeFileToolCall = Schema.decodeUnknownOption(FileToolCall)

type PromptRef = {
  readonly promptIndex: number
  readonly promptId: string
  readonly promptSummary: string
}

type LineTouch = PromptRef & { readonly tool: string }

/**
 * Layer 2: lazily derives hunk-level provenance from `ctx.session.context({ sessionID })` messages.
 * Matches completed edit/write/patch tool calls to final diff hunks via `(relativeFile, hash(trimmedAddedLine))`
 * so attribution survives line-number shifts across multiple edits. Returns an empty map when no session
 * messages are available (CI, PRs, fresh checkouts), preserving strict progressive enhancement.
 */
export function deriveSessionProvenance(input: {
  readonly messages: readonly SessionMessage.Info[]
  readonly hunks: readonly { readonly id: string; readonly file: string; readonly added: readonly string[] }[]
  readonly directory: string
}): Record<string, HunkProvenance> {
  const userPrompts = input.messages.filter((msg) => msg.type === "user" && !isReviewCommandText(msg.text))
  if (userPrompts.length === 0 || input.hunks.length === 0) return {}

  const lineIndex = new Map<string, Map<string, LineTouch>>()
  const fileFallback = new Map<string, LineTouch>()
  let currentPrompt: PromptRef | undefined
  let promptIndex = 0

  for (const msg of input.messages) {
    switch (msg.type) {
      case "user":
        if (isReviewCommandText(msg.text)) break
        promptIndex += 1
        currentPrompt = {
          promptIndex,
          promptId: msg.id,
          promptSummary: summarizePrompt(msg.text),
        }
        break
      case "assistant":
        if (currentPrompt) indexAssistantMessage(msg, currentPrompt, input.directory, lineIndex, fileFallback)
        break
      case "agent-switched":
      case "model-switched":
      case "location-switched":
      case "synthetic":
      case "system":
      case "skill":
      case "shell":
      case "compaction":
      case "idle":
        break
      default: {
        const _: never = msg
        throw new Error(`Unhandled session message type: ${JSON.stringify(_)}`)
      }
    }
  }

  const provenance: Record<string, HunkProvenance> = {}
  for (const hunk of input.hunks) {
    provenance[hunk.id] = matchHunkProvenance(hunk, lineIndex, fileFallback)
  }
  return provenance
}

function indexAssistantMessage(
  msg: Extract<SessionMessage.Info, { readonly type: "assistant" }>,
  prompt: PromptRef,
  directory: string,
  lineIndex: Map<string, Map<string, LineTouch>>,
  fileFallback: Map<string, LineTouch>,
) {
  for (const part of msg.content) {
    switch (part.type) {
      case "tool":
        indexToolPart(part, prompt, directory, lineIndex, fileFallback)
        break
      case "text":
      case "reasoning":
        break
      default: {
        const _: never = part
        throw new Error(`Unhandled assistant content type: ${JSON.stringify(_)}`)
      }
    }
  }

  for (const rel of msg.snapshot?.files ?? []) {
    const normalized = normalizeRelative(rel, directory)
    // Snapshot files only act as a fallback when no explicit edit/write tool recorded the file.
    if (!fileFallback.has(normalized)) fileFallback.set(normalized, { ...prompt, tool: "snapshot" })
  }
}

function indexToolPart(
  part: Extract<SessionMessage.AssistantContent, { readonly type: "tool" }>,
  prompt: PromptRef,
  directory: string,
  lineIndex: Map<string, Map<string, LineTouch>>,
  fileFallback: Map<string, LineTouch>,
) {
  switch (part.state.status) {
    case "completed": {
      const touches = extractToolLineTouches(part.name, part.state.input, directory)
      for (const touch of touches) {
        const perFile = lineIndex.get(touch.file) ?? new Map<string, LineTouch>()
        for (const line of touch.lines) {
          const hash = hashLine(line)
          if (hash) perFile.set(hash, { ...prompt, tool: part.name })
        }
        lineIndex.set(touch.file, perFile)
        // Latest tool touch wins for deletion-only / line-hash-miss fallbacks (matches lineIndex last-write-wins).
        fileFallback.set(touch.file, { ...prompt, tool: part.name })
      }
      return
    }
    case "streaming":
    case "running":
    case "error":
      return
    default: {
      const _: never = part.state
      throw new Error(`Unhandled tool state status: ${JSON.stringify(_)}`)
    }
  }
}

function extractToolLineTouches(
  toolName: string,
  input: Readonly<Record<string, unknown>>,
  directory: string,
): { readonly file: string; readonly lines: readonly string[] }[] {
  const decoded = decodeFileToolCall({ name: toolName.toLowerCase(), input })
  if (Option.isNone(decoded)) return []
  const call = decoded.value
  switch (call.name) {
    case "edit":
      return [{ file: normalizeRelative(call.input.filePath, directory), lines: call.input.newString.split("\n") }]
    case "write":
      return [{ file: normalizeRelative(call.input.filePath, directory), lines: call.input.content.split("\n") }]
    case "multiedit":
      return [
        {
          file: normalizeRelative(call.input.filePath, directory),
          lines: call.input.edits.flatMap((e) => e.newString.split("\n")),
        },
      ]
    case "apply_patch":
      return parseApplyPatchTouches(call.input.patchText, directory)
    default: {
      const _: never = call
      throw new Error(`Unhandled file tool call: ${JSON.stringify(_)}`)
    }
  }
}

function parseApplyPatchTouches(patchText: string, directory: string) {
  const touches: { file: string; lines: string[] }[] = []
  let current: { file: string; lines: string[] } | undefined
  for (const line of patchText.split("\n")) {
    const header = line.match(/^\*\*\* (?:Update|Add) File:\s*(.+)$/)
    if (header?.[1]) {
      current = { file: normalizeRelative(header[1].trim(), directory), lines: [] }
      touches.push(current)
      continue
    }
    if (current && line.startsWith("+") && !line.startsWith("+++")) {
      current.lines.push(line.slice(1))
    }
  }
  return touches
}

function matchHunkProvenance(
  hunk: { readonly file: string; readonly added: readonly string[] },
  lineIndex: ReadonlyMap<string, ReadonlyMap<string, LineTouch>>,
  fileFallback: ReadonlyMap<string, LineTouch>,
): HunkProvenance {
  const perFile = lineIndex.get(hunk.file)
  if (perFile) {
    const counts = new Map<number, { touch: LineTouch; count: number }>()
    for (const line of hunk.added) {
      const hash = hashLine(line)
      if (!hash) continue
      const hit = perFile.get(hash)
      if (!hit) continue
      const existing = counts.get(hit.promptIndex)
      counts.set(hit.promptIndex, { touch: hit, count: (existing?.count ?? 0) + 1 })
    }
    const winner = [...counts.values()].sort((a, b) => b.count - a.count || b.touch.promptIndex - a.touch.promptIndex)[0]
    if (winner) {
      return {
        kind: "session",
        promptIndex: winner.touch.promptIndex,
        promptId: winner.touch.promptId,
        promptSummary: winner.touch.promptSummary,
        tool: winner.touch.tool,
        matchedLines: winner.count,
      }
    }
  }

  const fallback = fileFallback.get(hunk.file)
  if (fallback) {
    return {
      kind: "session",
      promptIndex: fallback.promptIndex,
      promptId: fallback.promptId,
      promptSummary: fallback.promptSummary,
      tool: fallback.tool,
      matchedLines: 0,
    }
  }

  return { kind: "manual" }
}

function normalizeRelative(filePath: string, directory: string) {
  const rel = path.isAbsolute(filePath) ? path.relative(directory, filePath) : filePath
  return rel.replaceAll("\\", "/").replace(/^\.\//, "")
}

function hashLine(line: string): string | undefined {
  const trimmed = line.trim()
  if (trimmed.length < 3) return undefined
  return Bun.hash(trimmed).toString(16)
}

function summarizePrompt(text: string) {
  const single = text.replace(/\s+/g, " ").trim()
  if (single.length <= MAX_PROMPT_SUMMARY_CHARS) return single
  return `${single.slice(0, MAX_PROMPT_SUMMARY_CHARS - 3)}...`
}

function isReviewCommandText(text: string) {
  return text.trimStart().startsWith("/review")
}
