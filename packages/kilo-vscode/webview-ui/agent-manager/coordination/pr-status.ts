// Shared PR status derivation and formatting for badges, tooltips and the agent PR rail.
import type { PRStatus } from "../../src/types/messages/agent-manager"

export type PRBadgeIndicator = "failure" | "changes" | "approved" | "none"

export type PRCell = "none" | "merged" | "closed" | "draft" | "failing" | "changes" | "running" | "approved" | "open"

export const reviews = {
  approved: "agentManager.pr.summary.approved",
  changes_requested: "agentManager.pr.summary.changesRequested",
  pending: "agentManager.pr.summary.reviewPending",
}

/** One derivation for the rail cell, badge indicator and running-checks pulse. */
export function prDisplay(
  pr: PRStatus | undefined,
): { cell: PRCell; indicator: PRBadgeIndicator; running: boolean } {
  if (!pr) return { cell: "none", indicator: "none", running: false }
  const running = pr.state === "open" && pr.checks.status === "pending"
  const indicator = indicatorFor(pr)
  return { cell: cellFor(pr, indicator, running), indicator, running }
}

/** A check failure takes priority over review feedback. Terminal PRs need no action. */
function indicatorFor(pr: PRStatus): PRBadgeIndicator {
  if (pr.state === "merged" || pr.state === "closed") return "none"
  if (pr.checks.status === "failure") return "failure"
  if (pr.review === "changes_requested") return "changes"
  if (pr.review === "approved") return "approved"
  return "none"
}

/** Lifecycle states keep their cell; otherwise the badge indicator wins over running checks. */
function cellFor(pr: PRStatus, indicator: PRBadgeIndicator, running: boolean): PRCell {
  if (pr.state === "merged" || pr.state === "closed" || pr.state === "draft") return pr.state
  if (indicator === "failure") return "failing"
  if (indicator === "changes") return "changes"
  if (indicator === "approved") return "approved"
  if (running) return "running"
  return "open"
}

type Translate = (key: string) => string
type Part = string | false | null | undefined

const prNumber = (pr: PRStatus) => `#${pr.number}`
const joinPR = (parts: Part[]) => parts.filter(Boolean).join(" · ")
const reviewLabel = (pr: PRStatus, t: Translate) => (pr.review ? t(reviews[pr.review]) : undefined)
const checkLabel = (pr: PRStatus, t: Translate) =>
  pr.checks.status === "none" ? undefined : t(`agentManager.pr.checks.status.${pr.checks.status}`)

/** Number, state, title, review and checks in one line for tooltips and accessible names. */
export function prTitle(pr: PRStatus, t: Translate): string {
  return joinPR([prNumber(pr), pr.state, pr.title, reviewLabel(pr, t), checkLabel(pr, t)])
}

/** The number and what the PR waits on. Open state and passing checks are implied, so only exceptions are named. */
export function prMeta(pr: PRStatus | undefined, t: Translate): string {
  if (!pr) return t("agentManager.coordination.noPR")
  if (pr.state === "merged" || pr.state === "closed") return joinPR([prNumber(pr), pr.state])
  return joinPR([
    prNumber(pr),
    pr.state === "draft" && pr.state,
    reviewLabel(pr, t),
    (pr.checks.status === "pending" || pr.checks.status === "failure") && checkLabel(pr, t),
  ])
}

/** Split rows into live and merged PRs, sorting merged rows when a comparator is given. */
export function partitionPRs<T extends { pr?: PRStatus }>(rows: T[], compare?: (a: T, b: T) => number) {
  const merged = rows.filter((row) => row.pr?.state === "merged")
  return {
    live: rows.filter((row) => row.pr?.state !== "merged"),
    merged: compare ? merged.sort(compare) : merged,
  }
}
