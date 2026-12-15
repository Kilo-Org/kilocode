import { Show, type Component } from "solid-js"
import { Button } from "@kilocode/kilo-ui/button"
import { Icon } from "@kilocode/kilo-ui/icon"
import { Tooltip } from "@kilocode/kilo-ui/tooltip"
import { useLanguage } from "../../src/context/language"
import type { PRStatus } from "../../src/types/messages/agent-manager"
import { prDisplay, prTitle, reviews } from "./pr-status"

export { prBadgeIndicator, prChecksRunning, type PRBadgeIndicator } from "./pr-status"
export { prTitle, reviews }

const icons = { failure: "circle-x-outline", changes: "warning", approved: "circle-check" } as const

/** Worktrees and the chat stack share the same review, checks and thread actions. */
export const PRBadge: Component<{
  pr: PRStatus
  compact?: boolean
  onOpenPR: () => void
  onOpenComments?: () => void
  onOverComments?: (over: boolean) => void
}> = (props) => {
  const { t } = useLanguage()
  const display = () => prDisplay(props.pr)
  const pending = () => display().running
  const indicator = () => {
    const status = display().indicator
    if (status !== "none") return status
  }
  const count = () => props.pr.unresolvedThreads ?? props.pr.comments?.unresolved ?? 0
  const threads = () =>
    t(count() === 1 ? "agentManager.pr.comment.unresolvedThread" : "agentManager.pr.comment.unresolvedThreads", {
      count: count(),
    })
  const title = () => prTitle(props.pr, t)
  return (
    <span
      class="am-pr-badge"
      classList={{
        "am-coord-pr": props.compact,
        "am-pr-accent-draft": props.pr.state === "draft",
        "am-pr-accent-merged": props.pr.state === "merged",
        "am-pr-accent-closed": props.pr.state === "closed",
        "am-pr-accent-pending": pending(),
        "am-pr-accent-open": props.pr.state === "open" && !pending(),
        "am-pr-badge-pending": pending(),
      }}
      onClick={(event) => {
        event.stopPropagation()
        event.preventDefault()
        props.onOpenPR()
      }}
    >
      <button type="button" class="am-pr-badge-main" title={props.compact ? title() : undefined} aria-label={title()}>
        <Icon name={props.pr.state === "merged" ? "git-merge" : "pull-request"} size="small" />
        <span class="am-pr-badge-number">#{props.pr.number}</span>
        <Show when={indicator()}>
          {(status) => <Icon name={icons[status()]} size="small" class="am-pr-badge-status" data-status={status()} />}
        </Show>
      </button>
      <Show when={count() > 0}>
        <Tooltip value={threads()} placement="top">
          <Button
            class="am-pr-badge-comments"
            variant="ghost"
            size="small"
            aria-label={threads()}
            onMouseEnter={() => props.onOverComments?.(true)}
            onMouseLeave={() => props.onOverComments?.(false)}
            onClick={(event: MouseEvent) => {
              event.stopPropagation()
              event.preventDefault()
              if (props.onOpenComments) return props.onOpenComments()
              props.onOpenPR()
            }}
          >
            <Icon name="speech-bubble" size="small" />
            <span>{count()}</span>
          </Button>
        </Tooltip>
      </Show>
    </span>
  )
}
