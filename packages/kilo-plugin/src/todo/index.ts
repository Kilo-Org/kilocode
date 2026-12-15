import { SessionStore } from "@opencode/core/session/store"
import { TodoTool } from "@opencode/core/tool/plugin/todo"
import { define } from "@opencode/plugin/effect/plugin"
import type { Session } from "@opencode/schema/session"
import type { SessionMessage } from "@opencode/schema/session-message"
import { Effect, Option, Schema, type Scope } from "effect"
import DESCRIPTION from "./todowrite.txt"
import { TodoView } from "./todo-view"

const PAGE = 20
const decodeTodos = Schema.decodeUnknownOption(Schema.Array(TodoTool.Info))

/**
 * Kilo keeps the todo tool always available, as v1 did. The upstream tool is
 * registered only when `experimental.todo` is set, so this plugin removes that
 * tool and adds the Kilo one on every location. It runs after the internal todo
 * plugin, so the result is one tool with the Kilo description.
 */
export const KiloTodoPlugin = define<SessionStore.Service | Scope.Scope>({
  id: "kilocode.tool-todo",
  effect: Effect.fn("KiloTodoTool.Plugin")(function* (ctx) {
    const store = yield* SessionStore.Service
    yield* ctx.tool
      .transform((editor) => {
        editor.remove(TodoTool.name)
        editor.add({
          name: TodoTool.name,
          options: { codemode: false },
          description: DESCRIPTION,
          input: TodoTool.Input,
          output: TodoTool.Output,
          execute: (input, context) =>
            Effect.gen(function* () {
              yield* ctx.permission.assert({
                action: TodoTool.name,
                resources: ["*"],
                save: ["*"],
                sessionID: context.sessionID,
                agent: context.agent,
                source: { type: "tool", messageID: context.messageID, id: context.id },
              })
              const before = yield* latestTodos(store, context.sessionID).pipe(
                Effect.orElseSucceed(() => [] as ReadonlyArray<TodoTool.Info>),
              )
              // kilo_port(tui:8fe2d4e7afa9)
              const view = TodoView.calculate(before, input.todos)
              return {
                output: { todos: input.todos },
                content: TodoTool.summarize(input.todos),
                metadata: { todos: input.todos, view },
              }
            }),
        })
      })
      .pipe(Effect.orDie)
  }),
})

/** Newest completed todowrite metadata in pages of assistant messages, newest first. */
const latestTodos = Effect.fn("KiloTodoTool.latestTodos")(function* (
  store: SessionStore.Interface,
  sessionID: Session.ID,
) {
  let cursor: SessionMessage.ID | undefined
  while (true) {
    const page = yield* store.messagesWithRefs({
      sessionID,
      type: "assistant",
      order: "desc",
      limit: PAGE,
      ...(cursor === undefined ? {} : { cursor: { id: cursor, direction: "next" as const } }),
    })
    const found = latestInPage(page)
    if (found) return found
    if (page.length < PAGE) return [] as ReadonlyArray<TodoTool.Info>
    const last = page.at(-1)
    if (!last) return [] as ReadonlyArray<TodoTool.Info>
    cursor = last.id
  }
})

function latestInPage(messages: ReadonlyArray<SessionMessage.MediaInfo>): ReadonlyArray<TodoTool.Info> | undefined {
  for (const message of messages) {
    if (message.type !== "assistant") continue
    for (let index = message.content.length - 1; index >= 0; index--) {
      const item = message.content[index]
      if (!item || item.type !== "tool" || item.name !== TodoTool.name || item.state.status !== "completed") continue
      const todos = Option.getOrUndefined(decodeTodos(item.state.metadata?.["todos"]))
      if (todos) return todos
    }
  }
  return undefined
}
