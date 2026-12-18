// One-shot side questions (/btw) for VS Code Sidebar and Agent Manager, as the TUI's /btw: the answer comes from the
// session's context through `session.generate` and is never added to the conversation.
import { createMemo, createSignal, type Accessor } from "solid-js"
import { useV2 } from "./client"

// session.generate exposes the session's tools but runs no tool loop, so a tool call would surface as an empty answer.
const INSTRUCTIONS = [
  "The user is asking a quick side question about the conversation so far.",
  "Answer directly and concisely in markdown from what you already know.",
  "Do not call any tools and do not take any actions.",
].join(" ")

export type BtwState =
  | { question: string; status: "generating" }
  | { question: string; status: "answered"; answer: string }

export function createBtw(input: { session: Accessor<string | undefined> }) {
  const v2 = useV2()
  // Kept per session, so an answer that arrives after a tab switch is still there when the user returns.
  const [items, setItems] = createSignal<Record<string, BtwState>>({})

  const put = (id: string, next: BtwState | undefined) =>
    setItems((current) => {
      const copy = { ...current }
      if (next) copy[id] = next
      else delete copy[id]
      return copy
    })

  const ask = (question: string) => {
    const id = input.session()
    if (!id || !question) return
    // A newer question or a dismissal replaces this entry, so a late answer only lands while it is still current.
    const entry: BtwState = { question, status: "generating" }
    put(id, entry)
    const current = () => items()[id] === entry
    void v2.api.session
      .generate({ sessionID: id, prompt: [INSTRUCTIONS, question].join("\n\n") })
      .then((result) => {
        if (current()) put(id, { question, status: "answered", answer: result.text.trim() })
      })
      .catch((err: unknown) => {
        if (!current()) return
        put(id, undefined)
        v2.report(err)
      })
  }

  const dismiss = () => {
    const id = input.session()
    if (id) put(id, undefined)
  }

  const state = createMemo(() => {
    const id = input.session()
    return id ? items()[id] : undefined
  })

  return { state, ask, dismiss }
}
