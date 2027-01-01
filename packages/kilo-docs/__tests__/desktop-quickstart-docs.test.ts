import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const quickstart = fs.readFileSync(path.join(root, "pages/desktop/quickstart.md"), "utf8")

function autonomySection() {
  const start = quickstart.indexOf("### 3. Choose an autonomy level")
  const end = quickstart.indexOf("### 4. Local model", start)
  expect(start).toBeGreaterThanOrEqual(0)
  expect(end).toBeGreaterThan(start)
  return quickstart.slice(start, end)
}

function askModeSwitchSection() {
  const start = quickstart.indexOf("### Switch from Ask to Code")
  const end = quickstart.indexOf("\n### ", start + 1)
  expect(start).toBeGreaterThanOrEqual(0)
  expect(end).toBeGreaterThan(start)
  return quickstart.slice(start, end)
}

function composerFooterParagraph() {
  const marker = "After a chat has run, the footer"
  const start = quickstart.indexOf(marker)
  const end = quickstart.indexOf("\n\n", start)
  expect(start).toBeGreaterThanOrEqual(0)
  expect(end).toBeGreaterThan(start)
  return quickstart.slice(start, end)
}

describe("desktop quickstart documentation", () => {
  it("documents Review first permission preset behavior and High autonomy", () => {
    const section = autonomySection()
    expect(section).toContain("**Review first** to write a permission preset to your global Kilo config")
    expect(section).toContain("shared with the Kilo CLI and VS Code extension")
    expect(section).toContain("replaces matching existing permission rules")
    expect(section).toContain("extra patterns in pattern maps such as `bash` and `read`")
    expect(section).toContain("warns you before replacing them")
    expect(section).toContain("Permission keys outside the preset stay unchanged")
    expect(section).toContain("**High autonomy** to write no permission rules")
    expect(section).toContain("leave existing permission overrides unchanged")
  })

  it("documents the composer footer usage summary and popover", () => {
    const paragraph = composerFooterParagraph()
    expect(paragraph).toContain("circular context meter with the used percentage")
    expect(paragraph).toContain("shows **Unknown** instead of a percentage when the context window is unknown")
    expect(paragraph).toContain("warning styling above 85% full")
    expect(paragraph).toContain("session input and output token totals")
    expect(paragraph).toContain("session cost in USD")
    expect(paragraph).toContain("Selecting the meter opens a popover")
    expect(paragraph).toContain("used and total context (or **Unknown**)")
    expect(paragraph).toContain("progress bar")
    expect(paragraph).toContain("**Token usage** breakdown")
    for (const label of ["**Input**", "**Output**", "**Reasoning**", "**Cache read**", "**Cache write**"]) {
      expect(paragraph).toContain(label)
    }
    expect(paragraph).toContain("session and last-turn cost")
    expect(paragraph).toContain("per-model cost shares with input and output tokens and cost")
    expect(paragraph).toContain("A new chat shows no usage before its first message")
  })

  it("documents switching from Ask to Code when a reply needs file changes", () => {
    const section = askModeSwitchSection()
    expect(section).toContain("**Ask** mode is read-only, so it can't change files")
    expect(section).toContain("When the last **Ask** reply finishes")
    expect(section).toContain("says it can't act, suggests switching to **Code**, or claims changes **Ask** can't make")
    expect(section).toContain("**Ask mode can't change files.**")
    expect(section).toContain("**Switch to Code and continue**")
    expect(section).toContain("switches the chat to the **Code** agent")
    expect(section).toContain("sends a follow-up asking it to make the changes from your last request")
    expect(section).toContain("button appears only when the **Code** agent is available in the workspace")
  })
})
