import type { Accessor } from "solid-js"
import { createReviewSources } from "../diff-viewer/review-storage"
import { diffDataKey } from "./worktree-diffs"

export function createReviewComposers(project: Accessor<string | undefined>, workspace: string, storage?: Storage) {
  const sources = createReviewSources(workspace, storage)
  return {
    mount: sources.mount,
    resetSource(ctx: string, projectId = project()) {
      sources.get(diffDataKey(projectId, `${ctx}#branch`))?.composer.reset()
    },
    release(key: string, file: string) {
      sources.get(key)?.composer.release(file)
    },
  }
}
