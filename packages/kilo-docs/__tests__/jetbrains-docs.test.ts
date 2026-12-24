import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const jetbrains = () =>
  fs.readFileSync(path.join(root, "pages/code-with-ai/platforms/jetbrains.md"), "utf8")

function section(markdown: string, heading: string, nextHeading: string) {
  const start = markdown.indexOf(heading)
  const end = markdown.indexOf(nextHeading, start)
  expect(start).toBeGreaterThanOrEqual(0)
  expect(end).toBeGreaterThan(start)
  return markdown.slice(start, end)
}

describe("JetBrains documentation", () => {
  it("documents creating and managing Cloud workspaces in the Agents view", () => {
    const cloud = section(jetbrains(), "## Cloud workspaces", "\n## Diagrams in chat")

    expect(cloud).toContain("### Create a Cloud workspace")
    expect(cloud).toContain("click **Add**")
    expect(cloud).toContain("Choose **Cloud Task**")
    expect(cloud).toContain("**New Cloud Workspace** dialog")
    expect(cloud).toContain("signed in to Kilo Code")
    expect(cloud).toContain("Git remote")
    expect(cloud).toContain("select an organization")
    expect(cloud).toContain("**Repository**")
    expect(cloud).toContain("**Branch or ref**")
    expect(cloud).toContain("**Additional repositories**")
    expect(cloud).toContain("**Cloud profile**")
    expect(cloud).toContain("**Initial prompt**, **Agent**, and **Model**")

    expect(cloud).toContain("Root sessions appear on the left")
    expect(cloud).toContain("same editor chrome and session rows")
    expect(cloud).toContain("**New Cloud Session**")
    expect(cloud).toContain("**Active**")
    expect(cloud).toContain("**Unavailable**")
    expect(cloud).toContain("passive compute status")
    expect(cloud).toContain("saved changes and pull request information")
    expect(cloud).toContain("**Show published pull request changes**")

    expect(cloud).toContain("**Reload**")
    expect(cloud).toContain("**Open in Browser**")
    expect(cloud).toContain("**Delete Cloud Workspace**")
    expect(cloud).toContain("All sessions and Cloud files are removed and active work is terminated")
    expect(cloud).toContain("**Dismiss Unavailable Workspace**")
    expect(cloud).toContain("platform **Delete** shortcut")
    expect(cloud).toContain("dismisses the reference from this IDE")
  })

  it("documents voice input, the Ctrl+K shortcut, and shared settings", () => {
    const page = jetbrains()
    const voice = section(page, "## Voice input", "\n## Permission requests")

    expect(voice).toContain("microphone button")
    expect(voice).toContain("**Toggle Voice Input**")
    expect(voice).toContain("`Ctrl+K` on every platform, including macOS")
    expect(voice).toContain("**Settings → Keymap**")
    expect(voice).toContain("inserted into the focused prompt")
    expect(voice).toContain("two-minute limit")
    expect(voice).toContain("[Voice Transcription](/docs/code-with-ai/features/speech-to-text)")

    const shortcuts = section(page, "### Keyboard shortcuts", "\n## Voice input")
    expect(shortcuts).toContain("| `Ctrl+K` | Toggle voice input for the focused prompt |")
  })
})
