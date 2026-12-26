/**
 * Pure data-transform helpers that strip heavy message metadata before
 * sending transcripts to the webview via postMessage.
 *
 * The webview communicates with the extension over VS Code's IPC bridge.
 * Every message is JSON-serialised → deserialised on each side. Tool parts
 * from edit, apply_patch, multiedit and write often carry full file contents
 * (before/after snapshots, patch text, written content). User message summaries
 * and reasoning parts can also carry patches and encrypted provider metadata
 * that the webview does not use. Sending those on every session switch makes
 * serialisation the dominant bottleneck.
 *
 * This module strips fields the webview never (or rarely) needs while keeping
 * everything required to render transcript summaries, tool details and
 * diagnostics. It transforms outgoing webview copies only: backend session
 * storage remains the source of truth for continuation, caching, forks and
 * exports.
 *
 * No vscode dependency — safe to unit-test in isolation.
 */

// Max chars to keep for truncated output fields (bash metadata.output etc.)
const OUTPUT_CAP = 4000
const PATCH_CAP = 64_000

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v)
}

/** Truncate a string value to cap, appending a marker when trimmed. */
function cap(v: unknown, limit = OUTPUT_CAP): string | undefined {
  if (typeof v !== "string") return undefined
  if (v.length <= limit) return v
  return v.slice(0, limit) + `\n… (truncated, ${v.length - limit} chars omitted)`
}

/**
 * Keep the end of a long output, dropping the partial first line so the
 * first visible line is always a whole line. Bash streams a rolling tail
 * preview, so keeping the tail shows the lines the user is waiting for.
 */
function tailCap(v: unknown, limit = OUTPUT_CAP): string | undefined {
  if (typeof v !== "string") return undefined
  if (v.length <= limit) return v
  const tail = v.slice(-limit)
  const nl = tail.indexOf("\n")
  const whole = nl >= 0 ? tail.slice(nl + 1) : tail
  return whole || tail
}

function patch(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined
  if (v.length > PATCH_CAP) return undefined
  return v
}

function withPatch(v: unknown): { patch: string } | {} {
  const kept = patch(v)
  return kept ? { patch: kept } : {}
}

// ---------------------------------------------------------------------------
// Per-tool slimmers
// ---------------------------------------------------------------------------

/** edit: strip filediff.before/after while preserving bounded patches for inline diffs. */
function slimEdit(state: Record<string, unknown>): Record<string, unknown> {
  const next = { ...state }
  const meta = state.metadata
  if (!isObj(meta)) {
    delete next.metadata
    return next
  }

  const result: Record<string, unknown> = {}
  const fd = meta.filediff
  if (isObj(fd)) {
    result.filediff = {
      ...(typeof fd.file === "string" ? { file: fd.file } : {}),
      ...withPatch(fd.patch),
      additions: typeof fd.additions === "number" ? fd.additions : 0,
      deletions: typeof fd.deletions === "number" ? fd.deletions : 0,
    }
  }
  if (meta.diagnostics) result.diagnostics = meta.diagnostics
  if (meta.approval) result.approval = meta.approval
  next.metadata = result
  return next
}

/** apply_patch: strip full file contents and input patch text while preserving bounded rendered patches. */
function slimPatch(state: Record<string, unknown>): Record<string, unknown> {
  const next = { ...state }
  const meta = state.metadata
  if (isObj(meta)) {
    const slim: Record<string, unknown> = {}
    if (meta.diagnostics) slim.diagnostics = meta.diagnostics
    if (meta.approval) slim.approval = meta.approval
    if (Array.isArray(meta.files)) {
      slim.files = (meta.files as Record<string, unknown>[]).map((f) => {
        const diff = patch(f.patch) ?? patch(f.diff)
        return {
          filePath: f.filePath,
          relativePath: f.relativePath,
          type: f.type,
          ...withPatch(diff),
          additions: f.additions,
          deletions: f.deletions,
          movePath: f.movePath,
        }
      })
    }
    next.metadata = slim
  }
  // Strip the full patch text from input — only keep files count for title
  const input = state.input
  if (isObj(input) && typeof input.patchText === "string") {
    next.input = { ...input, patchText: undefined }
  }
  return next
}

/** multiedit: strip nested results (each is a full edit metadata object) and top-level diff. */
function slimMultiedit(state: Record<string, unknown>): Record<string, unknown> {
  const next = { ...state }
  const meta = state.metadata
  if (isObj(meta)) {
    const slim: Record<string, unknown> = {}
    if (meta.diagnostics) slim.diagnostics = meta.diagnostics
    if (meta.approval) slim.approval = meta.approval
    if (Array.isArray(meta.results)) {
      slim.results = (meta.results as Record<string, unknown>[]).map((r) => {
        const rs: Record<string, unknown> = {}
        if (r.diagnostics) rs.diagnostics = r.diagnostics
        const fd = r.filediff
        if (isObj(fd)) {
          rs.filediff = {
            ...(typeof fd.file === "string" ? { file: fd.file } : {}),
            ...withPatch(fd.patch),
            additions: typeof fd.additions === "number" ? fd.additions : 0,
            deletions: typeof fd.deletions === "number" ? fd.deletions : 0,
          }
        }
        return rs
      })
    }
    next.metadata = slim
  }
  return next
}

/** write: strip input.content, raw diff text, and filediff.before/after. Keep filepath + exists + diagnostics. */
function slimWrite(state: Record<string, unknown>): Record<string, unknown> {
  const next = { ...state }
  const input = state.input
  if (isObj(input) && typeof input.content === "string") {
    next.input = { ...input, content: undefined }
  }
  const meta = state.metadata
  if (isObj(meta)) {
    const slim: Record<string, unknown> = {}
    if (meta.filepath) slim.filepath = meta.filepath
    if (meta.exists !== undefined) slim.exists = meta.exists
    if (meta.diagnostics) slim.diagnostics = meta.diagnostics
    if (meta.approval) slim.approval = meta.approval
    const fd = meta.filediff
    if (isObj(fd)) {
      slim.filediff = {
        ...(typeof fd.file === "string" ? { file: fd.file } : {}),
        ...withPatch(fd.patch),
        additions: typeof fd.additions === "number" ? fd.additions : 0,
        deletions: typeof fd.deletions === "number" ? fd.deletions : 0,
      }
    }
    next.metadata = slim
  }
  return next
}

/** read/list/search: keep the rendered tool details lightweight on historical loads. */
function slimOutput(state: Record<string, unknown>): Record<string, unknown> {
  const next = { ...state }
  if (typeof state.output === "string" && state.output.length > OUTPUT_CAP) {
    next.output = cap(state.output)
  }
  return next
}

/** bash: keep the end of metadata.output and state.output so live output shows the latest lines. */
function slimBash(state: Record<string, unknown>): Record<string, unknown> {
  const next = { ...state }
  if (typeof state.output === "string" && state.output.length > OUTPUT_CAP) {
    next.output = tailCap(state.output)
  }
  const meta = state.metadata
  if (isObj(meta) && typeof meta.output === "string" && meta.output.length > OUTPUT_CAP) {
    next.metadata = { ...meta, output: tailCap(meta.output) }
  }
  return next
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Strip patches used only by the explicit turn-diff fetch from message summaries. */
const COMPACT_TITLE_CAP = 200

const COMPACT_TOOL_INPUT_KEYS: Record<string, readonly string[]> = {
  read: ["filePath"],
  list: ["path"],
  glob: ["pattern"],
  grep: ["pattern"],
  webfetch: ["url"],
  websearch: ["query"],
  codesearch: ["query"],
  task: ["subagent_type", "description"],
  bash: ["description"],
  edit: ["filePath"],
  write: ["filePath"],
  skill: ["name"],
}

function compactTitle(title: string): string {
  return title.length > COMPACT_TITLE_CAP ? `${title.slice(0, COMPACT_TITLE_CAP - 1)}…` : title
}

function compactToolInput(tool: string, input: unknown): Record<string, unknown> {
  if (!isObj(input)) return {}
  const keys = COMPACT_TOOL_INPUT_KEYS[tool]
  const out: Record<string, unknown> = {}
  if (!keys) return out
  for (const key of keys) {
    if (input[key] !== undefined) out[key] = input[key]
  }
  return out
}

function compactTaskMetadata(
  part: Record<string, unknown>,
  state: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (part.tool !== "task") return undefined
  const out: Record<string, unknown> = {}
  const sources = [isObj(part.metadata) ? part.metadata : undefined, isObj(state.metadata) ? state.metadata : undefined]
  for (const source of sources) {
    if (!source) continue
    if (typeof source.sessionId === "string") out.sessionId = source.sessionId
    if (typeof source.background === "boolean") out.background = source.background
  }
  return Object.keys(out).length > 0 ? out : undefined
}

// Task cards only render a compact child-tool list (icon, title, subtitle and
// status). Drop outputs, errors and large inputs before sending summaries so
// foreground subagents never move their full transcripts into the webview.
export function compactToolPart<T>(part: T): T {
  if (!isObj(part) || part.type !== "tool" || typeof part.tool !== "string") return part
  const state = isObj(part.state) ? part.state : {}
  const status = typeof state.status === "string" ? state.status : "running"
  const compactState: Record<string, unknown> = {
    status,
    input: compactToolInput(part.tool, state.input),
  }
  if (typeof state.title === "string") compactState.title = compactTitle(state.title)
  if (status === "completed") {
    compactState.output = ""
    if (typeof compactState.title !== "string") compactState.title = ""
  }
  if (status === "error") compactState.error = ""
  const next: Record<string, unknown> = {
    id: part.id,
    type: "tool",
    tool: part.tool,
    state: compactState,
  }
  if (typeof part.sessionID === "string") next.sessionID = part.sessionID
  if (typeof part.messageID === "string") next.messageID = part.messageID
  if (typeof part.callID === "string") next.callID = part.callID
  const metadata = compactTaskMetadata(part, state)
  if (metadata) next.metadata = metadata
  return next as T
}

export function slimInfo<T>(info: T): T {
  if (!info || typeof info !== "object") return info

  const obj = info as Record<string, unknown>
  const summary = obj.summary
  if (!isObj(summary) || !Array.isArray(summary.diffs)) return info
  if (!summary.diffs.some((diff) => isObj(diff) && "patch" in diff)) return info

  const diffs = summary.diffs.map((diff) => {
    if (!isObj(diff) || !("patch" in diff)) return diff
    const next = { ...diff }
    delete next.patch
    return next
  })
  return { ...obj, summary: { ...summary, diffs } } as T
}

const slimmers: Record<string, (state: Record<string, unknown>) => Record<string, unknown>> = {
  read: slimOutput,
  list: slimOutput,
  glob: slimOutput,
  grep: slimOutput,
  edit: slimEdit,
  apply_patch: slimPatch,
  multiedit: slimMultiedit,
  write: slimWrite,
  bash: slimBash,
  task: slimOutput,
}

/** Strip provider metadata that the webview never reads from reasoning parts. */
function slimReasoning<T>(part: T, obj: Record<string, unknown>): T {
  const meta = obj.metadata
  if (!isObj(meta)) return part
  const openai = meta.openai
  if (!isObj(openai) || !("reasoningEncryptedContent" in openai)) return part

  const next = { ...openai }
  delete next.reasoningEncryptedContent
  return { ...obj, metadata: { ...meta, openai: next } } as T
}

/** Strip heavy metadata from a single transcript part. */
export function slimPart<T>(part: T): T {
  if (!part || typeof part !== "object") return part

  const obj = part as Record<string, unknown>
  if (obj.type === "reasoning") return slimReasoning(part, obj)
  if (obj.type !== "tool") return part

  const tool = obj.tool
  if (typeof tool !== "string") return part

  const fn = slimmers[tool]
  if (!fn) return part

  const state = obj.state
  if (!isObj(state)) return part

  return { ...obj, state: fn(state) } as T
}

/** Slim every part in an array. */
export function slimParts<T>(parts: T[]): T[] {
  return parts.map((part) => slimPart(part))
}
