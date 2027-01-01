---
title: "Quickstart"
description: "Sign in, open a workspace, and start your first agentic session in Kilo Desktop."
---

# Quickstart

This guide walks you through your first session in Kilo Desktop. If you haven't installed the app yet, see [Installation](/docs/desktop/installation).

## Complete onboarding

On first launch, a short setup wizard walks you through the setup steps.

### 1. Review the terms of service

Review and accept Kilo's [terms of service](https://kilo.ai/terms). You need to accept them before you can use the app.

### 2. Connect to Kilo

Sign in to your **Kilo account** to use frontier models, credits, and organization settings through the [Kilo Gateway](/docs/gateway). You can skip this step and connect later from [Settings](/docs/desktop/settings/ai#ai-providers).

Sign-in isn't complete until the account profile loads and organization access is ready. **Continue** is held while organization authorization is required, organization access is blocked, organization context is unavailable, or organization loading fails, so you can't continue onboarding with an account that can't run requests.

- **Organization authorization required** — If your account belongs to an organization that requires authorization or single sign-on (SSO), Kilo prompts you to authorize it. By default, Kilo opens your browser to approve access through a loopback redirect. While it waits, the prompt shows **Copy link**, **Open browser**, and **Cancel**, with no confirmation code. If the browser can't reach the loopback redirect, Kilo falls back to a device code and shows the confirmation code, copy controls, a countdown, and **Cancel** until you approve it in your browser.
- **Organization access blocked** — If the selected organization's access is blocked, Kilo shows a blocked access message and **Continue** stays unavailable.
- **Organization context unavailable** — If Kilo can't load your organization context, select **Retry** to try again. You can also retry when loading fails.
- **Loading fails** — If loading your profile or organization context fails, **Continue** stays unavailable until a retry succeeds.

**Skip** remains available while authorization isn't ready, so you can finish setup without a Kilo account and connect later.

{% callout type="note" %}
A Kilo account is also required to use [conda environments](/docs/desktop/features/environments) and [notebooks](/docs/desktop/features/notebooks). You can sign in during onboarding or later from the **Account** section in [Settings](/docs/desktop/settings/general#account).
{% /callout %}

### 3. Choose an autonomy level

Choose **High autonomy** to write no permission rules and leave existing permission overrides unchanged, or **Review first** to write a permission preset to your global Kilo config, which is shared with the Kilo CLI and VS Code extension. **Review first** adds permission prompts for file edits and commands, including commands that read `.env` files or print environment variables. It replaces matching existing permission rules, including extra patterns in pattern maps such as `bash` and `read`; when existing rules differ, Kilo warns you before replacing them. Permission keys outside the preset stay unchanged. High autonomy isn't auto-approve: the separate **Approval mode** control determines how permission requests are answered.

### 4. Local model (optional)

On supported NVIDIA RTX GPUs on Windows and Linux, onboarding offers an optional **Local model** step. Select **Install in the background** to start downloading a recommended model from the public NVIDIA catalog and continue setup while it downloads, or select **Skip** to continue without a local model. **Continue** becomes available after the download starts, and also when no model fits your hardware. If the catalog fails to load, retry or skip the step. See [Local inference](/docs/desktop/features/local-inference) for details.

### 5. Create a workspace {% #5-create-a-workspace %}

A workspace groups one or more folders on your machine. The primary folder is the session's working directory; the agent can also access the other folders. A workspace isn't a filesystem sandbox.

Choose how to start:

- **Local folder** — choose **Existing folders** to drop or select folders (use **Add folder** to add more and **Make primary** to change the primary folder), or **New folder** to create an empty folder named after the workspace in the **Location** you choose.
- **GitHub repository** — pick one of your repositories, or type `owner/name`, and clone it. Requires the [GitHub CLI](https://cli.github.com/), signed in with `gh auth login`. See [Clone a repository into a new workspace](/docs/desktop/features/git#clone-a-repository-into-a-new-workspace).
- **Git URL** — clone any HTTPS or SSH remote with your own Git credentials.

Enter a **Workspace name**, optionally choose an **Identity color**, and select **Create workspace**. You can skip this step and add a workspace later.

## Navigate the home screen

When Kilo Desktop opens, you land on the New Session page, with your workspace selected if you created one during setup.

{% image src="/docs/img/desktop/quickstart-home-screen.png" alt="The Kilo Desktop home screen with the sidebar and a new session" width="800" /%}

### Sidebar

The sidebar on the left manages your sessions and workspaces.

- **New session** (⌘N on macOS, Ctrl+Shift+N on Windows/Linux) opens the New Session page in the workspace selected in the sidebar.
- **Search** (⌘K / Ctrl+Shift+K) finds past sessions and workspaces.
- **Saved** lists the chats you've bookmarked and the text you've saved. See [Reading and Saved](/docs/desktop/features/reading#save-text-and-bookmark-chats).
- **Workspace filter** — choose **All workspaces**, **No workspace** (sessions that aren't in a workspace), or a single workspace. You can also create a [**New workspace**](#5-create-a-workspace) here.
- **Session list options** {% svgIcon src="/docs/img/desktop/list-filter.svg" /%} — organize the list:
  - **Grouping**: **Status**, **Workspace**, **Updated**, or **Workspace Board** (one section per [workspace board](/docs/desktop/features/workspace-board) column).
  - **Ordering**: **Updated** or **Title**.
  - **Show**: choose what each row shows (**Workspace**, **Updated**, **PR**).
  - **Filters**: by **Status** (**All**, **Needs attention**, **Working**, **Idle**, **Archived**) or by **Pull request** (**All**, **Any PR**, **Open PR**).

  **Collapse All** / **Expand All** and **Reset view** are in the same menu.

If a folder in a workspace has been moved, renamed, deleted, or is on a drive that isn't connected, Kilo Desktop shows a warning icon next to that workspace in the workspace filter and in the **Select workspace** menu. The chat's message box shows the same warning for the workspace that chat uses. Select the icon to open **Edit workspace**, where the missing folder is marked *This folder is unavailable. Select its new location or remove it.* Use **Add folder** to choose the folder's new location and remove the old entry with **×**. If the folder you removed was **Primary**, the first remaining folder becomes primary, so select **Make primary** on the right folder if needed. Then select **Save**.

### Start a session

The New Session page asks **What should we work on in *workspace*?** Above the message box, pick the **Workspace**, add a **New workspace**, or choose **No workspace** to work without one. For a git repository, **Use** sets where the session runs:

- **Local repository** — work in the repository already on your machine. The **Branch** field switches or creates branches.
- **New worktree** — create a separate copy for the session from the **Base branch** you pick.
- **Existing worktrees** — reuse a worktree that's already there.

Kilo Desktop remembers your **Use** choice for each workspace. If the workspace folder isn't a git repository yet, select **Initialize Git**. See [Git integration](/docs/desktop/features/git).

Send a message to start with the agent. To start without the agent, select a tool under the message box: **Terminal**, **Notebook**, **Browser**, or **Files**. You can add a chat later.

### Manage sessions

Hover a session and select **…** (More), or right-click it, to **Pin** or **Unpin**, **Rename**, **Archive**, or **Delete** it.

- **Pin** keeps a session in the **Pinned** group at the top of the list. Press ⌥⌘P (macOS) or Ctrl+Alt+P (Windows/Linux) to pin or unpin the open session.
- **Archive** moves a session into the **Archived** group. Select **Restore** on an archived session to bring it back.
- **Delete** asks you to confirm (**Delete this session?**). It permanently removes the session and its history. If the session is the last one using a worktree, Kilo Desktop asks **Delete session and worktree?** instead, listing the session and the worktree's branch. Choose **Keep worktree** to delete only the session, or **Delete both**. Deleting the worktree loses its uncommitted changes and unpushed commits.

To work on several sessions at once, ⌘-click (macOS) or Ctrl-click (Windows/Linux) to add or remove a session, and Shift-click to select a range. With a session focused, use the Up and Down arrow keys to move between sessions, Shift+Up or Shift+Down to extend the selection, and ⌘A (macOS) or Ctrl+A (Windows/Linux) to select every visible session. Right-click the selection, or select **…** in the *N selected* bar, to pin, archive, restore, or delete them together. Archive skips sessions that are working or waiting for you. Delete asks once for the whole selection (**Delete *N* sessions?**); if it leaves a worktree unused, choose **Keep worktree** or **Delete all**. Press Esc or click an empty part of the list to clear the selection.

### Settings

Open Settings with the {% svgIcon src="/docs/img/desktop/settings.svg" /%} gear at the bottom of the sidebar or with ⌘, (macOS) or Ctrl+, (Windows/Linux). Settings opens over your work; use **Search settings** to jump to a specific setting. See [General settings](/docs/desktop/settings/general) and [AI settings](/docs/desktop/settings/ai) for details.

## Chat with the agent

The rest of the window is where you chat with the agent. Type a message, use `@` to mention workspace files, or `/` to run a command. Type `/compact` between turns to summarize the chat so far and free up context. Kilo Desktop also compacts automatically when the conversation's context is nearly full or reaches the model's context limit. When compaction runs, a **Conversation summarized** card in the chat says why it ran, shows which recent messages were kept word for word, and lets you toggle the full summary with **Show summary** and **Hide summary**. Code blocks in the agent's replies are syntax-highlighted and follow your light or dark theme.

### Input controls

The controls around the input let you:

- **Add an attachment** with the **+** button.
- **Choose an agent** to set how it approaches your request. Pick a default agent — Code, Plan, Ask, or Debug — or a custom agent you've configured. The picker includes custom agents defined for the active workspace, and new chats start on the workspace's `default_agent` when it names a selectable agent. The agent also loads instructions from `~/.config/kilo/AGENTS.md` (read on every turn, so changes apply without restarting) and from `AGENTS.md` files in the workspace. See [Using agents](/docs/code-with-ai/agents/using-agents) for what each one does and [AGENTS.md](/docs/customize/agents-md) for writing instructions.
- **Approval mode** controls how permission requests are answered. **Manually approve** leaves them for you; **Automatically approve** answers them for you, except requests that still require human approval.
- **Pick a model** for the chat. The available models depend on how you're signed in and which providers you've connected. The list can include [Kilo Gateway](/docs/gateway) models, provider models you've added, or a [local model](/docs/desktop/features/local-inference) you've added. The picker labels free models **Free** and models that use your own API key **BYOK**. Select the {% svgIcon src="/docs/img/desktop/info.svg" /%} info button next to a model to see its details, such as pricing and context window; for models that don't come through the Kilo Gateway, such as local models or providers you've added, it also shows the model ID with **Copy**. Use the filter to show only free models. Free models may use your data for training; see [Privacy](/docs/desktop/settings/general#privacy). Each chat keeps its own model and effort. New chats start with the model you last picked for a new chat.

Below the input, an open chat shows where its changes go: **Local** or the name of its worktree. You choose this when you [start the session](#start-a-session).

After a chat has run, the footer also shows a circular context meter with the used percentage, session input and output token totals, and the session cost in USD. The meter shows **Unknown** instead of a percentage when the context window is unknown and uses warning styling above 85% full. Selecting the meter opens a popover with the used and total context (or **Unknown**), a progress bar, a **Token usage** breakdown (**Input**, **Output**, **Reasoning**, **Cache read**, **Cache write**), session and last-turn cost, and per-model cost shares with input and output tokens and cost. A new chat shows no usage before its first message.

### Send your first message

Enter your message and send it to start the conversation. See [What you can ask](/docs/desktop/what-you-can-ask) for prompts to get you started. The input grows as you type, up to half the chat's height. Once it's full, drag the handle on its top edge to make it taller, up to 70% of the chat; double-click the handle to reset it.

Enter sends by default; you can switch to ⌘↩ (macOS) or Ctrl+Enter (Windows/Linux) in [Shortcuts](/docs/desktop/settings/general#shortcuts).

While the agent is working, you can keep typing and select **Queue** (or press your send key) to line up your next message. Queued messages appear above the input and are sent one at a time when the agent finishes. Select **Send now** on a queued message to stop the agent's current turn and send that message next. **Stop generating** stops the response and all running subagents, and pauses the queue. Queued messages and anything you've typed but not sent stay with the session when you switch sessions, move a tab into its own window, or reload the window. They're cleared when you quit Kilo Desktop.

Hover a queued message for more controls:

- **Edit queued message** changes its text. Press your send key (or select **Save**) to keep the change, or Esc (or **Cancel**) to discard it. The queue waits while you edit, and its header shows **· Editing**.
- **Drag to reorder** — when more than one message is queued, drag a message by its handle to change the order, or focus the handle and use the up and down arrow keys.
- **Delete queued message** removes it.

Select **Pause queue** in the queue header to hold queued messages after the agent finishes; the header shows **· Paused**. Select **Resume queue** to continue sending.

### Change an earlier message

Hover one of your messages for its actions:

- **Edit** (in git repositories) changes the message in place, with the same attachments, `@` mentions, and toolbar as the message box. Select **Save** (or press your send key), then confirm **Revert and send**: this removes the messages after it, undoes their file changes, and sends your edit. This can't be undone. Press Esc or click away to cancel.
- **Revert to here** (in git repositories) removes the messages after this one and undoes their file changes.
- **Fork to new chat** opens a new chat in a new tab with the conversation up to that message, so you can try another direction. The original chat doesn't change, and you can fork while the agent is still working.

### Review a plan

When the **Plan** agent writes a plan, a plan card appears in the chat with a preview. Select **View Plan** to read the full plan in a **Plan** tab beside the chat, then **Approve** it to let the agent start work. To change the plan, type your feedback and select **Refine**. Your feedback appears in the chat, and the agent revises the plan. Each revision gets its own card, and an open Plan tab switches to the newest revision once it's ready.

### Switch from Ask to Code

**Ask** mode is read-only, so it can't change files. When the last **Ask** reply finishes, Kilo checks whether the reply needed file changes — for example, it says it can't act, suggests switching to **Code**, or claims changes **Ask** can't make. If it did, Kilo shows a note under that reply that says **Ask mode can't change files.** with a **Switch to Code and continue** button.

Selecting **Switch to Code and continue** switches the chat to the **Code** agent and sends a follow-up asking it to make the changes from your last request. The button appears only when the **Code** agent is available in the workspace.

### Pages and diagrams in replies

When a chart, table, or mockup says more than prose, the agent can show an HTML page right in its reply. The page follows your light or dark theme, and tall pages scroll inside the frame. Hover the page to see its title and two buttons:

- **Save to workspace** — available when the chat has a workspace folder. Saves the page as an `.html` file at the root of that folder (or its worktree), named after the page title. Kilo Desktop never overwrites a file; if the name is taken, it adds a number, such as `Chart 2.html`. Select **Open** in the confirmation to view the saved page in a [Browser](/docs/desktop/features/browser) tab.
- **Open in viewer** — opens the page in the chat's **Viewer** tab.

Pages can't reach the network, except to load scripts from a few public CDNs (jsDelivr, unpkg, cdnjs, Plotly, Bokeh, and HoloViz). When you click a link in a page, Kilo Desktop asks **Open *site* in your browser?** and opens it in your default browser only if you select **Open**.

When the agent draws a diagram — a flowchart, sequence diagram, Gantt chart, and so on — Kilo Desktop renders it as a Mermaid diagram card labeled with its type. Select **Show source** to see the Mermaid code (**Show diagram** switches back), or **Copy** to copy it. Select **Open in viewer**, or click the diagram, to open it in the **Viewer** tab.

Images in the chat — your attachments, images in replies, screenshots the agent's tools return, and image files the agent saves — also open in the Viewer when you click them. In the Viewer:

- Zoom with the mouse wheel, a pinch, **Zoom in** / **Zoom out**, or the + and − keys. Press 0 or select **Fit to window** to fit, and **Actual size** (**1:1**) for full size. Drag to pan.
- Use ← and → (or **Previous** / **Next**) to move between the chat's diagrams, images, and pages.
- **Download** saves an image, or exports a diagram as SVG or PNG. **Copy source** copies a diagram's Mermaid code.

### Find text

Press **⌘F** (macOS) or **Ctrl+F** (Windows/Linux) to search the chat transcript (**Find in transcript**), an open **Plan** tab (**Find in plan**), or a rendered Markdown or Mermaid preview in [Files](/docs/desktop/features/files#open-and-edit-files) (**Find in file**). The search applies to the tab you're working in. The bar shows the match count; press Enter for the next match and Shift+Enter for the previous one, toggle **Match case** (**Aa**), and press Esc to close it. In the code editor, **⌘F** / **Ctrl+F** opens the editor's own search instead.

### Keyboard shortcuts

Press ⌘/ (macOS) or Ctrl+/ (Windows/Linux) to see all keyboard shortcuts. You can change them in [General settings](/docs/desktop/settings/general#shortcuts). For example, press ⌘L (macOS) or Ctrl+Shift+L (Windows/Linux) to focus the message input, Shift+Tab to switch agents, and ⌘⇧F (macOS) or Ctrl+Shift+F (Windows/Linux) to open [reading mode](/docs/desktop/features/reading).

## Work in tab groups

Tab groups let you work in the same workspace alongside the chat. Each tab group holds one or more tabs. They're available as soon as a session is open, including sessions you start from a tool on the New Session page.

{% image src="/docs/img/desktop/quickstart-panels.png" alt="A chat with tab groups open beside it in Kilo Desktop" width="800" /%}

### Open a tab group

Open a new tab group with the **+ Add tab group** button at the top right of a session. The new group opens to the right of the others.

{% image src="/docs/img/desktop/quickstart-add-tab-group-button.png" alt="The Add tab group button at the top of a session" width="800" /%}

Then, pick a tab to open in it:

- **Agent** — start another chat in the same session.
- **[Terminal](/docs/desktop/features/terminal)** — run commands in an interactive shell.
- **[Changes](/docs/desktop/features/git)** — review uncommitted changes or the commits on your branch.
- **[Notebook](/docs/desktop/features/notebooks)** — analyze data in an interactive Python notebook. Requires a Kilo account; the entry stays grayed out until you sign in.
- **[Browser](/docs/desktop/features/browser)** — open web pages without leaving the app.
- **[Files](/docs/desktop/features/files)** — browse and edit files in the workspace.

### Arrange tabs and tab groups

Use {% svgIcon src="/docs/img/desktop/plus.svg" /%} **Add tab** beside a tab group's tabs to add another tab to that group, or press ⌘T (macOS) or Ctrl+Shift+T (Windows/Linux) to add a tab to the focused group. Drag a tab to move it to another tab group. To move a whole tab group, drag it from the empty space to the right of its tabs.

Right-click a tab for more options: **Close**, **Close others**, **Close to the right**, or **Close all** tabs in its group; **Move** it up, down, left, or right into the neighboring tab group (or a new one at that edge); or **Move into new window**. For a file or notebook tab, the menu also offers **Open with**, **Show in Finder** (macOS), **Show in File Explorer** (Windows), or **Show in File Manager** (Linux), **Add to chat**, **Copy path**, and **Copy relative path**. If tabs you close have unsaved changes, Kilo Desktop asks about each one.

The tab that's showing in a group has its own controls: {% svgIcon src="/docs/img/desktop/maximize-2.svg" /%} **Expand** grows the tab to fill the workspace (select **Restore** to shrink it back), {% svgIcon src="/docs/img/desktop/external-link.svg" /%} **Pop out** moves the tab into its own window (select **Dock** to bring it back), and the {% svgIcon src="/docs/img/desktop/x.svg" /%} close button removes it. Other tabs show only the close button when you hover them.

By default, each tab group you open is added next to the others, and the tab groups get narrower to fit your screen as you open more. Turn on {% svgIcon src="/docs/img/desktop/gallery-horizontal.svg" /%} **Carousel** (⌃⌘C on macOS, Ctrl+Alt+C on Windows/Linux) to keep the tab groups wider, then hold **Shift** and scroll with your mouse to pan across them.

### Agents and tab status

Select {% svgIcon src="/docs/img/desktop/bot.svg" /%} **Agents** at the top right of a session to see its chats. **Open** lists chats that have a tab; select one to jump to it, or to its window if you popped it out. **Closed** lists chats whose tab you closed; select one to reopen it as a tab. Select **New agent** to start another chat.

A tab's icon shows its status: pulsing blue while it works, amber when it needs you, and a yellow dot when it has finished while you were looking elsewhere.

### Agent-opened tabs

The agent can open other agent tabs in the current session without you opening them yourself:

- **Open an agent tab without starting work** — the agent can open a new agent tab with an empty input, or with a draft message already in the input. The tab opens in a new side-by-side tab group by default, or as a tab in the active group.
- **Start a peer agent tab** — the agent can ask to open and immediately start another agent tab with an initial prompt. Kilo Desktop asks for approval first. The approval card shows the proposed tab's initial prompt and where it will open (a new side-by-side tab group by default, or a tab in the active group). Select **Approve** to start it or **Cancel** to decline.

Opening an agent tab doesn't move focus away from the chat you're working in by default. Use **Focus tab** to jump to the new agent tab. Each chat can have at most five active agent tabs opened by its agent, and the agent can't open more until you close one. Subagents and peer-agent tabs can't open or start further agent tabs.

### Agent-opened sessions

The agent can open a new session from the chat you're working in, so it can split work into a separate conversation without you creating the session yourself. Kilo Desktop asks for approval before opening the session.

- **Workspace and isolation** — the new session opens in the calling chat's workspace. It can run in the workspace's local repository or in a new worktree, so its changes are isolated from the calling chat. A new worktree uses the default branch by default.
- **Tabs** — the new session can open with optional tabs, using the tab types listed under [Open a tab group](#open-a-tab-group).
- **No automatic agent** — opening a session doesn't start an agent automatically.
- **Start a peer agent** — the agent can start a peer agent in its own session or in a session it created. The peer agent starts working immediately without waiting for you and doesn't move focus away from the chat you're working in by default. It opens in a new side-by-side tab group by default, or as a tab in the active group.

Each chat can create at most three unarchived sessions. Each chat can start at most five active peer agent chats at once.

Subagents can't open sessions or start peer agents. Sessions started by an agent can't open sessions or start further peer agents, including after you restart Kilo Desktop.

### Subagents

When the agent delegates part of a task, each delegation row in the chat represents a subagent. Select a delegation row to open a live, read-only **Subagent** pane in a tab titled with the task. The pane shows the subagent's conversation and the prompt the subagent is waiting on, and reports when the conversation cannot be restored.

Above the message box, the **Subagents** strip shows how many subagents are running. Select it to jump to the first running subagent's row, even if that row is scrolled away or folded.

Stop a single subagent and any subagents it started from its delegation row. **Stop generating** stops the response and all running subagents.

Permission and question prompts raised by a subagent are labeled with the subagent's task. Answer them in the chat's message box or in the subagent's pane.

### Save and reuse layouts

When you find an arrangement of tab groups and tabs you like, save it as a **layout** and reuse it in other sessions. A layout stores how your tab groups and tabs are arranged, not their contents — your chat history and the files, notebooks, or pages you had open aren't included.

Use the {% svgIcon src="/docs/img/desktop/panels-top-left.svg" /%} **Layouts** button at the top right of a session to:

- **Save current layout** — name the arrangement and, optionally, **Use as default for new sessions**. The dialog lists any open tabs it can't recreate in a new session (such as a specific file, notebook, or browser page).
- **Apply a layout** — select a saved layout from the menu to rearrange the current session to match. Kilo Desktop reuses your open tabs and reopens the session's closed chats to fill agent tabs. If the layout has no place for some open tabs, it asks first (**Apply *layout*?**) and tells you which ones you can reopen later.
- **Manage layouts** — set or clear the default, update a layout from the current arrangement, rename it, or delete it.
