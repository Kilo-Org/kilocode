---
title: "Go back to Kilo v1"
description: "Put Kilo v1 back from the backup Kilo v2 made when you moved"
---

# Go back to Kilo v1

If you chose to keep a backup when you moved to Kilo v2, Kilo v2 saved your Kilo v1 data before it changed anything. These steps put Kilo v1 back from that backup. You don't need any Kilo app: you run them in a terminal.

## Before you start

- **You need the backup.** Kilo v2 makes it only when you choose to keep one on the welcome screen, or with `kilo migrate --backup`. Without it, the data that moved can't go back to Kilo v1.
- **Find the backup folder:** by default `~/.local/share/kilo-legacy-v1`, or `kilo-legacy-v1-2`, `-3` and so on if you moved more than once (use the newest). The report at the end of the move shows it, and so does the `backup` entry in `~/.local/share/kilo/v2-install.json`.
- **Open the folder's `README.txt`:** it has these steps with your machine's exact paths, so you can copy each command from there. If you set `XDG_DATA_HOME`, `XDG_CONFIG_HOME` or `XDG_STATE_HOME`, it already uses those folders. On Windows, use the commands in `README.txt`.
- **What you did in Kilo v2 after the move**, such as new sessions, stays in Kilo v2's session store, which step 2 moves aside; it doesn't come back to Kilo v1.
- **If the move stopped with an error** and you'd rather finish it, open Kilo v2 and choose **Resume** instead.

## 1. Quit every Kilo app

Quit VS Code with the Kilo extension, Kilo Desktop, JetBrains with Kilo, and any `kilo` command running in a terminal.

## 2. Move the Kilo v2 session store and install record aside

They go into a new folder. Nothing is deleted.

```bash
ASIDE="$HOME/.local/share/kilo-restore-aside-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$ASIDE"
mv "$HOME/.local/share/kilo/kilo.db"* "$HOME/.local/share/kilo/v2-install.json" "$ASIDE"/
```

## 3. Unpack the Kilo v1 session store

```bash
tar -xzf "$HOME/.local/share/kilo-legacy-v1/data/kilo.db.tar.gz" -C "$HOME/.local/share/kilo"
```

## 4. Copy the other files back

`README.txt` lists one command for each thing your backup holds; skip any it doesn't list. With the default folders:

Logins (the same for `mcp-auth.json`, `memory`, `plans` and `storage` under `data/`):

```bash
cp -Rp "$HOME/.local/share/kilo-legacy-v1/data/auth.json" "$HOME/.local/share/kilo/"
```

The TUI prompt history (the same for `prompt-stash.jsonl`):

```bash
cp -Rp "$HOME/.local/share/kilo-legacy-v1/state/prompt-history.jsonl" "$HOME/.local/state/kilo/"
```

When the backup has `data/state`:

```bash
cp -Rp "$HOME/.local/share/kilo-legacy-v1/data/state" "$HOME/.local/share/kilo/"
```

The config folder:

```bash
cp -Rp "$HOME/.local/share/kilo-legacy-v1/config/." "$HOME/.config/kilo"
```

Kilo Desktop's own config, one command per folder under `desktop/`, for example on macOS:

```bash
cp -Rp "$HOME/.local/share/kilo-legacy-v1/desktop/Kilo Desktop/." "$HOME/Library/Application Support/Kilo Desktop/plugins/kilo.core/agent/runtime/config/kilo"
```

## 5. Agent Manager files

If `README.txt` lists commands that copy `.kilo/agent-manager.json` back into your projects, run them too. They bring back each project's Agent Manager tabs as Kilo v1 left them.

## 6. Install the Kilo v1 apps you use again

Install the Kilo v1 VS Code extension, Kilo Desktop and the Kilo v1 `kilo` command, then open them and check your sessions. Kilo v1 no longer says you've moved to v2, because step 2 moved `v2-install.json` aside.

## If Kilo v2 is still installed

The next time it starts, it finds Kilo v1 data again and shows its welcome screen. Choose **Not ready** (in the terminal, the screen closes), or uninstall Kilo v2. Don't start the move again unless you want to move.
