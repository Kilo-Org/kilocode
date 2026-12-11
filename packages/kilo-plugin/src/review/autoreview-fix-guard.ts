import type { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { Environment } from "@opencode/core/environment/index"
import { EnvironmentPath } from "@opencode/core/environment/path"
import { Flag } from "@opencode/core/flag"
import { SessionCwdStore } from "@opencode/core/session/cwd-store"
import { SessionInbox } from "@opencode/core/session/inbox"
import type { PermissionEvaluation } from "@opencode/plugin/effect/permission"
import type { Context } from "@opencode/plugin/effect/plugin"
import type { SessionContext } from "@opencode/plugin/effect/session"
import type { ToolHooks } from "@opencode/plugin/effect/tool"
import { SessionEvent } from "@opencode/schema/session-event"
import type { SessionID } from "@opencode/schema/session-id"
import type { SessionMessage } from "@opencode/schema/session-message"
import { Cause, Effect, Option } from "effect"
import path from "node:path"
import {
  findLatestHumanPromptId,
  loadCurrentTurnMessages,
  resolveScopedAutoReview,
} from "./autoreview-scope"
import type { Env } from "./env"
import { computePatchesHash } from "./graph"
import { readAutoReviewEnabled } from "./settings"

export const AUTOREVIEW_FIX_SOURCE = "kilo.review.autofix"

const READ_ONLY_ACTIONS = new Set(["read", "glob", "grep", "list", "question", "todowrite"])
const PERMITTED_FIX_ACTIONS = new Set([...READ_ONLY_ACTIONS, "edit"])
const MAX_PENDING_READS = 64

export type AutoReviewFixState = "admitted" | "active" | "retracted"
export type AutoReviewSelfInterrupt = "reevaluate" | "retracted"

interface PendingCwdUpdate {
  readonly cwd: string
  readonly environment: string
}

interface SelfInterruptEntry {
  readonly fixId: string
  readonly reason: AutoReviewSelfInterrupt
}

export interface ActiveAutoReviewFix {
  readonly fixId: string
  readonly sessionID: SessionID
  messageID: SessionMessage.ID | undefined
  readonly directory: string
  readonly sessionDirectory: string
  activeCwd: string
  activeEnvironment: string
  pendingCwd: PendingCwdUpdate | undefined
  readonly allowedFiles: ReadonlySet<string>
  readonly touchedFiles: ReadonlySet<string>
  readonly contentHash: string
  readonly latestUserPromptId: string | undefined
  readonly verifiedFiles: Set<string>
  readonly pendingReads: Map<string, readonly string[]>
  state: AutoReviewFixState
  verifiedAtDelivery: boolean
}

export interface AutoReviewFixGuard {
  readonly nextFixId: () => string
  readonly register: (input: {
    readonly fixId: string
    readonly sessionID: SessionID
    readonly messageID: SessionMessage.ID | undefined
    readonly directory: string
    readonly sessionDirectory: string
    readonly allowedFiles: readonly string[]
    readonly touchedFiles: ReadonlySet<string>
    readonly contentHash: string
    readonly latestUserPromptId: string | undefined
  }) => ActiveAutoReviewFix
  readonly attachMessageID: (
    sessionID: SessionID,
    fixId: string,
    messageID: SessionMessage.ID | undefined,
  ) => "attached" | "retracted" | "missing"
  readonly discardIfMatches: (sessionID: SessionID, fixId: string) => void
  readonly consumeSelfInterrupt: (sessionID: SessionID, reason?: string) => AutoReviewSelfInterrupt | undefined
  readonly get: (sessionID: SessionID) => ActiveAutoReviewFix | undefined
  readonly retractSession: (
    sessionID: SessionID,
    ctx: Context,
    inbox: Option.Option<SessionInbox.Interface>,
  ) => Effect.Effect<boolean>
  readonly retractAll: (
    ctx: Context,
    inbox: Option.Option<SessionInbox.Interface>,
  ) => Effect.Effect<number>
  readonly onContext: (
    draft: SessionContext,
    deps: {
      readonly ctx: Context
      readonly bus: Bus.Interface
      readonly env: Env | Effect.Effect<Env>
      readonly onStaleDelivery?: (sessionID: SessionID) => Effect.Effect<void>
    },
  ) => Effect.Effect<void>
  readonly onPermissionEvaluate: (event: PermissionEvaluation) => void
  readonly onToolExecuteAfter: (event: ToolHooks["execute.after"]) => void
  readonly onExecutionSettled: (sessionID: SessionID, kind?: "succeeded" | "failed" | "interrupted") => void
  readonly onInboxCancelled: (sessionID: SessionID, inboxID: SessionMessage.ID) => void
  readonly forget: (sessionID: SessionID) => void
}

let fixSequence = 0

function normalizeRepoPath(relativeFile: string): string | undefined {
  const normalized = path.posix.normalize(relativeFile.replaceAll("\\", "/")).replace(/^\.\//, "")
  if (!normalized || normalized === "." || normalized === ".." || normalized.startsWith("../") || path.isAbsolute(normalized)) {
    return undefined
  }
  return normalized
}

/**
 * Resolves a permission resource or tool path input against the repository root and active working directory, returning
 * a normalized repo-relative POSIX path or `undefined` when the path escapes the repository or targets another environment.
 */
export function resolveResourceToRepoRelative(
  resource: string,
  directory: string,
  activeCwd: string,
  activeEnvironment: string = Environment.localID,
  sessionDirectory: string = activeCwd,
): string | undefined {
  const parsed = EnvironmentPath.parse(resource)
  if (parsed) {
    if (parsed.environment !== Environment.localID) return undefined
    const base = activeEnvironment === Environment.localID ? activeCwd : sessionDirectory
    return resolveLocalPath(parsed.path, directory, base)
  }
  if (activeEnvironment !== Environment.localID) return undefined
  return resolveLocalPath(resource, directory, activeCwd)
}

function resolveLocalPath(raw: string, directory: string, base: string): string | undefined {
  if (!raw) return undefined
  const absolute = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(base, raw)
  const rel = path.relative(path.resolve(directory), absolute)
  if (!rel || rel === "." || rel.startsWith("..") || path.isAbsolute(rel)) return undefined
  return normalizeRepoPath(rel)
}

function isAutoFixMessage(metadata: Record<string, unknown> | undefined): metadata is {
  readonly source: typeof AUTOREVIEW_FIX_SOURCE
  readonly fixId: string
} {
  return metadata?.source === AUTOREVIEW_FIX_SOURCE && typeof metadata.fixId === "string"
}

function isFixStillCurrentTurn(messages: readonly SessionContext["messages"][number][], fixId: string): boolean {
  let index = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    const metadata = messages[i]?.metadata
    if (isAutoFixMessage(metadata) && metadata.fixId === fixId) {
      index = i
      break
    }
  }
  if (index === -1) return false
  for (let i = index + 1; i < messages.length; i++) {
    if (messages[i]?.role === "user") return false
  }
  return true
}

function stripFixMessages(draft: SessionContext, keepFixId?: string): boolean {
  const before = draft.messages.length
  draft.messages = draft.messages.filter((message) => {
    if (!isAutoFixMessage(message.metadata)) return true
    return keepFixId !== undefined && message.metadata.fixId === keepFixId
  })
  return draft.messages.length !== before
}

function readToolPath(input: unknown): string | undefined {
  if (!input || typeof input !== "object" || !("path" in input)) return undefined
  return typeof input.path === "string" ? input.path : undefined
}

function readCdOutput(output: unknown, sessionDirectory: string): PendingCwdUpdate | undefined {
  if (!output || typeof output !== "object" || !("cwd" in output)) return undefined
  const rawCwd = output.cwd
  const rawEnv = "environment" in output ? output.environment : undefined
  if (rawCwd === null) return { cwd: sessionDirectory, environment: Environment.localID }
  if (typeof rawCwd !== "string") return undefined
  const parsed = EnvironmentPath.parse(rawCwd)
  const environment = typeof rawEnv === "string" ? rawEnv : parsed?.environment ?? Environment.localID
  return { cwd: parsed ? parsed.path : rawCwd, environment }
}

function clampToAsk(event: PermissionEvaluation, message: string) {
  if (event.effect !== "deny") event.effect = "ask"
  event.message = message
}

function evaluateActiveFixPermission(record: ActiveAutoReviewFix, event: PermissionEvaluation) {
  if (READ_ONLY_ACTIONS.has(event.action)) return
  if (!PERMITTED_FIX_ACTIONS.has(event.action)) {
    clampToAsk(
      event,
      "Auto-review fix requires explicit user approval for actions outside reading and editing the reviewed files.",
    )
    return
  }
  // `edit` covers edit, write, and patch tools in Core. Every target must be inside the captured reviewed scope
  // AND must have been independently read during this fix turn before automatic editing is allowed.
  if (event.resources.length === 0) {
    clampToAsk(event, "Auto-review fix attempted an edit without target paths; explicit user approval is required.")
    return
  }
  for (const resource of event.resources) {
    const rel = resolveResourceToRepoRelative(
      resource,
      record.directory,
      record.activeCwd,
      record.activeEnvironment,
      record.sessionDirectory,
    )
    if (!rel || !record.allowedFiles.has(rel)) {
      clampToAsk(
        event,
        "Auto-review fix attempted to modify a file outside the captured reviewed scope; explicit user approval is required.",
      )
      return
    }
    if (!record.verifiedFiles.has(rel)) {
      clampToAsk(
        event,
        "Auto-review fix must independently read and verify the file before editing it, or obtain explicit user approval.",
      )
      return
    }
  }
}

const syncActiveCwd = Effect.fn("KiloReview.syncActiveCwd")(function* (record: ActiveAutoReviewFix) {
  if (record.pendingCwd) {
    record.activeCwd = record.pendingCwd.cwd
    record.activeEnvironment = record.pendingCwd.environment
    record.pendingCwd = undefined
  }
  const database = Option.getOrUndefined(yield* Effect.serviceOption(Database.Service))
  const flags = Option.getOrUndefined(yield* Effect.serviceOption(Flag.Service))
  if (!database || !flags) return
  if (!(yield* flags.enabled("machines"))) return
  const stored = yield* SessionCwdStore.read(database.db, record.sessionID).pipe(
    Effect.catchCause((cause) => (Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.succeed(undefined))),
  )
  if (!stored) {
    record.activeCwd = record.sessionDirectory
    record.activeEnvironment = Environment.localID
    return
  }
  record.activeCwd = stored.absolute
  record.activeEnvironment = stored.environment.id
})

const cancelOrInterruptFix = Effect.fn("KiloReview.cancelOrInterruptFix")(function* (
  record: ActiveAutoReviewFix,
  ctx: Context,
  inbox: Option.Option<SessionInbox.Interface>,
): Effect.fn.Return<boolean> {
  const wasActive = record.state === "active"
  record.state = "retracted"
  let cancelledQueued = false
  if (record.messageID && Option.isSome(inbox)) {
    const result = yield* inbox.value.cancel({ sessionID: record.sessionID, id: record.messageID }).pipe(
      Effect.as(true),
      Effect.catchCause((cause) => (Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.succeed(false))),
    )
    cancelledQueued = result
  }
  if ((wasActive || !cancelledQueued) && typeof ctx.session.interrupt === "function") {
    yield* ctx.session
      .interrupt({ sessionID: record.sessionID })
      .pipe(Effect.catchCause((cause) => (Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.void)))
  }
  // When a queued (not yet active) directive was cleanly cancelled from session_inbox, no fix turn will ever run.
  return !wasActive && cancelledQueued
})

const checkDeliverySnapshot = Effect.fn("KiloReview.checkDeliverySnapshot")(function* (
  record: ActiveAutoReviewFix,
  ctx: Context,
  envInput: Env | Effect.Effect<Env>,
): Effect.fn.Return<"ok" | "opted-out" | "stale"> {
  if (record.state === "retracted") return "opted-out"
  const enabled = yield* readAutoReviewEnabled(ctx.storage)
  if (!enabled) return "opted-out"

  const freshMessages = yield* loadCurrentTurnMessages(ctx, record.sessionID)
  if (findLatestHumanPromptId(freshMessages) !== record.latestUserPromptId) return "stale"

  const env = Effect.isEffect(envInput) ? yield* envInput : envInput
  const freshScope = yield* resolveScopedAutoReview(env, record.sessionID, record.touchedFiles)
  if (freshScope.kind !== "ok") return "stale"
  if (computePatchesHash(freshScope.patches) !== record.contentHash) return "stale"
  return "ok"
})

const abortDelivery = Effect.fn("KiloReview.abortDelivery")(function* (
  sessionID: SessionID,
  fixId: string,
  reason: AutoReviewSelfInterrupt,
  ctx: Context,
  selfInterrupts: Map<SessionID, SelfInterruptEntry>,
) {
  // Mark the active coordinator execution as user-interrupted before interrupting this fiber so SessionExecution
  // releases the SQLite write-ahead execution claim instead of leaving a `"shutdown"` recovery claim behind.
  // Record the self-interrupt marker only when this call actually stopped the active execution.
  if (typeof ctx.session.interrupt === "function") {
    const result = yield* ctx.session
      .interrupt({ sessionID })
      .pipe(Effect.catchCause((cause) => (Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.succeed(undefined))))
    if (result?.interrupted === true) selfInterrupts.set(sessionID, { fixId, reason })
  }
  return yield* Effect.interrupt
})

const handleStaleOrOptedOutDelivery = Effect.fn("KiloReview.handleStaleOrOptedOutDelivery")(function* (input: {
  readonly record: ActiveAutoReviewFix
  readonly active: Map<SessionID, ActiveAutoReviewFix>
  readonly draft: SessionContext
  readonly check: "opted-out" | "stale"
  readonly ctx: Context
  readonly bus: Bus.Interface
  readonly selfInterrupts: Map<SessionID, SelfInterruptEntry>
  readonly onStaleDelivery?: (sessionID: SessionID) => Effect.Effect<void>
}) {
  input.record.state = "retracted"
  input.active.delete(input.draft.sessionID)
  stripFixMessages(input.draft)
  const notice =
    input.check === "opted-out"
      ? "Auto-review fix aborted: auto-review was disabled before delivery."
      : "Auto-review fix discarded: working tree or conversation changed before delivery."
  yield* input.bus
    .publish(SessionEvent.Synthetic, { sessionID: input.draft.sessionID, text: notice, description: notice })
    .pipe(Effect.catchCause((cause) => (Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.void)))
  if (input.check === "stale" && input.onStaleDelivery) {
    yield* input.onStaleDelivery(input.draft.sessionID)
  }
  const reason: AutoReviewSelfInterrupt = input.check === "stale" ? "reevaluate" : "retracted"
  return yield* abortDelivery(input.draft.sessionID, input.record.fixId, reason, input.ctx, input.selfInterrupts)
})

function recordPendingRead(record: ActiveAutoReviewFix, event: PermissionEvaluation) {
  const callID = event.source?.id
  if (!callID || event.resources.length === 0) return
  const resolved = event.resources.flatMap((resource) => {
    const rel = resolveResourceToRepoRelative(
      resource,
      record.directory,
      record.activeCwd,
      record.activeEnvironment,
      record.sessionDirectory,
    )
    return rel && record.allowedFiles.has(rel) ? [rel] : []
  })
  if (resolved.length === 0) return
  if (!record.pendingReads.has(callID) && record.pendingReads.size >= MAX_PENDING_READS) {
    const oldest = record.pendingReads.keys().next().value
    if (oldest !== undefined) record.pendingReads.delete(oldest)
  }
  record.pendingReads.set(callID, resolved)
}

/**
 * Runtime guard enforcing both open auto-review security invariants without any upstream Core patch:
 * 1. Enforced edit scope & read-before-edit independent verification (`permission.evaluate` + `tool.execute.after`).
 * 2. Retraction of admitted synthetic fix directives on opt-out/new prompt (`SessionInbox.cancel` + `session.interrupt`)
 *    and delivery-time opt-in + snapshot hash verification (`session.context`).
 */
export function createAutoReviewFixGuard(): AutoReviewFixGuard {
  const active = new Map<SessionID, ActiveAutoReviewFix>()
  const selfInterrupts = new Map<SessionID, SelfInterruptEntry>()

  return {
    nextFixId: () => {
      fixSequence += 1
      return `arfix_${fixSequence}`
    },
    register: (input) => {
      const allowedFiles = new Set<string>()
      for (const file of input.allowedFiles) {
        const normalized = normalizeRepoPath(file)
        if (normalized) allowedFiles.add(normalized)
      }
      const record: ActiveAutoReviewFix = {
        fixId: input.fixId,
        sessionID: input.sessionID,
        messageID: input.messageID,
        directory: input.directory,
        sessionDirectory: input.sessionDirectory,
        activeCwd: input.sessionDirectory,
        activeEnvironment: Environment.localID,
        pendingCwd: undefined,
        allowedFiles,
        touchedFiles: new Set(input.touchedFiles),
        contentHash: input.contentHash,
        latestUserPromptId: input.latestUserPromptId,
        verifiedFiles: new Set(),
        pendingReads: new Map(),
        state: "admitted",
        verifiedAtDelivery: false,
      }
      active.set(input.sessionID, record)
      return record
    },
    attachMessageID: (sessionID, fixId, messageID) => {
      const record = active.get(sessionID)
      if (!record || record.fixId !== fixId) return "missing"
      record.messageID = messageID
      return record.state === "retracted" ? "retracted" : "attached"
    },
    discardIfMatches: (sessionID, fixId) => {
      if (active.get(sessionID)?.fixId === fixId) active.delete(sessionID)
    },
    consumeSelfInterrupt: (sessionID, reason) => {
      const entry = selfInterrupts.get(sessionID)
      if (entry !== undefined) selfInterrupts.delete(sessionID)
      return reason === "user" ? entry?.reason : undefined
    },
    get: (sessionID) => active.get(sessionID),
    retractSession: (sessionID, ctx, inbox) =>
      Effect.gen(function* () {
        const record = active.get(sessionID)
        if (!record) return false
        const removedBeforeDelivery = yield* cancelOrInterruptFix(record, ctx, inbox)
        if (removedBeforeDelivery) active.delete(sessionID)
        return true
      }),
    retractAll: (ctx, inbox) =>
      Effect.gen(function* () {
        const records = [...active.values()]
        for (const record of records) {
          const removedBeforeDelivery = yield* cancelOrInterruptFix(record, ctx, inbox)
          if (removedBeforeDelivery) active.delete(record.sessionID)
        }
        return records.length
      }),
    onContext: (draft, deps) =>
      Effect.gen(function* () {
        const record = active.get(draft.sessionID)
        const latest = draft.messages.at(-1)
        const latestFixId = isAutoFixMessage(latest?.metadata) ? latest.metadata.fixId : undefined

        if (record?.state === "retracted") {
          const stillCurrent = isFixStillCurrentTurn(draft.messages, record.fixId)
          stripFixMessages(draft)
          active.delete(draft.sessionID)
          // Only abort when THIS execution is still the retracted fix turn (at delivery or mid-turn assistant/tool
          // continuation). A successor user turn whose history mentions an older fix runs normally after stripping.
          if (stillCurrent) {
            return yield* abortDelivery(draft.sessionID, record.fixId, "retracted", deps.ctx, selfInterrupts)
          }
          return
        }
        if (!draft.messages.some((message) => isAutoFixMessage(message.metadata))) return

        if (!record || (latestFixId !== undefined && latestFixId !== record.fixId)) {
          stripFixMessages(draft)
          if (latestFixId !== undefined) {
            return yield* abortDelivery(draft.sessionID, latestFixId, "retracted", deps.ctx, selfInterrupts)
          }
          return
        }

        stripFixMessages(draft, record.fixId)
        yield* syncActiveCwd(record)
        if (record.verifiedAtDelivery || latestFixId !== record.fixId) return

        const check = yield* checkDeliverySnapshot(record, deps.ctx, deps.env)
        if (check === "ok") {
          record.verifiedAtDelivery = true
          record.state = "active"
          return
        }
        return yield* handleStaleOrOptedOutDelivery({
          record,
          active,
          draft,
          check,
          ctx: deps.ctx,
          bus: deps.bus,
          selfInterrupts,
          onStaleDelivery: deps.onStaleDelivery,
        })
      }),
    onPermissionEvaluate: (event) => {
      const record = active.get(event.sessionID)
      if (!record || record.state === "admitted") return
      if (record.state === "retracted") {
        if (!READ_ONLY_ACTIONS.has(event.action)) {
          event.effect = "deny"
          event.message = "Auto-review fix was retracted or disabled; automatic modifications are blocked."
        }
        return
      }
      if (event.action === "read") recordPendingRead(record, event)
      evaluateActiveFixPermission(record, event)
    },
    onToolExecuteAfter: (event) => {
      const record = active.get(event.sessionID)
      if (!record || record.state !== "active") return
      const tracked = record.pendingReads.get(event.id)
      record.pendingReads.delete(event.id)
      if (event.tool === "cd") {
        if (event.status !== "completed") return
        const next = readCdOutput(event.result.output, record.sessionDirectory)
        if (next) record.pendingCwd = next
        return
      }
      if (event.tool !== "read" || event.status !== "completed") return
      if (tracked && tracked.length > 0) {
        for (const rel of tracked) record.verifiedFiles.add(rel)
        return
      }
      const rawPath = readToolPath(event.input)
      if (!rawPath) return
      const rel = resolveResourceToRepoRelative(
        rawPath,
        record.directory,
        record.activeCwd,
        record.activeEnvironment,
        record.sessionDirectory,
      )
      if (rel && record.allowedFiles.has(rel)) {
        record.verifiedFiles.add(rel)
      }
    },
    onExecutionSettled: (sessionID, kind) => {
      const record = active.get(sessionID)
      // Keep `"admitted"` fixes queued in session_inbox across the preceding turn's settlement; clear once active/retracted finishes.
      if (record && record.state !== "admitted") active.delete(sessionID)
      if (kind !== "interrupted") selfInterrupts.delete(sessionID)
    },
    onInboxCancelled: (sessionID, inboxID) => {
      const record = active.get(sessionID)
      if (record?.messageID === inboxID) active.delete(sessionID)
    },
    forget: (sessionID) => {
      active.delete(sessionID)
      selfInterrupts.delete(sessionID)
    },
  }
}
