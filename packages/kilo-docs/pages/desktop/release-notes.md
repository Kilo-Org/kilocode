---
title: "Release notes"
description: "New features, improvements, bug fixes, and security updates in each Kilo Desktop release."
---

# Release notes

Kilo Desktop updates itself automatically on macOS and Windows, and tells you when an update is available on Linux (see [Updates](/docs/desktop/installation#updates)). To check which version you're running or to install an update, open the **About** section of the [General settings](/docs/desktop/settings/general#about).

## Kilo Desktop 1.0.4

Released December 24, 2026

**What's new**

- The agent can now open agent tabs and new sessions on its own, and hand off work to them. Kilo Desktop asks for approval before the agent starts another agent, and agent-opened tabs don't move focus away from your chat.
- Right-click an agent chat tab and choose **Rename** to give it a name of your own.
- When an **Ask** mode reply needs file changes, select **Switch to Code and continue** to switch the chat to the **Code** agent and ask it to make the changes from your last request.
- Each session now tracks its pull request, so you can see its state in the session list, workspace board, and chat, and open it in your browser.
- The **Local Model Server** settings page now includes the **NVIDIA Model Catalog**. On supported NVIDIA RTX GPUs on Windows and Linux, browse and download NVIDIA models without an account; they start from NVIDIA's local inference recipes.
- On supported NVIDIA RTX GPUs on Windows and Linux, onboarding now offers the best local coding model for your hardware and can download it in the background while you finish setup.

**Improvements and bug fixes**

- On Windows, Kilo Desktop's Python components are now signed, so Smart App Control no longer blocks the local model server or notebooks.
- Worktree cleanup now protects worktrees that have an open pull request and skips worktrees with uncommitted changes.

## Kilo Desktop 1.0.3

Released December 18, 2026

**What's new**

- The **Changes** tab can now show the commits on your branch: switch from **Uncommitted** to **Committed** to compare the branch with its base branch.
- The agent picker now lists the workspace's own agents, and new chats start on the workspace's `default_agent`.
- Kilo Desktop now loads your global instructions from `~/.config/kilo/AGENTS.md`.
- When a chat is compacted, a **Conversation summarized** card shows why it ran, which messages were kept, and the summary.
- Select **Refresh tools** in **Settings → Agent Behavior** to pick up an MCP server's new tools without restarting.
- The model picker now shows details for models from every provider, and **Copy** for the model ID of models outside the Kilo Gateway.

**Improvements and bug fixes**

- **Coding tools and instructions** is now on by default for local models, except models that don't support tool calling.
- Chat-only local models now show a **Chat only** badge, and a note when a reply claims work that wasn't done.
- Long chats with local models now compact before the context fills, instead of cutting off the reply.
- **Review first** now asks before the agent reads `.env` files or prints environment variables.
- Tool calls from Pages now show the page's title, with a link that opens it in your browser.
- Closing the **Import** dialog while an environment import runs now moves the import to the background.
- The context meter now shows **Unknown** instead of 0% when a model's context window isn't known.
- Fixed workspaces and sessions failing to load when saved data contained an entry Kilo Desktop didn't recognize.
- On Windows, the window controls no longer show a colored strip behind them.

## Kilo Desktop 1.0.2

Released December 11, 2026

**What's new**

- Open the Kilo Desktop documentation from **Settings → About**, or on macOS from **Help → Documentation**.
- Choose any accent color with **Custom color** in **Settings → Appearance**.
- A package install link can now install several packages at once.
- Local model downloads are faster, retry when the connection drops, and continue where they left off.

**Improvements and bug fixes**

- Environment dialogs in Settings now offer only the channels in your conda settings, and explain why a search, update check, or install was refused.
- Conda now trusts your operating system's certificates, so installs work on networks that inspect HTTPS traffic.
- Agent tabs now show their chat's title.
- The sidebar update notice has a new design, and selecting it shows the release notes.
- Settings, menus, and tooltips have a refreshed look, and the **App Navigation** shortcuts no longer need expanding.
- Sending a message without an available model now explains why instead of showing *Working…* forever.
- Anaconda sign-in no longer fails when port 8000 is in use.
- Subagent permission prompts raised while you were away from the chat now appear.
- Notifications now show above open dialogs, including Settings.
- Fixed the window going blank after clicking a link to a file outside the workspace.
- Fixed the **Read** button doing nothing on the first launch of the day.
- On Windows, Smart App Control no longer blocks Kilo Desktop at launch.

## Kilo Desktop 1.0.1

Released December 7, 2026

**What's new**

- The new reading mode shows chats, plans, and Markdown files full-window. Select **Read** under a reply, or press ⌘⇧F (macOS) or Ctrl+Shift+F (Windows/Linux).
- Save text from replies and bookmark chats, then find them on the new **Saved** page in the sidebar.
- You can now edit a message you've already sent, or fork the chat from it with **Fork to new chat**.
- Create a workspace by cloning a GitHub repository or a Git URL, or in a new empty folder.
- Settings now opens over your work, and **Search settings** finds individual settings and shortcuts.
- **Add AI Provider** now searches every provider, and some providers, such as OpenAI with ChatGPT Plus or Pro, connect by signing in through your browser.
- Right-click a file or folder in Files to rename it, move it to the Trash, or show it in Finder or File Explorer.
- Right-click a tab to close several tabs at once or move it to another tab group or window.
- You can now group the session list by workspace board column.
- You can choose to send messages with ⌘↩ (macOS) or Ctrl+Enter (Windows/Linux) instead of Enter.
- The line under the message box shows how much of the context window the chat is using.
- Kilo Desktop is now available as an `.rpm` package for Fedora, RHEL 9, and compatible Linux distributions.

**Improvements and bug fixes**

- You can again choose the modifier keys for the numbered tab and session shortcuts, in **Settings → Shortcuts → App Navigation**.
- When a conda install is blocked by your organization's package policy or needs an Anaconda sign-in, Kilo Desktop now explains why.
- Conda installs now prefer Anaconda's **Main** channel over conda-forge.
- In the local model server, **Add model** now offers **Anaconda** and **Local GGUF**.
- When a commit fails, for example because of a pre-commit hook, the output opens in a dialog with **Fix in chat**.
- The agent now asks before it uses a notebook outside the chat's workspace.
- **Open with** now finds editors installed without a command-line launcher.
- Switching models in a chat restores the effort you last used with that model.
- Text you type on the New Session page is no longer lost when you switch sessions or reload.
- Kilo Desktop now tells you when your Kilo sign-in has expired, and keeps your chats on the Kilo model you chose.
- If workspaces or sessions from the previous version weren't brought over, Kilo Desktop tells you and tries again at the next launch.
- Branch names with spaces now become hyphenated, and the branch picker opens instantly in large repositories.
- Switching sessions no longer reloads terminals and HTML pages.
- Fixed reply text going missing while a reply streams.
- In **Automatically approve** mode, sessions and tabs no longer flash as waiting.
- Error reports no longer include credentials such as API keys and tokens.

## Kilo Desktop 1.0.0

Released November 17, 2026

Kilo Desktop is now generally available.

**What's new**

- The local model server no longer requires a Kilo account. Downloading models from the Anaconda catalog still requires an Anaconda account.
- Code blocks in chat replies are now syntax-highlighted and follow your theme.

**Improvements and bug fixes**

- The **Agents** menu in a session now has **New agent**, to start another chat.
- Branch lists are now grouped into **Default**, **Recent**, **Local**, and **Remote**, and remote-only branches are marked.
- Opening a file from Files while another tab is focused now takes one click instead of two.
- Fixed long chats showing blank messages after switching away from a session and back.
- Messages queued with an attachment no longer also appear in the chat before they're sent.
- In **Automatically approve** mode, the message box and tool rows no longer flicker while requests are approved.
- Long branch names no longer overflow the **Delete session and worktree?** dialog.
- On Windows and Linux, the window controls now follow the system's light or dark mode when it changes.

## Kilo Desktop 0.1.16

Released November 13, 2026

**What's new**

- Sessions are now multi-agent: you can add as many agents as you need to a session.
- You can now start a session with a Terminal, Notebook, Browser, or Files tab, without needing to send a chat message.
- The new workspace board helps you keep your sessions organized.
- You can now restore archived sessions, and archive, restore, pin, or delete several sessions at once.
- The new `/compact` command summarizes a long chat to free up context.
- Chat diagrams, images, and pages now open in a zoomable **Viewer** tab, with SVG and PNG export for diagrams.
- The Anaconda **Local Model Catalog** now lets you browse and download local models to run on the local model server, with recommendations and performance estimates for your machine.
- Long chats, streaming, tab switching, and startup are now faster.
- On Linux, Kilo Desktop now checks for updates and offers the new `.deb` package to download.
- The **About** settings now have a **Legal** section with third-party notices.

**Improvements and bug fixes**

- Upgrading keeps your workspaces, sessions (including pinned and archived), open tabs, and saved layouts.
- On Windows and Linux, the shortcut to pin or unpin a session is now Ctrl+Alt+P.
- The agent now asks before running `tar`, `unzip`, `gzip`, or `gunzip`.
- Kilo Desktop now asks before the agent runs notebook code or restarts a notebook kernel.
- In the Changes tab, you can now copy a file's path, open it in Files, and show diffs that are too large.
- The message input now grows as you type and can be dragged taller.
- Queued messages and unsent text now stay with their session across session switches, pop-out windows, and reloads.
- Approval and question prompts raised while a chat wasn't open now appear when you open it.
- Applying a layout now reopens the session's closed chats and asks before closing tabs it has no place for.
- The message box now warns when the chat's workspace has an unavailable folder.
- The finished sound now plays once, after background subagents finish, and requests answered by **Automatically approve** no longer play a sound.
- Plan feedback sent with **Refine** now appears in the chat.
- Terminals in a session without a workspace now open in your home folder.
- Update notes in the **About** settings now show every item and label notes from earlier versions.
- Signing in now shows the same confirmation code as the browser.
- Notebooks now run on nteract 2.10, fixing notebooks stuck on *Initializing* in some project folders.
- Fixed console windows repeatedly opening on Windows for workspace folders on a WSL share.
- Fixed file names in the Files and Changes trees all showing "…" at some zoom levels.
- The Kilo Gateway model filter no longer lists some publishers twice.

**Known issues**

- Keyboard shortcuts you customized in an earlier version need to be set again.

## Kilo Desktop 0.1.15

Released October 30, 2026

**What's new**

- Mermaid diagrams now render in the Files viewer and in chat.
- Kilo Desktop now warns you when a workspace folder is no longer available, for example after it was moved or deleted, or when it's on a disconnected drive.

**Improvements and bug fixes**

- Pop-out pane windows no longer open in macOS full screen.
- Deleting a workspace no longer leaves the session list focused on a workspace that doesn't exist.

**Security**

This release completes the fix for [CVE-2026-111497](https://nvd.nist.gov/vuln/detail/CVE-2026-111497), an out-of-bounds write vulnerability in the Google Brotli decoder.

- Updated Electron to version 45.1.0, which includes Node 24.22.1 with the Brotli fix.
- Updated the bundled conda tools to use Brotli 1.2.1.

If you have conda environments that include `brotli`, update it to version 1.2.1, 1.1.1, or 1.0.10.

## Kilo Desktop 0.1.14

Released October 23, 2026

**What's new**

- The agent can now show HTML pages, such as charts, tables, and diagrams, inline in chat. You can save a page to your workspace as an `.html` file, and HTML files you open from Files now open rendered in a Browser tab.
- You can now start a session in an existing worktree, and picking a branch that's checked out in another worktree switches to it.
- The terminal now supports Ghostty keybindings, shows selections clearly, and supports copying text.
- Clicking a file link in chat now opens the matching file in your workspace.

**Improvements and bug fixes**

- Kilo Desktop now requires Git 2.17 or later, and tells you when your installed Git is too old.
- The worktree delete dialog now shows the session and worktree that will be removed.
- The agent now asks for your approval each time it adds or removes a conda channel.
- Fixed the diff file tree breaking when a change contains a file and a folder at the same path.
- Fixed the conversation map not spanning the full height of the window with some scrollbar settings.

**Security**

This release addresses the [compromised eMudhra intermediate CA certificates](https://emudhra.we-have-a-problem.com/). Kilo Desktop's bundled components no longer trust the leaked certificates.

- Updated Electron to version 44.9.3, which rejects the compromised certificate chains.
- Updated the bundled conda tools with `certifi` 2026.10.19.
- Updated the bundled Kilo CLI to version 7.8.17, which runs on Bun 1.4.4. Bun 1.4.4 rejects the compromised certificates and also fixes [CVE-2026-111497](https://nvd.nist.gov/vuln/detail/CVE-2026-111497) for the agent's network requests.
- Updated third-party dependencies to include upstream security fixes.

Your operating system's certificate store might still trust the compromised certificates. To fix this, follow the steps for macOS, Windows, or Linux on the [incident site](https://emudhra.we-have-a-problem.com/#workarounds).

Conda environments created before this release might contain outdated `certifi` or `ca-certificates` packages. Update `certifi` to version 2026.10.19 or later and `ca-certificates` to version 2026.10.20 or later.

## Kilo Desktop 0.1.13

Released October 21, 2026

**What's new**

- CSV, TSV, and Parquet files open as interactive tables in the Files viewer.
- Added app-wide keyboard shortcuts for switching tabs and sessions.
- You can now filter the session list by pull request, or show only chats that don't belong to a workspace.
- The **About** section of the General settings now has a **Support** section that shows the locations of the application log and the global Kilo configuration.
- Kilo Desktop comes to the front when you approve Kilo sign-in in your browser.
- You can now edit, reorder, and pause queued messages.
- Press ⌘F (macOS) or Ctrl+F (Windows/Linux) to find text in the chat, a plan, or a rendered Markdown preview.

**Improvements and bug fixes**

- Kilo Desktop now asks for confirmation before deleting a chat. **Archive** and **Delete** are now grouped together.
- "New Chat" is now "New Session".
- The notebook side panel now opens with its drawer collapsed.
- Reduced the size of the installed app.
- Session titles from Kilo now appear in the session list instead of being cleared after the first reply.
- The plan tab now switches to the refined plan as soon as it's ready.
- On macOS, Git is now correctly reported as missing when the Command Line Tools aren't installed.

## Kilo Desktop 0.1.12

Released October 15, 2026

**What's new**

- Kilo Desktop can play a sound when a chat finishes or needs you (an approval, a question, or an error), and shows a system notification while it's in the background. Choose when in the **Notifications** settings.
- Before you install an MCP from the Marketplace, Kilo Desktop shows the exact command or endpoint it will add, with secrets masked. If the configuration changes after you review it, the install is refused.
- Shift+click a session in the session list to pin or unpin it.
- The **About** section of the General settings has an **Application logs** card that shows the log file in Finder, File Explorer, or your file manager.
- Notebooks now require a Kilo account. While you're signed out, the **Notebook** option is grayed out, notebook tabs show a sign-in prompt, and the chat asks you to sign in when the agent tries to use notebooks.
- A refreshed look: areas are separated by tone instead of borders, and Kilo yellow is the same in light and dark themes.

**Improvements and bug fixes**

- You now need to accept the terms of service before you can use Kilo Desktop.
- If the first message in a new chat fails to send, you can send it again, and Kilo Desktop tells you why the chat couldn't start.
- Fixed parts of the chat, input, and sidebar disappearing in long conversations.
- **Commit, push & PR** now pushes and opens the pull request from the branch that's checked out when you run it.
- The Changes tab remembers whether you hid the file tree.
- Selecting the file that's already selected in Files now reopens its tab if you closed it.
- On Windows, the Files tree no longer fails when a folder is locked or deleted while it's being read.
- The local model server now installs when your conda configuration uses a custom channel alias, and uses llama.cpp 0.6.0 on all platforms.
- When you're signed out, the agent asks you to sign in before it uses conda tools, and it prefers Anaconda's channels when it creates or updates conda environments. The **Create environment** dialog checks the name and location as you type.

**Security**

- Updated Electron to version 44.7.0 and third-party dependencies to include upstream security fixes.

## Kilo Desktop 0.1.11

Released October 6, 2026

**What's new**

- Right-click a link anywhere in Kilo Desktop, including pages in a Browser tab, and choose **Open Link in Default Browser**. Browser tabs also have an **Open in Default Browser** menu item.
- When an MCP from the Marketplace needs a program that isn't installed (such as `npx` or `uvx`), Kilo Desktop warns you, shows install commands for your OS, and offers **Fix in chat** to have the agent help.

**Improvements and bug fixes**

- When the session list is grouped by workspace, every workspace is now listed, and empty ones show **No chats yet**.
- On a narrow sidebar, a session's time now gives way to its pull request so the title stays readable.
- The warning about installing local package files no longer appears for commands that only reference a conda environment folder, and now also appears when pip installs a local wheel or archive.
- Fixed Browser tabs showing a blank page after being popped out into their own window.
- On macOS, when Git is blocked because the Xcode license hasn't been accepted, Kilo Desktop now tells you how to fix it.
- Fixed the local model list failing to load when it included models added by an earlier version.
- The conda environments page shows clearer messages while the conda backend starts or fails to load, and **Install** stays disabled until the solver finds a working set of packages.

## Kilo Desktop 0.1.10

Released October 1, 2026

First public release of Kilo Desktop. See the [Overview](/docs/desktop/overview) and [Features](/docs/desktop/features) to get started.
