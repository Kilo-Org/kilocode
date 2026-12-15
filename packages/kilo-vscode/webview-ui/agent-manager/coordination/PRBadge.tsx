import { Show, type Component } from "solid-js"
import { Button } from "@kilocode/kilo-ui/button"
import { Icon } from "@kilocode/kilo-ui/icon"
import { Tooltip } from "@kilocode/kilo-ui/tooltip"
import { useLanguage } from "../../src/context/language"
import type { PRStatus } from "../../src/types/messages/agent-manager"

/** Running checks pulse the open badge. Draft and terminal PRs keep their lifecycle color. */
export function prChecksRunning(pr: PRStatus): boolean {
  return pr.state === "open" && pr.checks.status === "pending"
}

export type PRBadgeIndicator = "failure" | "changes" | "approved" | "none"

/** A check failure takes priority over review feedback. Terminal PRs need no action. */
export function prBadgeIndicator(pr: PRStatus): PRBadgeIndicator {
  if (pr.state === "merged" || pr.state === "closed") return "none"
  if (pr.checks.status === "failure") return "failure"
  if (pr.review === "changes_requested") return "changes"
  if (pr.review === "approved") return "approved"
  return "none"
}

const icons = { failure: "circle-x-outline", changes: "warning", approved: "circle-check" } as const

export const reviews = {
  approved: "agentManager.pr.summary.approved",
  changes_requested: "agentManager.pr.summary.changesRequested",
  pending: "agentManager.pr.summary.reviewPending",
}

/** Number, state, title, review and checks in one line for tooltips and accessible names. */
export function prTitle(pr: PRStatus, t: (key: string) => string): string {
  return [
    `#${pr.number}`,
    pr.state,
    pr.title,
    pr.review && t(reviews[pr.review]),
    pr.checks.status !== "none" && t(`agentManager.pr.checks.status.${pr.checks.status}`),
  ]
    .filter(Boolean)
    .join(" · ")
}

/** Worktrees and the chat stack share the same review, checks and thread actions. */
export const PRBadge: Component<{
  pr: PRStatus
  compact?: boolean
  onOpenPR: () => void
  onOpenComments?: () => void
  onOverComments?: (over: boolean) => void
}> = (props) => {
  const { t } = useLanguage()
  const pending = () => prChecksRunning(props.pr)
  const indicator = () => {
    const status = prBadgeIndicator(props.pr)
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
