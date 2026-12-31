import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const agentManager = fs.readFileSync(path.join(root, "pages/automate/agent-manager.md"), "utf8")
const vscode = fs.readFileSync(path.join(root, "pages/code-with-ai/platforms/vscode/index.md"), "utf8")

describe("Agent Manager Continue in Cloud documentation", () => {
  it("documents how to start the workflow and that Local sessions are excluded", () => {
    expect(agentManager).toContain("### Continue in Cloud")
    expect(agentManager).toContain("Right-click a managed worktree in Agent Manager.")
    expect(agentManager).toContain("Select **Continue in Cloud**.")
    expect(agentManager).toContain("The action appears only on worktrees. Local sessions are not continued in Cloud.")
  })

  it("documents the session selection limit and that local state stays in place", () => {
    expect(agentManager).toContain(
      "Kilo copies the worktree's open top-level sessions (maximum 10), including the active session",
    )
    expect(agentManager).toContain("At least one open session is required.")
    expect(agentManager).toContain("If more than 10 sessions are open, close some sessions and try again.")
    expect(agentManager).toContain("Your local worktree, branch, and sessions stay in place")
  })

  it("documents the worktree, session, sign-in, and balance prerequisites", () => {
    expect(agentManager).toContain("The worktree has no uncommitted changes.")
    expect(agentManager).toContain(
      "HEAD is on a branch that is pushed to an upstream on a GitHub or GitLab remote, with the remote branch containing the current commit.",
    )
    expect(agentManager).toContain(
      "All selected sessions are idle, with no pending questions or permission requests.",
    )
    expect(agentManager).toContain("You are signed in to Kilo with session sync enabled.")
    expect(agentManager).toContain("Your Kilo Cloud balance can cover the new workspace.")
  })

  it("documents progress, success actions, fallback modes, and retry behavior", () => {
    expect(agentManager).toContain("The progress notification is not cancellable")
    expect(agentManager).toContain("checking the worktree, syncing sessions, and creating the Cloud workspace")
    expect(agentManager).toContain("**Continued in Cloud.** prompt with **Open** and **Copy Link**")
    expect(agentManager).toContain("It does not open the browser automatically.")
    expect(agentManager).toContain("the prompt names each fallback mode")
    expect(agentManager).toContain("Retrying reuses the same request and operation key")
    expect(agentManager).toContain("does not create a duplicate Cloud workspace")
  })

  it("mentions Continue in Cloud in the VS Code Agent Manager feature summary", () => {
    expect(vscode).toContain("**Continue in Cloud** to copy worktree sessions into a Cloud workspace")
  })
})
