import type { SessionInfo, SessionTurnClosedMessage } from "../types/messages"

export type CompletionKind = "done" | "error"

export interface CompletionItem {
  id: string
  kind: CompletionKind
  title: string
  eventID: string
}

export interface CompletionContext {
  enabled: boolean
  open: readonly string[]
  active?: string
  session?: SessionInfo
  untitled: string
}

/** Turn a sessionTurnClosed event into a prompt item, when it is a background tab completion. */
export function completionItem(message: SessionTurnClosedMessage, ctx: CompletionContext): CompletionItem | undefined {
  if (!ctx.enabled) return
  if (message.reason !== "completed" && message.reason !== "error") return
  if (message.parentID) return
  if (!ctx.open.includes(message.sessionID)) return
  if (ctx.active === message.sessionID) return
  if (ctx.session?.parentID) return
  return {
    id: message.sessionID,
    kind: message.reason === "error" ? "error" : "done",
    title: ctx.session?.title?.trim() || ctx.untitled,
    eventID: message.eventID,
  }
}

/** Add a completion to the queue; one session never appears twice. */
export function enqueueItem(queue: readonly CompletionItem[], item: CompletionItem): CompletionItem[] {
  const index = queue.findIndex((entry) => entry.id === item.id)
  if (index === -1) return [...queue, item]
  return queue.map((entry, at) => (at === index ? { ...entry, kind: item.kind, title: item.title } : entry))
}

/** Remove the visible completion and reveal the next queued one. */
export function dismissItem(queue: readonly CompletionItem[]): CompletionItem[] {
  return queue.slice(1)
}

/** Drop completions for tabs that are now active or no longer open. */
export function pruneItems(queue: CompletionItem[], open: readonly string[], active?: string): CompletionItem[] {
  const next = queue.filter((entry) => entry.id !== active && open.includes(entry.id))
  return next.length === queue.length ? queue : next
}
