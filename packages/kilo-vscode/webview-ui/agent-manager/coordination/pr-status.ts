// Shared PR status derivation and formatting for badges, tooltips and the agent PR rail.
import type { PRStatus } from "../../src/types/messages/agent-manager"

export type PRBadgeIndicator = "failure" | "changes" | "approved" | "none"

export type PRCell = "none" | "merged" | "closed" | "draft" | "failing" | "changes" | "running" | "approved" | "open"

export interface PRDisplay {
  cell: PRCell
  indicator: PRBadgeIndicator
  running: boolean
}

export const reviews = {
  approved: "agentManager.pr.summary.approved",
  changes_requested: "agentManager.pr.summary.changesRequested",
  pending: "agentManager.pr.summary.reviewPending",
}

/** One derivation for the rail cell, badge indicator and running-checks pulse. */
export function prDisplay(pr: PRStatus | undefined): PRDisplay {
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

/** Running checks pulse the open badge. Draft and terminal PRs keep their lifecycle color. */
export function prChecksRunning(pr: PRStatus): boolean {
  return prDisplay(pr).running
}

/** A check failure takes priority over review feedback. Terminal PRs need no action. */
export function prBadgeIndicator(pr: PRStatus): PRBadgeIndicator {
  return prDisplay(pr).indicator
}

/** One state per child PR for the card's PR rail, derived with the badge indicator. */
export function prCell(pr: PRStatus | undefined): PRCell {
  return prDisplay(pr).cell
}

type Translate = (key: string) => string

function prFields(pr: PRStatus, t: Translate) {
  return {
    number: `#${pr.number}`,
    state: pr.state,
    title: pr.title,
    review: pr.review ? t(reviews[pr.review]) : undefined,
    checks: pr.checks.status === "none" ? undefined : t(`agentManager.pr.checks.status.${pr.checks.status}`),
  }
}

function joinPR(parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" · ")
}

/** Number, state, title, review and checks in one line for tooltips and accessible names. */
export function prTitle(pr: PRStatus, t: Translate): string {
  const fields = prFields(pr, t)
  return joinPR([fields.number, fields.state, fields.title, fields.review, fields.checks])
}

/** The number and what the PR waits on. Open state and passing checks are implied, so only exceptions are named. */
export function prMeta(pr: PRStatus | undefined, t: Translate): string {
  if (!pr) return t("agentManager.coordination.noPR")
  const fields = prFields(pr, t)
  if (pr.state === "merged" || pr.state === "closed") return joinPR([fields.number, fields.state])
  return joinPR([
    fields.number,
    pr.state === "draft" && fields.state,
    fields.review,
    (pr.checks.status === "pending" || pr.checks.status === "failure") && fields.checks,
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
