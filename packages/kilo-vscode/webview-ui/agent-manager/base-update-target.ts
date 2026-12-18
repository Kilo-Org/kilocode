import type { ModelRef, SessionInfo } from "@opencode/client"

/** The session an update runs in, with the model and agent that session uses. */
export type BaseUpdateTarget = {
  sessionId?: string
  model?: { providerID: string; modelID: string }
  variant?: string
  agent?: string
}

/**
 * The visible session as the update target, but only when the managed state places it in the worktree being
 * updated. The session catalog also tags sessions the host does not track, and the host rejects any session it
 * does not know, so membership comes from the managed sessions rather than the catalog. An unrelated or missing
 * session leaves the host to pick one.
 */
export function baseUpdateTarget(input: {
  worktreeId: string
  session: SessionInfo | undefined
  managedSessions: ReadonlyArray<{ id: string; worktreeId: string | null }>
  draft?: ModelRef
}): BaseUpdateTarget {
  const session = input.session
  const managed = session
    ? input.managedSessions.some((item) => item.id === session.id && item.worktreeId === input.worktreeId)
    : false
  if (!session || !managed) return {}
  // Prefer the composer's uncommitted model draft over the last server-committed model so an idle pick applies.
  const model = input.draft ?? session.model
  return {
    sessionId: session.id,
    ...(model ? { model: { providerID: model.providerID, modelID: model.id } } : {}),
    ...(model?.variant && model.variant !== "default" ? { variant: model.variant } : {}),
    ...(session.agent ? { agent: session.agent } : {}),
  }
}
