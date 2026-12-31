import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const githubPage = fs.readFileSync(path.join(root, "pages/code-with-ai/platforms/github.md"), "utf8")

function modelSection() {
  const start = githubPage.indexOf("## Changing the model")
  const end = githubPage.indexOf("\n## GitHub IP allow lists", start)

  expect(start).toBeGreaterThanOrEqual(0)
  expect(end).toBeGreaterThan(start)

  return githubPage.slice(start, end)
}

describe("GitHub model settings documentation", () => {
  it("documents Owner and Admin role requirements for organization installations", () => {
    const section = modelSection()

    expect(section).toContain(
      "For organization installations, only members with the **Owner** or **Admin** role can change the model.",
    )
    expect(section).toContain("Other members see the **AI Model** selector as read-only.")
    expect(section).not.toContain("Billing Manager")
  })

  it("documents assigned Code Reviews access and model settings for agent-only connections", () => {
    const section = modelSection()

    expect(section).toContain(
      "They also give [Code Reviews](/docs/automate/code-reviews/overview) access to repositories assigned to the Kilo organization, while the installation organization keeps its workflows and unassigned repositories.",
    )
    expect(section).toContain(
      "For those connections, set the model in the Slack integration, Cloud Agent session, and Code Reviews settings instead.",
    )
  })
})
