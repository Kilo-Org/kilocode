import { TodoTool } from "@opencode/core/tool/plugin/todo"
import { define } from "@opencode/plugin/effect/plugin"
import type { SessionMessage } from "@opencode/schema/session-message"
import { Effect, Option, Schema } from "effect"
import DESCRIPTION from "./todowrite.txt"
import { TodoView } from "./todo-view"

const decodeTodos = Schema.decodeUnknownOption(Schema.Array(TodoTool.Info))

/**
 * Kilo keeps the todo tool always available, as v1 did. The upstream tool is
 * registered only when `experimental.todo` is set, so this plugin removes that
 * tool and adds the Kilo one on every location. It runs after the internal todo
 * plugin, so the result is one tool with the Kilo description.
 */
export const KiloTodoPlugin = define({
  id: "kilocode.tool-todo",
  effect: Effect.fn("KiloTodoTool.Plugin")(function* (ctx) {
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
              const history = yield* ctx.session
                .context({ sessionID: context.sessionID })
                .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<SessionMessage.Info>))
              // kilo_port(tui:8fe2d4e7afa9)
              const view = TodoView.calculate(previous(history), input.todos)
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

function previous(messages: ReadonlyArray<SessionMessage.Info>): ReadonlyArray<TodoTool.Info> {
  const part = messages
    .toReversed()
    .flatMap((message) => (message.type === "assistant" ? message.content.toReversed() : []))
    .find((item) => item.type === "tool" && item.name === TodoTool.name && item.state.status === "completed")
  if (!part || part.type !== "tool" || part.state.status !== "completed") return []
  return Option.getOrElse(decodeTodos(part.state.metadata?.["todos"]), () => [])
}
