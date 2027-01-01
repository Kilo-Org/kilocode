---
title: "General settings"
description: "Manage the app version, your accounts, appearance, notifications, conda environments, notebooks, cleanup, privacy, and keyboard shortcuts in Kilo Desktop."
---

# General settings

Open Settings with the {% svgIcon src="/docs/img/desktop/settings.svg" /%} gear at the bottom of the sidebar, with ⌘, (macOS) or Ctrl+, (Windows/Linux), or from **Settings…** in the app menu (macOS) or the **File** menu (Windows/Linux). Settings opens over your work, so your sessions stay where you left them; select × or press Esc to close it.

Sections are listed on the left, with the AI settings grouped under **AI**. Type in **Search settings** (or press `/` or ⌘F / Ctrl+F) to find a section or an individual setting, such as **Theme** or a keyboard shortcut, and choose a result to jump straight to it. The header shows the section you're in, for example **Appearance**.

The **General** settings cover the app version and logs, your accounts, appearance, notifications, conda environments, notebooks, cleanup, privacy, and keyboard shortcuts.

## About

The **About** section shows the app's version and manages updates:

- **Version** — the build you're running and its update status. On macOS and Windows, when a newer build has downloaded, it reads *Version X is ready to install*. On Linux, when one is available, it reads *Version X is available to download* and shows a **Download** button that opens the new package in your browser, in the format you installed (`.deb` or `.rpm`). Otherwise use **Check for updates** to look for one.
- **Support** — help and information to include when you contact support:
  - **Documentation** — select **Open documentation** to read the Kilo Desktop docs in your browser. On macOS, you can also choose **Help → Documentation**.
  - **Application logs** — shows the path to the app's log file. Select **Show in Finder** (macOS), **Show in File Explorer** (Windows), or **Show in File Manager** (Linux) to find it.
  - **Kilo config** — shows the path to your global Kilo config file (for example `~/.config/kilo/kilo.jsonc`), with the same button. If you haven't created one, it reads *No global config file has been created yet.*
- **Legal**:
  - **Third-party notices** — select **View** to read the licenses of the third-party software Kilo Desktop includes.
  - **Terms of service** — select **View** to open Kilo's [terms of service](https://kilo.ai/terms) in your browser.
  - **Chromium** — select **Show in Finder** (macOS), **Show in File Explorer** (Windows), or **Show in File Manager** (Linux) to find Chromium's notices.

When an update is ready, select **Restart to update**, then **Install and restart**, to relaunch and apply it. The sidebar also shows an **Update ready** card with a **Restart** button (on Linux, **Update available** with an **Update** button, which opens **About**). Select the card's heading to read the release notes. When release notes are available, the **About** section also shows a **What's changed** section for the update; notes from earlier versions are labeled with their version. See [Updates](/docs/desktop/installation#updates).

## Account

The **Account** section manages the accounts Kilo Desktop signs in to.

**Kilo** — when you're signed in, it shows **Signed in as** followed by your email, with a **Dashboard** link and **Sign out**. Below it, **Billing & team** shows your **Available balance** (with a refresh) and **Top up**, an **Organization** selector if you belong to an organization, and, for personal accounts, Kilo Pass usage or a **Get Kilo Pass** link. See [Usage & Billing](/docs/gateway/usage-and-billing) for how organizations and balances work.

**Anaconda** — sign in to browse and download models from the [Anaconda model catalog](/docs/desktop/settings/ai#model-catalog), and to install packages from authenticated channels like main-x. The row reads **Not signed in.** or **Signed in as** followed by your email. Select **Sign in** and complete the sign-in in your browser; the button reads **Waiting for browser…** until you do, and **Cancel** stops the sign-in. Select **Sign out** to sign out.

Your Anaconda account is separate from your Kilo account. Kilo Desktop stores your Anaconda credentials where conda and the Anaconda CLI read them, so signing in with `anaconda login` also signs you in here, and signing out here also signs out those tools.

If Kilo can't load your profile, the **Account** section shows a profile-load failure with **Retry** to try again and **Sign out** to recover by signing in again.

### Organization policy and account access

The **Organization** selector (labeled **Organization policy** when organization policy applies to your account, otherwise **Account**) lists **Personal Account** only when personal access is enabled for your account. Each organization entry shows your role in that organization.

- **Policy-locked organization** — If your account is restricted to a policy-locked organization and that organization is already active, the selector becomes disabled so you can't switch away. Locked organization matching is case-insensitive.
- **Required authorization** — If you must select an organization, the selector shows **Select an organization** and you can't leave a required organization or choose **Personal Account** when personal access is disabled. Selecting the organization starts authorization.
- **Blocked access** — If the active organization's access is blocked, Kilo shows a blocked access message instead of using that organization.
- **Unavailable organization context** — If Kilo can't load your organization context, the selector shows an unavailable state with **Retry**. If a saved selection is no longer listed, the selector shows **Unavailable account**.

When you switch organizations or choose **Personal Account**, Kilo may ask you to approve the change in your browser. By default, Kilo opens your browser through a loopback redirect, and while it waits the authorization card shows **Copy link**, **Open browser**, and **Cancel**, with no confirmation code. If the browser can't reach the loopback redirect, Kilo falls back to a device code and shows the confirmation code, copy controls, a countdown, and **Cancel** to stop the switch.

If a switch fails, Kilo shows the error and offers **Retry** for retryable errors, such as a temporary account conflict, rate limit, or browser approval that expired or was denied. Non-retryable errors show the reason without a **Retry** action, and you can dismiss the message. Errors that need sign-out recovery, such as a pending revocation, tell you to sign out of Kilo.

## Appearance

The **Appearance** section controls how the app looks:

- **Theme** — switch between **Light**, **Dark**, or **System**. Kilo Desktop starts in **Dark** until you choose a theme.
- **Color theme** — choose the app's color theme from the dropdown, such as **Kilo**.
- **Accent color** — use the theme's accent (the **Theme** option), pick one of the color swatches, or select **Custom color** to choose any color with the picker or a hex value. Kilo Desktop adjusts it so text stays readable in light and dark mode.
- **Sidebar vibrancy** — toggle a translucent sidebar background on or off.
- **Text size** — **Interface** adjusts the text in the sidebar, menus, and settings; **Chat** adjusts chat messages, the message box, and tool output. Select the reset button next to either to return it to the default.

Reading mode has its own text settings; see [Reading and Saved](/docs/desktop/features/reading).

## Notifications

The **Notifications** section controls when Kilo plays a sound to get your attention. While Kilo is in the background, it also shows a system notification. Set each of these:

- **When Kilo finishes** — Kilo completed its turn, including any background subagents.
- **When Kilo needs you** — an approval, a question, or an error. Requests answered by **Automatically approve** don't play a sound.

For each, choose **Never**, **When I'm not looking** (skips the session you have open), or **Always**. Select the speaker button to preview the sound. To silence the system notifications entirely, use your operating system's notification settings.

## Conda Environments

Create and manage conda environments and their packages. See [Conda environments](/docs/desktop/features/environments) for what you can do here. Requires a Kilo account.

## Notebooks

The **Notebooks** section has two settings:

- **Automatically create environment.yml** — give new notebooks a shared conda environment in their workspace.
- **Trust new notebooks** — skip the dependency approval prompt for new notebooks.

See [Notebooks](/docs/desktop/features/notebooks) for working with notebooks in a chat. Requires a Kilo account; if you're signed out, the section shows a **Sign in to Kilo** prompt, the same as Conda Environments.

## Cleanup

The **Cleanup** section sets automatic cleanup rules for sessions and worktrees. Every rule is off by default. Edits are staged behind a shared **Discard** and **Apply** bar; selecting **Apply** immediately runs cleanup on matching sessions and worktrees. When a rule would delete items, a deletion preview prompts you to confirm before they are permanently deleted. Worktrees with uncommitted changes are skipped, and cleanup never deletes uncommitted changes, branches, or chat history.

### Sessions

- **Inactive sessions** — choose **Off** (the default), **Archive**, or **Delete**.
- **Archive after** / **Delete after** — the number of inactive days before a session is archived or deleted. Defaults to **7** days and accepts **1–365** days.
- **Keep sessions with an open pull request** — keep sessions whose pull request is still open and skip them during cleanup.
- **When pull request is merged** and **When pull request is closed** — each rule chooses **Off** (the default), **Archive**, or **Delete** for sessions whose pull request was merged or closed.

### Worktrees

All worktree rules default to **Off**:

- **Delete merged worktrees** — delete worktrees whose pull request has been merged.
- **Delete worktrees for deleted sessions** — delete worktrees whose session was deleted.
- **Delete worktrees for archived sessions** — delete worktrees for archived sessions. **Delete after** defaults to **7** days and accepts **0–365** days; **0** deletes immediately.
- **Delete inactive worktrees** — delete inactive worktrees. **Delete after** defaults to **7** days and accepts **1–365** days, and worktrees with open pull requests are skipped.

## Privacy

The **Privacy** section has a single **Share usage analytics and crash reports** toggle, enabled by default. Product telemetry and crash reports help us understand feature usage and diagnose problems. Turn the toggle off to disable sharing, including telemetry from the embedded Kilo service and conda environment manager. Desktop's preference takes precedence over standalone CLI telemetry settings.

See [Desktop product telemetry controls](/docs/getting-started/settings/product-telemetry#kilo-desktop) for how the preference reaches running services and when to restart Desktop to ensure all embedded services use the saved choice.

It also explains data handling for **free models**: because they may route your requests to providers that log prompts and outputs, don't submit personal or confidential data when using them. See [Using Kilo for Free](/docs/getting-started/using-kilo-for-free) for details, and use the chat model picker's filter to exclude free models.

## Shortcuts

The **Shortcuts** section lets you see, change, or turn off the app's keyboard shortcuts.

- **App Navigation** — the numbered shortcuts. **Tabs** jump to tab 1–8 and the last tab (⌘1–9 on macOS, Ctrl+1–9 on Windows/Linux). **Sessions** jump to session 1–8 and the last session (⌃1–9 on macOS, Alt+1–9 on Windows/Linux). Turn each set on or off and choose its modifier (**Command**, **Control**, or **Option** on macOS; **Ctrl** or **Alt** on Windows/Linux); a preview shows the resulting keys. Choosing the modifier the other set uses swaps them.
- **Send message** — choose whether ↩ (Enter, the default) or ⌘↩ (Ctrl+Enter on Windows/Linux) sends a message. When ⌘↩ / Ctrl+Enter sends, Enter adds a new line.
- **Other shortcuts** are grouped by area. Select a shortcut and press the new keys to change it (Esc cancels). Hover a shortcut and select × to turn it off. A new shortcut must include ⌘, ⌃, or ⌥ (Ctrl or Alt on Windows/Linux). Kilo tells you if a shortcut is reserved by the system or already used by another action. Select ↺ next to a changed shortcut to restore its default. Some shortcuts, like Shift+Tab to change the agent, are shown but can't be changed.
- **Reset all** restores every default.

Press ⌘/ (macOS) or Ctrl+/ (Windows/Linux) anywhere to open the searchable **Keyboard shortcuts** reference.
