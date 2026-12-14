import { diffDataKey } from "../worktree-diffs"

export function reviewOpen(values: Record<string, boolean>, project: string, context: string): boolean {
  return values[diffDataKey(project, context)] === true
}

export function setReviewOpen(
  values: Record<string, boolean>,
  project: string,
  context: string,
  open: boolean,
): Record<string, boolean> {
  const key = diffDataKey(project, context)
  if (values[key] === open) return values
  return { ...values, [key]: open }
}

export function pruneReviewState<T>(
  values: Record<string, T>,
  project: string,
  contexts: Set<string>,
): Record<string, T> {
  return Object.fromEntries(
    Object.entries(values).filter(([key]) => {
      const [owner, context] = key.split("\0")
      return owner !== project || context === "local" || (context !== undefined && contexts.has(context))
    }),
  )
}
