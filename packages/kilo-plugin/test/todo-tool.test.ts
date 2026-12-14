import { describe, expect, test } from "bun:test"
import { SessionStore } from "@opencode/core/session/store"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { Effect, Layer } from "effect"
import { KiloTodoPlugin } from "../src/todo"

const todos = [
  { content: "Inspect files", status: "in_progress" },
  { content: "Implement fix", status: "pending" },
] as const

type View = {
  mode: "full" | "compact"
  todos: Array<Record<string, unknown>>
  hiddenBefore: number
  hiddenAfter: number
  changed: number
}
type Result = { metadata?: { todos?: unknown; view?: View } }
type Added = {
  name: string
  description: string
  execute: (input: never, context: never) => Effect.Effect<Result, unknown>
}
type Editor = {
  remove: (id: string) => void
  add: (tool: Added) => void
}
type Read = (input: SessionStore.MessagesInput) => Effect.Effect<SessionMessage.MediaInfo[], unknown>

const sessionID = Session.ID.make("ses_todo_test")
const context = { sessionID, agent: "build", messageID: "msg_todo_test", id: "call_todo_test" }

const assistant = (id: string, content: unknown[]) =>
  ({
    id: SessionMessage.ID.make(id),
    type: "assistant",
    content,
  }) as unknown as SessionMessage.MediaInfo

const todoPart = (list: ReadonlyArray<{ content: string; status: string }>, status = "completed") =>
  ({
    type: "tool",
    id: "part-todo-1",
    name: "todowrite",
    time: { created: 1 },
    state: { status, input: { todos: list }, content: [], metadata: { todos: list } },
  }) as unknown

const history = (list: ReadonlyArray<{ content: string; status: string }>) => [assistant("msg_todo", [todoPart(list)])]

async function added(read: Read) {
  const removed: string[] = []
  const tools: Added[] = []
  const editor: Editor = {
    remove: (id) => removed.push(id),
    add: (tool) => tools.push(tool),
  }
  const ctx = {
    tool: { transform: (fn: (editor: Editor) => void) => Effect.sync(() => fn(editor)) },
    permission: { assert: () => Effect.void },
  }
  const plugin = KiloTodoPlugin.effect(ctx as never).pipe(
    Effect.scoped,
    Effect.provide(Layer.mock(SessionStore.Service, { messagesWithRefs: read as never })),
  )
  await Effect.runPromise(plugin)
  return { removed, tool: tools[0]! }
}

describe("KiloTodoPlugin", () => {
  test("replaces the gated tool with the Kilo tool on every location", async () => {
    const { removed, tool } = await added(() => Effect.succeed([]))

    expect(removed).toEqual(["todowrite"])
    expect(tool.name).toBe("todowrite")
    expect(tool.description).toContain("call this tool before starting the first item")
    expect(tool.description).toContain("After completing each item, call this tool before starting the next item")
    expect(tool.description).toContain("Do not complete multiple items or continue through multiple steps")

    const result = await Effect.runPromise(tool.execute({ todos } as never, context as never))
    expect(result.metadata?.todos).toEqual(todos)
    expect(result.metadata?.view).toEqual({
      mode: "full",
      todos: [...todos],
      hiddenBefore: 0,
      hiddenAfter: 0,
      changed: 2,
    })
  })

  test("emits a compact view from the previous list with a newest-first store page", async () => {
    const before = Array.from({ length: 10 }, (_, index) => ({
      content: `Task ${index + 1}`,
      status: index < 4 ? "completed" : "pending",
    }))
    const after = before.map((todo, index) => (index === 4 ? { ...todo, status: "in_progress" } : todo))
    const calls: SessionStore.MessagesInput[] = []
    const { tool } = await added((input) => {
      calls.push(input)
      return Effect.succeed(history(before))
    })

    const result = await Effect.runPromise(tool.execute({ todos: after } as never, context as never))
    expect(calls).toEqual([{ sessionID, type: "assistant", order: "desc", limit: 20 }])
    expect(result.metadata?.view).toEqual({
      mode: "compact",
      todos: [
        { content: "Task 4", status: "completed", changed: false },
        { content: "Task 5", status: "in_progress", changed: true, started: true },
        { content: "Task 6", status: "pending", changed: false },
      ],
      hiddenBefore: 3,
      hiddenAfter: 4,
      changed: 1,
    })
  })

  test("pages older assistant messages and skips incomplete or malformed todo parts", async () => {
    const before = [
      { content: "One", status: "pending" },
      { content: "Two", status: "in_progress" },
      { content: "Three", status: "pending" },
    ]
    const after = [
      { content: "One", status: "completed" },
      { content: "Two", status: "in_progress" },
      { content: "Three", status: "pending" },
    ]
    const malformed = {
      type: "tool",
      id: "part-malformed",
      name: "todowrite",
      time: { created: 1 },
      state: {
        status: "completed",
        input: {},
        content: [],
        metadata: { todos: [{ content: 123, status: "pending" }] },
      },
    } as unknown
    const page = [
      assistant("msg_running", [todoPart([], "running")]),
      assistant("msg_malformed", [malformed]),
      ...Array.from({ length: 18 }, (_, index) => assistant(`msg_other_${index}`, [])),
    ]
    const calls: SessionStore.MessagesInput[] = []
    const { tool } = await added((input) => {
      calls.push(input)
      return Effect.succeed(input.cursor ? history(before) : page)
    })

    const result = await Effect.runPromise(tool.execute({ todos: after } as never, context as never))
    expect(calls).toEqual([
      { sessionID, type: "assistant", order: "desc", limit: 20 },
      {
        sessionID,
        type: "assistant",
        order: "desc",
        limit: 20,
        cursor: { id: SessionMessage.ID.make("msg_other_17"), direction: "next" },
      },
    ])
    expect(result.metadata?.view).toEqual({
      mode: "compact",
      todos: [
        { content: "One", status: "completed", done: true, changed: true },
        { content: "Two", status: "in_progress", changed: false },
      ],
      hiddenBefore: 0,
      hiddenAfter: 1,
      changed: 1,
    })
  })

  test("falls back to the full list when session history is unavailable", async () => {
    const { tool } = await added(() => Effect.fail(new Error("unavailable")))

    const result = await Effect.runPromise(tool.execute({ todos } as never, context as never))
    expect(result.metadata?.view).toMatchObject({ mode: "full", todos: [...todos], hiddenBefore: 0, hiddenAfter: 0 })
  })
})
