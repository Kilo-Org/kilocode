import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const overview = fs.readFileSync(
  path.join(root, "pages/collaborate/adoption-dashboard/overview.md"),
  "utf8",
)

describe("AI Adoption Dashboard documentation", () => {
  it("directs Enterprise organizations to the Overview tab for the AI Adoption Score card", () => {
    expect(overview).toContain("Navigate to [app.kilo.ai](https://app.kilo.ai) and sign in")
    expect(overview).toContain("Select your organization")
    expect(overview).toContain("Click the **Usage** tab in the dashboard navigation")
    expect(overview).toContain(
      "For **Enterprise** organizations, select the **Overview** tab on the Usage page. The AI Adoption Score card appears at the top of the Overview tab.",
    )
  })
})
