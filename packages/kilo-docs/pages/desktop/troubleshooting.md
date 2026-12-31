---
title: "Troubleshooting"
description: "Fixes for common Kilo Desktop issues, including the local server, git, workspaces, and local models."
---

# Troubleshooting

If something isn't working in Kilo Desktop, start here.

## The app can't reach the agent

Kilo Desktop runs the agent through a local server (a `kilo serve` process) that starts when the app opens. If chats fail to respond:

- Wait a moment after launch — the server needs to report healthy before it accepts requests. If the server stops, Kilo Desktop tries to restart it automatically.
- Make sure you're signed in to your [Kilo account](/docs/desktop/settings/ai#ai-providers) so hosted models are available.
- If you see **Kilo isn't running**, select **Restart**. Restarting the app also relaunches the server.

## Kilo Desktop says "You've moved to v2, please update"

When Kilo v2 has taken over this machine, the Kilo v1 local server exits with code 78 and prints *You've moved to v2, please update*. Kilo Desktop v1 then can't start and shows a blocking dialog titled *You've already started migrating to Kilo V2*. Kilo v2 writes `v2-install.json` to your Kilo data folder (by default `~/.local/share/kilo/v2-install.json`) when it moves your data or starts for the first time without Kilo v1 data. Kilo Desktop v1 stops whenever that file exists.

Choose one recovery path:

- **Continue on Kilo v2.** Install or open Kilo v2 and keep working there. Your moved data is already in Kilo v2. The dialog offers **Download Kilo Desktop V2**, **Check for updates**, and **Restart to update** when an update is needed.
- **Go back to Kilo v1.** Select **Restore your V1 backup** and follow [Go back to Kilo v1](/docs/getting-started/restore-v1). Those steps include moving `v2-install.json` aside so Kilo Desktop v1 can start again. If you'd rather retry the move, select **Try again**.

The dialog doesn't show a backup folder. The report at the end of the move shows it, and so does the `backup` entry in `~/.local/share/kilo/v2-install.json`. Use that folder with the restore steps. Without a backup, data that moved to Kilo v2 can't return to Kilo v1.

## The Changes tab or branch picker isn't available

Git integration needs your system `git`. If the tools are missing or not working:

- Confirm `git` is installed and on your `PATH`. 
- If you see *Kilo Desktop needs Git 2.17 or newer, but found Git …*, your `git` is too old. Update Git (run `git --version` to check), then restart Kilo Desktop.
- If the folder isn't a git repository, use **Initialize Git** in the Changes tab to create one. See [Git integration](/docs/desktop/features/git#set-up-git-for-a-folder).
- For bare or unsafe repositories, the **Use** and **Branch** fields on the New Session page are intentionally hidden.
- **macOS:** if git reports that you haven't agreed to the Xcode license, run `sudo xcodebuild -license` in Terminal, accept it, then try again.
- **macOS:** if you see *Git was not found. Install Git, then restart Kilo Desktop.*, the Xcode Command Line Tools may be missing. Run `xcode-select --install` in Terminal, then restart Kilo Desktop.

## Can't list or clone GitHub repositories

Kilo Desktop lists and clones GitHub repositories with the GitHub CLI. Install it from [cli.github.com](https://cli.github.com/), run `gh auth login` in a terminal (`gh auth status` shows whether you're signed in), then select **Check again** in the **New workspace** dialog. For repositories on other hosts, use **Git URL** instead. See [Clone a repository into a new workspace](/docs/desktop/features/git#clone-a-repository-into-a-new-workspace).

## A workspace shows a warning icon

One or more of the workspace's folders can't be found — it was moved, renamed, deleted, or is on a drive that isn't connected. Select the warning icon to open **Edit workspace**. Use **Add folder** to choose the folder's new location and remove the old entry with **×**. If the folder you removed was **Primary**, the first remaining folder becomes primary, so select **Make primary** on the right folder if needed. Then select **Save**.

## The agent asks you to sign in

Conda environments and notebooks require a Kilo account. When the agent needs one of these while you're signed out, it shows a sign-in card in the chat. If you select **Not now**, the agent stops using that feature's tools until you sign in or restart the app. Declining one feature doesn't affect the others.

## A message shows "No model is available"

Kilo has no model to run your message with. Sign in to your [Kilo account](/docs/desktop/settings/general#account), or connect a provider in [AI Providers](/docs/desktop/settings/ai#ai-providers), then send the message again.

## A local model isn't listed in a chat

Local models appear in the model picker only after the **Local Model Server** is enabled and you've added a model. Check the [Local Model Server](/docs/desktop/settings/ai#local-model-server) settings.

## The agent can't find a file in a gitignored folder

When the agent searches your workspace for files, it skips anything excluded by your `.gitignore`. If a notebook or other file lives in an ignored folder, the agent won't find it by searching — but it can still open and edit the file once you point it there:

- **Open it from the [Files](/docs/desktop/features/files) tab.** The Files tab shows gitignored files and folders, so you can browse to the file and open it directly. Right-click the file and select **Add to chat** to attach it to the conversation.
- **Give the agent the path**, for example: "Open `data/scratch/analysis.ipynb`."
