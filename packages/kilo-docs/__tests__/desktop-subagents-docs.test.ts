import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const read = (file: string) => fs.readFileSync(path.join(root, "pages/desktop", file), "utf8")

describe("desktop subagent documentation", () => {
  it("documents live read-only subagent panes, the composer strip, stopping, and prompt attribution", () => {
    const quickstart = read("quickstart.md")
    const start = quickstart.indexOf("### Subagents")
    const end = quickstart.indexOf("\n### Save and reuse layouts", start)

    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)

    const subagents = quickstart.slice(start, end)

    expect(subagents).toContain("Select a delegation row to open a live, read-only **Subagent** pane")
    expect(subagents).toContain("in a tab titled with the task")
    expect(subagents).toContain("shows the subagent's conversation and the prompt the subagent is waiting on")
    expect(subagents).toContain("reports when the conversation cannot be restored")
    expect(subagents).toContain("Above the message box, the **Subagents** strip shows how many subagents are running")
    expect(subagents).toContain(
      "Select it to jump to the first running subagent's row, even if that row is scrolled away or folded",
    )
    expect(subagents).toContain("Stop a single subagent and any subagents it started from its delegation row")
    expect(subagents).toContain("**Stop generating** stops the response and all running subagents")
    expect(subagents).toContain("Permission and question prompts raised by a subagent are labeled with the subagent's task")
    expect(subagents).toContain("Answer them in the chat's message box or in the subagent's pane")
  })

  it("documents that Stop generating stops running subagents", () => {
    const quickstart = read("quickstart.md")

    expect(quickstart).toContain(
      "**Stop generating** stops the response and all running subagents, and pauses the queue.",
    )
  })
})
