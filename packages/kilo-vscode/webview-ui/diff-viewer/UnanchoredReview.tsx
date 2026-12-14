import { For, Show, untrack } from "solid-js"
import type { DiffLineAnnotation } from "@pierre/diffs"
import type { AnnotationMeta } from "./review-annotations"

/** Recovery after reopening a review whose original file or hunk no longer exists. */
export function UnanchoredReview(props: {
  annotations: AnnotationMeta[]
  render: (annotation: DiffLineAnnotation<AnnotationMeta>) => HTMLElement | undefined
}) {
  return (
    <For each={props.annotations}>
      {(meta) => (
        <div class="am-annotation am-annotation-draft">
          <div class="am-annotation-header">
            {meta.file}:{meta.line}
          </div>
          <Show when={meta.selectedText ?? meta.comment?.selectedText}>
            {(text) => <pre style={{ overflow: "auto" }}>{text()}</pre>}
          </Show>
          {untrack(() => props.render({ side: meta.side, lineNumber: meta.line, metadata: meta }))}
        </div>
      )}
    </For>
  )
}
