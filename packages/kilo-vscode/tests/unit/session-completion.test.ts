import { describe, expect, it } from "bun:test"
import type { SessionInfo, SessionTurnClosedMessage } from "../../webview-ui/src/types/messages"
import {
  completionItem,
  dismissItem,
  enqueueItem,
  pruneItems,
  type CompletionItem,
} from "../../webview-ui/src/utils/session-completion"

const message = (over: Partial<SessionTurnClosedMessage> = {}): SessionTurnClosedMessage => ({
  type: "sessionTurnClosed",
  sessionID: "tab-a",
  eventID: "event-1",
  reason: "completed",
  ...over,
})

const info = (over: Partial<SessionInfo> = {}): SessionInfo => ({
  id: "tab-a",
  title: "Background task",
  createdAt: "2026-12-29T10:00:00.000Z",
  updatedAt: "2026-12-29T10:00:00.000Z",
  ...over,
})

const ctx = (over: Partial<Parameters<typeof completionItem>[1]> = {}) => ({
  enabled: true,
  open: ["tab-a", "tab-b"],
  active: "tab-b",
  session: info(),
  untitled: "Untitled",
  ...over,
})

const entry = (over: Partial<CompletionItem> = {}): CompletionItem => ({
  id: "tab-a",
  kind: "done",
  title: "Background task",
  eventID: "event-1",
  ...over,
})

describe("completion prompt item", () => {
  it("creates a prompt for a finished background tab", () => {
    expect(completionItem(message(), ctx())).toEqual({
      id: "tab-a",
      kind: "done",
      title: "Background task",
      eventID: "event-1",
    })
  })

  it("uses the error kind and untitled fallback", () => {
    const item = completionItem(message({ reason: "error" }), ctx({ session: undefined }))
    expect(item).toEqual({
      id: "tab-a",
      kind: "error",
      title: "Untitled",
      eventID: "event-1",
    })
  })

  it("falls back to the untitled label for blank titles", () => {
    const item = completionItem(message(), ctx({ session: info({ title: "   " }) }))
    expect(item?.title).toBe("Untitled")
  })

  it("ignores disabled, non-terminal and child completions", () => {
    expect(completionItem(message(), ctx({ enabled: false }))).toBeUndefined()
    expect(completionItem(message({ reason: "interrupted" }), ctx())).toBeUndefined()
    expect(completionItem(message({ reason: "superseded" }), ctx())).toBeUndefined()
    expect(completionItem(message({ parentID: "parent" }), ctx())).toBeUndefined()
    expect(completionItem(message(), ctx({ session: info({ parentID: "parent" }) }))).toBeUndefined()
  })

  it("ignores the active tab and tabs that are not open", () => {
    expect(completionItem(message(), ctx({ active: "tab-a" }))).toBeUndefined()
    expect(completionItem(message(), ctx({ open: ["tab-b"] }))).toBeUndefined()
    expect(completionItem(message({ sessionID: "tab-c" }), ctx())).toBeUndefined()
  })
})

describe("completion prompt queue", () => {
  it("appends new items and keeps order", () => {
    const first = entry()
    const second = entry({ id: "tab-b", eventID: "event-2", title: "Second" })
    expect(enqueueItem([], first)).toEqual([first])
    expect(enqueueItem([first], second)).toEqual([first, second])
  })

  it("updates an existing session instead of duplicating it", () => {
    const first = entry()
    const next = enqueueItem([first], entry({ kind: "error", title: "Updated" }))
    expect(next).toEqual([{ ...first, kind: "error", title: "Updated" }])
  })

  it("dismisses the first item and reveals the rest", () => {
    const first = entry()
    const second = entry({ id: "tab-b", eventID: "event-2" })
    expect(dismissItem([first, second])).toEqual([second])
    expect(dismissItem([])).toEqual([])
  })

  it("prunes active, closed and non-open tabs", () => {
    const first = entry()
    const second = entry({ id: "tab-b", eventID: "event-2" })
    const third = entry({ id: "tab-c", eventID: "event-3" })
    expect(pruneItems([first, second, third], ["tab-a", "tab-b", "tab-c"], "tab-a")).toEqual([second, third])
    expect(pruneItems([first, second], ["tab-a"], "tab-c")).toEqual([first])
    expect(pruneItems([first, second], ["tab-a", "tab-b"], "tab-c")).toEqual([first, second])
  })

  it("returns the same queue reference when nothing is pruned", () => {
    const queue = [entry()]
    expect(pruneItems(queue, ["tab-a", "tab-b"], "tab-b")).toBe(queue)
  })
})
