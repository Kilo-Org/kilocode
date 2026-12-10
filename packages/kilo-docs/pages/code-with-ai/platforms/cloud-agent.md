---
title: "Cloud Agent"
description: "Using Kilo Code in the browser"
---

# {% $markdoc.frontmatter.title %}

Cloud Agents let you run Kilo Code in the cloud from any device, without relying on your local machine. They provide a remote development environment that can read and modify your GitHub, GitLab, or Bitbucket repositories, run commands, and optionally commit and push changes as work progresses. Bitbucket repositories are available for organizations only.

## What Cloud Agents Enable

- Run Kilo Code remotely from a browser
- Create branches and optionally commit and push changes automatically
- Use env vars + startup commands to shape the workspace
- Work from anywhere while keeping your repo in sync

## Prerequisites

Before using Cloud Agents:

- **A GitHub, GitLab, or Bitbucket integration must be configured**
  Connect your account via the [Integrations tab](https://app.kilo.ai/integrations) so that Cloud Agents can access your repositories. For Bitbucket, use your organization's **Integrations** page; its repositories are available in both web and mobile Cloud Agent sessions.

## Cost

Cloud Agent compute is billed per second while the container is awake. Compute and model inference draw from the same Kilo credit balance, but they are charged separately.

| Cloud Agent size | Hourly rate |
|---|---|
| Docker | $0.60 |
| Small | $0.60 |
| Standard | $1.20 |

Usage is measured in whole seconds, with no rounding up to a longer billing interval and no minimum usage charge. Your balance must contain at least $5 to launch a container, but this is not an extra charge or minimum spend. BYOK users still pay for cloud compute because their provider keys cover inference only.

See [Kilo Code pricing](https://kilo.ai/pricing) for current rates and pricing for other cloud products.

Before you start a personal session, a line under the new-session context row shows the estimated compute price and the container specs, such as the hourly rate and the sandbox's vCPU and memory. Personal accounts that are not charged yet see **Upcoming compute price**; charged personal accounts see **Compute price**. The line appears only for Kilo-hosted containers, and organizations do not see it. If Kilo cannot determine the billing mode or read the price, the line stays hidden.

### Session cost display

The session header separates **Token Usage** (model inference spend) from **Compute** (the cloud environment's estimated hourly rate). Several sessions can share that environment, so the rate is not a per-session spending total. **Not currently charged** means compute charges are not being applied.

Open **Session Information** from a session to see recorded charges broken down into model spend, **Compute cost**, and a combined total. Because a workspace's compute is shared, Kilo sums compute across the restarts and chats that share it, so recorded charges can arrive after the work finishes. The **Compute rate** row shows the size and hourly price of the sandbox the session is actually running on; for runtimes Kilo does not manage, no hourly rate is shown. While charges load, the dialog shows a loading state, and it offers **Retry** if a request fails instead of treating unloaded charges as zero.

The sandbox status popover uses the **Compute price** label for personal accounts. Organizations, and checks that fail, keep the **Compute rate** heading.

If a compute billing check fails, follow the recovery action next to the composer. Available actions depend on whether you or your organization pays and your role in that organization. Your prompt is preserved so you can retry after resolving the issue.

## How to Use

1. **Connect your GitHub, GitLab, or Bitbucket account** in the [Integrations](https://app.kilo.ai/integrations) tab of your personal or organization dashboard. Bitbucket requires an organization.
2. **Select a repository** to use as your workspace.
3. **Add environment variables** (secrets supported) and set optional startup commands.
4. **Start chatting with Kilo Code.**

Automatic commit and push depends on your session settings. If it is disabled, review, commit, and push the changes you want to keep.

### Multiple repositories in a workspace

A hosted workspace can include more than one repository. Choose the primary repository, then add up to five others from the same GitHub installation. Kilo checks out each repository into the workspace, so a session can read and change files across all of them. The additional repositories must come from the same installation as the primary, and the set is fixed when the workspace is created. The primary repository's ref, the profile you select, the billing origin, and the single-repository create path are unchanged.

## Favorite models

In the Cloud Agent model pickers — the new-session panel and the session composer — select the star on a model row to add it to a leading **Favorites** group that spans providers, so the models you use most stay at the top. The star is keyboard reachable: Tab to it, then press Enter or Space to toggle it without selecting the model. Stars are saved to your account and shared with the [mobile app](/docs/code-with-ai/platforms/mobile), so a favorite you set in one appears in the other.

## Choosing where sessions run

A Cloud Agent session runs in a sandbox, the environment that provides its compute. Sandbox selection is enabled for accounts enrolled in paid Cloud Agent billing, for Vercel or AWS EC2 BYOC enrollments, and for accounts Kilo enables directly; a paid enrollment covers the sizes it includes, so a size that is not enrolled stays unavailable. Personal and organization enrollment are separate: personal billing does not enable an organization's members. When your account can select a sandbox, the new-session page shows a **Sandbox** field. You can set a default sandbox for your owner account (personal or organization) and override it per repository so you do not have to pick each time. If Kilo cannot check your eligibility, the settings stay readable with your saved values and offer a retry instead of clearing the choice.

Open the Cloud Agent settings dialog from the gear at the right of the top bar. It has a **General** tab for where sessions run and a **Profiles** tab for agent environment profiles.

On the **General** tab:

- **Default sandbox** — the sandbox for new sessions when a repository has no override. The dialog names the sandbox that **Platform default** resolves to, so you can see what a session uses when nothing else applies.
- **Repository overrides** — set or clear a sandbox and an [agent environment profile](#agent-environment-profiles) for an individual repository.
- **Your personal preferences** — transcript display and agent settings that apply only to sessions you start; see [Personal preferences](#personal-preferences).

The **Profiles** tab hosts the full profile manager: the profile list on the left and a detail pane on the right with **Overview**, **Variables**, **Setup**, **Slash Cmds**, **MCP**, **Skills**, **Agents**, **Instructions**, and **Import**.

Each change saves as you make it. In an organization, members see the organization's sandbox and repository defaults read-only; only owners and admins can change them. Your own agent preferences stay editable.

When you start a session, the sandbox is resolved in this order: the sandbox you pick in the new-session field, then the repository override, then the owner default, then the platform default. A saved choice that is no longer offered, or that is not available for the repository, falls through to the next level. The new-session picker preselects the sandbox that applies and tags it **Default**.

Vercel sandboxes are offered for GitHub repositories only. If your account cannot select a sandbox, the settings show where sessions run as plain text and the new-session page hides the picker.

### AWS EC2 compute

Eligible owners can enroll a private AWS EC2 connection for Cloud Agent sessions. Sessions run on private EC2 instances, and workspace data and environment snapshots are stored on encrypted EBS volumes. In the Cloud Agent **Compute** settings, Kilo provides a CloudFormation launch link that creates the AWS resources, then validates the installed release before enabling allocation. Setup credentials stay on the server, and the settings show only the enrollment and connection status. Accounts without access see that AWS compute is not enabled and are asked to contact Kilo.

An AWS connection runs sessions on one of four approved x86 sizes: 2 vCPU · 4 GiB, 2 vCPU · 8 GiB, 4 vCPU · 8 GiB, or 4 vCPU · 16 GiB. Choose the size from the same **Sandbox** field described under [Choosing where sessions run](#choosing-where-sessions-run). The chosen size is pinned to the connection, so retries and retained workspaces keep it; a connection with no saved size stays at 2 vCPU · 8 GiB. For an AWS session, the sandbox details show the instance type and its capacity instead of a separate sandbox type.

A connection whose CloudFormation stack predates size tiers keeps launching and resuming its 2 vCPU · 8 GiB machines. Selecting any other size fails with a **stack update required** message that names the CloudFormation stack until you update it.

### Personal preferences

At the bottom of the **General** tab, **Personal preferences** controls settings that apply only to you, so they do not change settings for other members. In an organization they are marked **Only you**; they apply to every session you start, including organization sessions.

- **Transcript display** — turn on **Collapse tools** to group consecutive tool calls, reasoning, and other agent activity between visible messages into one expandable row. The group keeps questions, suggestion actions, child-session controls, files, snapshot progress, tool errors, and assistant failures visible without expanding, and shows a working indicator while the agent is streaming. It is off by default, and the choice is saved in your browser and applies to both personal and organization chats.
- **Agent modes** — toggle **Plan**, **Debug**, **Orchestrator**, and **Ask** in your agent picker. **Code** stays enabled because new sessions start in Code mode. Pick a mode's model in each session.
- **Background models** — choose a model and thinking variant for **Explore** and **Compaction**, or keep the session model. An override applies only when the chosen model is available to the session.
- **Model context limits** — cap the context window Kilo uses for a specific model, for example keeping a model at 300,000 tokens instead of its full window. Kilo compacts the conversation against the lowered window, which reduces cost on long sessions. Choose a model, enter a token value between 1,000 and 10,000,000, and reset a model to return it to its full window. You can cap up to 50 models, and limits apply to new sessions.

If you previously saved mode models, the section notes they are still active and offers **Use session model for all modes** to clear them.

### Web search provider

Your personal Cloud Agent settings include a **Web search provider** choice. Pick **Default (Exa)** to use the repository's choice when it has one and Exa otherwise, or choose **Exa**, **Firecrawl**, **Parallel**, **Tavily**, or **TinyFish** to use that provider. Choose **Off** to disable web search for new workspaces.

The choice applies to new workspaces in your personal account. Organization workspaces, and existing workspaces when they restart, use the Exa default and are not affected by your personal choice.

## Repository environments

Each repository can have one saved environment that applies automatically when a session starts, so you do not set up the same workspace for every chat. A repository environment holds:

- A sandbox size
- Network access
- A setup script and a start script
- Variables, including secrets (encrypted at rest)
- [Network secrets](#network-secrets) (encrypted at rest; injected only into requests to their allowed domains)

Open **Env** beside a repository to create or edit its environment. In an organization, owners and admins can manage repository environments. Other members can open an environment from the **Env** chip or Cloud Agent settings to view its scripts and variables read-only; editing, save, delete, and upload controls, and sandbox selection, are unavailable to them.

### Network access

Each repository environment sets how much of the internet a session can reach:

| Mode | What the session can reach |
|---|---|
| **Full** | Any host. |
| **Limited** | The Kilo, Git, and repository-host baseline, plus the hostnames you add. |
| **None** | The Kilo, Git, and repository-host baseline only. |

The baseline is always allowed, so **Limited** and **None** still clone, push, and reach Kilo. In **Limited**, add each extra hostname the setup script or agent needs; a hostname that is too long is rejected.

Network access applies when the environment is prepared. A child session started from another session inherits the parent environment's policy; if the inherited policy cannot be validated, the child does not start instead of running with broader access.

When a repository environment applies, its setup script replaces the setup commands from the selected [agent environment profile](#agent-environment-profiles). The profile's variables and agent settings still apply. A warning beside the profile picker explains when a profile's setup is replaced. The start script is not part of a profile, so it always runs in addition.

Repository environments follow the same automatic-resolution policy as automatic profiles: sessions started by automated code reviews, Security Agent sessions, and unknown origins do not automatically receive a repository environment.

### Setup script vs. start script

The two scripts run at different times:

- **Setup script** — the heavy work that builds the workspace, such as installing dependencies. It runs when Kilo builds the environment snapshot and when a workspace starts without a complete snapshot. Changing it takes effect after the next environment build.
- **Start script** — work that must run every time a workspace starts, such as launching a service. It runs after setup, or on its own when a workspace starts from a snapshot, and again when a restored workspace starts. It does not run when a sibling chat joins a workspace that is already running. Because it is not a build input, changing it does not require rebuilding the snapshot.

A workspace that starts entirely from an environment snapshot skips the environment's setup (the build already ran it) but still runs request-supplied setup commands and then the start script. Both scripts run through Bash with `-e -o pipefail`, so each stops at the first failing command, and a failing or timed-out command fails preparation. New and replaced variable values are encrypted; values stored before encryption remain compatible.

## Queueing follow-up messages

The composer stays editable while a session is being prepared or finalized, so you can keep typing and send follow-up messages without waiting for the current turn to finish. Sent messages are queued and processed in order, and the composer shows the current phase while it waits. While a session is still loading, when its connection is unresolved, or when a chat is read-only, the composer does not accept submissions, but anything you have typed is preserved.

## Stopping a session or workspace

While a response is streaming, select **Stop** in the composer to cancel that turn. The same control is available while a session is preparing its environment, before any response has started.

While something is preparing, **Stop** stops the whole workspace: it cancels environment preparation along with any queued or accepted work in every chat that shares the workspace, and requests teardown of the sandbox. When nothing is preparing, **Stop** cancels only the current chat.

A preparation you stop reads as **Preparation stopped** in the web app and **Session stopped** in the mobile app, rather than as a failure. After the workspace is stopped, sending a new message starts a fresh environment.

## Starting Tasks from the CLI

Use the `kilo cloud` command to run Cloud Agent tasks without opening the browser:

```bash
kilo cloud start --prompt "Fix the flaky login test" --repo Kilo-Org/kilocode
```

`kilo cloud` can start tasks, send follow-up prompts, and check task status and results. Repository, branch, model, mode, and organization are inferred from your local checkout and CLI defaults unless you pass the matching flags. Add `--stream` to `kilo cloud start` to print task events as JSONL until the task completes. See the [CLI reference](/docs/code-with-ai/platforms/cli-reference#kilo-cloud) for all commands and options.

`kilo cloud start` and `kilo cloud send` require exactly one prompt source: `--prompt` or `--prompt-stdin`. Use `--prompt-stdin` to read a file or another command's output from standard input:

```bash
kilo cloud start --prompt-stdin --repo Kilo-Org/kilocode < task.md
```

Standard-input prompts must be valid UTF-8 and contain no more than 100,000 characters.

## How Cloud Agents Work

- Each user receives an **isolated Linux container** with common dev tools preinstalled (Node.js, git, gh CLI, glab CLI, etc.).
- Python is not included in the base image, but `apt` is available so you can install it or other packages as needed.
- All Cloud Agent chats share a **single container instance**. Each worktree has its own checkout directory, and chats in the same worktree share it.
- When a new worktree is created:
  1. Your repo is cloned
  2. A unique branch is created
  3. Your startup commands run
  4. Env vars are injected

- When automatic commit and push is enabled, after each message the agent:
  - Looks for file changes
  - Commits them
  - Pushes to the session’s branch

- Containers are **ephemeral**:
  - Spindown occurs after inactivity
  - Expect slightly longer setup after idle periods
  - Inactive cloud agent sessions are deleted after **7 days** during the beta, expired sessions are still accessible via the CLI

## Delegating to child sessions

A Cloud Agent session that you start interactively — from the web app, the desktop app, or Agent Manager — can launch child Cloud Agent sessions to work on part of the task. Each child runs in its own isolated sandbox.

A session cannot launch child sessions when any of these apply:

- **It is itself a child.** Child sessions cannot delegate further, so delegation stays one level deep.
- **It runs on a shared sandbox.** Shared sandboxes do not support child sessions. Start the session on an isolated sandbox instead.
- **It was started by a bot.** Sessions created by code reviews, security reviews, and triggers never get this capability.

Sessions created before this capability became available keep it disabled. Start a new session to launch child sessions.

A child session links back to the session that started it. A muted **Started from parent** link sits under the session title, and on narrow screens it appears as a compact **View parent** label. The overflow menu also lists **Open parent session**. These links follow the session across its sibling chats, terminals, and file views. The link is hidden when the parent session is missing, deleted, or not accessible to you.

## Background activity and results

Cloud Agent chats can run background shell commands and subagent tasks. While background work is running or waiting, a strip above the composer shows it for the current chat and the child sessions it started. Activity from sibling chats is not included, and a finished task does not leave a stale count behind.

When a background command or subagent finishes, its notice appears as a compact result card instead of raw output. Expand the card to read the captured output and failure state, copy the output, or open the child's transcript. The cards keep the same history and failure states as the native results.

If Kilo cannot read the background activity inventory, the strip reports that the status is unavailable and offers **Retry** instead of showing an empty list. The strip does not add controls to stop or cancel background work.

## Agent board

When a Cloud Agent session runs [Kilo Swarm](/docs/getting-started/settings#kilo-swarm) tasks, the primary agent and its task sub-agents exchange messages with `board_post`. A board button sits beside the background activity strip above the composer and appears only when the board has messages; a dot on the button marks unread messages. Select it to open the board in a right-side sheet, like the sub-agent drawer.

Each row shows the sender's avatar and name, an arrow, and the recipient avatars and names, with the message body rendered as Markdown and clamped to four lines. A message addressed to `ALL` lists the participants that are on the board at that time, and selecting an agent name opens its transcript in the sub-agent sheet. The board refreshes as new messages arrive, and when the session's runtime is offline the sheet keeps the last board it read instead of clearing it. See [Kilo Swarm communication](/docs/automate/agent-manager#kilo-swarm-communication) for how the board works.

## Worktrees and chats

A worktree is a checkout of your repository on its own branch. It can host multiple chats with separate conversations, but edits from one chat are visible to the others. Use separate worktrees for tasks that need separate checkouts.

Each chat opens as its own tab in the worktree group. You can rename tabs, close and reopen them, or delete a whole worktree and all of its chats.

### Deleting sessions and worktrees

Delete a session from the Sessions view or the Cloud Agent sidebar. Deleting a session removes its saved history. When you delete the last chat in a worktree, Kilo asks you to confirm that the worktree's workspace and files are deleted with it, then removes the worktree. If another root chat was created in the worktree before you confirm, Kilo keeps the workspace and removes only the chat you selected.

Deleting saved history does not depend on the sandbox being reachable. If the runtime or container cannot be cleaned up, Kilo still removes the history and shows a cleanup-pending warning instead of blocking the deletion, and keeps the pending workspace cleanup for a later retry.

### Workspace folders

Group worktrees into folders in the sidebar. Folders are private to you, not shared with your organization.

- Create a folder with a name and an optional color, then drag worktrees onto it.
- Drag a session onto a folder to file it there, or onto **Ungrouped** to remove it from its folder. A standalone session moves into a new worktree of its own, while a session that already shares a worktree moves together with the rest of that worktree's chats. Child sessions cannot be moved this way.
- Use the folder menu to rename it, change its color, move it up or down, or delete it. Deleting a folder returns its worktrees to **Ungrouped** without deleting them.
- Click a folder's header to collapse or expand it.

### Stacked workspaces

A stacked workspace is a worktree layered on another worktree's branch, so you can build a pull request stack one layer at a time. Each layer has its own branch and sandbox. A new layer starts from the parent's pushed commit, and chats opened in the layer keep the same stack and base.

To create a stacked workspace:

1. Open an existing worktree in the Cloud Agent sidebar.
2. Choose the stack action from the worktree's sidebar menu or its chat header.
3. Confirm the parent branch. Kilo locks the repository to the parent's repository; remove the stack target if you want to start a normal workspace instead.

Kilo refuses to create the layer when the parent is outside your personal or organization scope, uses a different repository, or is being deleted. If the parent branch has not been pushed, creation fails with a specific reason before the workspace starts. If the parent branch is rewritten while the layer is starting, the layer fails with a retryable base-changed error.

The sidebar groups a stack into one unit. Expand it to see each layer with its own row and pull request status. A collapsed stack shows its layer count and most urgent status. Sidebar order and smart folders such as **In review** are personal preferences, so they do not change another member's layout.

The **Changes** view compares a layer with its base branch (the layer below it), not with its own branch. If the base branch no longer exists, Kilo falls back to the repository's default branch and labels that fallback. Automatic commit and push only touch the layer's own branch, and auto-commit never force-pushes.

When a base branch changes, restack the affected layers:

- **Restack** updates one layer. **Restack stack** updates every layer in the stack.
- Restack requires an explicit action. It refuses while any chat in the worktree is running or the working tree has uncommitted changes.
- Restack rewrites only branches in the stack and uses force-with-lease pinned to the expected remote head. Waking an idle sandbox appears as operation progress.
- **Restack stack** visits layers from the bottom up and stops at the first refusal or conflict.
- If a rebase conflicts, Kilo aborts it and hands the agent the exact operation, command, files, and expected result so the agent can resolve the conflict.

When the remote branch has changes, Kilo keeps your local commits instead of discarding them or force-pushing over them.

Deleting a parent worktree keeps its branch and its children's base branches. Kilo warns when stacked children exist, and the children remain usable after the parent worktree is deleted.

A Cloud Agent with child-session permission can create the stack for you when you ask it to build a pull request stack. It launches the first layer, then stacks the next layer on that worktree after the parent pushes.

### Workspace artifacts

Files an agent saves in `/artifacts` belong to the workspace, not only to the chat that wrote them. Every sibling chat in the workspace sees the same files, and they stay listable and downloadable after the sandbox stops. Open the workspace's **Artifacts** view to browse, download, or delete them. With the sandbox stopped, the view keeps the list and shows an offline notice instead of an error.

- Only the session's owner, or an authorized organization member, can list, download, or delete a workspace's artifacts.
- Deleting a file removes it from the workspace immediately; a running sandbox may keep its own copy.
- Files expire from the view 14 days after their last change.

A replacement sandbox restores `/artifacts` only when the workspace starts from a tail snapshot. Outside that coverage, saved files remain available to download, but the sandbox's `/artifacts` folder may be empty.

## Terminal

Cloud Agent workspaces include terminal tabs for running commands in the sandbox. The terminal keeps its running shell: reloading the page reattaches to the same shell and restores its screen instead of starting a new one while the sandbox is still running. If the stored terminal does not answer before it produces any output — for example, after a sandbox restart — the tab starts a new terminal.

## Reviewing changes

Select **Changes** in the chat header to open the worktree's saved change summary. It compares your work two ways: **Uncommitted** first, which shows changes in the working tree since the last commit, and **Against base branch** second, which shows the commits on the worktree branch since it diverged from the base branch. A file you committed and then edited further appears under both. Each file tab is labelled with its comparison, so you can open the same path in either one.

The view shows the comparison's base branch and when the summary was saved, with the changed-file list on the left and the selected file's diff on the right. Selecting another file replaces the diff in place instead of opening a new tab. Refresh to load the latest saved summary; reloading reads the latest saved revision without starting the workspace. Large summaries can be partial, with some files or line counts omitted.

While the change view is open, the current workspace tab is not shown as selected. Select that tab to close the view and return to it.

Drag the divider between the list and the diff to resize the file list between 200 and 640 pixels. Kilo saves the width in your browser and restores it the next time you open the view. On narrow viewports the list takes the full width, the diff appears after you select a file, and the resize handle is hidden.

Use the side-by-side toggle in the file viewer to switch between a unified diff and a split, side-by-side diff. The viewer starts in unified and remembers your choice for the files you open next. The markdown preview is unaffected.

These are saved snapshots, not a live view of the checkout. Diffs may be unavailable for binary, unsupported, or large files, or when there are too many changes to save in full.

## Inspecting session failures

When a Cloud Agent session has failed runs, open the session's info dialog from the session header and expand the failure-history section. It lists the session's recent runs with dates, status, and a safe diagnostic message so you can see which runs failed and why without collecting logs by hand. The list is capped at the latest 50 runs, and the section is hidden when the session has no failures. It covers both regular sessions and worktree chats.

Use **Download diagnostics** to save the same data as JSON, or **Download CSV** to save it as a spreadsheet. The exports include the Cloud Agent session ID, the Kilo session ID, and timestamps you can paste into a support ticket. Diagnostics past their retention window are left out of the export, and you can read failure data only for sessions you own.

## Sending feedback

Use the feedback dialog to report a problem or share an idea from a Cloud Agent session. Under the form, **Your recent feedback** lists the feedback your account has already sent, newest first, so you can tell whether you already reported something and what you said. It shows up to five entries with relative timestamps, and the list refreshes as soon as you send new feedback.

## Continuing a read-only session

Some sessions open read-only: you can read the transcript but cannot send new turns, for example a session Kilo created for an automated review. A read-only session shows a **Continue in Cloud Agent** action. It copies the transcript into a new workspace on the repository's default branch and opens the chat ready for your next message, without starting a turn on its own. The original session is left unchanged, and only a signed-in user creates the new workspace. If a reload interrupts the request, retrying reopens the same workspace instead of creating another.

The action is disabled for a session with no repository, with an explanation.

## Signed commits

When you add a personal SSH signing key to your personal GitHub identity in Kilo, Cloud Agent signs the commits it makes with that key, so GitHub shows them as verified and repositories that require signed commits accept the agent's push. The private key stays in Kilo's signing service and never enters the sandbox; Git in the workspace asks that service for each signature.

Signing is intentionally narrow:

- It applies only to a personal GitHub authorization. Commits made with a bot or installation token, or a task-scoped credential, are not signed.
- Every chat and managed repository in the workspace must use the same personal GitHub identity. A workspace that mixes identities, includes a repository without that identity, or whose sandbox provider cannot prove the request came from the sandbox signs nothing.
- A signed workspace is shared, so any process inside it can request a signature as that identity while it is live. Use a dedicated signing key for Cloud Agent.

## Pull request status

When a session is linked to a GitHub pull request, a PR badge appears on its row in the sidebar. Hover the badge to see the linked pull request's cached status without leaving the session:

- **Checks** — how many checks passed, failed, and are pending, plus skipped and unknown counts when present. When the cached inventory may be missing earlier checks, the row is labelled **Checks (observed)**.
- **Unresolved threads** — the number of unresolved review threads.
- **Merge conflicts** — whether GitHub can merge the branch into its base without conflicts. No conflicts does not mean the pull request is ready to merge.
- **Merge status** — the merge state GitHub reports, such as clean, blocked, behind the base branch, checks failing, conflicts, or draft.
- **Base** — the pull request's base branch.
- **Review** — approved, changes requested, or awaiting review.
- **Synced** — when the status was last received.

The popover shows cached status from GitHub webhooks rather than querying GitHub while you hover. Select **Refresh** to request the latest status; the action appears when the status has not synced yet and otherwise at most once every 60 seconds. Values GitHub has not reported yet show as **Unknown**, and the popover notes which evidence is missing. Select the badge to open the pull request on GitHub.

A pull request opened from a worktree's checked-out branch belongs to that workspace, so every chat in the worktree shows its badge without any chat reporting a link. When more than one pull request matches, Kilo prefers an open or draft pull request over a closed or merged one, the workspace's pull request over the chat's own verified link, and then the newest pull request. Matching stays within the session's personal or organization scope, and outside worktrees a branch name alone does not link a pull request.

## Previewing a running app

You can preview a web app running inside a Cloud Agent session's sandbox. Open the preview picker to see the services actually listening in the sandbox: Kilo lists each one with a recognizable framework or runtime name, a safe working-directory hint, and its port, and selecting one opens the running app in a new browser tab through the secure preview flow. Each preview is served from its own hostname that targets the session's workspace and port, so different sessions and ports do not collide.

Discovery runs only when you open the picker or select **Refresh**, not on a polling interval, and it never returns raw command lines, environment values, or full filesystem paths. Kilo dedupes the list, caps it at 50 services, and skips its own server, ports reserved by the sandbox provider, and listeners it cannot attribute to a sandbox process. The picker shows loading, empty, stopped, unsupported, and error states as needed, and if the service you want is not listed, expand the secondary disclosure to enter a port manually.

Preview is available to every Cloud Agent account.

## Agent Environment Profiles

Agent environment profiles are reusable bundles of environment settings for cloud-agent sessions. A profile can include:

- Environment variables (plaintext)
- Secrets (encrypted at rest; decrypted only by the cloud agent)
- [Network secrets](#network-secrets) (encrypted at rest; injected only into requests to their allowed domains)
- Setup commands (which Cloud Agent will execute before starting a session). The web and mobile profile editors keep the line breaks you enter, so a command can be a multi-line script such as an `if ... fi` block.

Profiles are owned by either a user or an organization. Names are unique per owner, and each owner can have a single default profile. This lets teams share standard environment setups across multiple sessions and triggers.

Each owner can hold up to **100 profiles**. When an owner is at the limit, creating another profile is refused; the profiles the owner already has stay readable, editable, deletable, and selectable as the default.

In the web app, manage profiles from the [Cloud Agent settings dialog](#choosing-where-sessions-run). In an organization workspace, shared profiles appear under **Organization → Profiles** and your own under **You → Personal profiles**; in a personal workspace, the dialog lists your personal profiles.

Only organization owners and admins can create, edit, or delete an organization-owned profile. Other members can open the profile and use it for a session, but they see its settings read-only. Personal profiles are unaffected — every account can create and manage its own. Selecting a profile chip opens the profile in the scope of its owner, organization or personal.

A profile holds up to **50 variables**. Variable keys must start with a letter or underscore, then contain only letters, digits, and underscores, up to 128 characters. Names the sandbox runtime owns are reserved, such as `HOME`, `SESSION_ID`, `SESSION_HOME`, `pnpm_config_store_dir`, and any name beginning with `XDG_`, `KILO`, or `OPENCODE`. The web and mobile editors keep keys in this shape, prefixing `_` when a key would start with a digit. These rules apply when you add a variable; keys stored earlier stay editable.

### Importing a local configuration

You can import a local Kilo configuration ZIP into a profile to move your agents, slash commands, skills, and instructions into the cloud. Open the profile in the **Profiles** tab and use the **Import** tab.

Kilo validates the archive and shows a preview of what it contains before anything is saved. Review the preview, then confirm to replace the profile's agents, slash commands, skills, and instructions. Definitions that match keep their IDs, and definitions missing from the archive are removed; variables, setup commands, and MCP servers are not changed. If the archive is invalid — for example, it uses a reserved built-in agent name — Kilo shows the validation error and disables the import.

Imported instruction files appear on the profile's **Instructions** tab.

## Network secrets

A network secret keeps a credential out of the session environment while still letting commands authenticate to a specific service. Instead of injecting the real value, Kilo gives commands an opaque placeholder and substitutes the real value at the network boundary, so the value is never exposed to the agent, its tools, or the workspace.

Configure network secrets in a **Network secrets** section, separate from environment variables:

- In a repository environment, open **Env** beside the repository and edit the environment.
- In an [agent environment profile](#agent-environment-profiles), open the profile's **Variables** tab.

Each network secret has a variable name, a write-only value that is hidden after you save, and between one and ten exact allowed domains. An environment or profile holds up to 20 network secrets, and a name cannot be both an environment variable and a network secret in the same source.

Network secrets require a Cloudflare Containers sandbox. If a workspace with network secrets runs on another sandbox, it fails with **Network secrets require a Cloudflare sandbox** instead of receiving the plaintext value. When the workspace has restricted [network access](#network-access), add each secret's allowed domains to the allowlist so the proxy can reach them.

Commands — during workspace setup and agent execution — receive only the placeholder. Kilo replaces the placeholder with the real value only in request headers, including Basic authentication passwords, for HTTPS requests on port 443 to an allowed domain. It does not substitute the value in query strings or request bodies. A request that sends the placeholder to any other domain is rejected with `403 network_secret_host_mismatch`, and a temporary resolver failure returns `503 network_secret_unavailable`.

Configuration files must reference the variable name, not a value expanded during the environment build. Build placeholders stop working when the build finishes and are not present in sessions.

{% callout type="warning" %}
Responses are not scrubbed. If an allowed service echoes the request — for example an echo endpoint or a token exchange — it can return the secret in its response, so bind each secret to the narrowest set of domains that works.
{% /callout %}

## Environment Variables & Secrets & Startup Commands

You can customize each Cloud Agent session by also defining env vars and startup commands on the fly. These will override any Agent Environment Profile you've selected:

### Environment Variables

- Add key/value pairs or secrets
- Injected into the container before the session starts
- Useful for API keys or config flags

### Startup Commands

- Commands run immediately after cloning the repo and checking out the session branch
- Great for:
  - Installing dependencies
  - Bootstrapping tooling
  - Running setup scripts

### Setup Commands vs `.kilo/setup-script`

- Cloud Agent executes **Setup Commands** configured in the Cloud UI/profile.
- Cloud Agent does **not** automatically discover or run `.kilo/setup-script`.
- If you want to use `.kilo/setup-script` in Cloud Agent, call it explicitly from Setup Commands, for example: `bash .kilo/setup-script`.
- If both are present, execution order is:
  1. Setup Commands (in the order you define them)
  2. Anything those commands invoke (such as `.kilo/setup-script`)

## Skills

Cloud Agents support project-level [skills](/docs/code-with-ai/platforms/cli#skills) stored in your repository. When your repo is cloned, any skills in `.kilo/skills/` (or the legacy `.kilocode/skills/`) are automatically available. Skill folders are uploaded as `.zip` archives, with up to 40 companion files per skill.

{% callout type="note" %}
Global skills (`~/.kilo/skills/`) are not available in Cloud Agents since there is no persistent user home directory.
{% /callout %}

### Skills from skills.sh

An [agent environment profile](#agent-environment-profiles) can also install public skills from [skills.sh](https://skills.sh). Open the profile's **Skills** tab and add a qualified reference such as `anthropics/skills@frontend-design` or a skills.sh skill URL. Cloud Agent installs the referenced skill and its companion files when it prepares a session, so the contents always come from upstream rather than a snapshot saved in the profile. Because there is no Markdown snapshot to edit, you enable, disable, or delete a referenced skill instead of editing it. Manual skills and ZIP uploads work the same as before.

## Remote Connections

Remote Connections let you access and control local CLI sessions from the Cloud Agents web interface. Your computer handles the compute; the cloud gives you a window into it from any device.

### How It Works

When remote mode is enabled in the CLI, your active local sessions appear in the Cloud Agents dashboard alongside cloud sessions. The connection is two-way:

- **Messages and responses** sync in real-time
- **Agent questions** appear in both places — answer wherever you are
- **Permission requests** route to your active connection
- **Full editing capabilities** work remotely
- **Session renames** sync in both directions between the CLI and the web or mobile app
- **File attachments** sync with the mobile app — send files from your phone to the CLI, and receive files the agent delivers back. See [Attachments in remote sessions](/docs/code-with-ai/platforms/mobile#attachments-in-remote-sessions)

### Enabling Remote Mode

Remote mode must be enabled from the CLI. See [CLI Remote Connections](/docs/code-with-ai/platforms/cli#remote-connections) for setup instructions.

### Requirements

- Same Kilo account on both CLI and Cloud Agent
- Active internet connection on the local machine
- CLI must remain running

{% callout type="warning" title="Security Warning" %}
Anyone with access to your Kilo account can send messages to your computer when remote mode is enabled.
{% /callout %}

## Perfect For

Cloud Agents are great for:

- **Remote debugging** using Kilo Code debug mode
- **Exploration of unfamiliar codebases** without touching your local machine
- **Architect-mode brainstorming** while on the go
- **Automated refactors or tech debt cleanup** driven by Kilo Code
- **Offloading CI-like tasks**, experiments, or batch updates

## Triggers

Triggers allow you to initiate cloud agent sessions automatically, either via HTTP requests (webhooks) or on a recurring schedule. This enables integration with external services and time-based automation workflows.

{% callout type="note" %}
Triggers are currently in beta and subject to change.
{% /callout %}

Use Cloud Agent triggers when an HTTP event or schedule should start a Cloud Agent
session against a repository.

### Accessing Triggers

Triggers are accessible from the main sidebar under **Webhooks / Triggers** and link to [https://app.kilo.ai/cloud/triggers](https://app.kilo.ai/cloud/triggers) for personal accounts. Organization-level trigger configurations are available through your organization's sidebar. You can also create, edit, pause, run, and delete triggers from the [mobile app](/docs/code-with-ai/platforms/mobile#triggers-and-webhooks).

### Activation Modes

When creating a trigger, you choose an **activation mode** that cannot be changed after creation:

- **Webhook**: Fires when an external service sends an HTTP request to the trigger's URL
- **Scheduled**: Fires on a recurring schedule defined by a cron expression

### Configuration

Triggers can use an [agent environment profile](#agent-environment-profiles) to configure the execution environment for triggered sessions, or run without one and use the repository and account defaults. The agent resolves the profile at runtime, so profile updates apply automatically to future executions. Profiles referenced by triggers cannot be deleted until those triggers are updated or removed.

Webhook and scheduled triggers can also choose a [repository environment](#repository-environments) in the **Environment** field, which is separate from the agent environment profile. The selector lists only the environments saved for the trigger's repository and rejects a choice that does not belong to the trigger's owner. **Automatic** keeps the default resolution — the repository's saved environment, if any — while selecting an environment passes it to every session the trigger starts. The choice is stored with the trigger, and clearing it returns the trigger to automatic.

Which profiles a trigger offers depends on how it runs. Organization triggers run as the organization webhook bot by default and select organization profiles; a trigger created with **Run as webhook creator** selects personal profiles instead. Clearing a profile returns the trigger to the repository and account defaults, and existing triggers keep the profile they already have until you change it.

Webhook and scheduled triggers can run a specific [agent](/docs/code-with-ai/agents/using-agents) instead of the default. Enter the agent slug in the **Custom agent** field. Agents defined in the trigger's [agent environment profile](#agent-environment-profiles) are validated when you save. An agent that exists only in the repository cannot be checked until the triggered session clones the repository, so a missing agent fails that run promptly with a message naming the agent instead of timing out later. Leave the field empty to use the default agent. Clear it to return to the default.

For models that support it, webhook and scheduled triggers can set a **reasoning effort** next to the model selector. **Default** leaves the model's behavior unchanged; a specific effort applies to each session the trigger starts.

Triggers do not support manual env var or setup command overrides at this time.

### Skipping a run while one is in progress

By default, a trigger starts a new session even when an earlier session it started is still running. Turn on **Skip if a previous run is still in progress** under **Options** in the trigger form (off by default) to run only one session per trigger at a time. This suits a schedule that fires more often than a run takes to finish, so skipped ticks do not pile up duplicate sessions.

A run counts as in progress from when its request is captured until the session finishes. What a skipped run does depends on how the trigger fired:

- **Scheduled** — the tick is skipped, no request is recorded, and the next occurrence is still scheduled.
- **Webhook** — the request is not captured. The trigger responds with a success result that marks the request as skipped, so the sender does not retry a delivery that was skipped on purpose.
- **Run now** — the request returns `409 RUN_IN_PROGRESS` with the message "A previous run is still in progress", which is distinct from the "Trigger is inactive" response.

If a completion callback is lost, the unfinished run is ignored after 3 hours so it cannot block the trigger indefinitely.

### Targeting an existing chat

By default a trigger starts a new workspace. You can instead send a trigger's prompt to an existing chat in a registered workspace by choosing **Existing chat** as the trigger's target and selecting the chat. The trigger renders the same prompt templates and sends through Cloud Agent's follow-up queue, and both webhook and scheduled invocations use the target. The trigger keeps its own mode, model, and variant, while the chat keeps its workspace settings, so the **Environment** field is hidden for this target.

The target chat is fixed after you create the trigger, and an active existing-chat trigger can be paused from its page. Personal triggers run as their owner. Organization triggers that target an existing chat must run as their creator, because the organization webhook bot has a separate identity and does not own the chats you can select; creator-run webhooks still require authentication.

For this target, a successful request means Cloud Agent admitted the message to the chat's queue, not that the agent finished its turn. Messages run in chat admission order, and a retried delivery is deduplicated by a deterministic message ID.

### Request body validation

Webhook triggers can validate each request body against a JSON Schema before the request is captured. When a body does not match the schema, Kilo rejects it with HTTP 400 and does not capture or queue it.

The schema editor supports standard JSON Schema keywords, including `pattern`, `const`, `enum`, nested objects and arrays, required fields, and value limits. Matching uses native ECMAScript regular expressions, which are not bounded in matching time, so prefer `const` for a fixed value such as a URL and `enum` for a fixed list over a complex pattern.

### Sandbox selection

When your account can choose a sandbox, the trigger form shows a **Sandbox** field. Choices are grouped by provider and filtered to the runtimes available for the selected repository, including the Cloudflare Containers runtime where it applies. **Automatic** keeps the default Cloud Agent routing.

Existing triggers keep any allocation they already have. Legacy allocations are not offered when you create a trigger or change its sandbox.

### Run as webhook creator

By default, organization triggers run as the organization webhook bot. When you create an organization trigger, you can instead select **Run as webhook creator** so each session runs with your identity. Organization billing and repository scope stay with the organization.

Creator-run sessions also resolve GitHub credentials with your own authorization when it is available, so commits and pushes are attributed to your GitHub identity instead of the organization bot. This matches interactive Cloud Agent web sessions. If your account has not authorized the GitHub App, or the repository permissions do not allow it, the session falls back to the installation bot. Organization-bot triggers keep using the organization bot identity.

This is a create-time choice and cannot be changed later. Only you, the creator, can edit a creator-run trigger or run it on demand. Existing triggers keep using the organization webhook bot; create a new trigger to use creator mode.

Creator-run webhooks require shared-secret authentication. Set a header name and a secret of at least 16 characters when you create the trigger, and send the same header with every request. Kilo revalidates your account, the organization, and your direct membership before each delivery and retry. If that authorization fails, the request fails instead of falling back to the organization bot.

### Scheduled Triggers

Scheduled triggers fire on a recurring schedule using cron expressions. You can configure them with a simple frequency picker (every 10 minutes, hourly, daily, weekly) or enter a raw cron expression for full control. Each trigger has a configurable timezone (default: UTC) and handles daylight saving time transitions automatically.

The minimum schedule interval is 10 minutes. Scheduled triggers use `{{scheduledTime}}` and `{{timestamp}}` as prompt template variables (webhook-specific variables like `{{body}}` are not available since there is no inbound HTTP request).

Scheduled triggers do not accept inbound requests. They run only from their schedule or from the invoke action described below.

### Invoking a scheduled trigger on demand

To run an active scheduled trigger immediately, select the **Play** action on its row and confirm. When editing one, use **Save and invoke now** to save your changes before starting the run. Paused triggers cannot be invoked, and webhook triggers have no invoke action.

Manual invocations use the same queue and in-flight limits as scheduled runs. Invoking alone does not change the cron schedule, timezone, or next scheduled occurrence; any schedule edits saved with **Save and invoke now** still take effect.

### Trigger Limits and Guidance

Triggers are designed for low-volume invocations from trusted sources and are best suited for short-lived tasks.

- **Personal triggers**: Execute in the same sandbox container as a user's Cloud Agent sessions. You can view/join invocations live.
- **Organization triggers**: Execute in dedicated compute resources as a bot user, similar to Code Review sessions. You can share/fork the sessions when they're complete.

Additional limits:

- **Payload size**: max **256 KB** per request body (larger payloads return `413`)
- **Content types**: binary and multipart payloads are rejected (`415`) such as `multipart/*`, `application/octet-stream`, `image/*`, `audio/*`, `video/*`, `application/pdf`, `application/zip`
- **Retention**: only the **most recent 100 requests per trigger** are retained
- **In-flight cap**: at most **20 requests per trigger** can be in `captured` or `inprogress` at once (returns `429`)

The trigger endpoint will return rate limit responses when the number of queued or processing requests exceeds system capacity.

### Request History

Open a trigger's request history to inspect recent invocations. History entries
show the source (webhook or scheduled), status such as captured, in progress,
success, or failed, request metadata, payload details when available, and links
or sharing actions for the resulting session.

Expand a request row to open its **Execution Logs** panel, which shows the cloud
agent's transcript for that run without requiring you to share the session.
Active runs refresh automatically every 3 seconds; after a run finishes, the
panel keeps refreshing for 30 seconds to capture the final log. Use the refresh
control to reload manually, and enable auto-scroll to follow new output. Use
this view to debug webhook payloads, scheduled runs, and organization handoff
without changing the trigger configuration.

### Prompt Template Variables

You can reference data in a trigger’s prompt template using these placeholders.

**Webhook triggers:**

- `{{body}}` - raw request body (string)
- `{{bodyJson}}` - pretty-printed JSON if parseable, otherwise raw body
- `{{method}}` - HTTP method (GET, POST, etc.)
- `{{path}}` - request path
- `{{headers}}` - JSON-formatted request headers
- `{{query}}` - query string without leading `?` (empty if none)
- `{{sourceIp}}` - client IP if provided (falls back to `unknown`)
- `{{timestamp}}` - capture timestamp (ISO string)

**Scheduled triggers:**

- `{{scheduledTime}}` - the time the schedule fired (ISO string)
- `{{timestamp}}` - capture timestamp (ISO string)

Kilo expands placeholders in the prompt template once. A placeholder that arrives inside captured request data, such as `{{headers}}` within a webhook body, stays as literal text and is not expanded again.

{% callout type="warning" title="Security Considerations" %}
Care should be taken when deciding to use webhooks as they are susceptible to prompt injection attacks. Especially in scenarios where webhook payloads may contain untrusted input. At this time we recommend using webhooks only for trusted sources.
{% /callout %}

## General Cloud Agent Limitations and Guidance

- Each message can run for **up to 12 hours**.
  Break large tasks into smaller steps; use a `plan.md` or `todo.md` file to keep scope clear.
- **Context is persistent across messages.**
  Kilo Code remembers previous turns within the same session.
- **Auto/YOLO mode is always on.**
  The agent will modify code without prompting for confirmation.
- **Sessions are restorable locally** and local sessions can be resumed in Cloud Agent.
- **Sessions prior to December 9th 2025** may not be accessible in the web UI.
- **MCP support is coming**, but **Docker-based MCP servers will _not_ be supported**.
