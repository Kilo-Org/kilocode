---
title: "Kilo Code for JetBrains: Free Open-Source AI Coding Plugin"
description: "Using Kilo Code in JetBrains IDEs"
---

# Kilo Code for JetBrains: Free AI Coding Plugin

## Installation

{% partial file="install-jetbrains.md" /%}

## Kilo v1 after moving to Kilo v2

Once Kilo v2 takes over your machine, the Kilo v1 JetBrains plugin no longer starts and shows a connection error saying you have moved to Kilo v2. Click **Open restore steps**, next to **Try again**, to open [Go back to Kilo v1](/docs/getting-started/restore-v1). Restoring Kilo v1 requires the backup Kilo v2 made when you moved and the steps on that page; the v1 plugin does not run again without them.

## Settings

Open **Settings → Tools → Kilo Code** to configure the plugin. Shared agent settings use the same `kilo.jsonc` files as the CLI and VS Code extension; IDE-specific options such as GitHub integration and worktree indexing stay in the plugin. See [Settings](/docs/getting-started/settings) for config file locations and precedence.

- **Auto-Approve** — set per-tool permission levels (Allow / Ask / Deny) and manage granular command and path exceptions without editing config by hand. Permission prompts offer one-time approvals alongside saved allow/reject rules. See [Auto-Approving Actions](/docs/getting-started/settings/auto-approving-actions) for the shared permission model.
- **Context** — toggle auto-compaction, set the auto-compaction limit (the percentage of the model window that triggers compaction), enable pruning of old tool outputs, and manage file watcher ignore patterns. See [Context Condensing](/docs/customize/context/context-condensing) and [.kilocodeignore](/docs/customize/context/kilocodeignore) for what these settings control.
- **Agent Behavior → Skills** — inspect loaded skills, add extra skill sources (local paths or remote URLs), edit or remove custom skills, and open skill files in the editor. See [Skills](/docs/customize/skills) for the skill format and discovery rules.
- **Integrations** - enable or disable the GitHub integration for pull request badges and imports (requires the GitHub CLI, `gh`, to be installed and authenticated) and the Agent Manager MCP server. Agent Manager MCP is on by default: it starts a local loopback server and registers it with the Kilo CLI so agents can create worktrees and cloud workspaces, read PR status, and run workflows. Turn it off to stop the server and unregister it; use **Copy MCP config** to connect external agents.
- **Advanced → Index agent worktrees** - include `.kilo/worktrees` in the containing project's index. Worktrees are excluded by default to avoid duplicate search results. Files opened from an excluded worktree in the main IDE window lack code resolution and inspections; open the worktree as its own project for full indexing.
- **Advanced → Privacy → Send usage data** - control Kilo product telemetry. Turning it off saves `experimental.openTelemetry: false` in the shared global `kilo.jsonc`, applies immediately to the running Kilo backend, and also applies to the standalone CLI.

## Organization-managed policies

Organization permission policies are available only to **Enterprise organizations on an allowlist**, and they are **disabled by default**. Supported client minimums: **Kilo Code for VS Code 7.11.3+**, **Kilo CLI/TUI 7.11.3+**, and **Kilo for JetBrains 7.2.1-rc.27+** (bundled Core 7.11.3). **Cloud Agents are not supported yet.**

If your organization assigns [managed permission policies](/docs/collaborate/enterprise/groups#managed-permission-policies), the JetBrains plugin applies them to settings and chat. Organization rules take precedence over local configuration: you can tighten local rules to further restrict access, but local settings cannot relax or override organization restrictions. When the plugin cannot verify the active policy, it fails closed and applies the restrictive behavior until the policy loads successfully.

- **Managed permissions** — on the **Auto-Approve** settings page, a notice explains that your organization manages permissions and local rules can further restrict access. In chat, a tool request that needs organization approval shows a one-time approval notice and offers only **Allow once** and **Reject**. Local auto-approve, saved allow rules, and **Allow always** cannot approve the request. Pending managed requests stay queued and actionable after you reconnect until you approve or reject them.
- **Manual approvals and unrestricted mode** — if your organization requires manual approvals, the chat auto-approve toggle is disabled and a notice explains that your saved setting is unchanged. In chat, permission cards show a separate notice that your organization has disabled automatic approval, so the action needs your approval. If your organization disallows unrestricted mode, the plugin disables that mode too and reports that local rules cannot override its restrictions. The **Auto-Approve** settings page shows the applicable notice while keeping local tool rules editable; saved settings resume when the organization policy no longer blocks them.
- **Telemetry** — if your organization disables optional telemetry, **Settings → Tools → Kilo Code → Advanced → Privacy** shows a notice, turns off **Send usage data**, and disables the toggle. Product telemetry stays off for the plugin and its backend. See [Product telemetry and crash reports](/docs/getting-started/settings/product-telemetry#jetbrains) for the standard controls.
- **Client BYOK** — if your organization sets **Disable client BYOK**, **Settings → Tools → Kilo Code → Providers** and **Models** show a notice that your organization restricts local inference credentials. The plugin hides add-provider and credential actions, shows only already-connected providers as read-only, and blocks connecting or using custom providers and other client-local credentials. Your saved local credentials are unchanged. See [Local credentials and organization policy](/docs/getting-started/byok#local-credentials-and-organization-policy) for the shared behavior.
- **Organization-only profiles** — if your organization disables personal access and your account has no personal profile, the plugin hides **Personal Account** and shows that organization policy applies and personal access is disabled. Until you select an organization, organization-scoped features such as creating a Cloud workspace are blocked and show **Select an organization** or an organization policy notice.
- **Hide session costs** — if your organization enables the **Hide session costs** client configuration policy, the plugin hides dollar amounts in local and hosted sessions, including restored session history, while token counts remain visible. This is a presentation control; metering and raw usage data are unchanged. The plugin refreshes the policy decision after scope switches, reconnects, and policy expiry, and fails closed by hiding dollar amounts whenever the policy cannot be verified. See [Groups](/docs/collaborate/enterprise/groups#managed-permission-policies) for organization policy configuration.
- **Unverifiable policies** — if the plugin cannot load or validate the policy, chat shows an **Organization policy** warning and settings show an error banner explaining the cause. Examples include an unreachable policy service, an unauthorized account, an invalid policy, or an outdated plugin that needs an update. The plugin applies the restrictive outcome rather than continuing unrestricted, and clears the message after a successful refresh or reconnect.

{% callout type="warning" %}
Organization-managed rules cannot be relaxed locally or bypassed with auto-approve or saved allow rules. When a permission card shows the organization one-time approval notice, a person must choose **Allow once** or **Reject**.
{% /callout %}

## Product telemetry

Product telemetry is enabled by default. To turn it off, open **Settings > Tools > Kilo Code > Advanced**, turn off **Send usage data** under **Privacy**, and click **Apply** or **OK**. This saves `experimental.openTelemetry: false` in the global `kilo.jsonc`, which the standalone CLI shares, and takes effect immediately without restarting the IDE.

To disable telemetry for the plugin and its managed CLI backend through the environment instead, set `KILO_TELEMETRY_LEVEL=off` in the environment used to launch the IDE and restart the IDE. The JetBrains IDE's own data-sharing and usage statistics settings do not control Kilo product telemetry. See [Product telemetry and crash reports](/docs/getting-started/settings/product-telemetry#jetbrains) for details and precedence.

## Chat and worktrees

Use **Chat** for the current workspace and **Agents** to manage parallel tasks in isolated git worktrees. **+ Session** starts a conversation; **+ Worktree** opens the worktree creation dialog.

- **New Worktree** creates a new branch, imports a GitHub pull request with **From PR**, or uses **From Branch** to check out an existing local branch or a branch from origin that is not already checked out in another worktree.
- **Move to Worktree** moves the conversation and uncommitted changes into a new worktree while the session is idle. This action is also available from the main checkout's session list.
- Open a worktree to see its sessions in an editor tab. Its session list is scoped to that worktree; use the list toggle to hide or show it and drag worktree rows to reorder them.
- Worktree rows show session activity, pull request checks and reviews, unresolved review conversations, merge conflicts, and active build/run processes. Use the row menu to copy the branch name, directory, or pull request reference.
- Choose **Update from Base** in a worktree's row menu to have its agent fetch the saved base branch's remote and merge the latest commit. For worktrees created before the saved base metadata existed, the agent first asks you to confirm the main branch as the base. The agent preserves staged, unstaged, and untracked work without using Git stash, resolves conflicts, and runs checks; it does not push or merge the base.

### Worktree setup scripts

Add a setup script to install dependencies or prepare configuration in new worktrees. Kilo starts it automatically in a terminal, but **does not wait for it to finish before starting the session**. Wait for setup to complete before asking the agent to use those dependencies or generated files.

| Platform | Filename (checked in order) |
|---|---|
| macOS / Linux | `.kilo/setup-script`, `.kilo/setup-script.sh` |
| Windows | `.kilo/setup-script.ps1`, `.kilo/setup-script.cmd`, `.kilo/setup-script.bat` |

The terminal runs in the worktree directory with `WORKTREE_PATH` (the worktree directory) and `REPO_PATH` (the repository root) available as environment variables. Use the worktree row menu to create or open the script, or choose **Run Worktree Setup** to run it again.

### Running code in a worktree

Open **Build/Run** in the worktree editor to choose a supported IDE run configuration. Eligible Application, Spring Boot, and Kotlin/Groovy application configurations can run through the project's build system using the worktree's code. Support depends on the configuration and build-system integration; the popup identifies the build system used. A plain-application fallback may omit framework settings, which Kilo reports in a notification.

Use **Show Output** to view a running process's console, **Stop** to stop it, or **Kill** if it remains running. **Build** and **Rebuild** are available for supported build systems. Removing a worktree stops its running processes. For unsupported configurations or full IDE run and debug support, choose **Open in New Frame**.

### Forking a session

Use **Fork Session** in a worktree session's row menu, right-click menu, or prompt bar's more menu to try another approach without losing the original conversation. To branch from an earlier message, use that user message's hover toolbar. The copied conversation opens as a new session next to its source; forking does not create a separate worktree.

## Cloud workspaces

The **Agents** view also lists Cloud workspaces alongside local worktrees. Cloud workspaces run in Kilo Cloud, so their sessions appear in the IDE without a local checkout.

### Create a Cloud workspace

1. Open the **Agents** view and click **Add**.
2. Choose **Cloud Task**.
3. Fill in the **New Cloud Workspace** dialog and click **Create Cloud Workspace**.

**Cloud Task** is available when you are signed in to Kilo Code and the open project has a Git remote. If you are signed out, the plugin asks you to sign in; if the project has no Git remote, creation stops with a repository error. Organization-only profiles must select an organization before you can create a Cloud workspace. You also need a Kilo agent and model selected before creation can proceed.

The **New Cloud Workspace** dialog includes these fields:

- **Repository** — the current project's Git remote.
- **Branch or ref** — the Cloud branch or ref to use; leave it empty to use the repository default.
- **Additional repositories** — for organization workspaces, choose up to five additional repositories from the organization's loaded repositories.
- **Cloud profile** — select a Cloud profile, use the personal or organization default, or open **Manage profiles**.
- **Environment** — select a Cloud environment for the selected account scope and repository, or choose the explicit **None** option. The list loads environments for the current repository and personal or organization scope, and the plugin remembers your selection for that repository and scope. The list reloads when the dialog regains focus, and **Manage environments** opens environment management in your browser. You cannot combine an environment with additional repositories. Creation is blocked while the list is loading or the selection is failed, invalid, incompatible, or unavailable.
- **Section** — place the workspace in an Agents view section.
- **Initial prompt**, **Agent**, and **Model** — set the first task for the workspace. You can leave the prompt empty to create an empty workspace and start sessions from the editor.

A creating workspace appears in the list while Cloud prepares it, then opens in the Cloud workspace editor. If creation fails, the error offers **Edit draft** so you can adjust the request.

### Work in a Cloud workspace

Open a Cloud workspace row to see its editor. Root sessions appear on the left and the selected session's transcript appears on the right, using the same editor chrome and session rows as a local worktree. **New Cloud Session** starts a blank session; Cloud creates the session from the first prompt. You can close sessions to hide them from the list and reopen them later. Cloud sessions currently support text-only input: file attachments and file mentions are not supported yet.

The header shows a compute status badge with the passive compute status for the workspace, including **Active**, **Setting Up**, **Sleeping**, **Starting**, **Failed**, **Stopping**, **Stopped**, **Deleting**, **Unavailable**, and **Unknown**. Clicking the status badge opens the workspace in your browser. When you are signed out or the workspace is unavailable, the editor reports that state instead of showing session content.

The header also shows saved changes and pull request information, matching local worktrees. Compare the saved changes against the base branch or inspect uncommitted changes to open a diff, or open the published pull request diff with **Show published pull request changes**. Workspace rows show pull request status, checks, reviews, and unresolved conversations when available.

### Manage Cloud workspaces

Cloud workspace rows and their menus provide these actions:

- **Reload** — reload the Cloud workspace and reconnect its sessions without restarting Core.
- **Open in Browser** — open the Cloud workspace in your browser.
- **Delete Cloud Workspace** — permanently delete the workspace and all its children in Cloud. All sessions and Cloud files are removed and active work is terminated; this confirmation cannot be undone.
- **Dismiss Unavailable Workspace** — remove a deleted Cloud workspace reference from this IDE without deleting anything in Cloud.

You can also use the platform **Delete** shortcut on a selected Cloud workspace row. For an active workspace, the same shortcut opens the **Delete Cloud Workspace** confirmation; for an unavailable or deleted workspace reference, it dismisses the reference from this IDE.

## Diagrams in chat

Ask Kilo for a Mermaid diagram to visualize a workflow, architecture, data relationship, or timeline. Chat renders `mermaid` and `mmd` code blocks inline, with source shown while streaming or if rendering fails.

Click a diagram to open a zoomable viewer, or use its toolbar to open an editor tab with **Diagram** and read-only **Source** views. Copying a rendered diagram copies a PNG; copying while it is still streaming or after a render error copies the source instead.

## Reviewing session changes

- **Modified files per turn** — each assistant turn that changed files shows a **Modified** card with the affected files and their diff stats. Expand a file to see its diff inline, or open all of the turn's changes in the **Changed files** diff viewer.
- **Branch comparison** - use the session header's **Compare with base branch** badge to open a diff editor with a file tree and per-file navigation. A separate uncommitted-changes badge compares local edits with the last commit.
- **Stale diff refresh** — diff views detect when files change on disk and offer a **Refresh** action to reload them instead of showing outdated content.

Worktree rows separate committed changes against the base branch from uncommitted changes. Select the uncommitted-changes badge to compare with `HEAD`, or use **Compare to Base** in the session menu to review the branch's changes including uncommitted work.

## Session controls

Right-click in a session or open the prompt bar's more menu to compare changes, copy the session ID, or share the conversation. **Share Session** creates a public link; **Stop Sharing** revokes it. Sharing requires signing in to Kilo and must be allowed by your configuration. The right-click menu also includes **Stop Session**. Its **Auto-Approve** toggle applies across Kilo sessions in the IDE, not just the current conversation.

If a turn fails, use **Retry** after resolving the problem or selecting a different model or agent. Retry uses the current selections. A turn you stop yourself is marked as stopped, not as a failure.

### Keyboard shortcuts

These shortcuts work while a Kilo session is active. They use `Ctrl` on macOS too, and can be changed in **Settings → Keymap**.

| Shortcut | Action |
|---|---|
| `Ctrl+1` | Cycle modes |
| `Ctrl+2` | Cycle favorite models, or recommended models if you have no favorites |
| `Ctrl+3` | Cycle reasoning effort for the current model |
| `Ctrl+0` | Reset the model override |
| `Ctrl+K` | Toggle voice input for the focused prompt |

## Voice input

Use the microphone button in a prompt field to dictate instead of typing. Click the microphone to start recording, speak, and click again to stop and transcribe. The **Toggle Voice Input** action does the same thing, and its shortcut is `Ctrl+K` on every platform, including macOS. You can change the shortcut in **Settings → Keymap**.

The transcript is inserted into the focused prompt at the cursor, replacing any selected text. The microphone button is available only while a prompt field can accept speech input, including the New Worktree and New Cloud Workspace dialogs. Recordings stop automatically at the two-minute limit and show a notice. For the shared transcription settings, audio capture, custom transcription endpoints, and organization policy behavior, see [Voice Transcription](/docs/code-with-ai/features/speech-to-text).

## Permission requests

When the agent asks for several approvals at once, permission requests queue up instead of replacing each other. Resolve the current request to advance to the next one in the queue.
