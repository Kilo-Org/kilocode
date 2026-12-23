---
title: "Installation"
description: "Install and update Kilo Desktop, including optional dependencies for git and local model features."
---

# Installation

Kilo Desktop is distributed as a native installer for your operating system. Download the installer, run it, and launch the app.

## System requirements

- **Operating system:** macOS (Apple Silicon), Windows (`x64` or `ARM64`), or Linux (`x64` or `ARM64`). On Linux, use the `.deb` package for Debian and Ubuntu, or the `.rpm` package for Fedora 35 or later, RHEL 9, and compatible distributions such as Rocky Linux and AlmaLinux. The RPM needs glibc 2.34 or later, so RHEL 8 and openSUSE Leap 15 aren't supported.
- **Account (optional):** a [Kilo account](/docs/desktop/settings/ai#ai-providers) to use models through the Kilo Gateway, notebooks, and conda environments. Without one, you can use your own provider API keys or a [local model](/docs/desktop/features/local-inference).

## Install the app

1. Download the [Kilo Desktop installer](https://kilo.ai/install) for your platform.
2. Run the installer and follow the prompts.
3. Launch Kilo Desktop.

On Fedora or RHEL, install the RPM with `sudo dnf install ./kilo-desktop-<version>-1.<arch>.rpm`. The RPM isn't signed, so dnf may warn that it can't verify the package.

## Optional dependencies

Some capabilities rely on tools already installed on your system:

- **Git integration** uses your system `git` (version 2.17 or newer). Install git to review changes and switch branches from a chat. See [Git integration](/docs/desktop/features/git).
- **Conda environments** and **local inference** use a conda runtime that the app provisions for you. See [Conda environments](/docs/desktop/features/environments).
- **Local inference** also needs a model file in **GGUF format** (`.gguf`). Download one from the model catalog or import your own in the [Local Model Server](/docs/desktop/settings/ai#local-model-server) settings. See [Local inference](/docs/desktop/features/local-inference).

## Updates

Kilo Desktop checks for updates on its own, and you can check anytime with **Check for updates** in [Settings → About](/docs/desktop/settings/general#about).

- **macOS and Windows** — updates download in the background. When one is ready, select **Restart** on the **Update ready** card in the sidebar, or **Restart to update** in **About**, to install it.
- **Linux** — Kilo Desktop checks for updates but doesn't install them. When one is available, the sidebar shows **Update available** with an **Update** button that opens **About**, where a **Download** button opens the new package in your browser, in the format you installed (`.deb` or `.rpm`). Install it with your package manager.

## After installing

Continue to the [Quickstart](/docs/desktop/quickstart) page to learn how to open a workspace and start your first chat.
