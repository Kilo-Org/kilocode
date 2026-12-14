import type { SessionStore } from "@opencode/core/session/store"
import { TodoTool } from "@opencode/core/tool/plugin/todo"
import type { Session } from "@opencode/schema/session"
import { Effect, Schema } from "effect"

const valid = Schema.is(TodoTool.Output)

export const previous = Effect.fn("KiloTodo.previous")(function* (
  store: SessionStore.Interface,
  sessionID: Session.ID,
) {
  const limit = 20
  const page = (cursor?: SessionStore.MessagesInput["cursor"]) =>
    store.messages({ sessionID, type: "assistant", order: "desc", limit, cursor })
  let messages = yield* page()
  while (messages.length) {
    for (const message of messages) {
      if (message.type !== "assistant") continue
      for (const part of message.content.toReversed()) {
        if (part.type !== "tool" || part.name !== TodoTool.name || part.state.status !== "completed") continue
        if (valid(part.state.metadata)) return part.state.metadata.todos
      }
    }
    if (messages.length < limit) break
    messages = yield* page({ id: messages[messages.length - 1].id, direction: "next" })
  }
})

export function calculate(before: readonly TodoTool.Info[], after: readonly TodoTool.Info[]) {
  const prior = new Map(before.map((todo) => [todo.content, todo.status]))
  const items = after.map((todo) => {
    const status = prior.get(todo.content)
    if (!status || status === todo.status) return todo
    if (todo.status === "completed") return { ...todo, done: true }
    if (todo.status === "in_progress") return { ...todo, started: true }
    return todo
  })
  const structural = before.length !== after.length || after.some((todo, i) => before[i]?.content !== todo.content)
  const terminal = after.every((todo) => todo.status === "completed" || todo.status === "cancelled")
  const changes = after.flatMap((todo, i) =>
    before[i]?.content !== todo.content || before[i]?.status !== todo.status ? [i] : [],
  )
  const changed = changes.length
  const start = Math.max(0, changes[0] - 1)
  const end = Math.min(after.length, changes[changed - 1] + 2)
  if (structural || terminal || !changed || (start === 0 && end === after.length)) {
    return { mode: "full", todos: items, hiddenBefore: 0, hiddenAfter: 0, changed }
  }
  return {
    mode: "compact",
    todos: items.slice(start, end).map((todo, i) => ({ ...todo, changed: before[start + i].status !== todo.status })),
    hiddenBefore: start,
    hiddenAfter: after.length - end,
    changed,
  }
}
