import type { SessionMessage } from "@opencode/schema/session-message"
import { Input as EditToolInput } from "@opencode/core/tool/plugin/edit"
import { Input as PatchToolInput } from "@opencode/core/tool/plugin/patch"
import { Input as WriteToolInput } from "@opencode/core/tool/plugin/write"
import { Patch } from "@opencode/util/patch"
import { Option, Result, Schema } from "effect"
import path from "node:path"
import { AUTO_REVIEW_CYCLE_MARKER, REVIEW_SCOPE_MARKER } from "./prompt-safety"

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
  Schema.Struct({ name: Schema.Literal("edit"), input: EditToolInput }),
  Schema.Struct({ name: Schema.Literal("write"), input: WriteToolInput }),
  Schema.Struct({ name: Schema.Literal("patch"), input: PatchToolInput }),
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
export type ProvenanceMessage = SessionMessage.Info | SessionMessage.MediaInfo

export function deriveSessionProvenance(input: {
  readonly messages: readonly ProvenanceMessage[]
  readonly hunks: readonly { readonly id: string; readonly file: string; readonly added: readonly string[] }[]
  readonly directory: string
  readonly sessionDirectory?: string
}): Record<string, HunkProvenance> {
  const userPrompts = input.messages.filter((msg) => msg.type === "user" && !isReviewPrompt(msg.text))
  if (userPrompts.length === 0 || input.hunks.length === 0) return {}

  const lineIndex = new Map<string, Map<string, LineTouch>>()
  const fileFallback = new Map<string, LineTouch>()
  const directories = {
    root: input.directory,
    session: input.sessionDirectory ?? input.directory,
  }
  let currentPrompt: PromptRef | undefined
  let promptIndex = 0

  for (const msg of input.messages) {
    switch (msg.type) {
      case "user":
        if (isReviewPrompt(msg.text)) break
        promptIndex += 1
        currentPrompt = {
          promptIndex,
          promptId: msg.id,
          promptSummary: summarizePrompt(msg.text),
        }
        break
      case "assistant":
        if (currentPrompt) indexAssistantMessage(msg, currentPrompt, directories, lineIndex, fileFallback)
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

/**
 * Extracts repository-relative file paths touched by completed assistant file-edit tools (or snapshots)
 * since the latest human prompt or synthetic auto-review fix directive, so `/autoreview` reviews only files
 * changed during the current execution (and Cycle 2 only re-reviews files edited by Cycle 1's autofix).
 */
export function extractCurrentTurnTouchedFiles(input: {
  readonly messages: readonly ProvenanceMessage[]
  readonly directory: string
  readonly sessionDirectory?: string
}): Set<string> {
  const startIdx = findLatestTouchStartIndex(input.messages)
  if (startIdx === -1) return new Set()

  const touched = new Set<string>()
  const directories = {
    root: input.directory,
    session: input.sessionDirectory ?? input.directory,
  }
  for (let i = startIdx; i < input.messages.length; i++) {
    const msg = input.messages[i]!
    if (msg.type === "assistant") collectAssistantTouchedFiles(msg, directories, touched)
  }
  return touched
}

function findLatestTouchStartIndex(messages: readonly ProvenanceMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]!
    if (msg.type === "synthetic" && isAutoReviewText(msg.text)) return i + 1
    if (msg.type === "user" && !isReviewPrompt(msg.text)) {
      return findTurnStartIndex(messages, i)
    }
  }
  return -1
}

function findTurnStartIndex(messages: readonly ProvenanceMessage[], latestHumanIdx: number): number {
  for (let i = latestHumanIdx - 1; i >= 0; i--) {
    if (messages[i]!.type === "idle") return i + 1
  }
  return latestHumanIdx + 1
}

type ReviewDirectories = { readonly root: string; readonly session: string }

function collectAssistantTouchedFiles(
  msg: Extract<ProvenanceMessage, { readonly type: "assistant" }>,
  directories: ReviewDirectories,
  touched: Set<string>,
) {
  for (const part of msg.content) {
    switch (part.type) {
      case "tool":
        switch (part.state.status) {
          case "completed":
            for (const touch of extractToolLineTouches(part.name, part.state.input, directories)) {
              touched.add(touch.file)
            }
            break
          case "streaming":
          case "running":
          case "error":
            break
          default: {
            const _: never = part.state
            throw new Error(`Unhandled tool state status: ${JSON.stringify(_)}`)
          }
        }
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
    const file = repoRelative(rel, directories.root, directories.root)
    if (file) touched.add(file)
  }
}

function indexAssistantMessage(
  msg: Extract<ProvenanceMessage, { readonly type: "assistant" }>,
  prompt: PromptRef,
  directories: ReviewDirectories,
  lineIndex: Map<string, Map<string, LineTouch>>,
  fileFallback: Map<string, LineTouch>,
) {
  for (const part of msg.content) {
    switch (part.type) {
      case "tool":
        indexToolPart(part, prompt, directories, lineIndex, fileFallback)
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
    const normalized = repoRelative(rel, directories.root, directories.root)
    // Snapshot files only act as a fallback when no explicit edit/write tool recorded the file.
    if (normalized && !fileFallback.has(normalized)) fileFallback.set(normalized, { ...prompt, tool: "snapshot" })
  }
}

function indexToolPart(
  part: Extract<SessionMessage.AssistantContent, { readonly type: "tool" }>,
  prompt: PromptRef,
  directories: ReviewDirectories,
  lineIndex: Map<string, Map<string, LineTouch>>,
  fileFallback: Map<string, LineTouch>,
) {
  switch (part.state.status) {
    case "completed": {
      const touches = extractToolLineTouches(part.name, part.state.input, directories)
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
  directories: ReviewDirectories,
): { readonly file: string; readonly lines: readonly string[] }[] {
  const decoded = decodeFileToolCall({ name: toolName.toLowerCase(), input })
  if (Option.isNone(decoded)) return []
  const call = decoded.value
  const touch = (filePath: string, lines: readonly string[]) => {
    const file = repoRelative(filePath, directories.root, directories.session)
    return file ? [{ file, lines }] : []
  }
  switch (call.name) {
    case "edit":
      return touch(call.input.path, call.input.newString.split("\n"))
    case "write":
      return touch(call.input.path, call.input.content.split("\n"))
    case "patch":
      return parsePatchTouches(call.input.patchText).flatMap(({ file, lines }) => touch(file, lines))
    default: {
      const _: never = call
      throw new Error(`Unhandled file tool call: ${JSON.stringify(_)}`)
    }
  }
}

function parsePatchTouches(patchText: string) {
  const parsed = Patch.parse(patchText)
  if (Result.isFailure(parsed)) return []
  return parsed.success.flatMap((hunk) => {
    switch (hunk.type) {
      case "add":
        return [{ file: hunk.path, lines: hunk.contents.split("\n") }]
      case "delete":
        return [{ file: hunk.path, lines: [] }]
      case "update": {
        // `newLines` mixes context with additions; index only the lines this hunk actually added, or a later patch
        // that merely carries a line as context would take authorship of a line another prompt wrote.
        const lines = hunk.chunks.flatMap(addedLines)
        if (hunk.movePath) {
          return [
            { file: hunk.path, lines: [] },
            { file: hunk.movePath, lines },
          ]
        }
        return [{ file: hunk.path, lines }]
      }
      default: {
        const _: never = hunk
        throw new Error(`Unhandled patch hunk type: ${JSON.stringify(_)}`)
      }
    }
  })
}

/**
 * Lines present only in the new file: the multiset difference of `newLines` and `oldLines`. Context lines appear in
 * both arrays, so only genuine additions remain.
 */
function addedLines(chunk: Patch.UpdateFileChunk) {
  const remaining = new Map<string, number>()
  for (const line of chunk.oldLines) remaining.set(line, (remaining.get(line) ?? 0) + 1)
  const added: string[] = []
  for (const line of chunk.newLines) {
    const count = remaining.get(line) ?? 0
    if (count > 0) {
      remaining.set(line, count - 1)
      continue
    }
    added.push(line)
  }
  return added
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

function repoRelative(filePath: string, root: string, base: string) {
  const relative = path.relative(root, path.resolve(base, filePath))
  if (!filePath || !relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return
  return relative.split(path.sep).join("/")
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

/** True for user-facing `/review` commands and their expanded `<review-scope>` prompts (excluding auto-review cycles). */
export function isManualReviewPrompt(text: string): boolean {
  return text.trimStart().startsWith("/review") || (text.includes(REVIEW_SCOPE_MARKER) && !isAutoReviewText(text))
}

/** True for autonomous auto-review directives or prompts injected by `/autoreview`. */
export function isAutoReviewText(text: string): boolean {
  return text.includes(AUTO_REVIEW_CYCLE_MARKER)
}

/** One predicate for every review prompt flavor, shared by provenance and the auto-review turn boundary. */
export function isReviewPrompt(text: string): boolean {
  return isManualReviewPrompt(text) || isAutoReviewText(text)
}
