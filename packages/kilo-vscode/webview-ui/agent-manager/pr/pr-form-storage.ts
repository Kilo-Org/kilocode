import type { PRTarget } from "../../../src/shared/pr-comment-actions"

export interface PRLineDraft {
  head: string
  path: string
  side: "LEFT" | "RIGHT"
  startLine: number
  endLine: number
  source: string
  body: string
}

// The standalone Changes viewer's projectId is a host request token, regenerated
// on restart. Its stable review scope identifies the checkout instead.
export function prDraftKey(route: PRTarget, action: "line" | "reply" | "edit", id?: string, reviewScope?: string) {
  const workspace = (window as Window & { KILO_AGENT_MANAGER_WORKSPACE?: string }).KILO_AGENT_MANAGER_WORKSPACE
  return (
    "kilo.pr-draft.v1:" +
    JSON.stringify([
      workspace,
      reviewScope ?? route.projectId,
      route.worktreeId,
      route.prUrl,
      route.prNumber,
      action,
      id,
    ])
  )
}

export function readPRDraft(key: string) {
  try {
    return localStorage.getItem(key)
  } catch (error) {
    console.warn("[Kilo] Could not restore PR comment draft", error)
    return null
  }
}

export function writePRDraft(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
    return true
  } catch (error) {
    console.warn("[Kilo] Could not persist PR comment draft", error)
    return false
  }
}

export function restoreLineDraft(key: string): PRLineDraft | undefined {
  const raw = readPRDraft(key)
  if (raw === null) return
  try {
    const draft: PRLineDraft = JSON.parse(raw)
    if (
      typeof draft?.body === "string" &&
      typeof draft.head === "string" &&
      typeof draft.source === "string" &&
      typeof draft.path === "string" &&
      (draft.side === "LEFT" || draft.side === "RIGHT") &&
      Number.isSafeInteger(draft.startLine) &&
      Number.isSafeInteger(draft.endLine) &&
      draft.startLine > 0 &&
      draft.endLine >= draft.startLine
    )
      return draft
  } catch (error) {
    console.warn("[Kilo] Could not read PR line draft", error)
  }
  writePRDraft(key, null)
}
