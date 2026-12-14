import { describe, expect, test } from "bun:test"
import { SessionStore } from "@opencode/core/session/store"
import { Effect, Layer } from "effect"
import { KiloTodoPlugin } from "../src/todo"

const todos = [
  { content: "Inspect files", status: "in_progress" },
  { content: "Implement fix", status: "pending" },
] as const

type Result = { metadata?: { todos?: unknown } }
type Added = {
  name: string
  description: string
  execute: (input: never, context: never) => Effect.Effect<Result, unknown>
}
type Editor = {
  remove: (id: string) => void
  add: (tool: Added) => void
}

describe("KiloTodoPlugin", () => {
  test("replaces the gated tool with the Kilo tool on every location", async () => {
    const removed: string[] = []
    const added: Added[] = []
    const editor: Editor = {
      remove: (id) => removed.push(id),
      add: (tool) => added.push(tool),
    }
    const ctx = {
      tool: { transform: (fn: (editor: Editor) => void) => Effect.sync(() => fn(editor)) },
      permission: { assert: () => Effect.void },
    }

    const history: unknown[] = []
    const store = Layer.mock(SessionStore.Service, { messages: () => Effect.succeed(history as never[]) })
    await Effect.runPromise(Effect.scoped(KiloTodoPlugin.effect(ctx as never)).pipe(Effect.provide(store)))

    expect(removed).toEqual(["todowrite"])
    expect(added).toHaveLength(1)
    expect(added[0]?.name).toBe("todowrite")
    expect(added[0]?.description).toContain("call this tool before starting the first item")
    expect(added[0]?.description).toContain("After completing each item, call this tool before starting the next item")
    expect(added[0]?.description).toContain("Do not complete multiple items or continue through multiple steps")

    const result = await Effect.runPromise(added[0]!.execute({ todos } as never, {} as never))
    expect(result.metadata?.todos).toEqual(todos)
    expect(result.metadata).not.toHaveProperty("view")

    const before = Array.from({ length: 8 }, (_, i) => ({
      content: `Task ${i}`,
      status: i === 3 ? "in_progress" : "pending",
    }))
    history.push({
      type: "assistant",
      content: [{ type: "tool", name: "todowrite", state: { status: "completed", metadata: { todos: before } } }],
    })
    const write = (todos: typeof before) => Effect.runPromise(added[0]!.execute({ todos } as never, {} as never))
    const after = before
      .with(3, { content: "Task 3", status: "completed" })
      .with(4, { content: "Task 4", status: "in_progress" })
    expect((await write(after)).metadata).toMatchObject({
      todos: after,
      view: {
        mode: "compact",
        hiddenBefore: 2,
        hiddenAfter: 2,
        changed: 2,
        todos: [
          after[2],
          { ...after[3], changed: true, done: true },
          { ...after[4], changed: true, started: true },
          after[5],
        ],
      },
    })
    for (const list of [
      before,
      before.slice(1),
      before.toReversed(),
      before.map((item) => ({ ...item, status: "completed" })),
    ]) {
      expect((await write(list)).metadata).toMatchObject({ view: { mode: "full", todos: list } })
    }
  })
})
