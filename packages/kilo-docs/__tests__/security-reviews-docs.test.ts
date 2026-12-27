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
})
