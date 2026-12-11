import { describe, expect, it } from "bun:test"
import type { SessionMessageInfo } from "@opencode/client"
import {
  TODO_TITLE_MAX,
  todoFinished,
  todoFit,
  todoMoment,
  todoStats,
  todoVisible,
  type TodoItem,
} from "../webview-ui/src/components/chat/todo/todo-dock"
import {
  hasTodoWrite,
  mergeTodoState,
  rememberScannedTodo,
  scanTodoHistory,
  TODO_SCAN_LIMIT,
  todoState,
  type TodoMessageClient,
  type TodoState,
} from "../webview-ui/src/v2/todo-state"

// Same shape as the backend sends: no ID, the text is the identity.
const item = (name: string, status: TodoItem["status"]): TodoItem => ({ content: `Item ${name}`, status })

describe("todoStats", () => {
  it("leaves cancelled items out of the total", () => {
    const stats = todoStats([item("1", "completed"), item("2", "cancelled"), item("3", "pending")])
    expect(stats.done).toBe(1)
    expect(stats.total).toBe(2)
    expect(stats.all).toBe(false)
    expect(stats.active?.content).toBe("Item 3")
  })

  it("prefers the item in progress over the next pending one", () => {
    expect(todoStats([item("1", "pending"), item("2", "in_progress")]).active?.content).toBe("Item 2")
  })

  it("treats a list of only cancelled items as empty", () => {
    const stats = todoStats([item("1", "cancelled")])
    expect(stats.total).toBe(0)
    expect(stats.all).toBe(false)
  })
})

describe("todoVisible", () => {
  const open = todoStats([item("1", "completed"), item("2", "pending")])
  const done = todoStats([item("1", "completed"), item("2", "completed")])

  it("always shows a list with open items", () => {
    expect(todoVisible(open, "msg_1", "msg_9")).toBe(true)
  })

  it("keeps a finished list until a newer user message starts another run", () => {
    expect(todoVisible(done, "msg_5", "msg_3")).toBe(true)
    expect(todoVisible(done, "msg_5", "msg_7")).toBe(false)
  })

  it("hides an empty list", () => {
    expect(todoVisible(todoStats([]), undefined, undefined)).toBe(false)
  })
})

describe("todoFinished", () => {
  it("fires when the last open item of the same list finishes", () => {
    const prev = todoStats([item("1", "completed"), item("2", "in_progress")])
    const next = todoStats([item("1", "completed"), item("2", "completed")])
    expect(todoFinished(prev, next)).toBe(true)
  })

  it("does not fire for a list that arrives already done", () => {
    const next = todoStats([item("1", "completed")])
    expect(todoFinished(todoStats([]), next)).toBe(false)
    expect(todoFinished(next, next)).toBe(false)
  })

  it("does not fire when a done list replaces another list", () => {
    const prev = todoStats([item("1", "completed"), item("2", "pending")])
    const next = todoStats([item("a", "completed"), item("b", "completed")])
    expect(todoFinished(prev, next)).toBe(false)
  })

  it("does not fire when the replaced list only shares items that were already done", () => {
    const prev = todoStats([item("1", "completed"), item("2", "pending")])
    const next = todoStats([item("1", "completed"), item("b", "completed")])
    expect(todoFinished(prev, next)).toBe(false)
  })
})

describe("todoMoment", () => {
  const partial = {
    id: "session",
    stats: todoStats([item("1", "completed"), item("2", "completed"), item("3", "in_progress")]),
    last: "msg_2",
    user: "msg_1",
  }
  const done = {
    ...partial,
    stats: todoStats([item("1", "completed"), item("2", "completed"), item("3", "completed")]),
    last: "msg_4",
  }

  it("celebrates when a later write completes the list", () => {
    expect(todoMoment(partial, done)).toEqual({ clear: true, celebrate: true, live: true })
  })

  it("does not celebrate a complete list after a new user message", () => {
    const moment = todoMoment({ ...done, user: "msg_3" }, { ...done, user: "msg_5" })
    expect(moment.clear).toBe(true)
    expect(moment.celebrate).toBe(false)
  })

  it("does not celebrate a complete list that replaces another complete list", () => {
    const moment = todoMoment({ ...done, last: "msg_2" }, done)
    expect(moment.clear).toBe(true)
    expect(moment.celebrate).toBe(false)
  })
})

describe("todoFit", () => {
  const base = { chip: 26, count: 28, gap: 2, goal: { full: 90, compact: 26 } }

  it("shows everything when there is room", () => {
    expect(todoFit({ ...base, space: 600, title: 140 })).toEqual({ title: 140, count: true, compact: false })
  })

  it("caps a long title", () => {
    expect(todoFit({ ...base, space: 900, title: 500 }).title).toBe(TODO_TITLE_MAX)
  })

  it("truncates the title before it hides the goal label", () => {
    const fit = todoFit({ ...base, space: 240, title: 200 })
    expect(fit.compact).toBe(false)
    expect(fit.title).toBe(240 - 26 - 28 - 92)
  })

  it("hides the goal label, then the title, then the count", () => {
    expect(todoFit({ ...base, space: 150, title: 200 })).toEqual({ title: 68, count: true, compact: true })
    expect(todoFit({ ...base, space: 100, title: 200 })).toEqual({ title: 0, count: true, compact: true })
    expect(todoFit({ ...base, space: 60, title: 200 })).toEqual({ title: 0, count: false, compact: true })
  })

  it("keeps the goal label when there is no title to show", () => {
    expect(todoFit({ ...base, space: 150, title: 0 })).toEqual({ title: 0, count: true, compact: false })
  })

  it("never compacts a goal that is not there", () => {
    expect(todoFit({ ...base, goal: undefined, space: 40, title: 200 })).toEqual({
      title: 0,
      count: false,
      compact: false,
    })
  })
})

describe("todoState", () => {
  const user = (id: string): SessionMessageInfo => ({ id, type: "user", text: id, time: { created: 1 } })
  const write = (id: string, todos: unknown, status = "completed") =>
    ({
      id,
      type: "assistant",
      time: { created: 1 },
      content: [
        {
          type: "tool",
          id: `${id}-part`,
          name: "todowrite",
          time: { created: 1 },
          state: status === "completed" ? { status, input: {}, content: [], metadata: { todos } } : { status, input: {} },
        },
      ],
    }) as unknown as SessionMessageInfo

  it("reads the latest completed todowrite call", () => {
    const state = todoState([
      user("msg_1"),
      write("msg_2", [item("1", "pending")]),
      write("msg_3", [item("1", "completed"), item("2", "in_progress")]),
    ])
    expect(state.items).toEqual([item("1", "completed"), item("2", "in_progress")])
    expect(state.last).toBe("msg_3")
    expect(state.user).toBe("msg_1")
  })

  it("ignores a write that has not completed", () => {
    const state = todoState([write("msg_1", [item("1", "pending")]), write("msg_2", [item("2", "pending")], "running")])
    expect(state.items).toEqual([item("1", "pending")])
    expect(state.last).toBe("msg_1")
  })

  it("clears the list with an empty write", () => {
    expect(todoState([write("msg_1", [item("1", "pending")]), write("msg_2", [])]).items).toEqual([])
  })

  it("ignores malformed items and keeps the last valid list", () => {
    const state = todoState([
      write("msg_1", [item("1", "pending")]),
      write("msg_2", [{ content: 1, status: "pending" }, { content: "ok", status: "unknown" }]),
    ])
    expect(state.items).toEqual([item("1", "pending")])
    expect(state.last).toBe("msg_1")
  })

  it("drops a reverted write and keeps the list before it", () => {
    const state = todoState([write("msg_1", [item("1", "pending")]), write("msg_2", [item("2", "pending")])], {
      messageID: "msg_2",
    })
    expect(state.items).toEqual([item("1", "pending")])
    expect(state.last).toBe("msg_1")
  })

  it("keeps only the parts before a reverted part", () => {
    const message = {
      id: "msg_1",
      type: "assistant",
      time: { created: 1 },
      content: [
        {
          type: "tool",
          id: "part-a",
          name: "todowrite",
          time: { created: 1 },
          state: { status: "completed", input: {}, content: [], metadata: { todos: [item("a", "pending")] } },
        },
        {
          type: "tool",
          id: "part-b",
          name: "todowrite",
          time: { created: 1 },
          state: { status: "completed", input: {}, content: [], metadata: { todos: [item("b", "pending")] } },
        },
      ],
    } as unknown as SessionMessageInfo
    expect(todoState([message], { messageID: "msg_1", partID: "part-b" }).items).toEqual([item("a", "pending")])
    expect(todoState([message], { messageID: "msg_1", partID: "part-b" }).last).toBe("msg_1")
    expect(todoState([message], { messageID: "msg_1" }).items).toEqual([])
    expect(todoState([message], { messageID: "msg_1" }).last).toBeUndefined()
  })

  it("uses the latest user message as the run boundary, not a synthetic one", () => {
    const synthetic = { id: "msg_3", type: "synthetic", text: "result", time: { created: 1 } } as SessionMessageInfo
    expect(todoState([user("msg_1"), synthetic, write("msg_2", [item("1", "pending")])]).user).toBe("msg_1")
  })

  it("ignores a reverted user message for the run boundary", () => {
    const state = todoState([user("msg_1"), write("msg_2", [item("1", "pending")]), user("msg_3")], {
      messageID: "msg_3",
    })
    expect(state.user).toBe("msg_1")
  })

  it("keeps a finished list hidden while a newer write has not completed", () => {
    const state = todoState([
      user("msg_3"),
      write("msg_2", [item("1", "completed"), item("2", "completed")]),
      write("msg_4", [item("1", "completed"), item("2", "completed"), item("3", "pending")], "running"),
    ])
    expect(state.last).toBe("msg_2")
    expect(todoVisible(todoStats(state.items), state.last, state.user)).toBe(false)
  })

  it("keeps writes of steps delivered before a reverted queued prompt", () => {
    // The queued prompt msg_2 was admitted before the step msg_3 ran, so its ID sorts first; position decides.
    const messages = [user("msg_1"), write("msg_3", [item("1", "pending")]), user("msg_2"), write("msg_4", [])]
    const state = todoState(messages, { messageID: "msg_2" })
    expect(state.items).toEqual([item("1", "pending")])
    expect(state.last).toBe("msg_3")
    expect(state.user).toBe("msg_1")
    expect(hasTodoWrite(messages.slice(0, 3), { messageID: "msg_2" })).toBe(true)
  })

  it("restores the newer list when the revert clears", () => {
    const messages = [user("msg_1"), write("msg_2", [item("1", "pending")]), user("msg_3"), write("msg_4", [])]
    expect(todoState(messages, { messageID: "msg_3" }).items).toEqual([item("1", "pending")])
    expect(todoState(messages).items).toEqual([])
  })

  it("treats a reverted write as absent when deciding whether to page older history", () => {
    const messages = [write("msg_1", [item("1", "pending")])]
    expect(hasTodoWrite(messages)).toBe(true)
    expect(hasTodoWrite(messages, { messageID: "msg_1" })).toBe(false)
  })

  it("treats running, errored, or malformed todowrite parts as absent while keeping empty completed clears", () => {
    expect(hasTodoWrite([write("msg_1", [item("1", "pending")], "running")])).toBe(false)
    expect(hasTodoWrite([write("msg_1", [item("1", "pending")], "error")])).toBe(false)
    expect(hasTodoWrite([write("msg_1", [{ content: 123, status: "pending" }])])).toBe(false)
    expect(hasTodoWrite([write("msg_1", [])])).toBe(true)
  })
})

describe("rememberScannedTodo", () => {
  it("retains multiple session/revert entries and evicts oldest keys from started", () => {
    const started = new Set(["A:", "A:rev", "B:"])
    let cache = new Map<string, TodoState>()
    const a = { items: [item("a", "pending")], last: "m1", user: "u1" }
    const aRev = { items: [item("r", "pending")], last: "m0", user: "u0" }
    const b = { items: [item("b", "pending")], last: "m2", user: "u2" }

    cache = rememberScannedTodo(cache, started, "A:", a, 2)
    cache = rememberScannedTodo(cache, started, "A:rev", aRev, 2)
    expect(cache.get("A:")).toEqual(a)
    expect(cache.get("A:rev")).toEqual(aRev)

    // Exceeding the limit evicts "A:" from both the cache and started so returning later rescans.
    cache = rememberScannedTodo(cache, started, "B:", b, 2)
    expect(cache.has("A:")).toBe(false)
    expect(started.has("A:")).toBe(false)
    expect(cache.get("A:rev")).toEqual(aRev)
    expect(cache.get("B:")).toEqual(b)
  })
})

describe("mergeTodoState", () => {
  it("prefers live state whenever the loaded window already has a todowrite", () => {
    const live = { items: [item("live", "pending")], last: "msg_20", user: "msg_19" }
    const scanned = { items: [item("old", "completed")], last: "msg_5", user: "msg_4" }
    expect(mergeTodoState(live, true, scanned)).toEqual(live)
  })

  it("uses scanned items and last while preserving a newer live user boundary", () => {
    const live = { items: [], last: undefined, user: "msg_30" }
    const scanned = { items: [item("old", "completed")], last: "msg_5", user: "msg_4" }
    expect(mergeTodoState(live, false, scanned)).toEqual({
      items: scanned.items,
      last: "msg_5",
      user: "msg_30",
    })
  })

  it("falls back to scanned user when the live window has no user message", () => {
    const live = { items: [], last: undefined, user: undefined }
    const scanned = { items: [item("old", "pending")], last: "msg_5", user: "msg_4" }
    expect(mergeTodoState(live, false, scanned)).toEqual(scanned)
  })
})

describe("scanTodoHistory", () => {
  const user = (id: string): SessionMessageInfo => ({ id, type: "user", text: id, time: { created: 1 } })
  const write = (id: string, todos: unknown, status = "completed") =>
    ({
      id,
      type: "assistant",
      time: { created: 1 },
      content: [
        {
          type: "tool",
          id: `${id}-part`,
          name: "todowrite",
          time: { created: 1 },
          state: status === "completed" ? { status, input: {}, content: [], metadata: { todos } } : { status, input: {} },
        },
      ],
    }) as unknown as SessionMessageInfo

  function mockClient(
    pages: Array<{ data: SessionMessageInfo[]; next?: string | null }>,
    onCall?: (index: number, signal?: AbortSignal) => void,
  ) {
    const calls: Array<{ sessionID: string; limit?: number; order?: "asc" | "desc"; cursor?: string; signal?: AbortSignal }> = []
    const client: TodoMessageClient = {
      message: {
        list: async (input, options) => {
          const index = input.cursor ? Number(input.cursor) : 0
          calls.push({ ...input, signal: options?.signal })
          onCall?.(index, options?.signal)
          const page = pages[index] ?? { data: [], next: null }
          return { data: page.data, cursor: { next: page.next ?? null } }
        },
      },
    }
    return { client, calls }
  }

  it("stops paging as soon as a todowrite appears and queries newest-first in large pages", async () => {
    const { client, calls } = mockClient([
      { data: Array.from({ length: TODO_SCAN_LIMIT }, (_, i) => user(`u_${300 - i}`)), next: "1" },
      { data: [user("u_99"), write("msg_50", [item("a", "in_progress")]), user("u_40")], next: "2" },
      { data: [write("msg_1", [item("stale", "pending")])], next: null },
    ])

    const state = await scanTodoHistory(client, "ses_1", undefined)
    expect(calls).toEqual([
      { sessionID: "ses_1", limit: TODO_SCAN_LIMIT, order: "desc", signal: undefined },
      { sessionID: "ses_1", limit: TODO_SCAN_LIMIT, cursor: "1", signal: undefined },
    ])
    expect(state?.items).toEqual([item("a", "in_progress")])
    expect(state?.last).toBe("msg_50")
    expect(state?.user).toBe("u_300")
  })

  it("keeps paging past running or malformed todowrite parts to find the last completed write", async () => {
    const filler = Array.from({ length: TODO_SCAN_LIMIT - 2 }, (_, i) => user(`u_${300 - i}`))
    const { client, calls } = mockClient([
      { data: [write("msg_200", [item("live", "pending")], "running"), write("msg_199", [{ bad: true }]), ...filler], next: "1" },
      { data: [write("msg_50", [item("kept", "in_progress")]), user("u_40")], next: null },
    ])

    const state = await scanTodoHistory(client, "ses_1", undefined)
    expect(calls).toHaveLength(2)
    expect(state?.items).toEqual([item("kept", "in_progress")])
    expect(state?.last).toBe("msg_50")
  })

  it("skips a reverted todowrite and finds the earlier active one", async () => {
    const { client } = mockClient([
      { data: [write("msg_90", [item("reverted", "pending")]), user("msg_80"), write("msg_50", [item("kept", "pending")]), user("msg_40")], next: null },
    ])

    const state = await scanTodoHistory(client, "ses_1", { messageID: "msg_80" })
    expect(state?.items).toEqual([item("kept", "pending")])
    expect(state?.last).toBe("msg_50")
    expect(state?.user).toBe("msg_40")
  })

  it("bounds pages scanned, forwards the AbortSignal, and stops on mid-flight abort", async () => {
    const full = Array.from({ length: TODO_SCAN_LIMIT }, (_, i) => user(`u_${i}`))
    const { client, calls } = mockClient([
      { data: full, next: "1" },
      { data: full, next: "2" },
      { data: full, next: "3" },
      { data: [write("msg_1", [item("too-old", "pending")])], next: null },
    ])

    const result = await scanTodoHistory(client, "ses_1", undefined, undefined, 2)
    expect(calls).toHaveLength(2)
    expect(result?.items).toEqual([])

    // Abort mid-flight while page 1 is resolving: forwards signal, returns undefined, never requests page 2.
    const mid = new AbortController()
    const midMock = mockClient(
      [
        { data: full, next: "1" },
        { data: [write("msg_1", [item("never", "pending")])], next: null },
      ],
      () => mid.abort(),
    )
    expect(await scanTodoHistory(midMock.client, "ses_1", undefined, mid.signal)).toBeUndefined()
    expect(midMock.calls).toHaveLength(1)
    expect(midMock.calls[0]?.signal).toBe(mid.signal)

    // Abort mid-flight with client rejecting (real fetch behavior): propagates abort error without requesting page 2.
    const rejectCtl = new AbortController()
    let rejectCalls = 0
    const rejectingClient: TodoMessageClient = {
      message: {
        list: async (_input, options) => {
          rejectCalls++
          expect(options?.signal).toBe(rejectCtl.signal)
          rejectCtl.abort()
          throw new DOMException("Aborted", "AbortError")
        },
      },
    }
    await expect(scanTodoHistory(rejectingClient, "ses_1", undefined, rejectCtl.signal)).rejects.toThrow("Aborted")
    expect(rejectCalls).toBe(1)
  })
})