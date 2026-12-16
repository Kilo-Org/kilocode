import type { SessionMessageUser } from "@opencode/client"
import { createMemo, For } from "solid-js"
import { buildHighlightedTextSegments, type HighlightSegment } from "./message-highlight"

export type UserFile = NonNullable<SessionMessageUser["files"]>[number]

/**
 * The text of a user message with its `@` mentions highlighted. A workspace file mention opens the file and a past
 * chat mention opens that session; terminal, git changes and worktree mentions are highlighted only. A path mention
 * without a span (an older message) is found by its shape and opens as a file.
 */
export function HighlightedText(props: {
  text: string
  files: UserFile[]
  agents: ReadonlyArray<{ mention?: { text: string; start: number; end: number } }>
  onOpenFile?: (path: string) => void
  onOpenSession?: (sessionID: string) => void
}) {
  const segments = createMemo(() => buildHighlightedTextSegments(props.text, props.files, props.agents))
  const action = (segment: HighlightSegment) => {
    if (segment.type !== "file") return undefined
    const path = segment.text.replace(/^@/, "")
    const file = props.files.find((item) => item.mention?.text === segment.text)
    const uri = file?.source.type === "uri" ? file.source.uri : undefined
    const session = props.onOpenSession
    if (uri?.startsWith("session:") && session) return () => session(uri.slice("session:".length))
    const open = props.onOpenFile
    if ((!file || uri?.startsWith("file:")) && open && path) return () => open(path)
    return undefined
  }
  return (
    <For each={segments()}>
      {(segment) => {
        const run = action(segment)
        return (
          <span
            data-highlight={segment.type}
            data-clickable={run ? "" : undefined}
            role={run ? "link" : undefined}
            tabIndex={run ? 0 : undefined}
            onKeyDown={(event) => {
              if (!run || (event.key !== "Enter" && event.key !== " ")) return
              event.preventDefault()
              event.stopPropagation()
              run()
            }}
            onClick={(event) => {
              if (!run) return
              event.preventDefault()
              event.stopPropagation()
              run()
            }}
          >
            {segment.text}
          </span>
        )
      }}
    </For>
  )
}
