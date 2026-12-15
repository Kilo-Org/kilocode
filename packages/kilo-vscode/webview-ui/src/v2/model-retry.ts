import type { SessionMessageInfo, SessionStructuredError } from "@opencode/client"
import type { CreateDataInput } from "@opencode/client/solid"
import { onCleanup } from "solid-js"
import { createStore, produce } from "solid-js/store"
import type { Translate } from "./error"

export interface ModelRecovery {
  failure: string
  busy: boolean
  retry: () => void
  switchModel: () => void
}

// Model resolution can retry before there is an assistant step to carry the retry.
export function createModelReadiness(event: CreateDataInput["event"]) {
  const [connecting, setConnecting] = createStore<Record<string, number | undefined>>({})
  const clear = (id: string) => setConnecting(produce((map) => delete map[id]))
  onCleanup(
    event.on("session.status", ({ data }) => {
      const status = data.status
      if (status.type !== "retry" || status.message !== "provider.no-route") return clear(data.sessionID)
      setConnecting(data.sessionID, status.next)
    }),
  )
  for (const type of [
    "session.deleted",
    "session.moved",
    "session.step.started",
    "session.execution.failed",
    "session.execution.interrupted",
    "session.execution.succeeded",
    "session.execution.started",
  ] as const) {
    onCleanup(event.on(type, ({ data }) => clear(data.sessionID)))
  }
  return (id: string) => connecting[id]
}

export function retryLabel(error: SessionStructuredError, t: Translate) {
  if (error.type === "provider.no-route") return t("session.model.connecting")
  const unavailable = /\btemporarily_unavailable\b/i
  if (unavailable.test(error.message) || unavailable.test(error.response?.body ?? ""))
    return t("session.provider.unavailable")
  return error.message || t("session.status.retry")
}

// The error records the failed selection. The composer may already show a different model.
export function unavailableModel(error: { type?: string; message: string }) {
  if (error.type !== "provider.no-route") return
  return /^Model unavailable: (.+?)(?:\. This provider has been deprecated;|$)/.exec(error.message)?.[1]
}

export function retryTarget(messages: readonly SessionMessageInfo[]) {
  const last = messages.at(-1)
  if (last?.type !== "idle" || last.error?.type !== "provider.no-route") return
  const previous = messages.at(-2)
  return previous?.type === "assistant" && previous.error ? previous.id : last.id
}

// The prompt is already in history. A synthetic continuation wakes the session without re-enqueuing
// its text, attachments or commands. The same failure gets one inbox ID across views and lost replies.
export function retryInput(sessionID: string, failure: string) {
  return { sessionID, id: `${failure}_retry`, text: "Continue from where the model became unavailable." }
}
