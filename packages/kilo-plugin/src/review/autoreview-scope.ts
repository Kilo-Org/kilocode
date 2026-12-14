import { Model } from "@opencode/core/model"
import { SessionStore } from "@opencode/core/session/store"
import type { Context } from "@opencode/plugin/effect/plugin"
import type { FileDiff } from "@opencode/schema/file-diff"
import type { SessionID } from "@opencode/schema/session-id"
import type { SessionMessage } from "@opencode/schema/session-message"
import { Cause, Effect, Option } from "effect"
import type { ActiveReviewHandle } from "./controller"
import type { Env } from "./env"
import { computePatchesHash } from "./graph"
import type { ReviewBatch } from "./graph-format"
import { isManualReviewPrompt, isReviewPrompt, type ProvenanceMessage } from "./graph-provenance"
import { resolveReviewModel } from "./graph-runner"
import { initScope, size, type Scope } from "./scope"
import { readAutoReviewEnabled } from "./settings"
import { loadScopedUncommittedPatches } from "./snapshot"

const CURRENT_TURN_PAGE_SIZE = 50
const MAX_CURRENT_TURN_PAGES = 20

/**
 * Loads uncompacted messages for the current turn newest-first via `SessionStore.messagesWithRefs` (avoiding media
 * attachment hydration and surviving mid-turn compaction). Falls back to `ctx.session.context` when `SessionStore`
 * is unavailable (e.g. minimal plugin test stubs).
 */
export const loadCurrentTurnMessages = Effect.fn("KiloReview.loadCurrentTurnMessages")(function* (
  ctx: Context,
  sessionID: SessionID,
): Effect.fn.Return<readonly ProvenanceMessage[]> {
  const store = yield* Effect.serviceOption(SessionStore.Service)
  if (Option.isSome(store)) {
    const collected: SessionMessage.MediaInfo[] = []
    let cursor: { id: SessionMessage.ID; direction: "next" } | undefined
    let sawHuman = false
    for (let page = 0; page < MAX_CURRENT_TURN_PAGES; page++) {
      const batch = yield* store.value
        .messagesWithRefs({ sessionID, order: "desc", limit: CURRENT_TURN_PAGE_SIZE, cursor })
        .pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("Auto-review could not page session messages", {
                  sessionID,
                  cause: Cause.pretty(cause),
                }).pipe(Effect.as([] as SessionMessage.MediaInfo[])),
          ),
        )
      if (batch.length === 0) break
      collected.push(...batch)
      // The most recent human prompt may be a steer. Its turn started after the idle marker before it.
      const human: number = sawHuman ? -1 : batch.findIndex((msg) => msg.type === "user" && !isReviewPrompt(msg.text))
      const hitIdle = (sawHuman || human !== -1) && batch.slice(human + 1).some((msg) => msg.type === "idle")
      if (hitIdle || batch.length < CURRENT_TURN_PAGE_SIZE) break
      sawHuman ||= human !== -1
      const oldest = batch[batch.length - 1]
      if (!oldest) break
      cursor = { id: oldest.id, direction: "next" }
    }
    return collected.reverse()
  }

  return yield* ctx.session.context({ sessionID }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("Auto-review could not load session context", {
            sessionID,
            cause: Cause.pretty(cause),
          }).pipe(Effect.as([] as SessionMessage.Info[])),
    ),
  )
})

export function isLatestUserMessageManualReview(messages: readonly ProvenanceMessage[]): boolean {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]!
    if (msg.type === "user") return isManualReviewPrompt(msg.text)
  }
  return false
}

export function findLatestHumanPromptId(messages: readonly ProvenanceMessage[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]!
    if (msg.type === "user" && !isReviewPrompt(msg.text)) {
      return msg.id
    }
  }
  return undefined
}

function narrowUncommittedScope(scope: Scope, patches: readonly FileDiff.Info[]): Scope {
  if (scope.target !== "uncommitted") return scope
  const fileSet = new Set(patches.map((p) => p.file))
  const files = scope.files.filter((f) => fileSet.has(f.file))
  return { ...scope, files, patches, size: size(files) }
}

function buildFallbackUncommittedScope(patches: readonly FileDiff.Info[], split: readonly string[]): Scope {
  const files = patches.map((patch) => ({
    file: patch.file,
    status: patch.status,
    additions: patch.additions,
    deletions: patch.deletions,
  }))
  return {
    target: "uncommitted",
    files,
    patches,
    size: size(files),
    ...(split.length ? { split } : {}),
  }
}

export type ScopedAutoReviewResolution =
  | { readonly kind: "ok"; readonly scope: Scope; readonly patches: readonly FileDiff.Info[] }
  | { readonly kind: "empty" }
  | { readonly kind: "error"; readonly reason: string }

/**
 * Resolves diffs for `touchedFiles`, falling back to a direct scoped Git diff when manual `initScope` omits inline
 * patches (subdirectory sessions or split staged/unstaged index files).
 */
export const resolveScopedAutoReview = Effect.fn("KiloReview.resolveScopedAutoReview")(function* (
  env: Env,
  sessionID: SessionID,
  touchedFiles: ReadonlySet<string>,
): Effect.fn.Return<ScopedAutoReviewResolution> {
  if (touchedFiles.size === 0) return { kind: "empty" }

  const scope = yield* initScope({ target: { kind: "uncommitted" }, guidance: "" }, env).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("Auto-review could not resolve uncommitted scope", {
            sessionID,
            cause: Cause.pretty(cause),
          }).pipe(Effect.as(undefined)),
    ),
  )

  if (scope && "patches" in scope && scope.patches && scope.patches.length > 0) {
    const scopedPatches = scope.patches.filter((patch) => touchedFiles.has(patch.file))
    if (scopedPatches.length > 0) return { kind: "ok", scope: narrowUncommittedScope(scope, scopedPatches), patches: scopedPatches }
  }

  // Subdirectory sessions and split-index files deliberately omit inline patches from `initScope`; query Git
  // directly for just the files edited in this turn instead of silently skipping review.
  const direct = yield* loadScopedUncommittedPatches(env.directory, touchedFiles).pipe(
    Effect.catch((error) => Effect.logWarning("Auto-review scoped Git capture failed", {
      sessionID,
      reason: error.message,
    }).pipe(Effect.as(undefined))),
  )
  if (direct === undefined) {
    return {
      kind: "error",
      reason: "Could not read Git diffs for the modified files in this turn.",
    }
  }
  if (direct.patches.length === 0) return { kind: "empty" }
  return { kind: "ok", scope: buildFallbackUncommittedScope(direct.patches, direct.split), patches: direct.patches }
})

export type FixRevalidation = { readonly kind: "ok" } | { readonly kind: "abort" } | { readonly kind: "stale" }

/**
 * Rechecks opt-in state, active run ownership, turn identity, and scoped patch hash immediately before enqueueing
 * an automatic fix directive so disabled or stale reviews can never schedule edits against newer code.
 */
export const revalidateBeforeFixEnqueue = Effect.fn("KiloReview.revalidateBeforeFixEnqueue")(function* (input: {
  readonly ctx: Context
  readonly env: Env
  readonly sessionID: SessionID
  readonly handle: ActiveReviewHandle
  readonly touchedFiles: ReadonlySet<string>
  readonly latestUserPromptId: string | undefined
  readonly contentHash: string
}): Effect.fn.Return<FixRevalidation> {
  if (!input.handle.isActive()) return { kind: "abort" }
  const stillEnabled = yield* readAutoReviewEnabled(input.ctx.storage)
  if (!stillEnabled) return { kind: "abort" }

  const freshMessages = yield* loadCurrentTurnMessages(input.ctx, input.sessionID)
  const freshPromptId = findLatestHumanPromptId(freshMessages)
  if (freshPromptId !== input.latestUserPromptId) return { kind: "stale" }

  const freshScope = yield* resolveScopedAutoReview(input.env, input.sessionID, input.touchedFiles)
  if (freshScope.kind !== "ok") return { kind: "stale" }
  if (computePatchesHash(freshScope.patches) !== input.contentHash) return { kind: "stale" }
  return { kind: "ok" }
})

/** Bounds automatic per-turn dispatch to `maxBatches`, prioritizing non-echo behavioral batches first. */
export function selectAutoReviewBatches(
  packed: readonly ReviewBatch[],
  maxBatches: number,
): { readonly dispatched: readonly ReviewBatch[]; readonly skipped: readonly ReviewBatch[] } {
  if (packed.length <= maxBatches) return { dispatched: packed, skipped: [] }
  const prioritized = [
    ...packed.filter((batch) => !batch.isPureEcho),
    ...packed.filter((batch) => batch.isPureEcho),
  ]
  return {
    dispatched: prioritized.slice(0, maxBatches),
    skipped: prioritized.slice(maxBatches),
  }
}

export type AutoReviewModelResolution =
  | { readonly kind: "ok"; readonly model: Model.Ref | undefined }
  | { readonly kind: "no-small-model" }

/**
 * Resolves the auto-review model and prevents silent fallback to a potentially premium session model when a live
 * model catalog is available but no configured or fast/small model could be resolved.
 */
export const resolveAutoReviewModelStrict = Effect.fn("KiloReview.resolveAutoReviewModelStrict")(function* (
  ctx: Context,
  sessionID: SessionID,
): Effect.fn.Return<AutoReviewModelResolution> {
  const model = yield* resolveReviewModel(ctx, sessionID, true)
  if (model) return { kind: "ok", model }
  const modelService = yield* Effect.serviceOption(Model.Service)
  const hasCatalog = Option.isSome(modelService) || typeof ctx.model?.list === "function"
  if (hasCatalog) return { kind: "no-small-model" }
  return { kind: "ok", model: undefined }
})
