import { describe, expect, it } from "bun:test"
import type { PRStatus } from "../webview-ui/src/types/messages/agent-manager"
import { dict } from "../webview-ui/agent-manager/i18n/en"
import {
  partitionPRs,
  prDisplay,
  prMeta,
  prTitle,
  type PRBadgeIndicator,
  type PRCell,
} from "../webview-ui/agent-manager/coordination/pr-status"

type ReviewKey = "none" | "pending" | "approved" | "changes_requested"
type CheckKey = PRStatus["checks"]["status"]

const reviews: ReviewKey[] = ["none", "pending", "approved", "changes_requested"]
const checks: CheckKey[] = ["none", "pending", "success", "failure"]
const t = (key: string) => (dict as Record<string, string>)[key] ?? key

function pr(state: PRStatus["state"], review: PRStatus["review"], checks: CheckKey): PRStatus {
  return {
    number: 42,
    title: "Fix the rail",
    url: "https://github.com/acme/app/pull/42",
    state,
    review,
    checks: { status: checks, total: 0, passed: 0, failed: 0, pending: 0, checks: [] },
    reviewers: [],
    additions: 1,
    deletions: 2,
    files: 3,
  }
}

const indicators: Record<ReviewKey, Record<CheckKey, PRBadgeIndicator>> = {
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

describe("PR display", () => {
  it("keeps approved PRs approved with pending checks while marking checks running", () => {
    expect(prDisplay(pr("open", "approved", "pending"))).toEqual({
      cell: "approved",
      indicator: "approved",
      running: true,
    })
  })

  it("derives every open, draft and terminal combination", () => {
    for (const review of reviews) {
      for (const check of checks) {
        const decision = review === "none" ? null : review
        const running = check === "pending"
        expect(prDisplay(pr("open", decision, check))).toEqual({
          cell: openCells[review][check],
          indicator: indicators[review][check],
          running,
        })
        expect(prDisplay(pr("draft", decision, check))).toEqual({
          cell: "draft",
          indicator: indicators[review][check],
          running: false,
        })
        for (const state of ["merged", "closed"] as const) {
          expect(prDisplay(pr(state, decision, check))).toEqual({ cell: state, indicator: "none", running: false })
        }
      }
    }
  })

  it("shows an empty rail cell when there is no PR", () => {
    expect(prDisplay(undefined)).toEqual({ cell: "none", indicator: "none", running: false })
  })
})

describe("PR formatting", () => {
  it("formats badge titles and rail details with the English copy", () => {
    const cases: Array<[PRStatus, string, string]> = [
      [pr("open", "approved", "pending"), "#42 · open · Fix the rail · Approved · Running", "#42 · Approved · Running"],
      [pr("merged", "approved", "failure"), "#42 · merged · Fix the rail · Approved · Failed", "#42 · merged"],
      [
        pr("draft", "changes_requested", "failure"),
        "#42 · draft · Fix the rail · Changes requested · Failed",
        "#42 · draft · Changes requested · Failed",
      ],
      [pr("open", null, "success"), "#42 · open · Fix the rail · Passed", "#42"],
      [pr("open", "pending", "none"), "#42 · open · Fix the rail · Review pending", "#42 · Review pending"],
      [
        pr("closed", "changes_requested", "failure"),
        "#42 · closed · Fix the rail · Changes requested · Failed",
        "#42 · closed",
      ],
    ]
    for (const [status, title, meta] of cases) {
      expect(prTitle(status, t)).toBe(title)
      expect(prMeta(status, t)).toBe(meta)
    }
    expect(prMeta(undefined, t)).toBe("No pull request yet")
  })
})

describe("PR row partition", () => {
  it("sorts only merged rows by the comparator without mutating the input", () => {
    const merged = pr("merged", null, "success")
    const rows = [
      { id: "newer", pr: merged, createdAt: "2026-01-04T00:00:00Z" },
      { id: "open", pr: pr("open", null, "success"), createdAt: "2026-01-02T00:00:00Z" },
      { id: "older", pr: merged, createdAt: "2026-01-03T00:00:00Z" },
      { id: "none", pr: undefined, createdAt: "2026-01-01T00:00:00Z" },
    ]
    const ids = (items: typeof rows) => items.map((row) => row.id)
    const grouped = partitionPRs(rows)
    expect(ids(grouped.live)).toEqual(["open", "none"])
    expect(ids(grouped.merged)).toEqual(["newer", "older"])
    const sorted = partitionPRs(rows, (a, b) => a.createdAt.localeCompare(b.createdAt))
    expect(ids(sorted.live)).toEqual(["open", "none"])
    expect(ids(sorted.merged)).toEqual(["older", "newer"])
    expect(ids(rows)).toEqual(["newer", "open", "older", "none"])
  })
})
