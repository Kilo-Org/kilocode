---
title: "Kilo Code for VS Code: Free Open-Source AI Coding Extension"
description: "Using Kilo Code in Visual Studio Code"
---

# Kilo Code for VS Code

The Kilo Code VS Code extension uses the shared Kilo agent runtime while integrating chat, agents, and automation into the editor.

## Installation

1. Open VS Code
2. Go to Extensions (`Ctrl+Shift+X` / `Cmd+Shift+X`)
3. Search for "Kilo Code"
4. Click the dropdown arrow next to **Install** and select **Install Pre-Release Version**

The extension includes its own embedded runtime. No separate Kilo CLI installation is required.

## Kilo v1 after moving to Kilo v2

Once Kilo v2 takes over your machine, the Kilo v1 VS Code extension no longer starts and shows an error saying you have moved to Kilo v2. Select the **Open restore steps** action in the error notification to open [Go back to Kilo v1](/docs/getting-started/restore-v1). Restoring Kilo v1 requires the backup Kilo v2 made when you moved and the steps on that page; the v1 extension does not run again without them.

## Key Features

Key features include:

- **SolidJS-based UI** — Rebuilt sidebar with a modern component architecture
- **[JSONC config files](/docs/getting-started/settings)** — Portable settings in `kilo.jsonc` instead of VS Code settings
- **[Granular permissions](/docs/getting-started/settings/auto-approving-actions)** — Per-tool permission rules with glob patterns. Organization-managed permission policies apply alongside local rules: **deny** rules refuse operations immediately, **ask** rules require interactive approval, and enforcement fails closed when the active policy cannot be verified. Unsupported policy versions require a client update. See [Organization-managed permissions](#organization-managed-permissions) and [Managed permission policies](/docs/collaborate/enterprise/groups#managed-permission-policies).
- **[Agents](/docs/code-with-ai/agents/using-agents)** — Customizable agents (`.kilo/agents/*.md`) replacing the modes system
- **[Agent Manager](/docs/automate/agent-manager)** — Enhanced with diff panel, multi-model comparison, PR import, code review annotations, and **Continue in Cloud** to copy worktree sessions into a Cloud workspace
- **[Workflows](/docs/customize/workflows)** — Repeatable prompt templates as `.md` files
- **[Skills](/docs/customize/skills)** — Load specialized domain knowledge from SKILL.md files
- **[Custom Subagents](/docs/customize/custom-subagents)** — Define specialized sub-agents for the `task` tool
- **Charts** — Ask for a chart or plot and get an inline data visualization in the chat
- **Open in Tab** — Pop the chat out into a full editor tab
- **[Notifications](/docs/getting-started/settings/notifications)** - Choose sounds, VS Code alerts, or OS notifications when a session needs attention
- **[Keep Awake](/docs/getting-started/settings/keep-awake)** - Optionally prevent system sleep while agents work in a local VS Code window
- **Transcript export:** Save complete local session transcripts as Markdown files
- **Sub-Agent Viewer** — Read-only panels for viewing child agent sessions
- **Roo Code session import** — Import conversation history from a Roo Code installation via **Settings > About Kilo Code > Import Sessions from Roo Code**

## Background agents

When Kilo starts an agent in the background, an avatar stack appears in the session dock between the transcript and the prompt input. The stack stays visible while the transcript scrolls, so you can check background work without searching the conversation. Click the stack to open the agent panel and see each agent.

Each agent shows one of these states:

| State | Meaning |
|---|---|
| **Running** | The agent is still working. |
| **Done** | The agent completed successfully. |
| **Cancelled** | The agent was stopped before it completed. |
| **Error** | The agent stopped because it encountered an error. |

An agent can also show **Needs input** when it is waiting for a permission decision or an answer to a question. Open the agent row to inspect its read-only transcript and handle the request in the child-agent view. In the sidebar and Kilo tab, the transcript opens in a read-only editor tab. In Agent Manager, it opens in the right-hand inspector.

Use these controls in the background-agent panel:

- **Stop** cancels a running agent and its child session.
- **Stop all (N)** cancels every running background agent for the current session without stopping the main session. It appears when more than one agent is running.
- **Clear finished** hides finished, cancelled, and failed agents from the panel. It does not delete their transcripts or agent records.
- **Open all background agents** opens a read-only view for each background agent.
- **Continue in background** appears on a foreground subagent task card in the transcript. It moves that subagent to the background so the parent session can continue while the subagent runs there.

Stopping the main session with **Stop** or `Esc` ends its current response but leaves background agents running. Use **Stop all (N)** or an individual agent's **Stop** to cancel background work. Completed background results are available when you send the next message or use **Continue**.

## Follow-up messages

Send a message while Kilo is working to queue it for processing in order. To revise a queued message, clear the prompt input and click the message's edit icon. This removes it from the queue and restores its text, images, and file references to the input. Sending it again adds it to the end of the queue.

After stopping a response, leave the input empty and click **Continue** to resume the interrupted turn with its original model and agent, without adding another user message. Continue starts a new model request; it does not undo tool actions already performed and is not available for completed responses.

## Sign out

Sign out of Kilo Code in either of these ways:

- Open the **Profile** panel and select **Log Out**. The button appears while you are signed in, when your profile is unavailable, and on sign-in error cards that require a fresh account, such as an already signed-in account, an account mismatch, an unreadable saved credential, or a pending sign-out.
- Run the **Kilo Code: Sign Out** command from the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`). This works even when no Kilo view has started the backend yet.

The **Kilo Code: Sign Out** command reports one of these outcomes:

| Outcome | Notification |
|---|---|
| Signed out | **Signed out of Kilo.** The local account was removed and remote revocations were confirmed. |
| Local account removed | **Removed the local Kilo account. Could not confirm all remote revocations.** |
| Newer sign-in active | **A newer Kilo sign-in is active.** A sign-in completed before the sign-out finished, so the newer account stays active. |
| Sign-out failed | **Failed to sign out of Kilo.** |

The **Profile** panel's **Log Out** action switches the view to signed out on success instead of showing a notification. For partial outcomes, it shows the **Removed the local Kilo account. Could not confirm all remote revocations.** or **A newer Kilo sign-in is active.** notification. If sign-out fails from the panel, the view stays signed in and no notification appears; run the **Kilo Code: Sign Out** command to get a failure notification.

## Multi-root workspaces

Kilo chat uses only the first folder in your VS Code workspace. When a window has more than one folder, the empty chat shows a dismissible hint naming the folder that chat uses, so a multi-root Explorer does not suggest the other folders are in scope. Dismissing the hint is remembered until the first folder changes. To work in a different folder, open it in its own VS Code window or add it as a project in [Agent Manager](/docs/automate/agent-manager-projects). Explicit project hosts, including Agent Manager, do not show the hint.

## Shared Settings

Settings apply across extension surfaces, including the sidebar and Agent Manager. The standalone CLI uses the same `~/.config/kilo/kilo.jsonc` (global) and `./kilo.jsonc` (project) files when used directly.

## Organization-managed permissions

{% callout type="info" %}
Organization permission policies are available only to **Enterprise organizations on an allowlist**, and they are **disabled by default**. Supported client minimums: **Kilo Code for VS Code 7.11.3+**, **Kilo CLI/TUI 7.11.3+**, and **Kilo for JetBrains 7.2.1-rc.27+** (bundled Core 7.11.3). **Cloud Agents are not supported yet.**
{% /callout %}

VS Code applies [managed permission policies](/docs/collaborate/enterprise/groups#managed-permission-policies) alongside your local rules. Enterprise Groups is the canonical reference for policy authoring, restrict-only composition, All OS and OS additions, Client Configuration, diagnostics, and MCP and shell boundaries; the rest of this section describes member-facing behavior in VS Code. You can tighten local rules to further restrict access, but local settings cannot relax or override organization restrictions. Organization **allow** means the organization does not restrict the action; it does not force execution or turn on auto-approval.

- **Organization-policy approval requests** — when the organization policy requires approval, the permission prompt shows **Your organization requires a one-time approval for this action.** Only **Allow once** and **Deny** are available. Local auto-approve, saved allow rules, and session rules cannot answer these requests. Pending organization-policy requests stay actionable while the session is connected and are reconciled after a reconnect; if the policy changes before you answer, the old request is refused and you retry under the new policy.
- **Organization-disabled automatic approval** — when Client Configuration sets **Disable auto-approve**, the auto-approve control shows **Your organization requires manual approvals. Your saved setting is unchanged.**, and every required approval in scope needs a person to answer it. The prompt shows **Your organization has disabled automatic approval, so this action needs your approval.** Your saved auto-approve preference is not rewritten while the restriction is active and takes effect again when the restriction is removed. Actions that remain independently allowed still run without a prompt. If policy verification is unavailable, the control shows **Auto-approve is unavailable until the permission policy can be verified.** If your organization disallows unrestricted mode, VS Code shows **Your organization does not allow unrestricted mode.** and keeps that mode unavailable.
- **Approval provenance** — each prompt distinguishes organization-policy requests, organization-disabled automatic approval, and local asks. Only organization-policy requests show the one-time approval notice and restrict choices to **Allow once** and **Deny**; local asks under organization **allow** keep their normal local wording, and local auto-approve or saved rules can answer only locally eligible requests.
- **Local asks under organization allow** — an organization **allow** does not remove your local rules. If a local or agent rule sets **ask** for an action, you get the normal local permission prompt with its usual wording and choices; an organization revision check before execution does not make that prompt organization-mandated. If **Disable auto-approve** also applies, the prompt shows the manual-approval notice and automatic replies cannot answer it.
- **No forced auto-approval** — organization **allow** never enables auto-approve or approves a tool for you. The prompt auto-approve toggle only answers requests that remain eligible locally; organization-policy **ask**, organization **deny**, and organization-disabled automatic approval are never auto-approved, even with a broad allow rule or unrestricted mode.
- **Policy refresh and recovery** — Kilo loads the active policy for your selected organization and execution OS, caches it for at most the server-provided lifetime, and revalidates it before managed actions. Run `/reload` from the prompt (when no session is running in the project) to reload project configuration and revalidate the organization policy immediately; reconnecting or switching organizations resolves the policy for the new context.
  - **Policy changed while a request is pending:** approval is refused; commands already running are not stopped. When the refreshed policy still allows or asks for the action, the refusal shows **Organization permission policy changed before execution. Retry the operation for a new authorization.** If the refreshed policy now denies the action or cannot be verified, the client shows that denial or verification error instead (for example **Organization permission policy is unavailable.**). Retry for a fresh decision under the current policy.
  - **Policy unavailable:** new managed operations fail closed with an organization policy error such as **Organization permission policy is unavailable.** and auto-approve stays unavailable. Retry once the policy service is reachable or run `/reload`. A restart does not renew an expired cached policy.
  - **Unsupported schema:** VS Code reports **Update Kilo to use this organization's permission policy.** Update the extension; the error clears after the updated client resolves the policy successfully.

{% image src="/docs/img/screenshot-tests/kilo-vscode/visual-regression/composite-webview/managed-approval-chromium-linux.png" alt="VS Code permission prompt showing the organization-policy one-time approval notice, with only Allow once and Deny available." width="420" caption="An organization-policy ask requires a one-time approval in VS Code." /%}

{% image src="/docs/img/screenshot-tests/kilo-vscode/visual-regression/prompt-input/managed-auto-approve-chromium-linux.png" alt="VS Code prompt bar with the auto-approve control locked by organization policy and its tooltip: Your organization requires manual approvals. Your saved setting is unchanged." width="420" caption="The auto-approve control stays locked while organization policy requires manual approvals." /%}

## Product telemetry

Product telemetry helps us understand feature usage and improve reliability. Kilo sends product telemetry only when all of the following allow it:

- VS Code's **Telemetry: Telemetry Level** setting is **all**.
- `experimental.openTelemetry` in global `kilo.jsonc` is not `false`.
- `KILO_TELEMETRY_LEVEL` is not set to an opt-out level.

Any one opt-out disables product telemetry. Changing VS Code's **Telemetry: Telemetry Level** setting applies right away to the running Kilo backend without restarting VS Code; changes to `experimental.openTelemetry` in global `kilo.jsonc` or `KILO_TELEMETRY_LEVEL` take effect after the Kilo backend or VS Code restarts. VS Code's editor-wide preference covers the extension and its managed Kilo backend, including the sidebar and Agent Manager, but it does not override the Kilo settings. Conversely, enabling Kilo's telemetry does not override VS Code's telemetry level.

See [VS Code product telemetry settings](/docs/getting-started/settings/product-telemetry#vs-code) for the JSON setting and full instructions.

## Interface Language

The extension UI follows VS Code's display language by default. Override it with the `kilo-code.new.language` setting (for example `en`, `de`, `ja`, or `fa`). Right-to-left languages such as Arabic and Persian switch the layout direction automatically.

## Proxy and Certificate Troubleshooting

Kilo Code for VS Code starts its embedded runtime from the extension and applies the relevant VS Code network settings to that runtime. On managed networks, configure proxy and certificate trust in VS Code settings rather than in a separate CLI install.

Use these settings when your organization requires a proxy or inspects HTTPS traffic:

- Set `http.proxy` to your organization proxy URL.
- Use `http.noProxy` for hosts that should bypass the proxy.
- Leave `http.proxySupport` enabled unless you intentionally want VS Code and Kilo Code to ignore proxy settings.
- Install your organization's root certificate authority in the operating system trust store when HTTPS inspection is in use.
- If the operating system trust store is not enough, set `kilo-code.new.extraCaCerts` to the absolute path of a PEM file that contains the additional certificate authority certificates.
- Keep `http.proxyStrictSSL` enabled whenever possible. Disable it only as a temporary troubleshooting step or when your administrator explicitly requires it, because it disables TLS certificate verification for this path.

Example user or workspace settings:

```json
{
  "http.proxy": "http://proxy.example.com:8080",
  "http.noProxy": ["localhost", "127.0.0.1", ".example.internal"],
  "kilo-code.new.extraCaCerts": "/absolute/path/to/corporate-ca.pem"
}
```
