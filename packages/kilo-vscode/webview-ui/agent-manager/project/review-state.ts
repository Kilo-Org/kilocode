import type { ReviewComment } from "../../src/types/messages/agent-manager"
import { createMemo, createSignal, type Accessor } from "solid-js"

export function createReviewState() {
  const [open, setOpen] = createSignal<Record<string, boolean>>({})
  const [comments, setComments] = createSignal<Record<string, ReviewComment[]>>({})
  return { open, setOpen, comments, setComments }
}

/** Read and write the review comments of the selected diff scope. */
export function createReviewComments(
  values: Accessor<Record<string, ReviewComment[]>>,
  update: (next: (prev: Record<string, ReviewComment[]>) => Record<string, ReviewComment[]>) => void,
  project: Accessor<string | undefined>,
  scope: Accessor<string | undefined>,
) {
  const comments = createMemo(() => {
    const key = scope()
    return key ? reviewComments(values(), project() ?? "single", key) : []
  })
  const set = (next: ReviewComment[]) => {
    const key = scope()
    if (key) update((prev) => setReviewComments(prev, project() ?? "single", key, next))
  }
  return { comments, set }
}

export function reviewKey(project: string, context: string): string {
  return `${project}:${context}`
}

export function reviewOpen(values: Record<string, boolean>, project: string, context: string): boolean {
  return values[reviewKey(project, context)] === true
}

export function setReviewOpen(
  values: Record<string, boolean>,
  project: string,
  context: string,
  open: boolean,
): Record<string, boolean> {
  const key = reviewKey(project, context)
  if (values[key] === open) return values
  return { ...values, [key]: open }
}

export function reviewComments(
  values: Record<string, ReviewComment[]>,
  project: string,
  context: string,
): ReviewComment[] {
  return values[reviewKey(project, context)] ?? []
}

export function setReviewComments(
  values: Record<string, ReviewComment[]>,
  project: string,
  context: string,
  comments: ReviewComment[],
): Record<string, ReviewComment[]> {
  return { ...values, [reviewKey(project, context)]: comments }
}

export function pruneReviewState<T>(
  values: Record<string, T>,
  project: string,
  contexts: Set<string>,
): Record<string, T> {
  return Object.fromEntries(
    Object.entries(values).filter(([key]) => {
      const [owner, value] = key.split(":")
      const context = value?.split("#", 1)[0]
      return owner !== project || context === "local" || (context !== undefined && contexts.has(context))
    }),
  )
}
