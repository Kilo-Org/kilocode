// Permission and question request events shared by Agent Manager coordination and worktree activity.

export type SessionRequestEvent = {
  sessionID: string
  id: string
  kind: "permission" | "question"
  add: boolean
}

/** Parse a permission or question event into the request it opens or closes. */
export function parseSessionRequestEvent(type: unknown, data: unknown): SessionRequestEvent | undefined {
  const value = record(data)
  if (!value) return undefined
  if (type === "form.created") {
    const form = record(value.form)
    const sessionID = string(form?.sessionID)
    const id = string(form?.id)
    return sessionID && id ? { sessionID, id, kind: "question", add: true } : undefined
  }
  if (type !== "permission.asked" && type !== "permission.replied" && type !== "form.replied" && type !== "form.cancelled")
    return undefined
  const sessionID = string(value.sessionID)
  const id = type === "permission.asked" ? string(value.id) : (string(value.requestID) ?? string(value.id))
  if (!sessionID || !id) return undefined
  const kind = type === "permission.asked" || type === "permission.replied" ? "permission" : "question"
  return { sessionID, id, kind, add: type === "permission.asked" }
}

export function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined
}

export function string(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined
}
