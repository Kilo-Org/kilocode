import { describe, expect, it } from "bun:test"
import type { PRStatus } from "../webview-ui/src/types/messages/agent-manager"
import {
  partitionPRs,
  prBadgeIndicator,
  prCell,
  prChecksRunning,
  prDisplay,
  prMeta,
  prTitle,
  type PRBadgeIndicator,
  type PRCell,
} from "../webview-ui/agent-manager/coordination/pr-status"

type ReviewKey = "none" | "pending" | "approved" | "changes_requested"
type CheckKey = PRStatus["checks"]["status"]

const reviewKeys: ReviewKey[] = ["none", "pending", "approved", "changes_requested"]
const checkKeys: CheckKey[] = ["none", "pending", "success", "failure"]

const reviewValue = (review: ReviewKey): PRStatus["review"] => (review === "none" ? null : review)

function pr(state: PRStatus["state"], review: PRStatus["review"], check: CheckKey): PRStatus {
  return {
    number: 42,
    title: "Fix the rail",
    url: "https://github.com/acme/app/pull/42",
    state,
    review,
    checks: { status: check, total: 0, passed: 0, failed: 0, pending: 0, checks: [] },
    reviewers: [],
    additions: 1,
    deletions: 2,
    files: 3,
  }
}

const activeIndicators: Record<ReviewKey, Record<CheckKey, PRBadgeIndicator>> = {
  none: { none: "none", pending: "none", success: "none", failure: "failure" },
  pending: { none: "none", pending: "none", success: "none", failure: "failure" },
  approved: { none: "approved", pending: "approved", success: "approved", failure: "failure" },
  changes_requested: { none: "changes", pending: "changes", success: "changes", failure: "failure" },
}

const openCells: Record<ReviewKey, Record<CheckKey, PRCell>> = {
  none: { none: "open", pending: "running", success: "open", failure: "failing" },
  pending: { none: "open", pending: "running", success: "open", failure: "failing" },
  approved: { none: "approved", pending: "approved", success: "approved", failure: "failing" },
  changes_requested: { none: "changes", pending: "changes", success: "changes", failure: "failing" },
}

describe("PR status display", () => {
  it("keeps an approved PR with pending checks approved in the rail while the badge marks checks running", () => {
    const status = pr("open", "approved", "pending")
    expect(prCell(status)).toBe("approved")
    expect(prBadgeIndicator(status)).toBe("approved")
    expect(prChecksRunning(status)).toBe(true)
    expect(prDisplay(status)).toEqual({ cell: "approved", indicator: "approved", running: true })
  })

  it("derives every open PR combination with failure priority over review feedback", () => {
    for (const review of reviewKeys) {
      for (const check of checkKeys) {
        const status = pr("open", reviewValue(review), check)
        const expected = {
          cell: openCells[review][check],
          indicator: activeIndicators[review][check],
          running: check === "pending",
        }
        expect(prDisplay(status)).toEqual(expected)
        expect(prCell(status)).toBe(expected.cell)
        expect(prBadgeIndicator(status)).toBe(expected.indicator)
        expect(prChecksRunning(status)).toBe(expected.running)
      }
    }
  })

  it("keeps draft PRs in the draft cell without running checks", () => {
    for (const review of reviewKeys) {
      for (const check of checkKeys) {
        const status = pr("draft", reviewValue(review), check)
        const expected = { cell: "draft" as const, indicator: activeIndicators[review][check], running: false }
        expect(prDisplay(status)).toEqual(expected)
        expect(prCell(status)).toBe(expected.cell)
        expect(prBadgeIndicator(status)).toBe(expected.indicator)
        expect(prChecksRunning(status)).toBe(false)
      }
    }
  })

  it("keeps merged and closed PRs terminal for every review and check state", () => {
    for (const state of ["merged", "closed"] as const) {
      for (const review of reviewKeys) {
        for (const check of checkKeys) {
          const status = pr(state, reviewValue(review), check)
          expect(prDisplay(status)).toEqual({ cell: state, indicator: "none", running: false })
          expect(prCell(status)).toBe(state)
          expect(prBadgeIndicator(status)).toBe("none")
          expect(prChecksRunning(status)).toBe(false)
        }
      }
    }
  })

  it("shows an empty rail cell when there is no PR", () => {
    expect(prDisplay(undefined)).toEqual({ cell: "none", indicator: "none", running: false })
    expect(prCell(undefined)).toBe("none")
  })
})

const labels: Record<string, string> = {
  "agentManager.pr.summary.approved": "Approved",
  "agentManager.pr.summary.changesRequested": "Changes requested",
  "agentManager.pr.summary.reviewPending": "Pending review",
  "agentManager.pr.checks.status.pending": "Running",
  "agentManager.pr.checks.status.success": "Passed",
  "agentManager.pr.checks.status.failure": "Failed",
  "agentManager.coordination.noPR": "No pull request yet",
}

const t = (key: string) => labels[key] ?? key

describe("PR formatting", () => {
  it("formats badge titles and rail details from the same fields without changing copy", () => {
    const approved = pr("open", "approved", "pending")
    expect(prTitle(approved, t)).toBe("#42 · open · Fix the rail · Approved · Running")
    expect(prMeta(approved, t)).toBe("#42 · Approved · Running")

    const merged = pr("merged", "approved", "failure")
    expect(prTitle(merged, t)).toBe("#42 · merged · Fix the rail · Approved · Failed")
    expect(prMeta(merged, t)).toBe("#42 · merged")

    const draft = pr("draft", "changes_requested", "failure")
    expect(prTitle(draft, t)).toBe("#42 · draft · Fix the rail · Changes requested · Failed")
    expect(prMeta(draft, t)).toBe("#42 · draft · Changes requested · Failed")

    const clean = pr("open", null, "success")
    expect(prTitle(clean, t)).toBe("#42 · open · Fix the rail · Passed")
    expect(prMeta(clean, t)).toBe("#42")

    expect(prMeta(undefined, t)).toBe("No pull request yet")
  })
})

describe("PR row partition", () => {
  it("splits live and merged rows, sorting merged rows only with a comparator", () => {
    const merged = pr("merged", null, "success")
    const rows = [
      { id: "none", pr: undefined, createdAt: "2026-01-01T00:00:00Z" },
      { id: "newer", pr: merged, createdAt: "2026-01-04T00:00:00Z" },
      { id: "open", pr: pr("open", null, "success"), createdAt: "2026-01-02T00:00:00Z" },
      { id: "older", pr: merged, createdAt: "2026-01-03T00:00:00Z" },
    ]

    const grouped = partitionPRs(rows)
    expect(grouped.live.map((row) => row.id)).toEqual(["none", "open"])
    expect(grouped.merged.map((row) => row.id)).toEqual(["newer", "older"])

    const sorted = partitionPRs(rows, (a, b) => a.createdAt.localeCompare(b.createdAt))
    expect(sorted.live.map((row) => row.id)).toEqual(["none", "open"])
    expect(sorted.merged.map((row) => row.id)).toEqual(["older", "newer"])
  })
})
