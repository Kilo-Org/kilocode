import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const jetbrains = () =>
  fs.readFileSync(path.join(root, "pages/code-with-ai/platforms/jetbrains.md"), "utf8")
const troubleshooting = () =>
  fs.readFileSync(
    path.join(root, "pages/getting-started/troubleshooting/troubleshooting-extension.md"),
    "utf8",
  )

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
    expect(cloud).toContain("**Environment**")
    expect(cloud).toContain("explicit **None**")
    expect(cloud).toContain("selected account scope and repository")
    expect(cloud).toContain("remembers your selection for that repository and scope")
    expect(cloud).toContain("reloads when the dialog regains focus")
    expect(cloud).toContain("**Manage environments**")
    expect(cloud).toContain("cannot combine an environment with additional repositories")
    expect(cloud).toContain(
      "loading or the selection is failed, invalid, incompatible, or unavailable",
    )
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

  it("documents worktree creation from local and origin branches", () => {
    const worktrees = section(jetbrains(), "## Chat and worktrees", "\n### Worktree setup scripts")

    expect(worktrees).toContain(
      "**From Branch** to check out an existing local branch or a branch from origin that is not already checked out in another worktree",
    )
  })

  it("documents organization-managed session cost hiding", () => {
    const policies = section(jetbrains(), "## Organization-managed policies", "\n{% callout")

    expect(policies).toContain("**Hide session costs**")
    expect(policies).toContain("hides dollar amounts in local and hosted sessions")
    expect(policies).toContain("including restored session history")
    expect(policies).toContain("token counts remain visible")
    expect(policies).toContain("metering and raw usage data are unchanged")
    expect(policies).toContain("after scope switches, reconnects, and policy expiry")
    expect(policies).toContain(
      "fails closed by hiding dollar amounts whenever the policy cannot be verified",
    )
    expect(policies).toContain(
      "[Groups](/docs/collaborate/enterprise/groups#managed-permission-policies)",
    )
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

  it("documents built-in JetBrains diagnostic log actions", () => {
    const logs = section(
      troubleshooting(),
      "### Built-in diagnostic log actions",
      "\n{% /tab %}",
    )

    expect(logs).toContain("**Settings → Tools → Kilo Code → Advanced → Logging**")
    expect(logs).toContain("**Log level**")
    expect(logs).toContain("**Message preview**")
    expect(logs).toContain("**Message preview size**")
    expect(logs).toContain("**Diagnostic logs**")
    expect(logs).toContain("**Client log**")
    expect(logs).toContain("**Backend log**")
    expect(logs).toContain("**Download…**")
    expect(logs).toContain("no backend diagnostic log is available yet")
    expect(logs).toContain("**Worktree diagnostics**")
    expect(logs).toContain("**Copy report**")
    expect(logs).toContain("git/gh availability, worktree status, and leftover folders")
    expect(logs).toContain("requires an open project")
    expect(logs).toContain("remove API keys, tokens, and other secrets before sharing")
  })
})
