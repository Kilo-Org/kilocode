---
title: "Kilo Code for JetBrains: Free Open-Source AI Coding Plugin"
description: "Using Kilo Code in JetBrains IDEs"
---

# Kilo Code for JetBrains: Free AI Coding Plugin

## Installation

{% partial file="install-jetbrains.md" /%}

## Settings

Open **Settings → Tools → Kilo Code** to configure the plugin. Shared agent settings use the same `kilo.jsonc` files as the CLI and VS Code extension; IDE-specific options such as GitHub integration and worktree indexing stay in the plugin. See [Settings](/docs/getting-started/settings) for config file locations and precedence.

- **Auto-Approve** — set per-tool permission levels (Allow / Ask / Deny) and manage granular command and path exceptions without editing config by hand. Permission prompts offer one-time approvals alongside saved allow/reject rules. See [Auto-Approving Actions](/docs/getting-started/settings/auto-approving-actions) for the shared permission model.
- **Context** — toggle auto-compaction, set the auto-compaction limit (the percentage of the model window that triggers compaction), enable pruning of old tool outputs, and manage file watcher ignore patterns. See [Context Condensing](/docs/customize/context/context-condensing) and [.kilocodeignore](/docs/customize/context/kilocodeignore) for what these settings control.
- **Transcript** — choose how blocks render in the session transcript: the reasoning block mode, and whether terminal command, code edit, MCP and generic tool, and question blocks start expanded. Answered question cards start expanded by default. A sample transcript previews each change as you make it.
- **Agent Behavior → Skills** — inspect loaded skills, add extra skill sources (local paths or remote URLs), edit or remove custom skills, and open skill files in the editor. See [Skills](/docs/customize/skills) for the skill format and discovery rules.
- **Integrations** - enable or disable the GitHub integration for pull request badges and imports. It requires the GitHub CLI (`gh`) to be installed and authenticated.
- **Advanced → Index agent worktrees** - include `.kilo/worktrees` in the containing project's index. Worktrees are excluded by default to avoid duplicate search results. Files opened from an excluded worktree in the main IDE window lack code resolution and inspections; open the worktree as its own project for full indexing.
- **Advanced → Privacy → Send usage data** - turn product telemetry on or off. The switch writes `experimental.openTelemetry` to your global Kilo config through the Kilo core, the same setting the CLI and VS Code extension use. See [Product telemetry and crash reports](/docs/getting-started/settings/product-telemetry#jetbrains).

## Product telemetry

Turn product telemetry on or off with **Send usage data** under **Settings > Tools > Kilo Code > Advanced > Privacy**. See [Product telemetry and crash reports](/docs/getting-started/settings/product-telemetry#jetbrains).

## Chat and worktrees

Use **Chat** for the current workspace and **Agents** to manage parallel tasks in isolated git worktrees. **+ Session** starts a conversation; **+ Worktree** opens the worktree creation dialog.

- **New Worktree** creates a new branch, imports a GitHub pull request with **From PR**, or uses an available local branch with **From Branch**. Leave **Fetch latest base branch before creating** enabled (the default) to fetch the selected base branch from its configured remote before the worktree is created, so the new worktree branches from the latest commit instead of a stale local ref. Kilo remembers the choice across projects and IDEs. Use the **Section** list, on any tab, to create the worktree inside an existing section — it defaults to the section of the current **Agents** selection, and **No Section** keeps the worktree at the root. The New tab's prompt supports voice input, so you can dictate the initial prompt with its microphone button.
- **Move to Worktree** moves the conversation and uncommitted changes into a new worktree while the session is idle. This action is also available from the main checkout's session list.
- In the **Agents** list, local worktrees, Cloud workspaces, and the primary checkout for the current branch share one list. Drag rows to reorder them, or to move a workspace into, out of, or between sections. The primary checkout stays pinned at the top and cannot be moved or grouped. See [Sections](#sections).
- Open a worktree to see its sessions in an editor tab. Its session list is scoped to that worktree; use the list toggle to hide or show it.
- Worktree rows show session activity, pull request checks and reviews, unresolved review conversations, merge conflicts, and active build/run processes. Use the row menu to copy the branch name, directory, or pull request reference.
- Choose **Update from Base** in a worktree's row menu to have its agent fetch the saved base branch's remote and merge the latest commit. For worktrees created before the saved base metadata existed, the agent first asks you to confirm the main branch as the base. The agent preserves staged, unstaged, and untracked work without using Git stash, resolves conflicts, and runs checks; it does not push or merge the base.

### Sections

Group local worktrees and Cloud workspaces into collapsible, color-coded sections to organize the **Agents** list.

- Create a section with **New Section** in the tool window's **Add** menu. A new section gets an automatic color and starts in rename mode.
- Right-click a section header to **Rename Section**, pick one of the eight section colors, or **Delete Section**. Deleting a section only ungroups its contents; it does not delete the workspaces.
- Drag sections to reorder them, and drag workspaces into, out of, and between sections. Sections are single-level, so a section cannot be placed inside another.
- To move a workspace into an existing section without dragging, right-click its row and choose **Move To**, then pick a section. The submenu lists the sections in tree order with their color icons.
- The primary checkout for the current branch stays pinned at the top and cannot be moved or grouped.

Organization is saved for each IDE project.

### Worktree setup scripts

Add a setup script to install dependencies or prepare configuration in new worktrees. Kilo starts it automatically in a terminal, but **does not wait for it to finish before starting the session**. Wait for setup to complete before asking the agent to use those dependencies or generated files.

| Platform | Filename (checked in order) |
|---|---|
| macOS / Linux | `.kilo/setup-script`, `.kilo/setup-script.sh` |
| Windows | `.kilo/setup-script.ps1`, `.kilo/setup-script.cmd`, `.kilo/setup-script.bat` |

The terminal runs in the worktree directory with `WORKTREE_PATH` (the worktree directory) and `REPO_PATH` (the repository root) available as environment variables. Use the worktree row menu to create or open the script, or choose **Run Worktree Setup** to run it again.

### Running code in a worktree

Open **Build/Run** in the worktree editor to choose a supported IDE run configuration. Shell Script and Compound configurations run from the worktree, as can eligible Application, Spring Boot, and Kotlin/Groovy application configurations, which run through the project's build system using the worktree's code. Support depends on the configuration and build-system integration; the popup identifies the build system used. A plain-application fallback may omit framework settings, which Kilo reports in a notification.

Kilo prepares every child of a Compound configuration for the worktree before starting any of them, so a missing or unsupported child stops the whole group instead of letting the remaining children run against the main checkout. Each started child stays separately stoppable. Shell Script configurations run in IntelliJ's Run tool window so **Show Output** and **Stop** work; your `.run` files are left unchanged, and a shell script's own environment variables apply to script files but not to inline commands.

Use **Show Output** to view a running process's console, **Stop** to stop it, or **Kill** if it remains running. **Build** and **Rebuild** are available for supported build systems. Removing a worktree stops its running processes. For unsupported configurations or full IDE run and debug support, choose **Open in New Frame**.

### Forking a session

Use **Fork Session** in a worktree session's row menu, right-click menu, or prompt bar's more menu to try another approach without losing the original conversation. To branch from an earlier message, use that user message's hover toolbar. The copied conversation opens as a new session next to its source; forking does not create a separate worktree.

## Prompt navigator

A prompt navigator runs along the right edge of the transcript. Hover it to list the session's entries and select one to jump to that prompt. The rail stays visible even when the session has only a single prompt.

Answered `question` cards appear as their own entries, titled with the question header and previewing your answers. Selecting one expands the card and scrolls to it.

## Finding text in the transcript

Press the IDE's **Find** shortcut (`Ctrl+F` / `Cmd+F`, or whatever your keymap assigns to Find) anywhere in a chat to search the conversation. The plugin opens the native Find bar over the transcript, so the field, **Match case**, whole-word, and regex toggles, the match count, the arrows, and the close behavior match the ones you use in a file editor. **Find Next** and **Find Previous** act on the transcript while a chat is active, and ordinary file editors keep their own Find behavior.

Search covers the conversation's user and assistant prose, including inline code and tables. It skips fenced code blocks, tool output, reasoning, diffs, and notices. Every match is highlighted and the current match is distinguished; selecting a hidden match inside a collapsed injected prompt expands it. Results refresh while a response streams without moving the selected match.

## Cloud sessions

When you are signed in to Kilo, the **Agents** tool window lists your repository-scoped Cloud workspaces in the same list as local worktrees, where you can group them with [sections](#sections). Kilo discovers them automatically and shows passive compute and activity status; opening a workspace does not start or wake it. When a workspace's branch has a pull request, its row also shows the same `#number` pill and conversation, review, and check badges as a local worktree, and the workspace editor header shows the pull request state, its title, and the review and check verdicts. Selecting a badge opens the pull request, its review conversation, or its checks on GitHub.

Use the tool window's **Add** menu to create work. **Local Worktree Task** opens the local worktree dialog, and **Cloud Task** opens the New Cloud Workspace dialog, which uses this repository and lets you set an optional branch or ref, an optional Cloud profile, an initial prompt, and a **Section** to place the workspace in (defaulting to the current selection's section). Its prompt supports voice input. **New Section** creates a [section](#sections) to organize the list. An empty prompt creates an empty workspace that you add sessions to later. Creating a Cloud workspace requires signing in to Kilo.

In an **Organization** scope, the dialog adds an **Additional repositories** picker. Browse the organization's authorized GitHub catalog, search the loaded pages, and select up to five companion repositories to include in the workspace; the current project repository stays the primary and cannot be replaced from the picker. Changing the account or organization clears the selection. A missing GitHub integration, partial results, and access or service errors are reported separately. **Manage profiles** opens your Cloud profile settings in the browser without submitting the dialog or changing the selected profile. The selected profile and prompt are preserved if you create without re-entering them.

Open a Cloud workspace to see its sessions in an editor tab, then open a session to continue it with a live transcript, preparation progress, and the same permission and question prompts as a local session. Cloud sessions use Kilo models only. Use the workspace's **New Cloud Session** row to start another root session without repeating the repository or profile setup.

Cloud workspaces reuse the same editor header as local worktrees. Its changes badges are passive saved-snapshot counters for committed changes against the base branch and for uncommitted changes, and the compute status badge links to the workspace's session instead of showing an hourly rate. Select a badge to open a read-only comparison in the native diff editor with the file tree and status colors. The header also has a published pull request control that shows the pull request's patch when the workspace's branch has a verified pull request. These comparisons read the saved snapshot and the published patch, so they work while compute is asleep and do not need a local checkout; they are read-only and do not save files, resolve conflicts, or run Git.

- **Refresh Cloud** in the **Core** menu reloads Cloud workspaces and sessions without restarting Core. Refresh a single workspace from its row menu.
- **Open in Browser** opens a workspace in your browser, in the workspace's organization.
- Use **Close** on a session to hide it from the workspace and **Reopen** to bring it back. When every session is closed, the workspace shows an empty state instead of a new-session editor.
- **Delete Cloud Workspace** permanently removes the workspace, its sessions, and its Cloud files after you confirm. The row keeps its place and shows deletion progress, and offers **Retry** if deletion fails. To remove only your local reference to a workspace that was already deleted elsewhere, use **Dismiss Unavailable Workspace**, which does not change anything in Cloud.
- Cloud prompts are text-only: file attachments and file mentions are not supported yet, and Kilo does not send your editor context or selections with a hosted prompt.
- Local-only actions, such as worktree, pull request, sharing, and Git actions, are disabled for Cloud sessions.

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
| `Ctrl+K` | Start or stop voice input while the prompt is focused |

## Voice input

Dictate a prompt instead of typing it. A microphone button sits in the prompt bar; select it to start recording, speak, then select it again to stop. While recording, a banner appears above the prompt with a live waveform that follows your microphone level and a red **Stop** button; hover the button to see its shortcut. After you stop, the banner reads **Transcribing...** until transcription finishes. Kilo inserts the transcript at the caret, or replaces the prompt's selected text when there is a selection. To send in one step, press Send while recording: Kilo stops, transcribes, and sends the prompt.

`Ctrl+K` starts and stops recording while the prompt is focused. The action is registered as **Toggle Voice Input**, so you can reassign it in **Settings → Keymap**. While the prompt is focused, the action takes precedence over the IDE's own `Ctrl+K` binding; outside the prompt, the IDE shortcut is unchanged.

Recording stops automatically after two minutes. Audio is captured on your machine with the local microphone and uploaded to Kilo through your signed-in account for transcription, so remote development still uses your local microphone. Kilo selects a transcription model available to your account automatically. See [Voice Transcription](/docs/code-with-ai/features/speech-to-text) for how transcription through Kilo Gateway works.

## Permission requests

When the agent asks for several approvals at once, permission requests queue up instead of replacing each other. Resolve the current request to advance to the next one in the queue.
