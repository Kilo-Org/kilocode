import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const read = (file: string) => fs.readFileSync(path.join(root, "pages/desktop", file), "utf8")

describe("desktop account documentation", () => {
  it("documents the onboarding organization authorization gate", () => {
    const quickstart = read("quickstart.md")

    expect(quickstart).toContain(
      "Sign-in isn't complete until the account profile loads and organization access is ready.",
    )
    expect(quickstart).toContain(
      "**Continue** is held while organization authorization is required, organization access is blocked, organization context is unavailable, or organization loading fails",
    )
    expect(quickstart).toContain("Kilo prompts you to authorize it")
    expect(quickstart).toContain("shows a blocked access message")
    expect(quickstart).toContain("If Kilo can't load your organization context, select **Retry**")
    expect(quickstart).toContain("**Skip** remains available while authorization isn't ready")
  })

  it("documents browser-first organization authorization and device-code fallback", () => {
    const quickstart = read("quickstart.md")
    const start = quickstart.indexOf("**Organization authorization required**")
    const end = quickstart.indexOf("\n- **Organization access blocked**", start)

    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)

    const authorization = quickstart.slice(start, end)

    expect(authorization).toContain("Kilo opens your browser")
    expect(authorization).toContain(
      "shows **Copy link**, **Open browser**, and **Cancel**, with no confirmation code",
    )
    expect(authorization).toContain("falls back to a device code")
    expect(authorization).toContain("shows the confirmation code, copy controls, a countdown")
  })

  it("documents agent-opened tabs, approval, placement, focus, limits, and recursion", () => {
    const quickstart = read("quickstart.md")
    const start = quickstart.indexOf("### Agent-opened tabs")
    const end = quickstart.indexOf("\n### Save and reuse layouts", start)

    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)

    const agentTabs = quickstart.slice(start, end)

    expect(agentTabs).toContain("Open an agent tab without starting work")
    expect(agentTabs).toContain("with a draft message already in the input")
    expect(agentTabs).toContain("Start a peer agent tab")
    expect(agentTabs).toContain("immediately start another agent tab with an initial prompt")
    expect(agentTabs).toContain("The approval card shows the proposed tab's initial prompt and where it will open")
    expect(agentTabs).toContain("a new side-by-side tab group by default, or a tab in the active group")
    expect(agentTabs).toContain("doesn't move focus away from the chat you're working in by default")
    expect(agentTabs).toContain("Use **Focus tab** to jump to the new agent tab")
    expect(agentTabs).toContain("Each chat can have at most five active agent tabs opened by its agent")
    expect(agentTabs).toContain("Subagents and peer-agent tabs can't open or start further agent tabs")
  })

  it("documents agent-opened sessions, approval, placement, focus, limits, and restrictions", () => {
    const quickstart = read("quickstart.md")
    const start = quickstart.indexOf("### Agent-opened sessions")
    const end = quickstart.indexOf("\n### Subagents", start)

    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)

    const agentSessions = quickstart.slice(start, end)

    expect(agentSessions).toContain("Kilo Desktop asks for approval before opening the session")
    expect(agentSessions).toContain("opens in the calling chat's workspace")
    expect(agentSessions).toContain("local repository or in a new worktree")
    expect(agentSessions).toContain("isolated from the calling chat")
    expect(agentSessions).toContain("A new worktree uses the default branch by default")
    expect(agentSessions).toContain("optional tabs")
    expect(agentSessions).toContain("opening a session doesn't start an agent automatically")
    expect(agentSessions).toContain(
      "start a peer agent in its own session or in a session it created",
    )
    expect(agentSessions).toContain("starts working immediately without waiting for you")
    expect(agentSessions).toContain("doesn't move focus away from the chat you're working in by default")
    expect(agentSessions).toContain(
      "opens in a new side-by-side tab group by default, or as a tab in the active group",
    )
    expect(agentSessions).toContain("at most three unarchived sessions")
    expect(agentSessions).toContain("at most five active peer agent chats at once")
    expect(agentSessions).toContain("Subagents can't open sessions or start peer agents")
    expect(agentSessions).toContain("can't start further peer agents")
    expect(agentSessions).toContain(
      "started by an agent can't open sessions or start further peer agents, including after you restart Kilo Desktop",
    )
    expect(agentSessions).toContain(
      "Agents can only start peer agents in their own session or in a session an agent created",
    )
  })

  it("documents account selection, policy locks, authorization, and recovery states", () => {
    const general = read("settings/general.md")

    expect(general).toContain("lists **Personal Account** only when personal access is enabled")
    expect(general).toContain("Each organization entry shows your role in that organization.")
    expect(general).toContain("the selector becomes disabled")
    expect(general).toContain("Locked organization matching is case-insensitive.")
    expect(general).toContain("**Select an organization**")
    expect(general).toContain("blocked access message")
    expect(general).toContain("**Unavailable account**")
    expect(general).toContain("**Unavailable organization context**")
    expect(general).toContain("shows **Copy link**, **Open browser**, and **Cancel**, with no confirmation code")
    expect(general).toContain("falls back to a device code")
    expect(general).toContain("shows the confirmation code, copy controls, a countdown")
    const start = general.indexOf("### Organization policy and account access")
    const end = general.indexOf("\n## Appearance", start)
    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)
    const accessSection = general.slice(start, end)

    expect(accessSection).toContain("**Cancel** to stop the switch")
    expect(accessSection).toContain("offers **Retry** for retryable errors")
    expect(general).toContain("Non-retryable errors")
    expect(general).toContain("profile-load failure with **Retry**")
    expect(general).toContain("**Sign out** to recover")
  })
})
