import { SessionStore } from "@opencode/core/session/store"
import { TodoTool } from "@opencode/core/tool/plugin/todo"
import { define } from "@opencode/plugin/effect/plugin"
import { Effect, type Scope } from "effect"
import DESCRIPTION from "./todowrite.txt"
import { calculate, previous } from "./view"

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
            ctx.permission
              .assert({
                action: TodoTool.name,
                resources: ["*"],
                save: ["*"],
                sessionID: context.sessionID,
                agent: context.agent,
                source: { type: "tool", messageID: context.messageID, id: context.id },
              })
              .pipe(
                Effect.andThen(() => previous(store, context.sessionID).pipe(Effect.orElseSucceed(() => undefined))),
                Effect.map((before) => ({
                  output: { todos: input.todos },
                  content: TodoTool.summarize(input.todos),
                  metadata: { todos: input.todos, ...(before && { view: calculate(before, input.todos) }) },
                })),
              ),
        })
      })
      .pipe(Effect.orDie)
  }),
})
