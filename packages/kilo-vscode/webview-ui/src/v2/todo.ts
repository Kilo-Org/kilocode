// v2 bindings for the session dock todo chip: read the latest todowrite output from the session message store.
import { createEffect, createMemo, createSignal, onCleanup, untrack, type Accessor } from "solid-js"
import type { TodoDockSource } from "../components/chat/todo/todo-dock"
import { useV2 } from "./client"
import {
  hasTodoWrite,
  mergeTodoState,
  rememberScannedTodo,
  scanTodoHistory,
  todoState,
  type TodoState,
} from "./todo-state"

/** The chip reads this source; the store updates it as messages stream in. */
export function useTodoSource(id: Accessor<string | undefined>): TodoDockSource {
  const v2 = useV2()
  const [scanned, setScanned] = createSignal<ReadonlyMap<string, TodoState>>(new Map())
  const started = new Set<string>()

  const revertOf = (session: string | undefined) => (session ? v2.data.session.get(session)?.revert : undefined)
  const keyOf = (session: string | undefined) => {
    if (!session) return undefined
    return `${session}:${revertOf(session)?.messageID ?? ""}`
  }

  const remember = (key: string, value: TodoState) => {
    setScanned((prev) => rememberScannedTodo(prev, started, key, value))
  }

  const live = createMemo(() => {
    const session = id()
    const messages = session ? v2.data.session.message.list(session) : []
    const revert = revertOf(session)
    const result = todoState(messages, revert)
    return { state: result, hasWrite: result.last !== undefined }
  })

  const state = createMemo(() => {
    const current = live()
    const key = keyOf(id())
    return mergeTodoState(current.state, current.hasWrite, key ? scanned().get(key) : undefined)
  })

  // The initial sync loads a short window of recent messages. If no valid
  // completed write is in that window, scan older pages through the API without
  // mutating the live transcript store so PromptRail and Virtua never shift on
  // session open. Memoizing the scan key keeps streaming updates from
  // restarting an active scan.
  const scanKey = createMemo(() => {
    const session = id()
    if (!session) return undefined
    const messages = v2.data.session.message.list(session)
    if (messages.length === 0) return undefined
    const revert = revertOf(session)
    if (hasTodoWrite(messages, revert) || !v2.data.session.message.more(session)) return undefined
    return `${session}:${revert?.messageID ?? ""}`
  })

  createEffect(() => {
    const key = scanKey()
    if (!key || started.has(key)) return
    const session = untrack(id)
    if (!session) return
    const revert = untrack(() => revertOf(session))
    started.add(key)
    let done = false
    const controller = new AbortController()
    onCleanup(() => {
      controller.abort()
      if (!done) started.delete(key)
    })
    void scanTodoHistory(v2.api, session, revert, controller.signal).then(
      (result) => {
        done = true
        if (controller.signal.aborted || !result) return
        remember(key, result)
      },
      (error: unknown) => {
        done = true
        if (controller.signal.aborted) return
        v2.report(error)
      },
    )
  })

  return {
    id,
    items: () => state().items,
    last: () => state().last,
    user: () => state().user,
  }
}