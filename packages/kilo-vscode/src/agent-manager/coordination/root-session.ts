import type { WorktreeStateManager } from "../WorktreeStateManager"

/** Child creation and the Documents viewer must agree even when an intermediate worktree was freed. */
export function rootSession(
  state: WorktreeStateManager | undefined,
  sessionID: string | undefined,
): string | undefined {
  if (!sessionID) return undefined
  const seen = new Set<string>()
  let current = sessionID
  while (!seen.has(current)) {
    seen.add(current)
    const parent = state?.getSession?.(current)?.parentSessionId ?? state?.getFreedChild?.(current)?.parentSessionId
    if (!parent) return current
    current = parent
  }
  return sessionID
}
