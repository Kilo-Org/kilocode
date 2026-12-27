import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const securityReviews = fs.readFileSync(
  path.join(root, "pages/deploy-secure/security-reviews.md"),
  "utf8",
)

describe("security reviews documentation", () => {
  it("documents all live Outcome filter options in order", () => {
    const outcomeRow =
      securityReviews.match(/^\| Outcome \|.*$/m)?.[0] ?? ""

    expect(outcomeRow).toBe(
      "| Outcome | All outcomes (default), Not analyzed, Analyzing, Analysis failed, Exploitable, Not exploitable, Safe to dismiss, Needs review, Triage complete, Fixed, Dismissed. |",
    )
    expect(outcomeRow).toContain("All outcomes (default)")
    expect(outcomeRow).toContain("Analyzing")
  })

  it("documents 10 findings per page", () => {
    expect(securityReviews).toContain("displays 10 findings per page")
    expect(securityReviews).not.toContain("displays 20 findings per page")
  })

  it("documents all live remediation status labels", () => {
    const remediationRow = (label: string) =>
      securityReviews.match(new RegExp(`^\\| ${label} \\|.*$`, "m"))?.[0] ??
      ""

    expect(remediationRow("In progress")).toContain("Cloud Agent is working")
    expect(remediationRow("Draft PR opened")).toContain("draft remediation PR")
    expect(securityReviews).not.toMatch(/^\| Running \|/m)
  })

  it("documents Require approval before auto-remediation defaulting to On", () => {
    const approvalRow =
      securityReviews.match(
        /^\| Require approval before auto-remediation \|.*$/m,
      )?.[0] ?? ""

    expect(approvalRow).toContain(
      "| Require approval before auto-remediation | On |",
    )
  })

  it("documents audit report access before setup is complete without redirecting", () => {
    expect(securityReviews).toContain(
      "remains accessible before GitHub integration and initial Security Agent setup are complete, without redirecting to Settings",
    )
    expect(securityReviews).toContain("**Setup required**")
    expect(securityReviews).not.toContain("Setup-only states redirect to Settings")
  })
})
