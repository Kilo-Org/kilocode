import { createUniqueId, For, Show, untrack } from "solid-js"
import type { DiffLineAnnotation } from "@pierre/diffs"
import type { AnnotationMeta } from "./review-annotations"

/** Recovery after reopening a review whose original file or hunk no longer exists. */
export function UnanchoredReview(props: {
  annotations: AnnotationMeta[]
  render: (annotation: DiffLineAnnotation<AnnotationMeta>) => HTMLElement | undefined
}) {
  return (
    <For each={props.annotations}>
      {(meta) => {
        const heading = createUniqueId()
        return (
          <section class="am-annotation am-annotation-recovered" aria-labelledby={heading}>
            <h3 class="am-annotation-header" id={heading}>
              {meta.file}:{meta.line}
            </h3>
            <Show when={meta.selectedText ?? meta.comment?.selectedText}>
              {(text) => <pre style={{ overflow: "auto" }}>{text()}</pre>}
            </Show>
            {untrack(() => props.render({ side: meta.side, lineNumber: meta.line, metadata: meta }))}
          </section>
        )
      }}
    </For>
  )
}
