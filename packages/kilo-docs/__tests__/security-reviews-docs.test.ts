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
    expect(securityReviews).toContain("It displays 10 findings per page")
    expect(securityReviews).not.toContain("20 findings per page")
  })

  it("documents live remediation status labels", () => {
    expect(securityReviews).toContain(
      "| In progress | Cloud Agent is working on the remediation. |",
    )
    expect(securityReviews).toContain(
      "| Draft PR opened | Security Agent detected an open draft remediation pull request. |",
    )
    expect(securityReviews).not.toContain("| Running |")
  })

  it("documents that approval is required by default for auto-remediation", () => {
    expect(securityReviews).toContain(
      "| Require approval before auto-remediation | On |",
    )
  })

  it("documents audit report access during setup-only states", () => {
    expect(securityReviews).toContain("Setup required annotation")
    expect(securityReviews).not.toContain("Setup-only states redirect to Settings")
  })
})
