import { createStore } from "solid-js/store"
import type { QuestionRequest } from "../types/messages"

export function createQuestionDraft(request: QuestionRequest) {
  const state = createStore({
    tab: 0,
    answers: request.questions.map((q) => {
      const option = !q.multiple && q.options.find((opt) => opt.label === q.default)
      return option ? [option.label] : []
    }),
    custom: [] as string[],
    kinds: [] as Record<string, "option" | "custom">[],
    editing: false,
    sending: false,
    collapsed: false,
  })
  return { session: request.sessionID, state, prevAgent: undefined as string | undefined }
}

export type QuestionDraft = ReturnType<typeof createQuestionDraft>

/** Retain unfinished answers for the lifetime of the pending request, not the rendered card. */
export function createQuestionDrafts() {
  const cache = new Map<string, QuestionDraft>()
  return {
    get(request: QuestionRequest) {
      const prior = cache.get(request.id)
      if (prior?.session === request.sessionID) return prior
      const draft = createQuestionDraft(request)
      cache.set(request.id, draft)
      return draft
    },
    prune(requests: QuestionRequest[]) {
      const pending = new Map(requests.map((request) => [request.id, request.sessionID]))
      for (const [id, draft] of cache) {
        if (pending.get(id) !== draft.session) cache.delete(id)
      }
    },
  }
}
