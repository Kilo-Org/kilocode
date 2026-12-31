import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const slackPage = fs.readFileSync(path.join(root, "pages/code-with-ai/platforms/slack.md"), "utf8")

function modelSection() {
  const start = slackPage.indexOf("## Changing the Model")
  const end = slackPage.indexOf("\n## Cost", start)

  expect(start).toBeGreaterThanOrEqual(0)
  expect(end).toBeGreaterThan(start)

  return slackPage.slice(start, end)
}

describe("Slack model settings documentation", () => {
  it("points to the AI Model selector under Integrations > Slack", () => {
    const section = modelSection()

    expect(section).toContain("**Integrations** > **Slack**")
    expect(section).toContain("**AI Model** selector")
    expect(section).toContain("**AI Model** dropdown")
  })

  it("documents per-connection storage and the Auto Frontier default", () => {
    const section = modelSection()

    expect(section).toContain(
      "The selected model is saved per connected Slack installation, so each connection can use a different model.",
    )
    expect(section).toContain("When no model is selected, Kilo uses **Auto Frontier** (`kilo-auto/frontier`).")
  })

  it("documents organization model access controls enforcement", () => {
    const section = modelSection()

    expect(section).toContain(
      "Organization model access controls can restrict the available models or change which model is used for a Slack request.",
    )
    expect(section).toContain(
      "[Model Access Controls](/docs/collaborate/enterprise/model-access-controls)",
    )
    expect(section).toContain("The selected model must also pass your organization's")
  })

  it("documents Owner and Admin role requirements for organization connections", () => {
    const section = modelSection()

    expect(section).toContain(
      "For organization connections, only members with the **Owner** or **Admin** role can change the model.",
    )
    expect(section).toContain("Other members see the **AI Model** selector as read-only.")
  })
})
